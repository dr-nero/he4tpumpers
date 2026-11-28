import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { logVisitEvent } from "../src/integrations/clickhouse.js";

/**
 * Person 4 Eval Harness:
 * 1. Verifies shared/mock_response.json matches the locked Zod contract.
 * 2. Scans fixtures/synthetic_visits/* and scores pipeline accuracy when test visits are added.
 */
async function main() {
  const mockRaw = await readFile(path.resolve("shared/mock_response.json"), "utf8");
  const mockParsed = SiteVisitCopilotResponseSchema.parse(JSON.parse(mockRaw));
  console.log(
    `[eval] mock_response.json valid: ${Object.keys(mockParsed.items).length} items, ` +
      `${mockParsed.flags.length} flags, readyForQuote=${mockParsed.summary.readyForQuote}`,
  );

  const visitsDir = path.resolve("fixtures/synthetic_visits");
  const entries = await readdir(visitsDir, { withFileTypes: true });
  const visitDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

  if (visitDirs.length === 0) {
    console.log("[eval] No synthetic visits found in fixtures/synthetic_visits/ yet.");
  } else {
    console.log(`[eval] Found ${visitDirs.length} synthetic visit(s): ${visitDirs.join(", ")}`);
    // TODO (Person 4): Load transcript.json + photos/ + expected_checklist.json,
    // run runVisitPipeline(), compute item accuracy / photo slot F1 / flag recall,
    // and insert metrics into ClickHouse via logVisitEvent().
  }

  const ch = await logVisitEvent({
    visit_id: mockParsed.visitId,
    checklist_type: mockParsed.checklistType,
    completion_rate: mockParsed.summary.completionRate,
    high_flags_count: mockParsed.summary.highFlagsCount,
    latency_ms: mockParsed.metadata.latencyMs,
    pipeline_version: mockParsed.metadata.pipelineVersion,
  });
  console.log(`[eval] ClickHouse logged=${ch.logged}`);
}

main().catch((err) => {
  console.error("[eval] failed:", err);
  process.exit(1);
});
