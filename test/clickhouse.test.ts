import { readFileSync } from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EvalSuiteSummary } from "../evals/scorer.js";
import type { SiteVisitCopilotResponse } from "../shared/contract.types.js";
import { createApp } from "../src/app.js";
import { createDb, type Db } from "../src/db.js";
import {
  CLICKHOUSE_TABLE_DDLS,
  ensureClickHouseSchema,
  getAnalyticsSummary,
  getRecentEvalScores,
  getVisitSnapshots,
  logEvalScores,
  logVisitRun,
  resetClickHouseInitCache,
  saveChecklistSnapshot,
  type ClickHouseClientLike,
} from "../src/integrations/clickhouse.js";

const mockResponse = JSON.parse(
  readFileSync(path.resolve("shared/mock_response.json"), "utf8"),
) as SiteVisitCopilotResponse;

function makeFakeClickHouse() {
  const commands: Array<{ database?: string; query: string }> = [];
  const inserts: Array<{ table: string; values: unknown[] }> = [];
  const queryResults = new Map<string, unknown[]>();

  const clientFactory = (database?: string): ClickHouseClientLike => ({
    command: async ({ query }) => {
      commands.push({ database, query });
    },
    insert: async ({ table, values }) => {
      inserts.push({ table, values });
    },
    query: async ({ query }) => {
      let rows: unknown[] = [];
      if (query.includes("FROM checklist_snapshots")) rows = queryResults.get("snapshots") ?? [];
      else if (query.includes("FROM eval_scores")) rows = queryResults.get("evals") ?? [];
      else if (query.includes("countIf")) rows = queryResults.get("agg") ?? [];
      else if (query.includes("FROM visit_runs")) rows = queryResults.get("runs") ?? [];
      return { json: async <T>() => rows as T[] };
    },
    close: async () => {},
  });

  return { commands, inserts, queryResults, clientFactory };
}

