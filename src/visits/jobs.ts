import { readFile } from "node:fs/promises";
import { z } from "zod";
import { EvidenceRefSchema, PhotoAnalysisSchema } from "../../shared/contract.schema.js";
import type { PhotoAnalysis } from "../../shared/contract.types.js";
import { logVisitRun, saveChecklistSnapshot } from "../integrations/clickhouse.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";
import { ownsLease } from "../jobs/queue.js";
import { defineHandler, PermanentError, type Handlers } from "../jobs/types.js";
import { log } from "../log.js";
import { buildVisitResponse, resolveVisitChecklist } from "./build.js";
import { checklistSummary, exampleChecklist, imageSlots, valueFits, type Checklist, type RawChecklist } from "./checklist.js";
import { TranscriptSchema, type Transcript } from "./schemas.js";

export const EXTRACT_TRANSCRIPT = "extract_transcript";
export const ANALYZE_PHOTO = "analyze_photo";

/** Their facts carry `itemId` (fieldHint is "item:<id>"); fakes use fieldHint = item id. */
const factItemId = (f: ExtractedFact) => f.itemId ?? f.fieldHint;

export type FactRow = { itemId: string; value: unknown; evidence: unknown[]; confidence: number };

/**
 * Keep only facts that point at a real checklist item, fit its type, and quote a real segment.
 * Everything else is dropped: an answer without valid evidence is not an answer.
 */
export function transcriptFactsToRows(facts: ExtractedFact[], transcript: Transcript, checklist: Checklist): { rows: FactRow[]; dropped: number } {
  const rows: FactRow[] = [];
  for (const f of facts) {
    const item = checklist.byId.get(factItemId(f));
    if (!item || item.type === "Signature" || item.type === "Image") continue;
    if (!valueFits(item, f.value)) continue;
    const ev = EvidenceRefSchema.safeParse(f.evidence ?? f.evidenceRef);
    if (!ev.success || ev.data.type !== "transcript" || !transcript.segments[ev.data.segmentIndex]) continue;
    rows.push({ itemId: item.id, value: f.value, evidence: [ev.data], confidence: Math.min(1, Math.max(0, f.confidence)) });
  }
  return { rows, dropped: facts.length - rows.length };
}

/** Photo facts: same item/type checks; the evidence is always this photo (never a file the LLM made up). */
export function photoFactsToRows(facts: ExtractedFact[], filename: string, checklist: Checklist): { rows: FactRow[]; dropped: number } {
  const rows: FactRow[] = [];
  for (const f of facts) {
    const item = checklist.byId.get(factItemId(f));
    if (!item || item.type === "Signature" || item.type === "Image") continue;
    if (!valueFits(item, f.value)) continue;
    const rawCaption = f.evidence?.type === "photo" ? f.evidence.caption : f.evidenceRef?.caption;
    const caption = typeof rawCaption === "string" ? rawCaption.slice(0, 500) : undefined;
    rows.push({ itemId: item.id, value: f.value, evidence: [{ type: "photo", file: filename, ...(caption ? { caption } : {}) }],
      confidence: Math.min(1, Math.max(0, f.confidence)) });
  }
  return { rows, dropped: facts.length - rows.length };
}

/** Validate the photo analysis; a slot that isn't a real Image part of the checklist becomes "unassigned". */
export function cleanAnalysis(raw: unknown, filename: string, checklist: Checklist): PhotoAnalysis {
  const a = PhotoAnalysisSchema.parse({ ...(raw as object), file: filename });
  const item = a.assignedItemId ? checklist.byId.get(a.assignedItemId) : undefined;
  const slotOk = item?.type === "Image" && item.parts.some((p) => p.id === a.assignedPartId);
  return slotOk ? a : { ...a, assignedItemId: null, assignedPartId: null };
}

async function maybeLogCompletedVisit(db: Parameters<typeof buildVisitResponse>[0], visitId: string, models: string[]) {
  const snap = await buildVisitResponse(db, visitId, exampleChecklist, models);
  if (snap && snap.processingStatus === "completed") {
    await Promise.all([
      logVisitRun(snap),
      saveChecklistSnapshot(snap, "pipeline_completed"),
    ]);
  }
}

