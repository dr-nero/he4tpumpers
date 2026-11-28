import { createApp } from "./app.js";
import { createDb } from "./db.js";
import { env } from "./env.js";
import { handlers } from "./jobs/handlers.js";
import { configuredPipeline } from "./jobs/pipeline.js";
import { startWorker, type Worker } from "./jobs/runner.js";
import { log } from "./log.js";

// API process. Jobs are run by separate worker processes (src/worker.ts, `npm run worker`),
// or inline when DATABASE_URL is empty (PGlite) or RUN_INLINE_WORKER=true (single Cloud Run service).
const db = await createDb({ url: env.DATABASE_URL || undefined, dataDir: "./data" });
const server = createApp(db).listen(env.PORT, "0.0.0.0", () =>
  log.info("server_started", { url: `http://0.0.0.0:${env.PORT}`, db: env.DATABASE_URL ? "postgres" : "pglite" }),
);

// PGlite can't be opened by a second process, so local dev without DATABASE_URL runs one worker inline.
// Single-service deployments (e.g. Cloud Run) can also opt into an inline worker via RUN_INLINE_WORKER=true.
let inlineWorker: Worker | undefined;
if (!env.DATABASE_URL || env.RUN_INLINE_WORKER) {
  if (!env.DATABASE_URL) {
    log.warn("inline_worker", { reason: "no DATABASE_URL; set it to run separate `npm run worker` processes" });
  } else {
    log.info("inline_worker_enabled", { concurrency: env.WORKER_CONCURRENCY });
  }
  inlineWorker = startWorker({ db, handlers, pipeline: await configuredPipeline(), concurrency: env.WORKER_CONCURRENCY, leaseMs: env.JOB_LEASE_MS, pollMs: env.JOB_POLL_MS });
}

// Graceful shutdown: stop taking requests, finish in-flight jobs, then close the database.
let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutdown", { signal });
    server.close(() => void (inlineWorker?.stop() ?? Promise.resolve()).then(() => db.close()).then(() => process.exit(0)));
  });
}
