import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import type { SiteVisitCopilotResponse } from "../shared/contract.types.js";
import { env } from "../src/env.js";
import { logVisitEvent } from "../src/integrations/clickhouse.js";
import { FakeLlmClient, GeminiLlmClient } from "../src/pipeline/llm_client.js";
import { runVisitPipeline } from "../src/pipeline/orchestrator.js";
import { loadAllSyntheticVisits, readPhotosAsBase64 } from "./loader.js";
import {
  buildOracleResponse,
  scoreVisit,
  summarizeSuite,
  type EvalSuiteSummary,
  type VisitEvalScore,
} from "./scorer.js";

type EvalMode = "oracle" | "fake" | "live";

interface CliArgs {
  mode: EvalMode;
  visit?: string;
  json: boolean;
  out?: string;
  compare?: [string, string];
}

function parseArgs(argv: string[]): CliArgs {
  let mode: EvalMode | undefined;
  let visit: string | undefined;
  let json = false;
  let out: string | undefined;
  let compare: [string, string] | undefined;

  for (const arg of argv) {
    if (arg.startsWith("--mode=")) {
      const val = arg.slice("--mode=".length);
      if (val === "oracle" || val === "fake" || val === "live") mode = val;
      else throw new Error(`Invalid --mode=${val}. Expected oracle | fake | live.`);
    } else if (arg.startsWith("--visit=")) {
      visit = arg.slice("--visit=".length);
    } else if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("--out=")) {
      out = arg.slice("--out=".length);
    } else if (arg.startsWith("--compare=")) {
      const parts = arg.slice("--compare=".length).split(",");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new Error("--compare requires two comma-separated report JSON paths");
      }
      compare = [parts[0], parts[1]];
    }
  }

  return {
    mode: mode ?? (env.GEMINI_API_KEY ? "live" : "oracle"),
    visit,
    json,
    out,
    compare,
  };
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function printMarkdownReport(mode: EvalMode, scores: VisitEvalScore[]) {
  const summary = summarizeSuite(mode, scores);
  console.log(`\n## HE4TPUMPERS Site Visit Copilot — Eval Scorecard (mode: ${mode})\n`);
  console.log(
    "| Visit | Difficulty | Overall | Values | Anti-Halluc. | Photo Slots | Quality | High Flags | Ready Match | Latency |",
  );
  console.log("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|");

  for (const s of scores) {
    console.log(
      `| ${s.visitId} | ${s.difficulty} | ${pct(s.overallScore)} | ${pct(s.metrics.itemValueAccuracy)} | ` +
        `${pct(s.metrics.antiHallucinationRate)} | ${pct(s.metrics.photoSlotAccuracy)} | ` +
        `${pct(s.metrics.photoQualityAccuracy)} | ${pct(s.metrics.highFlagRecall)} | ` +
        `${s.metrics.readyForQuoteMatch ? "PASS" : "FAIL"} | ${s.counts.latencyMs} ms |`,
    );
  }

  console.log(
    `| **MEAN (${summary.visitsEvaluated} visits)** | — | **${pct(summary.meanOverallScore)}** | ` +
      `**${pct(summary.meanItemValueAccuracy)}** | **${pct(summary.meanAntiHallucinationRate)}** | ` +
      `**${pct(summary.meanPhotoSlotAccuracy)}** | — | **${pct(summary.meanHighFlagRecall)}** | ` +
      `**${summary.readyForQuoteMatches}/${summary.visitsEvaluated}** | — |\n`,
  );

  const failedVisits = scores.filter((s) => s.failures.length > 0);
  if (failedVisits.length === 0) {
    console.log("Zero failures across all evaluated visits.\n");
    return;
  }

  console.log("### Failures & Edge Cases to Fix");
  for (const s of failedVisits) {
    console.log(`\n- **${s.visitId}** (${s.failures.length} issue(s)):`);
    for (const f of s.failures.slice(0, 10)) {
      console.log(`  - [${f.category}] ${f.target}: ${f.message}`);
    }
    if (s.failures.length > 10) {
      console.log(`  - ... and ${s.failures.length - 10} more`);
    }
  }
  console.log("");
}

