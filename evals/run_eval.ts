import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import type { SiteVisitCopilotResponse } from "../shared/contract.types.js";
import { env } from "../src/env.js";
import {
  logEvalScores,
  logVisitRun,
  saveChecklistSnapshot,
} from "../src/integrations/clickhouse.js";
import { FakeLlmClient, GeminiLlmClient } from "../src/pipeline/llm_client.js";
import { runVisitPipeline } from "../src/pipeline/orchestrator.js";
import { runSinglePromptBaseline } from "./baseline.js";
import { adaptScenarioToSyntheticVisit, loadAllCopilotScenarios } from "./copilot_scenarios.js";
import { loadAllSyntheticVisits, readPhotosAsBase64, type LoadedSyntheticVisit } from "./loader.js";
import { OpenAiCompatLlmClient } from "./offline_client.js";
import {
  buildOracleResponse,
  scoreOverrideTransition,
  scoreVisit,
  summarizeSuite,
  type EvalSuiteSummary,
  type VisitEvalScore,
} from "./scorer.js";

type EvalMode = "oracle" | "fake" | "live" | "baseline" | "offline" | "api";
type EvalSuite = "synthetic" | "copilot" | "all";

interface CliArgs {
  mode: EvalMode;
  suite: EvalSuite;
  visit?: string;
  json: boolean;
  out?: string;
  compare?: [string, string];
  apiUrl: string;
  user: string;
  testOverride: boolean;
  offlineUrl: string;
  offlineModel: string;
}

