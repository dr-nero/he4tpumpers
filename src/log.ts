import { env } from "./env.js";

// Structured JSON logs: event name + IDs. Never log user content, passwords, tokens or keys.
const levels = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof levels;

function write(level: Level, event: string, fields: Record<string, unknown> = {}) {
  if (env.NODE_ENV === "test" && level !== "error") return;
  if (levels[level] < levels[env.LOG_LEVEL]) return;
  console.log(JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }));
}

export const log = {
  debug: (e: string, f?: Record<string, unknown>) => write("debug", e, f),
  info: (e: string, f?: Record<string, unknown>) => write("info", e, f),
  warn: (e: string, f?: Record<string, unknown>) => write("warn", e, f),
  error: (e: string, f?: Record<string, unknown>) => write("error", e, f),
};
