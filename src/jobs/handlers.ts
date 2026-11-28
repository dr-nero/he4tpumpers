import { z } from "zod";
import type { Db } from "../db.js";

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

export const handlers: Handlers = {
  // Example / demo job: waits `ms`, and fails until `failUntilAttempt` to show retries.
  "example.sleep": defineHandler(
    z.object({ ms: z.number().int().min(0).max(60_000).default(1000), failUntilAttempt: z.number().int().min(0).default(0) }),
    async ({ ms, failUntilAttempt }, ctx) => {
      await sleep(ms, ctx.signal);
      if (ctx.attempt < failUntilAttempt) throw new Error(`planned failure on attempt ${ctx.attempt}`);
    },
  ),
  // "photo.process": defineHandler(z.object({ photoId: z.string() }), async ({ photoId }, ctx) => { ... }),
};
