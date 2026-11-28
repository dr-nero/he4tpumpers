import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { ZodError } from "zod";
import type { Db } from "../db.js";
import { log } from "../log.js";
import { realPipeline, type Pipeline } from "./pipeline.js";
import { claim, complete, fail, heartbeat, sweep, type Job } from "./queue.js";
import { PermanentError, type Handlers } from "./types.js";

export type WorkerOpts = {
  db: Db;
  handlers: Handlers;
  /** Pipeline steps handed to handlers (default: real Gemini pipeline). Tests pass a fake. */
  pipeline?: Pipeline;
  id?: string;
  /** Jobs this process runs at the same time. */
  concurrency?: number;
  /** A job not heartbeated for this long is considered lost and gets swept. */
  leaseMs?: number;
  /** Idle wait between claims when the queue is empty. */
  pollMs?: number;
  sweepEveryMs?: number;
};

export type Worker = {
  id: string;
  /** Stop claiming, wait for in-flight jobs (up to graceMs), then resolve. */
  stop: (graceMs?: number) => Promise<void>;
};

type RunDeps = { db: Db; handlers: Handlers; pipeline: Pipeline; leaseMs: number };

/** Run one claimed job: heartbeat, timeout, then complete or fail (retry / dead-letter). */
async function runJob({ db, handlers, pipeline, leaseMs }: RunDeps, job: Job) {
  const handler = handlers[job.kind]!;
  const ctrl = new AbortController();
  const started = Date.now();
  const timeoutMs = handler.timeoutMs ?? 5 * 60_000;
  const timeout = setTimeout(() => ctrl.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  const beat = setInterval(() => {
    heartbeat(db, job, leaseMs)
      .then((ok) => { if (!ok) ctrl.abort(new Error("lease_lost")); })
      .catch((err) => log.warn("job_heartbeat_error", { jobId: job.id, message: String(err?.message ?? err) }));
  }, Math.max(leaseMs / 3, 50));

  // Race the handler against the abort signal so a handler that ignores `signal` still frees the slot.
  const aborted = new Promise<never>((_, reject) =>
    ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason), { once: true }));
  aborted.catch(() => {}); // the final abort in `finally` must not become an unhandled rejection
  try {
    const payload = handler.schema.parse(job.payload);
    const ctx = { db, jobId: job.id, attempt: job.attempts, signal: ctrl.signal, pipeline };
    await Promise.race([handler.run(payload as never, ctx), aborted]);
    const owned = await complete(db, job);
    log.info(owned ? "job_done" : "job_done_but_lease_lost", { jobId: job.id, kind: job.kind, attempt: job.attempts, ms: Date.now() - started });
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    const permanent = err instanceof PermanentError || err instanceof ZodError;
    const status = await fail(db, job, message, { permanent }).catch(() => null);
    log.warn("job_failed", { jobId: job.id, kind: job.kind, attempt: job.attempts, status, permanent, message });
  } finally {
    clearTimeout(timeout);
    clearInterval(beat);
    ctrl.abort(new Error("finished")); // release the race listener
  }
}

/**
 * Run due jobs one by one in this process until none is left (tests, eval script).
 * Jobs waiting on a retry backoff are not due, so they are left for later.
 */
export async function drain(opts: { db: Db; handlers: Handlers; pipeline?: Pipeline; leaseMs?: number }): Promise<number> {
  const deps: RunDeps = { db: opts.db, handlers: opts.handlers, pipeline: opts.pipeline ?? realPipeline(), leaseMs: opts.leaseMs ?? 30_000 };
  let n = 0;
  for (let job = await claim(opts.db, "drain", deps.leaseMs, Object.keys(opts.handlers)); job; job = await claim(opts.db, "drain", deps.leaseMs, Object.keys(opts.handlers))) {
    await runJob(deps, job);
    n++;
  }
  return n;
}

export function startWorker(opts: WorkerOpts): Worker {
  const { db, handlers } = opts;
  const id = opts.id ?? `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;
  const concurrency = opts.concurrency ?? 2;
  const leaseMs = opts.leaseMs ?? 30_000;
  const pollMs = opts.pollMs ?? 1000;
  const sweepEveryMs = opts.sweepEveryMs ?? 10_000;
  const kinds = Object.keys(handlers);
  const deps: RunDeps = { db, handlers, pipeline: opts.pipeline ?? realPipeline(), leaseMs };

  let stopping = false;
  const wake = new Set<() => void>();
  const idle = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => { clearTimeout(t); wake.delete(done); resolve(); };
      const t = setTimeout(done, ms * (0.75 + Math.random() * 0.5)); // jitter: workers don't poll in lockstep
      wake.add(done);
    });

  async function slot() {
    while (!stopping) {
      let job: Job | null = null;
      try {
        job = await claim(db, id, leaseMs, kinds);
      } catch (err) {
        log.error("job_claim_error", { workerId: id, message: String((err as Error)?.message ?? err) });
      }
      if (job) {
        log.info("job_claimed", { jobId: job.id, kind: job.kind, attempt: job.attempts, workerId: id });
        await runJob(deps, job);
      } else {
        await idle(pollMs);
      }
    }
  }

  async function sweeper() {
    while (!stopping) {
      try {
        const n = await sweep(db);
        if (n) log.warn("jobs_swept", { count: n, workerId: id });
      } catch (err) {
        log.error("job_sweep_error", { workerId: id, message: String((err as Error)?.message ?? err) });
      }
      await idle(sweepEveryMs);
    }
  }

  const loops = [sweeper(), ...Array.from({ length: concurrency }, slot)];
  log.info("worker_started", { workerId: id, concurrency, leaseMs, kinds });

  return {
    id,
    stop: async (graceMs = leaseMs) => {
      stopping = true;
      for (const w of [...wake]) w();
      const all = Promise.all(loops).then(() => true);
      const timedOut = new Promise<boolean>((r) => setTimeout(() => r(false), graceMs).unref());
      const clean = await Promise.race([all, timedOut]);
      // Jobs still running past the grace period are left 'running'; their lease expires and the
      // sweep in another worker re-queues them.
      log.info("worker_stopped", { workerId: id, clean });
    },
  };
}
