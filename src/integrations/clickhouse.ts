import crypto from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import type { PlannerFlag, SiteVisitCopilotResponse } from "../../shared/contract.types.js";
import { estimateFlagCostEur as rulesEstimateFlagCostEur } from "./rules.js";
import type { EvalSuiteSummary } from "../../evals/scorer.js";
import { env } from "../env.js";
import { log } from "../log.js";

const DB_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;

export type SnapshotTrigger = "pipeline_completed" | "override_applied" | "eval_run" | "manual";

export interface VisitEvalLogRow {
  visit_id: string;
  checklist_type: string;
  completion_rate: number;
  high_flags_count: number;
  latency_ms: number;
  pipeline_version: string;
  processing_status?: string;
  filled_count?: number;
  missing_count?: number;
  conflict_count?: number;
  needs_human_count?: number;
  ready_for_quote?: boolean;
  models_used?: string[];
  partner_services_used?: string[];
}

export interface VisitRunRecord {
  run_id: string;
  visit_id: string;
  checklist_type: string;
  processing_status: string;
  completion_rate: number;
  filled_count: number;
  missing_count: number;
  conflict_count: number;
  needs_human_count: number;
  high_flags_count: number;
  ready_for_quote: number;
  latency_ms: number;
  pipeline_version: string;
  models_used: string[];
  partner_services_used: string[];
  recorded_at: string;
}

export interface ChecklistSnapshotRecord {
  snapshot_id: string;
  visit_id: string;
  trigger: SnapshotTrigger;
  checklist_type: string;
  ready_for_quote: number;
  completion_rate: number;
  high_flags_count: number;
  payload_json: string;
  recorded_at: string;
}

export interface EvalScoreRecord {
  eval_run_id: string;
  mode: string;
  pipeline_version: string;
  visit_id: string;
  difficulty: string;
  overall_score: number;
  item_value_accuracy: number;
  status_accuracy: number;
  anti_hallucination_rate: number;
  evidence_grounding_rate: number;
  photo_slot_accuracy: number;
  photo_quality_accuracy: number;
  high_flag_recall: number;
  all_flag_recall: number;
  conflict_recall: number;
  ready_for_quote_match: number;
  hallucinated_items: number;
  unexpected_high_flags: number;
  failure_count: number;
  latency_ms: number;
  failures_json: string;
  recorded_at: string;
}

export interface ClickHouseClientLike {
  command(params: { query: string }): Promise<unknown>;
  insert(params: { table: string; values: unknown[]; format: "JSONEachRow" }): Promise<unknown>;
  query(params: {
    query: string;
    format: "JSONEachRow";
    query_params?: Record<string, unknown>;
  }): Promise<{ json<T>(): Promise<T[]> }>;
  close(): Promise<void>;
}

export interface ClickHouseCallOptions {
  host?: string;
  username?: string;
  password?: string;
  database?: string;
  autoInit?: boolean;
  throwOnError?: boolean;
  clientFactory?: (database?: string) => ClickHouseClientLike;
}

export const CLICKHOUSE_TABLE_DDLS = [
  `CREATE TABLE IF NOT EXISTS visit_runs (
    run_id String,
    visit_id String,
    checklist_type String,
    processing_status LowCardinality(String),
    completion_rate Float32,
    filled_count UInt32,
    missing_count UInt32,
    conflict_count UInt32,
    needs_human_count UInt32,
    high_flags_count UInt32,
    ready_for_quote UInt8,
    latency_ms UInt32,
    pipeline_version String,
    models_used Array(String),
    partner_services_used Array(String),
    recorded_at DateTime64(3, 'UTC')
  ) ENGINE = MergeTree()
  ORDER BY (visit_id, recorded_at)`,
  `CREATE TABLE IF NOT EXISTS checklist_snapshots (
    snapshot_id String,
    visit_id String,
    trigger LowCardinality(String),
    checklist_type String,
    ready_for_quote UInt8,
    completion_rate Float32,
    high_flags_count UInt32,
    payload_json String,
    recorded_at DateTime64(3, 'UTC')
  ) ENGINE = MergeTree()
  ORDER BY (visit_id, recorded_at)`,
  `CREATE TABLE IF NOT EXISTS eval_scores (
    eval_run_id String,
    mode LowCardinality(String),
    pipeline_version String,
    visit_id String,
    difficulty LowCardinality(String),
    overall_score Float32,
    item_value_accuracy Float32,
    status_accuracy Float32,
    anti_hallucination_rate Float32,
    evidence_grounding_rate Float32,
    photo_slot_accuracy Float32,
    photo_quality_accuracy Float32,
    high_flag_recall Float32,
    all_flag_recall Float32,
    conflict_recall Float32,
    ready_for_quote_match UInt8,
    hallucinated_items UInt32,
    unexpected_high_flags UInt32,
    failure_count UInt32,
    latency_ms UInt32,
    failures_json String,
    recorded_at DateTime64(3, 'UTC')
  ) ENGINE = MergeTree()
  ORDER BY (eval_run_id, visit_id, recorded_at)`,
] as const;

