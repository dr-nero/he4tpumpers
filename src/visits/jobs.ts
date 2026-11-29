import { readFile } from "node:fs/promises";
import { z } from "zod";
import { EvidenceRefSchema, PhotoAnalysisSchema } from "../../shared/contract.schema.js";
import type { PhotoAnalysis } from "../../shared/contract.types.js";
import { logVisitRun, saveChecklistSnapshot } from "../integrations/clickhouse.js";
import { transcribeAudioWithFallback } from "../pipeline/audio_transcribe.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";
import { ownsLease } from "../jobs/queue.js";
import { defineHandler, PermanentError, type Handlers } from "../jobs/types.js";
import { log } from "../log.js";
import { buildVisitResponse, resolveVisitChecklist } from "./build.js";
import { checklistSummary, exampleChecklist, imageSlots, valueFits, type Checklist, type RawChecklist } from "./checklist.js";
import { emitVisitUpdated } from "./events.js";
import { photoStore } from "./photoStore.js";
import { TranscriptSchema, type Transcript } from "./schemas.js";

export const EXTRACT_TRANSCRIPT = "extract_transcript";
export const ANALYZE_PHOTO = "analyze_photo";
export const PROCESS_VOICE_NOTE = "process_voice_note";
export const EXTRACT_MESSAGE = "extract_message";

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

