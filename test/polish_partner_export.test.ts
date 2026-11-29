import { rm } from "node:fs/promises";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { createApp } from "../src/app.js";
import { createDb, type Db } from "../src/db.js";
import { env } from "../src/env.js";
import {
  resetClickHouseInitCache,
  type ClickHouseClientLike,
} from "../src/integrations/clickhouse.js";
import { clearTavilyCache } from "../src/integrations/tavily.js";
import { fakePipeline } from "../src/jobs/fakePipeline.js";
import { handlers } from "../src/jobs/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { createRateLimiter } from "../src/routes/rate_limit.js";
import { exampleChecklist } from "../src/visits/checklist.js";
import {
  applyCachedFlagCitations,
  ENRICH_VISIT_FLAGS,
} from "../src/visits/research_cache.js";

const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de"; // Radio "Meter cabinet replacement"
const YES = exampleChecklist.byId.get(REPLACEMENT)!.parts.find((p) => /^yes$/i.test(p.label))!.id;
const NOT_SURE = exampleChecklist.byId.get(REPLACEMENT)!.parts.find((p) => /not sure/i.test(p.label))!.id;
const METER_FLAG = "flag-meter-cabinet-13_meter_cabinet_old.jpg";

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const fake = fakePipeline();

describe("Partner Polish, ROI Analytics, Rate Limiting & Planner Export", () => {
  let db: Db;
  const origTavilyKey = env.TAVILY_API_KEY;

  beforeAll(async () => {
    db = await createDb();
  });

  afterAll(async () => {
    env.TAVILY_API_KEY = origTavilyKey;
    vi.restoreAllMocks();
    await db.close();
    await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  });

  beforeEach(async () => {
    env.TAVILY_API_KEY = origTavilyKey;
    clearTavilyCache();
    resetClickHouseInitCache();
    vi.restoreAllMocks();
    await db.query("DELETE FROM visits");
    await db.query("DELETE FROM jobs");
  });

  async function seedAnalyzedVisit(app: express.Express): Promise<string> {
    const createRes = await request(app).post("/api/visits").set("x-user-id", "anna");
    expect(createRes.status).toBe(201);
    const visitId = createRes.body.visitId as string;

    await request(app)
      .post(`/api/visits/${visitId}/transcript`)
      .set("x-user-id", "anna")
      .send({
        meetingName: "Müller Family Heat Pump Survey",
        segments: [{ timeSeconds: 4.5, speaker: "Speaker 2", text: "beaver tails I think" }],
      });

    const uploadRes = await request(app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", jpeg, { filename: "13_meter_cabinet_old.jpg", contentType: "image/jpeg" })
      .attach("photos", jpeg, { filename: "hak.jpg", contentType: "image/jpeg" })
      .attach("photos", jpeg, { filename: "roof.jpg", contentType: "image/jpeg" });
    expect(uploadRes.status).toBe(202);

    await drain({ db, handlers, pipeline: fake });
    return visitId;
  }

  describe("1. Async Tavily flag enrichment cache", () => {
    it("keeps GET /api/visits/:id network-free and preserves completed processingStatus while enriching in background", async () => {
      env.TAVILY_API_KEY = "";
      const app = createApp(db);
      const visitId = await seedAnalyzedVisit(app);

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                title: "VDE-AR-N 4100 Meter Cabinet Modernization",
                url: "https://example.org/vde-ar-n-4100-cabinet",
                content: "Screw-fuse meter cabinets require replacement with APZ space under VDE-AR-N 4100.",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

      // Enable Tavily key and read visit: GET must NOT call fetch inline and must NOT flip processingStatus!
      env.TAVILY_API_KEY = "tvly-polish-test-key";

      const getBefore = await request(app).get(`/api/visits/${visitId}`).set("x-user-id", "anna");
      expect(getBefore.status).toBe(200);
      expect(getBefore.body.processingStatus).toBe("completed");
      expect(fetchSpy).not.toHaveBeenCalled();

      // A second GET deduplicates against the already queued enrich_visit_flags job
      const getSecond = await request(app).get(`/api/visits/${visitId}`).set("x-user-id", "anna");
      expect(getSecond.status).toBe(200);
      expect(getSecond.body.processingStatus).toBe("completed");
      expect(fetchSpy).not.toHaveBeenCalled();

      const queuedJobs = await db.query<{ kind: string; visit_id: string | null; dedupe_key: string | null }>(
        "SELECT kind, visit_id, dedupe_key FROM jobs WHERE kind = $1 AND status = 'queued'",
        [ENRICH_VISIT_FLAGS],
      );
      expect(queuedJobs.rows).toHaveLength(1);
      expect(queuedJobs.rows[0]).toEqual({
        kind: ENRICH_VISIT_FLAGS,
        visit_id: null,
        dedupe_key: `enrich_flags:${visitId}`,
      });

      // Run background worker queue -> executes Tavily lookup and caches into visit_flag_citations
      const ran = await drain({ db, handlers, pipeline: fake });
      expect(ran).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Subsequent GET reads citations purely from Postgres cache with zero HTTP calls
      fetchSpy.mockClear();
      const getAfter = await request(app).get(`/api/visits/${visitId}`).set("x-user-id", "anna");
      expect(getAfter.status).toBe(200);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(() => SiteVisitCopilotResponseSchema.parse(getAfter.body)).not.toThrow();
      expect(getAfter.body.processingStatus).toBe("completed");
      expect(getAfter.body.metadata.partnerServicesUsed).toContain("tavily");

      const meterFlag = getAfter.body.flags.find((f: { id: string }) => f.id === METER_FLAG);
      expect(meterFlag).toBeDefined();
      const ruleRefs = meterFlag.evidence.filter((e: { type: string }) => e.type === "external_rule");
      expect(ruleRefs).toEqual([
        {
          type: "external_rule",
          title: "VDE-AR-N 4100 Meter Cabinet Modernization",
          url: "https://example.org/vde-ar-n-4100-cabinet",
          snippet: "Screw-fuse meter cabinets require replacement with APZ space under VDE-AR-N 4100.",
        },
      ]);

      // Direct applyCachedFlagCitations check: needsEnrichment is now false and URLs are deduplicated
      const direct = await applyCachedFlagCitations(db, visitId, getAfter.body.flags);
      expect(direct.hasCitations).toBe(true);
      expect(direct.needsEnrichment).toBe(false);
      const dedupedRules = direct.flags
        .find((f) => f.id === METER_FLAG)!
        .evidence.filter((e) => e.type === "external_rule");
      expect(dedupedRules).toHaveLength(1);
    });
  });

  describe("2. Business-Impact & Override ROI Analytics (GET /api/analytics/roi)", () => {
    it("computes override counts, resolved flag counts, EUR prevented estimates, and merges ClickHouse summary", async () => {
      const chClientFactory = (): ClickHouseClientLike => ({
        command: async () => {},
        insert: async () => {},
        query: async ({ query }) => {
          if (query.includes("countIf")) {
            return {
              json: async <T>() =>
                [
                  {
                    totalRuns: 5,
                    readyForQuoteRuns: 4,
                    avgCompletionRate: 0.91,
                    avgLatencyMs: 310,
                    totalHighFlags: 3,
                  },
                ] as T[],
            };
          }
          return { json: async <T>() => [] as T[] };
        },
        close: async () => {},
      });

      const app = createApp(db, {
        analytics: {
          host: "http://mock-ch:8123",
          database: "he4tpumpers",
          clientFactory: chClientFactory,
        },
      });

      const visitId = await seedAnalyzedVisit(app);

      // Apply two overrides on REPLACEMENT and resolve meter cabinet + asbestos flags
      await request(app)
        .patch(`/api/visits/${visitId}/items/${REPLACEMENT}`)
        .set("x-user-id", "anna")
        .send({ value: NOT_SURE, note: "Checking cabinet fuse field" });

      await request(app)
        .patch(`/api/visits/${visitId}/items/${REPLACEMENT}`)
        .set("x-user-id", "ben")
        .send({
          value: YES,
          note: "Confirmed VDE-AR-N 4100 replacement + roof check",
          resolveFlagIds: [METER_FLAG, "flag-asbestos-roof.jpg"],
        });

      const roiRes = await request(app).get("/api/analytics/roi").set("x-user-id", "anna");
      expect(roiRes.status).toBe(200);
      expect(roiRes.body).toMatchObject({
        configured: true,
        visitRuns: {
          totalRuns: 5,
          readyForQuoteRuns: 4,
          avgCompletionRate: 0.91,
          avgLatencyMs: 310,
          totalHighFlags: 3,
        },
        totalVisits: 1,
        completedVisits: 1,
        totalOverridesCount: 2,
        resolvedFlagsCount: 2,
        // Meter cabinet (€2,500–€4,500) + Asbestos (€5,000–€15,000) = €7,500–€19,500
        surpriseCostPreventedEur: {
          minEur: 7500,
          maxEur: 19500,
        },
      });
      expect(roiRes.body.topOverriddenItems).toEqual([
        {
          itemId: REPLACEMENT,
          title: exampleChecklist.byId.get(REPLACEMENT)!.title,
          overrideCount: 2,
        },
      ]);
    });
  });

  describe("3. Aikido Rate Limiting (/api/auth/2fa)", () => {
    it("enforces 429 rate_limited with Retry-After header when auth.rateLimitMax is exceeded", async () => {
      const app = createApp(db, {
        auth: { rateLimitMax: 3, rateLimitWindowMs: 60_000 },
      });

      for (let i = 0; i < 3; i++) {
        const ok = await request(app).post("/api/auth/2fa/start").send({ userId: "anna" });
        expect(ok.status).toBe(201);
      }

      const limited = await request(app).post("/api/auth/2fa/start").send({ userId: "anna" });
      expect(limited.status).toBe(429);
      expect(limited.body).toEqual({
        error: {
          code: "rate_limited",
          message: expect.any(String),
        },
      });
      const retryAfter = Number(limited.headers["retry-after"]);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);

      // Non-2FA auth status route remains unaffected
      const statusRes = await request(app).get("/api/auth/status");
      expect(statusRes.status).toBe(200);
    });

    it("expires old timestamps after windowMs in createRateLimiter", async () => {
      const mini = express();
      mini.use("/ping", createRateLimiter({ windowMs: 40, max: 1 }));
      mini.get("/ping", (_req, res) => res.json({ ok: true }));

      expect((await request(mini).get("/ping")).status).toBe(200);
      expect((await request(mini).get("/ping")).status).toBe(429);

      await new Promise((r) => setTimeout(r, 55));
      expect((await request(mini).get("/ping")).status).toBe(200);
    });
  });

  describe("4. Planner Handoff & Quote-Readiness Export (GET /api/visits/:id/export)", () => {
    it("exports full visit handoff in both JSON and Markdown formats with override & flag resolution audit trails", async () => {
      const app = createApp(db);
      const visitId = await seedAnalyzedVisit(app);

      await request(app)
        .patch(`/api/visits/${visitId}/items/${REPLACEMENT}`)
        .set("x-user-id", "anna")
        .send({ value: NOT_SURE, note: "Initial field check: inspecting fuse board" });

      await request(app)
        .patch(`/api/visits/${visitId}/items/${REPLACEMENT}`)
        .set("x-user-id", "ben")
        .send({
          value: YES,
          note: "Planner confirmed meter cabinet upgrade in quote",
          resolveFlagIds: [METER_FLAG],
        });

      // Unknown / malformed IDs return 404
      expect(
        (await request(app).get("/api/visits/not-a-uuid/export").set("x-user-id", "anna")).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .get("/api/visits/00000000-0000-4000-8000-000000000000/export")
            .set("x-user-id", "anna")
        ).status,
      ).toBe(404);

      // Default JSON export
      const jsonRes = await request(app)
        .get(`/api/visits/${visitId}/export`)
        .set("x-user-id", "anna");
      expect(jsonRes.status).toBe(200);
      expect(jsonRes.headers["content-type"]).toMatch(/application\/json/);
      expect(() => SiteVisitCopilotResponseSchema.parse(jsonRes.body.visit)).not.toThrow();
      expect(jsonRes.body.visit.visitId).toBe(visitId);
      expect(jsonRes.body.estimatedRiskEur.preventedMinEur).toBe(2500);
      expect(jsonRes.body.estimatedRiskEur.preventedMaxEur).toBe(4500);
      expect(jsonRes.body.estimatedRiskEur.openMinEur).toBeGreaterThan(0);
      expect(jsonRes.body.overrideHistory).toHaveLength(2);
      expect(jsonRes.body.overrideHistory[0]).toMatchObject({
        itemId: REPLACEMENT,
        value: NOT_SURE,
        note: "Initial field check: inspecting fuse board",
        createdBy: "anna",
      });
      expect(jsonRes.body.overrideHistory[1]).toMatchObject({
        itemId: REPLACEMENT,
        value: YES,
        note: "Planner confirmed meter cabinet upgrade in quote",
        createdBy: "ben",
      });
      expect(jsonRes.body.flagResolutionHistory).toEqual([
        expect.objectContaining({
          flagId: METER_FLAG,
          note: "Planner confirmed meter cabinet upgrade in quote",
          createdBy: "ben",
        }),
      ]);
      expect(typeof jsonRes.body.exportedAt).toBe("string");

      // Markdown export
      const mdRes = await request(app)
        .get(`/api/visits/${visitId}/export?format=markdown`)
        .set("x-user-id", "anna");
      expect(mdRes.status).toBe(200);
      expect(mdRes.headers["content-type"]).toMatch(/text\/markdown/);
      expect(mdRes.text).toContain("# Site Visit Planner Handoff: Müller Family Heat Pump Survey");
      expect(mdRes.text).toContain("## Executive Quote-Readiness Summary");
      expect(mdRes.text).toContain("€2,500–€4,500");
      expect(mdRes.text).toContain("## Risk Flags");
      expect(mdRes.text).toContain("[RESOLVED]");
      expect(mdRes.text).toContain("## Human Override Audit Log");
      expect(mdRes.text).toContain("Initial field check: inspecting fuse board");
      expect(mdRes.text).toContain("Planner confirmed meter cabinet upgrade in quote");
    });
  });
});
