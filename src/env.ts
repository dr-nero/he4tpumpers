import { config as loadDotenv } from "dotenv";
import { z } from "zod";

// Keep unit tests hermetic: never leak live .env API keys (Vonage/Tavily/ClickHouse) into Vitest.
if (!process.env.VITEST && process.env.NODE_ENV !== "test") {
  loadDotenv();
}

const optionalBool = (fallback: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === "") return fallback;
      if (typeof v === "boolean") return v;
      return v.toLowerCase() === "true" || v === "1";
    });

const nonEmptyOrDefault = (fallback: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : fallback));

// All config is read and validated once, here. The app refuses to start with bad config.
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().optional(), // empty -> PGlite
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2), // jobs per worker process
  JOB_LEASE_MS: z.coerce.number().int().min(1000).default(30_000), // no heartbeat this long -> swept
  JOB_POLL_MS: z.coerce.number().int().min(50).default(1000), // idle wait when the queue is empty
  RUN_INLINE_WORKER: optionalBool(false), // run worker inside API process (e.g. single Cloud Run service)
  UPLOAD_DIR: nonEmptyOrDefault("uploads"), // photo uploads land here first; with PHOTO_STORE=disk they stay here
  // Where photo bytes are kept: "disk" (UPLOAD_DIR, local dev) or "db" (photo_blobs; needed when API and
  // workers don't share a disk, e.g. Cloud Run).
  PHOTO_STORE: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.enum(["disk", "db"]).default("disk")),
  // Dev only: "1" = workers use the fixed-answer fake pipeline (src/jobs/fakePipeline.ts) instead of Gemini
  FAKE_PIPELINE: z.string().optional().transform((v) => v === "1"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL_FAST: nonEmptyOrDefault("gemini-4-hydrogen"),
  GEMINI_MODEL_REASONING: nonEmptyOrDefault("gemini-4-neon"),
  GEMINI_THINKING_LEVEL: z
    .string()
    .optional()
    .transform((v) => {
      const normalized = v?.trim().toLowerCase();
      if (normalized === "low" || normalized === "medium" || normalized === "high" || normalized === "xhigh") {
        return normalized;
      }
      return "high" as const;
    }),
  // Gradium (stretch: voice note STT & demo transcript TTS)
  GRADIUM_API_KEY: z.string().optional(),
  GRADIUM_STT_URL: nonEmptyOrDefault("wss://api.gradium.ai/api/speech/asr"),
  GRADIUM_TTS_URL: nonEmptyOrDefault("wss://api.gradium.ai/api/speech/tts"),
  GRADIUM_VOICE_ID_CONSULTANT: nonEmptyOrDefault("YTpq7expH9539ERJ"),
  GRADIUM_VOICE_ID_HOMEOWNER: nonEmptyOrDefault("b35yykvVppLXyw_l"),
  // Tavily (core: backend research & regulatory lookup)
  TAVILY_API_KEY: z.string().optional(),
  TAVILY_SEARCH_DEPTH: z
    .string()
    .optional()
    .transform((v) => (v === "advanced" ? "advanced" : "basic") as "basic" | "advanced"),
  TAVILY_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(8000),
  // Vonage (stretch: homeowner missing-photo SMS & webapp 2FA login)
  VONAGE_API_KEY: z.string().optional(),
  VONAGE_API_SECRET: z.string().optional(),
  VONAGE_FROM_NUMBER: z.string().optional(),
  VONAGE_APPLICATION_ID: z.string().optional(),
  VONAGE_PRIVATE_KEY: z.string().optional(),
  VONAGE_PRIVATE_KEY_PATH: z.string().optional(),
  VONAGE_VERIFY_BRAND: nonEmptyOrDefault("ReonicCopilot"),
  // Homeowner follow-ups: "sms" (default) or "whatsapp" (Messages API; the sandbox only reaches allow-listed numbers)
  VONAGE_CHANNEL: z.enum(["sms", "whatsapp"]).default("sms"),
  VONAGE_WHATSAPP_FROM: z.string().optional(), // sandbox: 14157386102
  VONAGE_MESSAGES_SANDBOX: optionalBool(true),
  VONAGE_WEBHOOK_TOKEN: z.string().optional(), // ?token=... on the inbound webhook URL; unset = webhook disabled
  AUTH_REQUIRE_2FA: optionalBool(false),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  // ClickHouse (core: visit runs, checklist snapshots, eval scores)
  CLICKHOUSE_HOST: z.string().optional(),
  CLICKHOUSE_USER: nonEmptyOrDefault("default"),
  CLICKHOUSE_PASSWORD: z.string().optional(),
  CLICKHOUSE_DATABASE: nonEmptyOrDefault("he4tpumpers"),
  CLICKHOUSE_AUTO_INIT: optionalBool(true),
  // Remote Video Call: optional JSON array of custom STUN/TURN ICE servers
  ICE_SERVERS_JSON: z.string().optional(),
});

export const env = schema.parse(process.env);