/** Voice-note facts: checklist/type checks + conversion into `voice_note` EvidenceRef bound to this file. */
export function voiceNoteFactsToRows(
  facts: ExtractedFact[],
  transcript: Transcript,
  filename: string,
  checklist: Checklist,
): { rows: FactRow[]; dropped: number } {
  const rows: FactRow[] = [];
  for (const f of facts) {
    const item = checklist.byId.get(factItemId(f));
    if (!item || item.type === "Signature" || item.type === "Image") continue;
    if (!valueFits(item, f.value)) continue;
    const rawEv = (f.evidence ?? f.evidenceRef) as Record<string, unknown> | undefined;
    let seg = transcript.segments[0];
    if (typeof rawEv?.segmentIndex === "number") {
      seg = transcript.segments[rawEv.segmentIndex];
      if (!seg) continue;
    }
    if (!seg) continue;
    const quote = typeof rawEv?.quote === "string" && rawEv.quote.trim().length > 0 ? rawEv.quote.trim() : seg.text.trim();
    const ev = EvidenceRefSchema.safeParse({
      type: "voice_note",
      file: filename,
      timeSeconds: seg.timeSeconds,
      quote,
    });
    if (!ev.success) continue;
    rows.push({
      itemId: item.id,
      value: f.value,
      evidence: [ev.data],
      confidence: Math.min(1, Math.max(0, f.confidence)),
    });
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
      const rawChecklist = (photo.checklist ?? undefined) as Record<string, unknown> | undefined;
      const store = photoStore();
      const bytes = await store.read(ctx.db, { id: photoId, path: photo.path });
      if (!bytes) throw new PermanentError(store.kind === "db" ? "photo_blob_missing" : "photo_file_missing");

      // Slow LLM call first, outside any transaction; nothing is deleted if it fails.
      const result = await ctx.pipeline.analyzePhoto({
        file: photo.filename, mimeType: photo.mime, base64Data: bytes.toString("base64"),
        slotCandidates: imageSlots(checklist), rawChecklist, signal: ctx.signal,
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
      emitVisitUpdated(photo.visit_id, "job_completed", { kind: ANALYZE_PHOTO, jobId: ctx.jobId, photoId });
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
      const rawChecklist = (visit.checklist ?? undefined) as Record<string, unknown> | undefined;
      const transcript = TranscriptSchema.parse(visit.transcript);

      // Slow LLM call first, outside any transaction; nothing is deleted if it fails.
      const facts = await ctx.pipeline.parseTranscript({
        transcript, checklistSummary: checklistSummary(checklist), rawChecklist, signal: ctx.signal,
      });
      const { rows: factRows, dropped } = transcriptFactsToRows(facts, transcript, checklist);

      await ctx.db.transaction(async (tx) => {
        if (!(await ownsLease(tx, ctx))) return; // swept while we worked; the new attempt will save
        const cur = await tx.query<{ v: number }>("SELECT transcript_version AS v FROM visits WHERE id = $1 FOR UPDATE", [visitId]);
        if (cur.rows[0]?.v !== version) return; // a newer transcript arrived meanwhile
        await tx.query("DELETE FROM facts WHERE visit_id = $1 AND source = 'transcript' AND message_id IS NULL", [visitId]);
        for (const r of factRows) {
          await tx.query(
            `INSERT INTO facts (visit_id, item_id, value, source, evidence, confidence) VALUES ($1, $2, $3, 'transcript', $4, $5)`,
            [visitId, r.itemId, JSON.stringify(r.value), JSON.stringify(r.evidence), r.confidence]);
        }
      });
      log.info("transcript_facts_saved", { visitId, jobId: ctx.jobId, facts: factRows.length, dropped });
      emitVisitUpdated(visitId, "job_completed", { kind: EXTRACT_TRANSCRIPT, jobId: ctx.jobId, version });
      await maybeLogCompletedVisit(ctx.db, visitId, ctx.pipeline.models);
    },
  ),
  [PROCESS_VOICE_NOTE]: defineHandler(
    z.object({ voiceNoteId: z.uuid() }),
    async ({ voiceNoteId }, ctx) => {
      const { rows } = await ctx.db.query<{
        visit_id: string;
        filename: string;
        path: string | null;
        mime: string | null;
        transcript_text: string | null;
        segments: unknown;
        checklist: RawChecklist | null;
      }>(
        `SELECT vn.visit_id, vn.filename, vn.path, vn.mime, vn.transcript_text, vn.segments, v.checklist
         FROM visit_voice_notes vn JOIN visits v ON v.id = vn.visit_id WHERE vn.id = $1`,
        [voiceNoteId],
      );
      const note = rows[0];
      if (!note) throw new PermanentError("voice_note_not_found");

      const checklist = resolveVisitChecklist(note.checklist, exampleChecklist);
      const rawChecklist = (note.checklist ?? undefined) as Record<string, unknown> | undefined;

      let transcriptText = note.transcript_text?.trim() ?? "";
      let rawSegments = Array.isArray(note.segments)
        ? (note.segments as Array<{ timeSeconds?: number; text?: string }>)
        : [];

      if (!transcriptText && note.path) {
        const audioBuffer = await readFile(note.path).catch(() => {
          throw new PermanentError("voice_note_file_missing");
        });
        const stt = await transcribeAudioWithFallback({
          audioBuffer,
          filename: note.filename,
          mimeType: note.mime ?? undefined,
          signal: ctx.signal,
        });
        transcriptText = stt.text.trim();
        rawSegments = stt.segments;
        await ctx.db.query(
          "UPDATE visit_voice_notes SET transcript_text = $2, segments = $3 WHERE id = $1",
          [voiceNoteId, transcriptText, JSON.stringify(stt.segments)],
        );
      }

      const validSegments = rawSegments
        .filter((s) => s && typeof s.text === "string" && s.text.trim().length > 0)
        .map((s) => ({
          timeSeconds: Math.max(0, Number(s.timeSeconds ?? 0)),
          speaker: "Consultant Voice Note",
          text: s.text!.trim(),
        }));

      const segments =
        validSegments.length > 0
          ? validSegments
          : transcriptText.length > 0
            ? [{ timeSeconds: 0, speaker: "Consultant Voice Note", text: transcriptText }]
            : [];

      if (segments.length === 0) {
        await ctx.db.transaction(async (tx) => {
          if (!(await ownsLease(tx, ctx))) return;
          const still = await tx.query("SELECT id FROM visit_voice_notes WHERE id = $1 FOR UPDATE", [voiceNoteId]);
          if (!still.rows[0]) return;
          await tx.query("DELETE FROM facts WHERE voice_note_id = $1", [voiceNoteId]);
        });
        log.info("voice_note_empty", { visitId: note.visit_id, voiceNoteId, jobId: ctx.jobId });
        emitVisitUpdated(note.visit_id, "job_completed", { kind: PROCESS_VOICE_NOTE, jobId: ctx.jobId, voiceNoteId });
        await maybeLogCompletedVisit(ctx.db, note.visit_id, ctx.pipeline.models);
        return;
      }

      const transcript: Transcript = { segments };
      const facts = await ctx.pipeline.parseTranscript({
        transcript,
        checklistSummary: checklistSummary(checklist),
        rawChecklist,
        signal: ctx.signal,
      });
      const { rows: factRows, dropped } = voiceNoteFactsToRows(facts, transcript, note.filename, checklist);

      await ctx.db.transaction(async (tx) => {
        if (!(await ownsLease(tx, ctx))) return;
        const still = await tx.query("SELECT id FROM visit_voice_notes WHERE id = $1 FOR UPDATE", [voiceNoteId]);
        if (!still.rows[0]) return;
        await tx.query("DELETE FROM facts WHERE voice_note_id = $1", [voiceNoteId]);
        for (const r of factRows) {
          await tx.query(
            `INSERT INTO facts (visit_id, item_id, value, source, voice_note_id, evidence, confidence)
             VALUES ($1, $2, $3, 'voice_note', $4, $5, $6)`,
            [note.visit_id, r.itemId, JSON.stringify(r.value), voiceNoteId, JSON.stringify(r.evidence), r.confidence],
          );
        }
      });
      log.info("voice_note_processed", {
        visitId: note.visit_id, voiceNoteId, jobId: ctx.jobId, facts: factRows.length, dropped,
      });
      emitVisitUpdated(note.visit_id, "job_completed", { kind: PROCESS_VOICE_NOTE, jobId: ctx.jobId, voiceNoteId });
      await maybeLogCompletedVisit(ctx.db, note.visit_id, ctx.pipeline.models);
    },
  ),
  [EXTRACT_MESSAGE]: defineHandler(
    z.object({ messageId: z.uuid() }),
    async ({ messageId }, ctx) => {
      const { rows } = await ctx.db.query<{
        visit_id: string;
        source_type: string;
        sender: string | null;
        subject: string | null;
        body: string;
        checklist: RawChecklist | null;
      }>(
        `SELECT m.visit_id, m.source_type, m.sender, m.subject, m.body, v.checklist
         FROM visit_messages m JOIN visits v ON v.id = m.visit_id WHERE m.id = $1`,
        [messageId],
      );
      const msg = rows[0];
      if (!msg) throw new PermanentError("message_not_found");

      const checklist = resolveVisitChecklist(msg.checklist, exampleChecklist);
      const rawChecklist = (msg.checklist ?? undefined) as Record<string, unknown> | undefined;
      const transcript: Transcript = {
        segments: [
          {
            timeSeconds: 0,
            speaker: msg.sender || `Follow-up ${msg.source_type}`,
            text: msg.subject ? `${msg.subject}: ${msg.body}` : msg.body,
          },
        ],
      };

      const facts = await ctx.pipeline.parseTranscript({
        transcript,
        checklistSummary: checklistSummary(checklist),
        rawChecklist,
        signal: ctx.signal,
      });
      const { rows: factRows, dropped } = transcriptFactsToRows(facts, transcript, checklist);

      await ctx.db.transaction(async (tx) => {
        if (!(await ownsLease(tx, ctx))) return;
        const still = await tx.query("SELECT id FROM visit_messages WHERE id = $1 FOR UPDATE", [messageId]);
        if (!still.rows[0]) return;
        await tx.query("DELETE FROM facts WHERE message_id = $1", [messageId]);
        for (const r of factRows) {
          await tx.query(
            `INSERT INTO facts (visit_id, item_id, value, source, message_id, evidence, confidence)
             VALUES ($1, $2, $3, 'transcript', $4, $5, $6)`,
            [msg.visit_id, r.itemId, JSON.stringify(r.value), messageId, JSON.stringify(r.evidence), r.confidence],
          );
        }
      });
      log.info("message_facts_saved", {
        visitId: msg.visit_id, messageId, jobId: ctx.jobId, facts: factRows.length, dropped,
      });
      emitVisitUpdated(msg.visit_id, "job_completed", { kind: EXTRACT_MESSAGE, jobId: ctx.jobId, messageId });
      await maybeLogCompletedVisit(ctx.db, msg.visit_id, ctx.pipeline.models);
    },
  ),
};
