import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Db } from "../db.js";
import { log } from "../log.js";
import { extractFillableChecklistItems } from "../pipeline/checklist_catalog.js";
import { GeminiLlmClient, type LlmClient } from "../pipeline/llm_client.js";
import { analyzePhoto, extractImageSlotCandidates } from "../pipeline/photo_triage.js";

// Job handlers by kind. Handlers must be idempotent: a job can run more than once
// (worker crash after the work but before `complete`, or a lease that ran out mid-run).

export type JobContext = {
  db: Db;
  jobId: string;
  attempt: number;
  /** Aborted on timeout or when the lease is lost. Pass it to fetch/LLM calls. */
  signal: AbortSignal;
};

export type Handler = {
  schema: z.ZodType;
  run: (payload: never, ctx: JobContext) => Promise<void>;
  /** Abort the run after this long (default 5 min). */
  timeoutMs?: number;
};
export type Handlers = Record<string, Handler>;

/** Throw this for errors that retrying won't fix (bad input, 4xx from an API). */
export class PermanentError extends Error {}

export function defineHandler<S extends z.ZodType>(
  schema: S,
  run: (payload: z.infer<S>, ctx: JobContext) => Promise<void>,
  opts: { timeoutMs?: number } = {},
): Handler {
  return { schema, run: run as Handler["run"], ...opts };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });

interface PhotoJobRow {
  id: string;
  visit_id: string;
  filename: string;
  mime_type: string;
  storage_path: string;
  checklist_json: Record<string, unknown>;
  [key: string]: unknown;
}

export function createHandlers(opts: { llm?: LlmClient } = {}): Handlers {
  let cachedLlm: LlmClient | undefined = opts.llm;
  const getLlm = (): LlmClient => {
    if (!cachedLlm) {
      try {
        cachedLlm = new GeminiLlmClient();
      } catch (err) {
        throw new PermanentError(err instanceof Error ? err.message : String(err));
      }
    }
    return cachedLlm;
  };

  return {
    // Example / demo job: waits `ms`, and fails until `failUntilAttempt` to show retries.
    "example.sleep": defineHandler(
      z.object({ ms: z.number().int().min(0).max(60_000).default(1000), failUntilAttempt: z.number().int().min(0).default(0) }),
      async ({ ms, failUntilAttempt }, ctx) => {
        await sleep(ms, ctx.signal);
        if (ctx.attempt < failUntilAttempt) throw new Error(`planned failure on attempt ${ctx.attempt}`);
      },
    ),

    analyze_photo: defineHandler(
      z.object({ visitId: z.string().min(1), photoId: z.string().min(1) }),
      async ({ visitId, photoId }, ctx) => {
        const { rows } = await ctx.db.query<PhotoJobRow>(
          `SELECT p.id, p.visit_id, p.filename, p.mime_type, p.storage_path, v.checklist_json
           FROM photos p
           JOIN visits v ON v.id = p.visit_id
           WHERE p.id = $1 AND p.visit_id = $2`,
          [photoId, visitId],
        );
        const row = rows[0];
        if (!row) throw new PermanentError(`Photo ${photoId} for visit ${visitId} not found`);

        await ctx.db.query(`UPDATE photos SET status = 'processing' WHERE id = $1`, [photoId]);

        try {
          const bytes = await readFile(row.storage_path);
          const base64Data = bytes.toString("base64");
          const slotCandidates = extractImageSlotCandidates(row.checklist_json);
          const visualItems = extractFillableChecklistItems(row.checklist_json).filter(
            (it) => it.visuallyObservable,
          );

          const result = await analyzePhoto({
            file: row.filename,
            mimeType: row.mime_type,
            base64Data,
            slotCandidates,
            visualItems,
            llm: getLlm(),
            signal: ctx.signal,
          });

          await ctx.db.transaction(async (tx) => {
            await tx.query(
              `DELETE FROM facts WHERE visit_id = $1 AND source_type = 'photo' AND source_id = $2`,
              [visitId, photoId],
            );
            await tx.query(
              `UPDATE photos
               SET analysis_json = $1, status = 'done', analyzed_at = COALESCE(analyzed_at, now())
               WHERE id = $2`,
              [JSON.stringify(result.analysis), photoId],
            );
            for (const fact of result.facts) {
              const evidence = fact.evidence ?? { type: "photo", file: row.filename };
              await tx.query(
                `INSERT INTO facts (
                   visit_id, source_type, source_id, item_id, field_hint,
                   value_json, display_value_json, confidence, evidence_json
                 ) VALUES ($1, 'photo', $2, $3, $4, $5, $6, $7, $8)`,
                [
                  visitId,
                  photoId,
                  fact.itemId ?? null,
                  fact.fieldHint,
                  JSON.stringify(fact.value),
                  fact.displayValue !== undefined ? JSON.stringify(fact.displayValue) : null,
                  fact.confidence,
                  JSON.stringify(evidence),
                ],
              );
            }
          });

          log.info("photo_analyzed", { visitId, photoId, facts: result.facts.length });
        } catch (err) {
          if (err instanceof PermanentError) {
            await ctx.db.query(`UPDATE photos SET status = 'failed' WHERE id = $1`, [photoId]).catch(() => {});
          }
          throw err;
        }
      },
      { timeoutMs: 2 * 60_000 },
    ),
  };
}

export const handlers: Handlers = createHandlers();
