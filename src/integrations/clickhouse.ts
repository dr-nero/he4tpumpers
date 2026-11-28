import { createClient } from "@clickhouse/client";
import { env } from "../env.js";

export interface VisitEvalLogRow {
  visit_id: string;
  checklist_type: string;
  completion_rate: number;
  high_flags_count: number;
  latency_ms: number;
  pipeline_version: string;
}

/**
 * ClickHouse analytics adapter (Person 2 / Person 4).
 * Degrades cleanly to a no-op when CLICKHOUSE_HOST is unset.
 */
export async function logVisitEvent(row: VisitEvalLogRow): Promise<{ logged: boolean }> {
  if (!env.CLICKHOUSE_HOST) {
    return { logged: false };
  }

  const client = createClient({
    url: env.CLICKHOUSE_HOST,
    username: env.CLICKHOUSE_USER,
    password: env.CLICKHOUSE_PASSWORD,
    database: env.CLICKHOUSE_DATABASE,
  });

  try {
    await client.insert({
      table: "visit_runs",
      values: [{ ...row, recorded_at: new Date().toISOString() }],
      format: "JSONEachRow",
    });
    return { logged: true };
  } finally {
    await client.close();
  }
}