async function runCompare(pathA: string, pathB: string) {
  const [rawA, rawB] = await Promise.all([
    readFile(path.resolve(pathA), "utf8"),
    readFile(path.resolve(pathB), "utf8"),
  ]);
  const a = JSON.parse(rawA) as EvalSuiteSummary;
  const b = JSON.parse(rawB) as EvalSuiteSummary;

  const labelA = `${path.basename(pathA)} (${a.mode})`;
  const labelB = `${path.basename(pathB)} (${b.mode})`;
  const bById = new Map(b.results.map((r) => [r.visitId, r]));

  console.log(`\n## Side-by-Side Eval Comparison: ${labelA} vs ${labelB}\n`);
  console.log(`| Visit | ${labelA} Overall | ${labelB} Overall | Delta | ${labelA} High Flags | ${labelB} High Flags |`);
  console.log("|---|---:|---:|---:|---:|---:|");

  for (const ra of a.results) {
    const rb = bById.get(ra.visitId);
    const delta = rb ? rb.overallScore - ra.overallScore : 0;
    const sign = delta >= 0 ? "+" : "";
    console.log(
      `| ${ra.visitId} | ${pct(ra.overallScore)} | ${rb ? pct(rb.overallScore) : "N/A"} | ` +
        `${rb ? `${sign}${pct(delta)}` : "N/A"} | ${pct(ra.metrics.highFlagRecall)} | ` +
        `${rb ? pct(rb.metrics.highFlagRecall) : "N/A"} |`,
    );
  }

  const meanDelta = b.meanOverallScore - a.meanOverallScore;
  const meanSign = meanDelta >= 0 ? "+" : "";
  console.log(
    `| **MEAN** | **${pct(a.meanOverallScore)}** | **${pct(b.meanOverallScore)}** | ` +
      `**${meanSign}${pct(meanDelta)}** | **${pct(a.meanHighFlagRecall)}** | **${pct(b.meanHighFlagRecall)}** |\n`,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.compare) {
    await runCompare(args.compare[0], args.compare[1]);
    return;
  }

  // Always verify shared/mock_response.json matches the locked Zod contract first.
  const mockRaw = await readFile(path.resolve("shared/mock_response.json"), "utf8");
  SiteVisitCopilotResponseSchema.parse(JSON.parse(mockRaw));

  const visits = await loadAllSyntheticVisits(undefined, args.visit);
  if (visits.length === 0) {
    throw new Error(args.visit ? `Synthetic visit "${args.visit}" not found.` : "No synthetic visits found.");
  }

  const llm =
    args.mode === "live"
      ? new GeminiLlmClient()
      : args.mode === "fake"
        ? new FakeLlmClient(() => ({}))
        : null;

  const scores: VisitEvalScore[] = [];
  let chLoggedCount = 0;

  for (const loaded of visits) {
    let response: SiteVisitCopilotResponse;

    if (args.mode === "oracle") {
      response = buildOracleResponse(loaded.expected);
    } else {
      const photos = await readPhotosAsBase64(loaded.photoPaths);
      response = await runVisitPipeline({
        visitId: loaded.expected.visitId,
        checklist: loaded.checklist,
        transcript: loaded.transcript,
        photos,
        llm: llm!,
      });
    }

    SiteVisitCopilotResponseSchema.parse(response);

    const score = scoreVisit({
      expected: loaded.expected,
      actual: response,
      transcriptSegmentCount: loaded.transcript.segments.length,
    });
    scores.push(score);

    const ch = await logVisitEvent({
      visit_id: response.visitId,
      checklist_type: response.checklistType,
      completion_rate: response.summary.completionRate,
      high_flags_count: response.summary.highFlagsCount,
      latency_ms: response.metadata.latencyMs,
      pipeline_version: `${response.metadata.pipelineVersion}:${args.mode}`,
    });
    if (ch.logged) chLoggedCount += 1;
  }

  const summary = summarizeSuite(args.mode, scores);
  if (args.out) {
    await writeFile(path.resolve(args.out), JSON.stringify(summary, null, 2) + "\n", "utf8");
  }

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    printMarkdownReport(args.mode, scores);
    console.log(
      `[eval] mock_response.json valid | ClickHouse rows logged: ${chLoggedCount}/${scores.length}` +
        (args.out ? ` | saved: ${args.out}` : ""),
    );
  }
}

main().catch((err) => {
  console.error("[eval] failed:", err);
  process.exit(1);
});