const initializedScopes = new Set<string>();

export function resetClickHouseInitCache() {
  initializedScopes.clear();
}

export function toClickHouseDateTime(date = new Date()): string {
  return date.toISOString().replace("T", " ").replace("Z", "");
}

function resolveConfig(opts: ClickHouseCallOptions = {}) {
  const host = opts.host ?? env.CLICKHOUSE_HOST;
  const username = opts.username ?? env.CLICKHOUSE_USER;
  const password = opts.password ?? env.CLICKHOUSE_PASSWORD;
  const database = opts.database ?? env.CLICKHOUSE_DATABASE;
  const autoInit = opts.autoInit ?? env.CLICKHOUSE_AUTO_INIT;
  if (!DB_NAME_RE.test(database)) {
    throw new Error(`Invalid ClickHouse database identifier: ${database}`);
  }
  return { host, username, password, database, autoInit };
}

export function isClickHouseConfigured(opts: ClickHouseCallOptions = {}): boolean {
  if (opts.clientFactory) return true;
  const host = opts.host ?? env.CLICKHOUSE_HOST;
  return Boolean(host && host.trim().length > 0);
}

function makeClient(opts: ClickHouseCallOptions, database?: string): ClickHouseClientLike {
  if (opts.clientFactory) {
    return opts.clientFactory(database);
  }
  const cfg = resolveConfig(opts);
  const client: ClickHouseClient = createClient({
    url: cfg.host,
    username: cfg.username,
    password: cfg.password,
    ...(database ? { database } : {}),
    request_timeout: 10_000,
  });
  return {
    command: (params) => client.command(params),
    insert: (params) => client.insert(params),
    query: async (params) => {
      const rs = await client.query(params);
      return { json: <T>() => rs.json<T>() };
    },
    close: () => client.close(),
  };
}

/**
 * Ensures the ClickHouse database and all three tables (`visit_runs`, `checklist_snapshots`,
 * `eval_scores`) exist. Safe to call repeatedly.
 */
export async function ensureClickHouseSchema(
  opts: ClickHouseCallOptions = {},
): Promise<{ initialized: boolean }> {
  if (!isClickHouseConfigured(opts)) {
    return { initialized: false };
  }
  const cfg = resolveConfig(opts);
  const scopeKey = `${cfg.host ?? "injected"}::${cfg.database}`;
  if (initializedScopes.has(scopeKey)) {
    return { initialized: true };
  }

  const adminClient = makeClient(opts, undefined);
  try {
    await adminClient.command({ query: `CREATE DATABASE IF NOT EXISTS ${cfg.database}` });
  } finally {
    await adminClient.close();
  }

  const dbClient = makeClient(opts, cfg.database);
  try {
    for (const ddl of CLICKHOUSE_TABLE_DDLS) {
      await dbClient.command({ query: ddl });
    }
    initializedScopes.add(scopeKey);
    return { initialized: true };
  } finally {
    await dbClient.close();
  }
}

