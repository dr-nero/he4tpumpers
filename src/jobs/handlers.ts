import { z } from "zod";
import { visitHandlers } from "../visits/jobs.js";
import { ENRICH_VISIT_FLAGS, enrichVisitFlagsHandler } from "../visits/research_cache.js";
import { defineHandler, type Handlers } from "./types.js";

export { defineHandler, PermanentError, type Handler, type Handlers, type JobContext } from "./types.js";

// Job handlers by kind. See ./types.ts for the idempotency rule.

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });

export const handlers: Handlers = {
  ...visitHandlers,
  [ENRICH_VISIT_FLAGS]: enrichVisitFlagsHandler,
  // Example / demo job: waits `ms`, and fails until `failUntilAttempt` to show retries.
  "example.sleep": defineHandler(
    z.object({ ms: z.number().int().min(0).max(60_000).default(1000), failUntilAttempt: z.number().int().min(0).default(0) }),
    async ({ ms, failUntilAttempt }, ctx) => {
      await sleep(ms, ctx.signal);
      if (ctx.attempt < failUntilAttempt) throw new Error(`planned failure on attempt ${ctx.attempt}`);
    },
  ),
};
