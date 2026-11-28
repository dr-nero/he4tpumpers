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
  UPLOAD_DIR: z.string().min(1).default("uploads"), // photo files; API and workers must share it
  // Dev only: "1" = workers use the fixed-answer fake pipeline (src/jobs/fakePipeline.ts) instead of Gemini
  FAKE_PIPELINE: z.string().optional().transform((v) => v === "1"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL_FAST: z.string().default("gemini-2.5-flash"),
  GEMINI_MODEL_REASONING: z.string().default("gemini-2.5-pro"),
  GRADIUM_API_KEY: z.string().optional(),
  TAVILY_API_KEY: z.string().optional(),
  VONAGE_API_KEY: z.string().optional(),
  VONAGE_API_SECRET: z.string().optional(),
  VONAGE_FROM_NUMBER: z.string().optional(),
  CLICKHOUSE_HOST: z.string().optional(),
  CLICKHOUSE_USER: z.string().default("default"),
  CLICKHOUSE_PASSWORD: z.string().optional(),
  CLICKHOUSE_DATABASE: z.string().default("he4tpumpers"),
});

export const env = schema.parse(process.env);