describe("ClickHouse integration", () => {
  beforeEach(() => {
    resetClickHouseInitCache();
  });

  it("degrades cleanly to no-op when CLICKHOUSE_HOST is unset", async () => {
    const runRes = await logVisitRun(mockResponse, { host: "" });
    const snapRes = await saveChecklistSnapshot(mockResponse, "pipeline_completed", { host: "" });
    const summary = await getAnalyticsSummary({ host: "" });

    expect(runRes.logged).toBe(false);
    expect(snapRes.saved).toBe(false);
    expect(summary.configured).toBe(false);
    expect(summary.recentRuns).toEqual([]);
  });

  it("initializes database and all 3 tables (visit_runs, checklist_snapshots, eval_scores) once", async () => {
    const fake = makeFakeClickHouse();
    const res1 = await ensureClickHouseSchema({ host: "http://mock:8123", database: "he4tpumpers", clientFactory: fake.clientFactory });
    const res2 = await ensureClickHouseSchema({ host: "http://mock:8123", database: "he4tpumpers", clientFactory: fake.clientFactory });

    expect(res1.initialized).toBe(true);
    expect(res2.initialized).toBe(true);
    // 1 CREATE DATABASE + 3 CREATE TABLE statements (cached on second call)
    expect(fake.commands).toHaveLength(1 + CLICKHOUSE_TABLE_DDLS.length);
    expect(fake.commands[0]?.query).toContain("CREATE DATABASE IF NOT EXISTS he4tpumpers");
    expect(fake.commands.map((c) => c.query).join("\n")).toContain("visit_runs");
    expect(fake.commands.map((c) => c.query).join("\n")).toContain("checklist_snapshots");
    expect(fake.commands.map((c) => c.query).join("\n")).toContain("eval_scores");
  });

  it("rejects invalid ClickHouse database identifiers to prevent DDL injection", async () => {
    const fake = makeFakeClickHouse();
    await expect(
      ensureClickHouseSchema({ host: "http://mock:8123", database: "bad; DROP TABLE x", clientFactory: fake.clientFactory }),
    ).rejects.toThrow(/Invalid ClickHouse database identifier/);
  });

  it("persists visit_runs, checklist_snapshots, and eval_scores rows", async () => {
    const fake = makeFakeClickHouse();
    const opts = { host: "http://mock:8123", database: "he4tpumpers", clientFactory: fake.clientFactory };

    const runRes = await logVisitRun(mockResponse, opts);
    const snapRes = await saveChecklistSnapshot(mockResponse, "override_applied", opts);

    const evalSummary: EvalSuiteSummary = {
      mode: "oracle",
      visitsEvaluated: 1,
      meanOverallScore: 1,
      meanItemValueAccuracy: 1,
      meanAntiHallucinationRate: 1,
      meanPhotoSlotAccuracy: 1,
      meanPhotoHazardRecall: 1,
      meanHighFlagRecall: 1,
      readyForQuoteMatches: 1,
      results: [
        {
          visitId: "visit_01",
          title: "Old cabinet",
          difficulty: "standard",
          overallScore: 0.96,
          metrics: {
            itemValueAccuracy: 1,
            statusAccuracy: 1,
            antiHallucinationRate: 1,
            evidenceGroundingRate: 1,
            photoSlotAccuracy: 1,
            photoQualityAccuracy: 1,
            photoHazardRecall: 1,
            conditionalVisibilityAccuracy: 1,
            highFlagRecall: 1,
            allFlagRecall: 1,
            conflictRecall: 1,
            readyForQuoteMatch: true,
          },
          counts: {
            evaluatedItems: 8,
            correctItems: 8,
            missingGroundTruthItems: 1,
            hallucinatedItems: 0,
            expectedPhotoHazards: 1,
            matchedPhotoHazards: 1,
            hiddenItemsChecked: 0,
            hiddenItemsViolated: 0,
            expectedHighFlags: 2,
            matchedHighFlags: 2,
            unexpectedHighFlags: 0,
            latencyMs: 120,
          },
          failures: [],
        },
      ],
    };
    const evalRes = await logEvalScores(evalSummary, { ...opts, pipelineVersion: "0.2.0" });

    expect(runRes.logged).toBe(true);
    expect(snapRes.saved).toBe(true);
    expect(evalRes.logged).toBe(true);
    expect(evalRes.rowsInserted).toBe(1);

    expect(fake.inserts.map((i) => i.table)).toEqual(["visit_runs", "checklist_snapshots", "eval_scores"]);
    const snapshotRow = fake.inserts[1]?.values[0] as { trigger: string; payload_json: string };
    expect(snapshotRow.trigger).toBe("override_applied");
    expect(JSON.parse(snapshotRow.payload_json).visitId).toBe(mockResponse.visitId);
  });

  describe("analytics API routes", () => {
    let db: Db;
    beforeAll(async () => { db = await createDb(); });
    afterAll(async () => { await db.close(); });

    it("serves /api/analytics/summary, snapshots, and evals via ClickHouse adapter", async () => {
      const fake = makeFakeClickHouse();
      fake.queryResults.set("agg", [{ totalRuns: 3, readyForQuoteRuns: 1, avgCompletionRate: 0.85, avgLatencyMs: 420, totalHighFlags: 4 }]);
      fake.queryResults.set("snapshots", [{ snapshot_id: "s1", visit_id: "visit-1", trigger: "pipeline_completed", payload_json: "{}" }]);
      fake.queryResults.set("evals", [{ eval_run_id: "e1", visit_id: "visit_01", overall_score: 0.98 }]);

      const app = createApp(db, {
        analytics: { host: "http://mock:8123", database: "he4tpumpers", clientFactory: fake.clientFactory },
      });

      const summaryRes = await request(app).get("/api/analytics/summary").set("x-user-id", "anna");
      expect(summaryRes.status).toBe(200);
      expect(summaryRes.body.configured).toBe(true);
      expect(summaryRes.body.visitRuns.totalRuns).toBe(3);

      const snapRes = await request(app).get("/api/analytics/visits/visit-1/snapshots").set("x-user-id", "anna");
      expect(snapRes.status).toBe(200);
      expect(snapRes.body.snapshots).toHaveLength(1);

      const evalsRes = await request(app).get("/api/analytics/evals").set("x-user-id", "anna");
      expect(evalsRes.status).toBe(200);
      expect(evalsRes.body.evals).toHaveLength(1);

      const direct = await getVisitSnapshots("visit-1", { host: "http://mock:8123", clientFactory: fake.clientFactory });
      expect(direct.snapshots).toHaveLength(1);
      const recentEvals = await getRecentEvalScores({ host: "http://mock:8123", clientFactory: fake.clientFactory });
      expect(recentEvals.evals).toHaveLength(1);
    });
  });
});