async function withDbClient<T>(
  opts: ClickHouseCallOptions,
  fn: (client: ClickHouseClientLike) => Promise<T>,
): Promise<T> {
  const cfg = resolveConfig(opts);
  if (cfg.autoInit) {
    await ensureClickHouseSchema(opts);
  }
  const client = makeClient(opts, cfg.database);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

export function buildVisitRunRecord(
  response: SiteVisitCopilotResponse,
  overrides: { runId?: string; pipelineVersion?: string; recordedAt?: Date } = {},
): VisitRunRecord {
  return {
    run_id: overrides.runId ?? crypto.randomUUID(),
    visit_id: response.visitId,
    checklist_type: response.checklistType,
    processing_status: response.processingStatus,
    completion_rate: response.summary.completionRate,
    filled_count: response.summary.filledCount,
    missing_count: response.summary.missingCount,
    conflict_count: response.summary.conflictCount,
    needs_human_count: response.summary.needsHumanCount,
    high_flags_count: response.summary.highFlagsCount,
    ready_for_quote: response.summary.readyForQuote ? 1 : 0,
    latency_ms: Math.max(0, Math.round(response.metadata.latencyMs)),
    pipeline_version: overrides.pipelineVersion ?? response.metadata.pipelineVersion,
    models_used: response.metadata.modelsUsed,
    partner_services_used: response.metadata.partnerServicesUsed,
    recorded_at: toClickHouseDateTime(overrides.recordedAt),
  };
}

export function buildChecklistSnapshotRecord(
  response: SiteVisitCopilotResponse,
  trigger: SnapshotTrigger,
  overrides: { snapshotId?: string; recordedAt?: Date } = {},
): ChecklistSnapshotRecord {
  return {
    snapshot_id: overrides.snapshotId ?? crypto.randomUUID(),
    visit_id: response.visitId,
    trigger,
    checklist_type: response.checklistType,
    ready_for_quote: response.summary.readyForQuote ? 1 : 0,
    completion_rate: response.summary.completionRate,
    high_flags_count: response.summary.highFlagsCount,
    payload_json: JSON.stringify(response),
    recorded_at: toClickHouseDateTime(overrides.recordedAt),
  };
}

export function buildEvalScoreRecords(
  summary: EvalSuiteSummary,
  overrides: { evalRunId?: string; pipelineVersion?: string; recordedAt?: Date } = {},
): EvalScoreRecord[] {
  const evalRunId = overrides.evalRunId ?? crypto.randomUUID();
  const pipelineVersion = overrides.pipelineVersion ?? "0.1.0";
  const recordedAt = toClickHouseDateTime(overrides.recordedAt);

  return summary.results.map((r) => ({
    eval_run_id: evalRunId,
    mode: summary.mode,
    pipeline_version: pipelineVersion,
    visit_id: r.visitId,
    difficulty: r.difficulty,
    overall_score: r.overallScore,
    item_value_accuracy: r.metrics.itemValueAccuracy,
    status_accuracy: r.metrics.statusAccuracy,
    anti_hallucination_rate: r.metrics.antiHallucinationRate,
    evidence_grounding_rate: r.metrics.evidenceGroundingRate,
    photo_slot_accuracy: r.metrics.photoSlotAccuracy,
    photo_quality_accuracy: r.metrics.photoQualityAccuracy,
    high_flag_recall: r.metrics.highFlagRecall,
    all_flag_recall: r.metrics.allFlagRecall,
    conflict_recall: r.metrics.conflictRecall,
    ready_for_quote_match: r.metrics.readyForQuoteMatch ? 1 : 0,
    hallucinated_items: r.counts.hallucinatedItems,
    unexpected_high_flags: r.counts.unexpectedHighFlags,
    failure_count: r.failures.length,
    latency_ms: Math.max(0, Math.round(r.counts.latencyMs)),
    failures_json: JSON.stringify(r.failures),
    recorded_at: recordedAt,
  }));
}

/**
 * ClickHouse analytics adapter (Person 2 / Person 4).
 * Persists visit run KPIs to `visit_runs`. Degrades cleanly when CLICKHOUSE_HOST is unset.
 */
export async function logVisitEvent(
  row: VisitEvalLogRow,
  opts: ClickHouseCallOptions = {},
): Promise<{ logged: boolean; runId?: string }> {
  if (!isClickHouseConfigured(opts)) {
    return { logged: false };
  }

  const record: VisitRunRecord = {
    run_id: crypto.randomUUID(),
    visit_id: row.visit_id,
    checklist_type: row.checklist_type,
    processing_status: row.processing_status ?? "completed",
    completion_rate: row.completion_rate,
    filled_count: row.filled_count ?? 0,
    missing_count: row.missing_count ?? 0,
    conflict_count: row.conflict_count ?? 0,
    needs_human_count: row.needs_human_count ?? 0,
    high_flags_count: row.high_flags_count,
    ready_for_quote: row.ready_for_quote === undefined ? (row.high_flags_count === 0 ? 1 : 0) : row.ready_for_quote ? 1 : 0,
    latency_ms: Math.max(0, Math.round(row.latency_ms)),
    pipeline_version: row.pipeline_version,
    models_used: row.models_used ?? [],
    partner_services_used: row.partner_services_used ?? [],
    recorded_at: toClickHouseDateTime(),
  };

  try {
    await withDbClient(opts, (client) =>
      client.insert({ table: "visit_runs", values: [record], format: "JSONEachRow" }),
    );
    return { logged: true, runId: record.run_id };
  } catch (err) {
    log.warn("clickhouse_visit_run_failed", { visitId: row.visit_id, message: String((err as Error)?.message ?? err) });
    if (opts.throwOnError) throw err;
    return { logged: false };
  }
}

/** Logs a full SiteVisitCopilotResponse into `visit_runs`. */
export async function logVisitRun(
  response: SiteVisitCopilotResponse,
  opts: ClickHouseCallOptions & { pipelineVersion?: string } = {},
): Promise<{ logged: boolean; runId?: string }> {
  if (!isClickHouseConfigured(opts)) {
    return { logged: false };
  }

  const record = buildVisitRunRecord(response, { pipelineVersion: opts.pipelineVersion });
  try {
    await withDbClient(opts, (client) =>
      client.insert({ table: "visit_runs", values: [record], format: "JSONEachRow" }),
    );
    return { logged: true, runId: record.run_id };
  } catch (err) {
    log.warn("clickhouse_visit_run_failed", { visitId: response.visitId, message: String((err as Error)?.message ?? err) });
    if (opts.throwOnError) throw err;
    return { logged: false };
  }
}

/** Stores a versioned JSON snapshot of a filled checklist in `checklist_snapshots`. */
export async function saveChecklistSnapshot(
  response: SiteVisitCopilotResponse,
  trigger: SnapshotTrigger = "pipeline_completed",
  opts: ClickHouseCallOptions = {},
): Promise<{ saved: boolean; snapshotId?: string }> {
  if (!isClickHouseConfigured(opts)) {
    return { saved: false };
  }

  const record = buildChecklistSnapshotRecord(response, trigger);
  try {
    await withDbClient(opts, (client) =>
      client.insert({ table: "checklist_snapshots", values: [record], format: "JSONEachRow" }),
    );
    return { saved: true, snapshotId: record.snapshot_id };
  } catch (err) {
    log.warn("clickhouse_snapshot_failed", { visitId: response.visitId, trigger, message: String((err as Error)?.message ?? err) });
    if (opts.throwOnError) throw err;
    return { saved: false };
  }
}

/** Persists a full eval suite run into `eval_scores`. */
export async function logEvalScores(
  summary: EvalSuiteSummary,
  opts: ClickHouseCallOptions & { evalRunId?: string; pipelineVersion?: string } = {},
): Promise<{ logged: boolean; evalRunId?: string; rowsInserted: number }> {
  if (!isClickHouseConfigured(opts) || summary.results.length === 0) {
    return { logged: false, rowsInserted: 0 };
  }

  const records = buildEvalScoreRecords(summary, {
    evalRunId: opts.evalRunId,
    pipelineVersion: opts.pipelineVersion,
  });
  const evalRunId = records[0]?.eval_run_id;

  try {
    await withDbClient(opts, (client) =>
      client.insert({ table: "eval_scores", values: records, format: "JSONEachRow" }),
    );
    return { logged: true, evalRunId, rowsInserted: records.length };
  } catch (err) {
    log.warn("clickhouse_eval_scores_failed", { mode: summary.mode, message: String((err as Error)?.message ?? err) });
    if (opts.throwOnError) throw err;
    return { logged: false, rowsInserted: 0 };
  }
}

export interface AnalyticsSummary {
  configured: boolean;
  visitRuns: {
    totalRuns: number;
    readyForQuoteRuns: number;
    avgCompletionRate: number;
    avgLatencyMs: number;
    totalHighFlags: number;
  };
  recentRuns: Array<Pick<VisitRunRecord, "run_id" | "visit_id" | "checklist_type" | "completion_rate" | "high_flags_count" | "ready_for_quote" | "latency_ms" | "pipeline_version" | "recorded_at">>;
  recentEvals: Array<{
    eval_run_id: string;
    mode: string;
    pipeline_version: string;
    visits_evaluated: number;
    mean_overall_score: number;
    mean_high_flag_recall: number;
    recorded_at: string;
  }>;
}

export async function getAnalyticsSummary(
  opts: ClickHouseCallOptions & { limit?: number } = {},
): Promise<AnalyticsSummary> {
  if (!isClickHouseConfigured(opts)) {
    return {
      configured: false,
      visitRuns: { totalRuns: 0, readyForQuoteRuns: 0, avgCompletionRate: 0, avgLatencyMs: 0, totalHighFlags: 0 },
      recentRuns: [],
      recentEvals: [],
    };
  }

  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  return withDbClient(opts, async (client) => {
    const [aggRs, runsRs, evalsRs] = await Promise.all([
      client.query({
        query: `SELECT
          toUInt32(count()) AS totalRuns,
          toUInt32(countIf(ready_for_quote = 1)) AS readyForQuoteRuns,
          round(ifNull(avg(completion_rate), 0), 3) AS avgCompletionRate,
          round(ifNull(avg(latency_ms), 0), 1) AS avgLatencyMs,
          toUInt32(ifNull(sum(high_flags_count), 0)) AS totalHighFlags
        FROM visit_runs`,
        format: "JSONEachRow",
      }),
      client.query({
        query: `SELECT run_id, visit_id, checklist_type, completion_rate, high_flags_count,
          ready_for_quote, latency_ms, pipeline_version, recorded_at
        FROM visit_runs
        ORDER BY recorded_at DESC
        LIMIT {limit:UInt32}`,
        format: "JSONEachRow",
        query_params: { limit },
      }),
      client.query({
        query: `SELECT
          eval_run_id,
          any(mode) AS mode,
          any(pipeline_version) AS pipeline_version,
          toUInt32(count()) AS visits_evaluated,
          round(avg(overall_score), 3) AS mean_overall_score,
          round(avg(high_flag_recall), 3) AS mean_high_flag_recall,
          max(recorded_at) AS recorded_at
        FROM eval_scores
        GROUP BY eval_run_id
        ORDER BY recorded_at DESC
        LIMIT {limit:UInt32}`,
        format: "JSONEachRow",
        query_params: { limit },
      }),
    ]);

    const aggRows = await aggRs.json<AnalyticsSummary["visitRuns"]>();
    const recentRuns = await runsRs.json<AnalyticsSummary["recentRuns"][number]>();
    const recentEvals = await evalsRs.json<AnalyticsSummary["recentEvals"][number]>();

    return {
      configured: true,
      visitRuns: aggRows[0] ?? {
        totalRuns: 0,
        readyForQuoteRuns: 0,
        avgCompletionRate: 0,
        avgLatencyMs: 0,
        totalHighFlags: 0,
      },
      recentRuns,
      recentEvals,
    };
  });
}

export async function getVisitSnapshots(
  visitId: string,
  opts: ClickHouseCallOptions & { limit?: number } = {},
): Promise<{ configured: boolean; snapshots: ChecklistSnapshotRecord[] }> {
  if (!isClickHouseConfigured(opts)) {
    return { configured: false, snapshots: [] };
  }

  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const snapshots = await withDbClient(opts, async (client) => {
    const rs = await client.query({
      query: `SELECT snapshot_id, visit_id, trigger, checklist_type, ready_for_quote,
        completion_rate, high_flags_count, payload_json, recorded_at
      FROM checklist_snapshots
      WHERE visit_id = {visit_id:String}
      ORDER BY recorded_at DESC
      LIMIT {limit:UInt32}`,
      format: "JSONEachRow",
      query_params: { visit_id: visitId, limit },
    });
    return rs.json<ChecklistSnapshotRecord>();
  });

  return { configured: true, snapshots };
}

export async function getRecentEvalScores(
  opts: ClickHouseCallOptions & { limit?: number } = {},
): Promise<{ configured: boolean; evals: EvalScoreRecord[] }> {
  if (!isClickHouseConfigured(opts)) {
    return { configured: false, evals: [] };
  }

  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const evals = await withDbClient(opts, async (client) => {
    const rs = await client.query({
      query: `SELECT * FROM eval_scores ORDER BY recorded_at DESC LIMIT {limit:UInt32}`,
      format: "JSONEachRow",
      query_params: { limit },
    });
    return rs.json<EvalScoreRecord>();
  });

  return { configured: true, evals };
}

export interface FlagCostBandEur {
  minEur: number;
  maxEur: number;
}

/**
 * Surprise change-order cost band (EUR) of a flag, or of a stored flag id (resolved flags are kept by id only).
 * Delegates to rules.ts so ROI and export agree with the rules engine: conflict, photo-quality, missing-answer
 * and processing flags carry no cost (band 0), only real installation risks do. Unknown risk flags keep the
 * generic EUR 500-2,000 band.
 */
export function estimateFlagCostEur(
  flagOrKey: string | { id: string; title?: string; text?: string; category?: string; recommendedAction?: string },
): FlagCostBandEur {
  const flag =
    typeof flagOrKey === "string"
      ? { id: flagOrKey, title: "", text: "", category: idCategory(flagOrKey) }
      : { id: flagOrKey.id, title: flagOrKey.title ?? "", text: flagOrKey.text ?? "", category: flagOrKey.category ?? idCategory(flagOrKey.id), recommendedAction: flagOrKey.recommendedAction };
  const cost = rulesEstimateFlagCostEur(flag as unknown as PlannerFlag);
  if (cost) return cost;
  // No cost in the rules engine: stay 0 for flags that are not installation risks, else the generic band.
  if (flag.category === "conflict" || flag.category === "photo_quality" || flag.category === "missing_info") return { minEur: 0, maxEur: 0 };
  return { minEur: 500, maxEur: 2000 };
}

/** Flags are stored by id only once resolved; the id prefix tells which kind of flag it was. */
function idCategory(id: string): string {
  if (/^flag-(conflict|hazard-answer)-/.test(id)) return "conflict";
  if (id.startsWith("flag-quality-")) return "photo_quality";
  if (/^flag-(missing-(?!hak-)|processing-|passage-unmeasured-)/.test(id)) return "missing_info";
  return "overlooked";
}

/** Safely queries ClickHouse summary without throwing when ClickHouse is unreachable. */
export async function getSafeAnalyticsSummary(
  opts: ClickHouseCallOptions & { limit?: number } = {},
): Promise<AnalyticsSummary> {
  try {
    return await getAnalyticsSummary(opts);
  } catch (err) {
    log.warn("clickhouse_summary_failed", { message: String((err as Error)?.message ?? err) });
    if (opts.throwOnError) throw err;
    return {
      configured: false,
      visitRuns: { totalRuns: 0, readyForQuoteRuns: 0, avgCompletionRate: 0, avgLatencyMs: 0, totalHighFlags: 0 },
      recentRuns: [],
      recentEvals: [],
    };
  }
}