function parseArgs(argv: string[]): CliArgs {
  let mode: EvalMode | undefined;
  let suite: EvalSuite = "synthetic";
  let visit: string | undefined;
  let json = false;
  let out: string | undefined;
  let compare: [string, string] | undefined;
  let apiUrl = "http://localhost:3000";
  let user = "anna";
  let testOverride = false;
  let offlineUrl = process.env.OFFLINE_LLM_URL ?? "http://localhost:11434/v1";
  let offlineModel = process.env.OFFLINE_LLM_MODEL ?? "reonic-distil";

  for (const arg of argv) {
    if (arg.startsWith("--mode=")) {
      const val = arg.slice("--mode=".length);
      if (val === "oracle" || val === "fake" || val === "live" || val === "baseline" || val === "offline" || val === "api") {
        mode = val;
      } else {
        throw new Error(`Invalid --mode=${val}. Expected oracle | fake | live | baseline | offline | api.`);
      }
    } else if (arg.startsWith("--suite=")) {
      const val = arg.slice("--suite=".length);
      if (val === "synthetic" || val === "copilot" || val === "all") {
        suite = val;
      } else {
        throw new Error(`Invalid --suite=${val}. Expected synthetic | copilot | all.`);
      }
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
    } else if (arg.startsWith("--api-url=")) {
      apiUrl = arg.slice("--api-url=".length).replace(/\/+$/, "");
    } else if (arg.startsWith("--user=")) {
      user = arg.slice("--user=".length);
    } else if (arg === "--test-override") {
      testOverride = true;
    } else if (arg.startsWith("--offline-url=")) {
      offlineUrl = arg.slice("--offline-url=".length).replace(/\/+$/, "");
    } else if (arg.startsWith("--offline-model=")) {
      offlineModel = arg.slice("--offline-model=".length);
    }
  }

  return {
    mode: mode ?? (env.GEMINI_API_KEY ? "live" : "oracle"),
    suite,
    visit,
    json,
    out,
    compare,
    apiUrl,
    user,
    testOverride,
    offlineUrl,
    offlineModel,
  };
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function printMarkdownReport(mode: EvalMode, scores: VisitEvalScore[]) {
  const summary = summarizeSuite(mode, scores);
  console.log(`\n## HE4TPUMPERS Site Visit Copilot — Eval Scorecard (mode: ${mode})\n`);
  console.log(
    "| Visit | Difficulty | Overall | Values | Anti-Halluc. | Photo Slots | Quality | Hazards | High Flags | Ready Match | Latency |",
  );
  console.log("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");

  for (const s of scores) {
    console.log(
      `| ${s.visitId} | ${s.difficulty} | ${pct(s.overallScore)} | ${pct(s.metrics.itemValueAccuracy)} | ` +
        `${pct(s.metrics.antiHallucinationRate)} | ${pct(s.metrics.photoSlotAccuracy)} | ` +
        `${pct(s.metrics.photoQualityAccuracy)} | ${pct(s.metrics.photoHazardRecall)} | ` +
        `${pct(s.metrics.highFlagRecall)} | ${s.metrics.readyForQuoteMatch ? "PASS" : "FAIL"} | ${s.counts.latencyMs} ms |`,
    );
  }

  console.log(
    `| **MEAN (${summary.visitsEvaluated} visits)** | — | **${pct(summary.meanOverallScore)}** | ` +
      `**${pct(summary.meanItemValueAccuracy)}** | **${pct(summary.meanAntiHallucinationRate)}** | ` +
      `**${pct(summary.meanPhotoSlotAccuracy)}** | — | **${pct(summary.meanPhotoHazardRecall)}** | ` +
      `**${pct(summary.meanHighFlagRecall)}** | **${summary.readyForQuoteMatches}/${summary.visitsEvaluated}** | — |\n`,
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
  console.log(
    `| Visit | ${labelA} Overall | ${labelB} Overall | Delta | ${labelA} Hazards | ${labelB} Hazards | ${labelA} High Flags | ${labelB} High Flags |`,
  );
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|");

  for (const ra of a.results) {
    const rb = bById.get(ra.visitId);
    const delta = rb ? rb.overallScore - ra.overallScore : 0;
    const sign = delta >= 0 ? "+" : "";
    console.log(
      `| ${ra.visitId} | ${pct(ra.overallScore)} | ${rb ? pct(rb.overallScore) : "N/A"} | ` +
        `${rb ? `${sign}${pct(delta)}` : "N/A"} | ${pct(ra.metrics.photoHazardRecall ?? 1)} | ` +
        `${rb ? pct(rb.metrics.photoHazardRecall ?? 1) : "N/A"} | ${pct(ra.metrics.highFlagRecall)} | ` +
        `${rb ? pct(rb.metrics.highFlagRecall) : "N/A"} |`,
    );
  }

  const meanDelta = b.meanOverallScore - a.meanOverallScore;
  const meanSign = meanDelta >= 0 ? "+" : "";
  console.log(
    `| **MEAN** | **${pct(a.meanOverallScore)}** | **${pct(b.meanOverallScore)}** | ` +
      `**${meanSign}${pct(meanDelta)}** | **${pct(a.meanPhotoHazardRecall ?? 1)}** | ` +
      `**${pct(b.meanPhotoHazardRecall ?? 1)}** | **${pct(a.meanHighFlagRecall)}** | **${pct(b.meanHighFlagRecall)}** |\n`,
  );
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Evaluates a visit end-to-end against the live worker-backed REST API:
 * POST /api/visits -> POST /transcript -> POST /photos -> poll GET /api/visits/:id
 * Optionally verifies PATCH override + flag resolution when testOverride=true.
 */
async function runVisitViaApi(opts: {
  loaded: LoadedSyntheticVisit;
  apiUrl: string;
  user: string;
  testOverride: boolean;
}): Promise<SiteVisitCopilotResponse> {
  const { loaded, apiUrl, user, testOverride } = opts;
  const authHeaders = { "x-user-id": user };
  const started = Date.now();

  const createRes = await fetch(`${apiUrl}/api/visits`, {
    method: "POST",
    headers: { ...authHeaders, "content-type": "application/json" },
    body: JSON.stringify({
      checklistType: String(loaded.checklist.type ?? "h360Offer"),
      checklist: loaded.checklist,
    }),
  });
  if (!createRes.ok) {
    throw new Error(`POST /api/visits failed (${createRes.status}): ${await createRes.text()}`);
  }
  const { visitId } = (await createRes.json()) as { visitId: string };

  const transcriptRes = await fetch(`${apiUrl}/api/visits/${visitId}/transcript`, {
    method: "POST",
    headers: { ...authHeaders, "content-type": "application/json" },
    body: JSON.stringify(loaded.transcript),
  });
  if (!transcriptRes.ok) {
    throw new Error(`POST /api/visits/${visitId}/transcript failed (${transcriptRes.status}): ${await transcriptRes.text()}`);
  }

  if (loaded.photoPaths.length > 0) {
    const form = new FormData();
    for (const p of loaded.photoPaths) {
      const bytes = await readFile(p.absolutePath);
      const ext = path.extname(p.file).toLowerCase();
      const mime = ext === ".png" ? "image/png" : "image/jpeg";
      form.append("photos", new Blob([new Uint8Array(bytes)], { type: mime }), p.file);
    }
    const photosRes = await fetch(`${apiUrl}/api/visits/${visitId}/photos`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    if (!photosRes.ok) {
      throw new Error(`POST /api/visits/${visitId}/photos failed (${photosRes.status}): ${await photosRes.text()}`);
    }
  }

  let response: SiteVisitCopilotResponse | null = null;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const getRes = await fetch(`${apiUrl}/api/visits/${visitId}`, { headers: authHeaders });
    if (!getRes.ok) {
      throw new Error(`GET /api/visits/${visitId} failed (${getRes.status}): ${await getRes.text()}`);
    }
    const parsed = SiteVisitCopilotResponseSchema.parse(await getRes.json());
    if (parsed.processingStatus === "completed" || parsed.processingStatus === "failed") {
      response = parsed;
      break;
    }
    await sleep(1000);
  }

  if (!response) {
    throw new Error(`Timed out waiting for visit ${visitId} (${loaded.expected.visitId}) to complete.`);
  }

  if (testOverride) {
    const openHighFlags = response.flags.filter((f) => f.level === "high" && !f.resolved);
    const targetItem = Object.values(response.items).find((i) => i.itemType === "Radio" && i.value !== null);
    if (targetItem) {
      const resolveFlagIds = openHighFlags.map((f) => f.id);
      const patchRes = await fetch(`${apiUrl}/api/visits/${visitId}/items/${targetItem.itemId}`, {
        method: "PATCH",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          value: targetItem.value,
          note: "Verified during automated eval override check",
          resolveFlagIds,
        }),
      });
      if (!patchRes.ok) {
        throw new Error(`PATCH override failed (${patchRes.status}): ${await patchRes.text()}`);
      }
      const afterRes = await fetch(`${apiUrl}/api/visits/${visitId}`, { headers: authHeaders });
      const afterParsed = SiteVisitCopilotResponseSchema.parse(await afterRes.json());
      const check = scoreOverrideTransition({
        before: response,
        after: afterParsed,
        itemId: targetItem.itemId,
        newValue: targetItem.value,
        resolvedFlagIds: resolveFlagIds,
      });
      if (!check.passed) {
        throw new Error(
          `Override check failed for ${loaded.expected.visitId}: ${check.failures.map((f) => f.message).join("; ")}`,
        );
      }
    }
  }

  return {
    ...response,
    visitId: loaded.expected.visitId,
    metadata: { ...response.metadata, latencyMs: response.metadata.latencyMs || Date.now() - started },
  };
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

  const visits: LoadedSyntheticVisit[] = [];
  if (args.suite === "synthetic" || args.suite === "all") {
    visits.push(...(await loadAllSyntheticVisits(undefined, args.visit)));
  }
  if (args.suite === "copilot" || args.suite === "all") {
    const scenarios = await loadAllCopilotScenarios(undefined, args.visit);
    for (const sc of scenarios) {
      if (sc.missingPhotoFiles.length > 0 && args.mode !== "oracle" && !args.json) {
        console.warn(
          `[eval] ${sc.scenarioDirName}: ${sc.missingPhotoFiles.length}/${sc.photoManifest.length} Figma photos not yet exported in photos/ — scoring transcript-grounded items only.`,
        );
      }
      visits.push(adaptScenarioToSyntheticVisit(sc, { includeMissingPhotos: args.mode === "oracle" }));
    }
  }
  if (visits.length === 0) {
    throw new Error(args.visit ? `Visit "${args.visit}" not found in suite "${args.suite}".` : "No visits found.");
  }

  const llm =
    args.mode === "live"
      ? new GeminiLlmClient()
      : args.mode === "offline"
        ? new OpenAiCompatLlmClient({ baseUrl: args.offlineUrl, model: args.offlineModel })
        : args.mode === "fake"
          ? new FakeLlmClient(() => ({}))
          : null;

  const scores: VisitEvalScore[] = [];
  let chRunsLogged = 0;
  let chSnapshotsSaved = 0;

  for (const loaded of visits) {
    let response: SiteVisitCopilotResponse;

    if (args.mode === "oracle") {
      response = buildOracleResponse(loaded.expected);
    } else if (args.mode === "baseline") {
      const photos = await readPhotosAsBase64(loaded.photoPaths);
      response = await runSinglePromptBaseline({
        visitId: loaded.expected.visitId,
        checklist: loaded.checklist,
        transcript: loaded.transcript,
        photos,
      });
    } else if (args.mode === "api") {
      response = await runVisitViaApi({
        loaded,
        apiUrl: args.apiUrl,
        user: args.user,
        testOverride: args.testOverride,
      });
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

    const [runRes, snapRes] = await Promise.all([
      logVisitRun(response, { pipelineVersion: `${response.metadata.pipelineVersion}:${args.mode}` }),
      saveChecklistSnapshot(response, "eval_run"),
    ]);
    if (runRes.logged) chRunsLogged += 1;
    if (snapRes.saved) chSnapshotsSaved += 1;
  }

  const summary = summarizeSuite(args.mode, scores);
  const evalLogRes = await logEvalScores(summary, {
    pipelineVersion: `0.1.0:${args.mode}`,
  });
  if (args.out) {
    await writeFile(path.resolve(args.out), JSON.stringify(summary, null, 2) + "\n", "utf8");
  }

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    printMarkdownReport(args.mode, scores);
    console.log(
      `[eval] mock_response.json valid | ClickHouse: runs=${chRunsLogged}/${scores.length}, snapshots=${chSnapshotsSaved}/${scores.length}, eval_scores=${evalLogRes.rowsInserted}/${scores.length}` +
        (args.out ? ` | saved: ${args.out}` : ""),
    );
  }
}

main().catch((err) => {
  console.error("[eval] failed:", err);
  process.exit(1);
});
