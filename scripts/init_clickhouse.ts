import { ensureClickHouseSchema, isClickHouseConfigured } from "../src/integrations/clickhouse.js";
import { env } from "../src/env.js";

async function main() {
  if (!isClickHouseConfigured()) {
    console.log("[clickhouse:init] CLICKHOUSE_HOST is not set; skipping schema initialization.");
    return;
  }

  const res = await ensureClickHouseSchema();
  console.log(
    `[clickhouse:init] database=${env.CLICKHOUSE_DATABASE} initialized=${res.initialized} (tables: visit_runs, checklist_snapshots, eval_scores)`,
  );
}

main().catch((err) => {
  console.error("[clickhouse:init] failed:", err);
  process.exit(1);
});
