import { createDb } from "./db.js";
import { env } from "./env.js";
import { handlers } from "./jobs/handlers.js";
import { configuredPipeline } from "./jobs/pipeline.js";
import { startWorker } from "./jobs/runner.js";
import { log } from "./log.js";

// Worker process: claims jobs from Postgres and runs them. Start as many as you like
// (`npm run worker` in 2–3 terminals); FOR UPDATE SKIP LOCKED keeps them from taking the same job.
if (!env.DATABASE_URL) {
  // PGlite is a single-process database: a separate worker can't share it with the API.
  // Without DATABASE_URL the API runs an in-process worker instead (see server.ts).
  log.error("worker_needs_database_url", { hint: "set DATABASE_URL, or run only `npm run dev` (inline worker)" });
  process.exit(1);
}

const db = await createDb({ url: env.DATABASE_URL });
if (env.FAKE_PIPELINE) log.warn("fake_pipeline", { reason: "FAKE_PIPELINE=1: fixed answers, no Gemini" });
const worker = startWorker({
  pipeline: await configuredPipeline(),
  db,
  handlers,
  concurrency: env.WORKER_CONCURRENCY,
  leaseMs: env.JOB_LEASE_MS,
  pollMs: env.JOB_POLL_MS,
});

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    if (shuttingDown) process.exit(1); // second Ctrl+C: force
    shuttingDown = true;
    log.info("shutdown", { signal, workerId: worker.id });
    await worker.stop();
    await db.close();
    process.exit(0);
  });
}
