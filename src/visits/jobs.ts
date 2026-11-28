import { z } from "zod";
import { EvidenceRefSchema } from "../../shared/contract.schema.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";
import { ownsLease } from "../jobs/queue.js";
import { defineHandler, PermanentError, type Handlers } from "../jobs/types.js";
import { log } from "../log.js";
import { checklistSummary, exampleChecklist, valueFits, type Checklist } from "./checklist.js";
import { TranscriptSchema, type Transcript } from "./schemas.js";

export const EXTRACT_TRANSCRIPT = "extract_transcript";

export type FactRow = { itemId: string; value: unknown; evidence: unknown[]; confidence: number };

/**
 * Keep only facts that point at a real checklist item, fit its type, and quote a real segment.
 * Everything else is dropped: an answer without valid evidence is not an answer.
 */
export function transcriptFactsToRows(facts: ExtractedFact[], transcript: Transcript, checklist: Checklist): { rows: FactRow[]; dropped: number } {
  const rows: FactRow[] = [];
  for (const f of facts) {
    const item = checklist.byId.get(f.fieldHint);
    if (!item || item.type === "Signature" || item.type === "Image") continue;
    if (!valueFits(item, f.value)) continue;
    const ev = EvidenceRefSchema.safeParse(f.evidenceRef);
    if (!ev.success || ev.data.type !== "transcript" || !transcript.segments[ev.data.segmentIndex]) continue;
    rows.push({ itemId: item.id, value: f.value, evidence: [ev.data], confidence: Math.min(1, Math.max(0, f.confidence)) });
  }
  return { rows, dropped: facts.length - rows.length };
}

export const visitHandlers: Handlers = {
  [EXTRACT_TRANSCRIPT]: defineHandler(
    z.object({ visitId: z.uuid(), version: z.number().int().min(1) }),
    async ({ visitId, version }, ctx) => {
      const { rows } = await ctx.db.query<{ transcript: unknown; transcript_version: number }>(
        "SELECT transcript, transcript_version FROM visits WHERE id = $1", [visitId]);
      const visit = rows[0];
      if (!visit) throw new PermanentError("visit_not_found");
      if (visit.transcript_version !== version) {
        log.info("transcript_job_stale", { visitId, jobId: ctx.jobId, version, current: visit.transcript_version });
        return; // a newer transcript has its own job
      }
      const transcript = TranscriptSchema.parse(visit.transcript);

      // Slow LLM call first, outside any transaction; nothing is deleted if it fails.
      const facts = await ctx.pipeline.parseTranscript({ transcript, checklistSummary: checklistSummary(exampleChecklist), signal: ctx.signal });
      const { rows: factRows, dropped } = transcriptFactsToRows(facts, transcript, exampleChecklist);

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
    },
  ),
};