export const visitHandlers: Handlers = {
  [ANALYZE_PHOTO]: defineHandler(
    z.object({ photoId: z.uuid() }),
    async ({ photoId }, ctx) => {
      const { rows } = await ctx.db.query<{ visit_id: string; filename: string; path: string; mime: string; checklist: RawChecklist | null }>(
        `SELECT p.visit_id, p.filename, p.path, p.mime, v.checklist
         FROM photos p JOIN visits v ON v.id = p.visit_id WHERE p.id = $1`, [photoId]);
      const photo = rows[0];
      if (!photo) throw new PermanentError("photo_not_found");
      const checklist = resolveVisitChecklist(photo.checklist, exampleChecklist);
      const bytes = await readFile(photo.path).catch(() => { throw new PermanentError("photo_file_missing"); });

      // Slow LLM call first, outside any transaction; nothing is deleted if it fails.
      const result = await ctx.pipeline.analyzePhoto({
        file: photo.filename, mimeType: photo.mime, base64Data: bytes.toString("base64"),
        slotCandidates: imageSlots(checklist), signal: ctx.signal,
      });
      const analysis = cleanAnalysis(result.analysis, photo.filename, checklist);
      const { rows: factRows, dropped } = photoFactsToRows(result.facts, photo.filename, checklist);

      await ctx.db.transaction(async (tx) => {
        if (!(await ownsLease(tx, ctx))) return;
        const still = await tx.query("SELECT id FROM photos WHERE id = $1 FOR UPDATE", [photoId]);
        if (!still.rows[0]) return; // photo deleted meanwhile
        await tx.query("UPDATE photos SET analysis = $2 WHERE id = $1", [photoId, JSON.stringify(analysis)]);
        await tx.query("DELETE FROM facts WHERE photo_id = $1", [photoId]);
        for (const r of factRows) {
          await tx.query(
            `INSERT INTO facts (visit_id, item_id, value, source, photo_id, evidence, confidence) VALUES ($1, $2, $3, 'photo', $4, $5, $6)`,
            [photo.visit_id, r.itemId, JSON.stringify(r.value), photoId, JSON.stringify(r.evidence), r.confidence]);
        }
      });
      log.info("photo_analyzed", { visitId: photo.visit_id, photoId, jobId: ctx.jobId, slot: analysis.assignedPartId, facts: factRows.length, dropped });
      await maybeLogCompletedVisit(ctx.db, photo.visit_id, ctx.pipeline.models);
    },
  ),
  [EXTRACT_TRANSCRIPT]: defineHandler(
    z.object({ visitId: z.uuid(), version: z.number().int().min(1) }),
    async ({ visitId, version }, ctx) => {
      const { rows } = await ctx.db.query<{ transcript: unknown; transcript_version: number; checklist: RawChecklist | null }>(
        "SELECT transcript, transcript_version, checklist FROM visits WHERE id = $1", [visitId]);
      const visit = rows[0];
      if (!visit) throw new PermanentError("visit_not_found");
      if (visit.transcript_version !== version) {
        log.info("transcript_job_stale", { visitId, jobId: ctx.jobId, version, current: visit.transcript_version });
        return; // a newer transcript has its own job
      }
      const checklist = resolveVisitChecklist(visit.checklist, exampleChecklist);
      const transcript = TranscriptSchema.parse(visit.transcript);

      // Slow LLM call first, outside any transaction; nothing is deleted if it fails.
      const facts = await ctx.pipeline.parseTranscript({ transcript, checklistSummary: checklistSummary(checklist), signal: ctx.signal });
      const { rows: factRows, dropped } = transcriptFactsToRows(facts, transcript, checklist);

      await ctx.db.transaction(async (tx) => {
        if (!(await ownsLease(tx, ctx))) return; // swept while we worked; the new attempt will save
        const cur = await tx.query<{ v: number }>("SELECT transcript_version AS v FROM visits WHERE id = $1 FOR UPDATE", [visitId]);
        if (cur.rows[0]?.v !== version) return; // a newer transcript arrived meanwhile
        await tx.query("DELETE FROM facts WHERE visit_id = $1 AND source = 'transcript'", [visitId]);
        for (const r of factRows) {
          await tx.query(
            `INSERT INTO facts (visit_id, item_id, value, source, evidence, confidence) VALUES ($1, $2, $3, 'transcript', $4, $5)`,
            [visitId, r.itemId, JSON.stringify(r.value), JSON.stringify(r.evidence), r.confidence]);
        }
      });
      log.info("transcript_facts_saved", { visitId, jobId: ctx.jobId, facts: factRows.length, dropped });
      await maybeLogCompletedVisit(ctx.db, visitId, ctx.pipeline.models);
    },
  ),
};
