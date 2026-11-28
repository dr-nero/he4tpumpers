import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { env } from "./env.js";
import { log } from "./log.js";

// One small interface for both databases, so the rest of the app doesn't care which one runs.
//   DATABASE_URL set  -> real Postgres (pg Pool)
//   DATABASE_URL empty -> PGlite: real Postgres SQL inside Node, no install, no Docker
export type Row = Record<string, unknown>;
export interface Db {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Run fn inside BEGIN/COMMIT; ROLLBACK on any error. */
  transaction<T>(fn: (tx: Pick<Db, "query">) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function fromPool(pool: pg.Pool): Db {
  return {
    query: async (sql, params) => pool.query(sql, params as unknown[]) as never,
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({ query: async (s, p) => client.query(s, p as unknown[]) as never });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

function fromPglite(lite: PGlite): Db {
  return {
    query: async (sql, params) => lite.query(sql, params as unknown[]) as never,
    transaction: async (fn) => lite.transaction((tx) => fn({ query: async (s, p) => tx.query(s, p as unknown[]) as never })),
    close: () => lite.close(),
  };
}

/** dataDir: undefined = in-memory (tests), a path = stored on disk. */
export async function createDb(opts: { url?: string; dataDir?: string } = {}): Promise<Db> {
  const db = opts.url
    ? fromPool(new pg.Pool({ connectionString: opts.url, max: 5 }))
    : fromPglite(new PGlite(opts.dataDir));
  await migrate(db);
  return db;
}

// Migrations: numbered .sql files in /migrations, applied once each, in order, at startup.
const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

// The API and several workers can start at the same moment, so all migrations run in one
// transaction behind an advisory lock: the first process applies them, the others wait and skip.
const MIGRATION_LOCK = 727_001;

async function migrate(db: Db) {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await tx.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(migrationsDir, file), "utf8");
      for (const stmt of sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await tx.query(stmt);
      await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      log.info("migration_applied", { file });
    }
  });
}
