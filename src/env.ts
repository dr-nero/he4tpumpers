import "dotenv/config";
import { z } from "zod";

// All config is read and validated once, here. The app refuses to start with bad config.
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().optional(), // empty -> PGlite
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2), // jobs per worker process
  JOB_LEASE_MS: z.coerce.number().int().min(1000).default(30_000), // no heartbeat this long -> swept
  JOB_POLL_MS: z.coerce.number().int().min(50).default(1000), // idle wait when the queue is empty
});

export const env = schema.parse(process.env);
