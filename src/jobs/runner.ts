import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { ZodError } from "zod";
import type { Db } from "../db.js";
import { log } from "../log.js";
import { PermanentError, type Handlers } from "./handlers.js";
import { claim, complete, fail, heartbeat, sweep, type Job } from "./queue.js";

export type WorkerOpts = {
  db: Db;
  handlers: Handlers;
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

export function startWorker(opts: WorkerOpts): Worker {
  const { db, handlers } = opts;
  const id = opts.id ?? `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;
  const concurrency = opts.concurrency ?? 2;
  const leaseMs = opts.leaseMs ?? 30_000;
  const pollMs = opts.pollMs ?? 1000;
  const sweepEveryMs = opts.sweepEveryMs ?? 10_000;
  const kinds = Object.keys(handlers);

  let stopping = false;
  const wake = new Set<() => void>();
  const idle = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => { clearTimeout(t); wake.delete(done); resolve(); };
      const t = setTimeout(done, ms * (0.75 + Math.random() * 0.5)); // jitter: workers don't poll in lockstep
      wake.add(done);
    });

  async function runOne(job: Job) {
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
      await Promise.race([handler.run(payload as never, { db, jobId: job.id, attempt: job.attempts, signal: ctrl.signal }), aborted]);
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
        await runOne(job);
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
