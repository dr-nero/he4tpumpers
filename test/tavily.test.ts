import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EvidenceRefSchema } from "../shared/contract.schema.js";
import type { PlannerFlag } from "../shared/contract.types.js";
import { createApp } from "../src/app.js";
import { createDb, type Db } from "../src/db.js";
import {
  clearTavilyCache,
  enrichFlagsWithResearch,
  lookupRegulatoryGuidance,
  researchWithTavily,
} from "../src/integrations/tavily.js";

function makeMockFetch(payload: unknown, status = 200) {
  return vi.fn(async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    }),
  ) as unknown as typeof fetch;
}

describe("Tavily backend research integration", () => {
  beforeEach(() => {
    clearTavilyCache();
  });

  it("degrades cleanly when TAVILY_API_KEY is unset", async () => {
    const res = await researchWithTavily({ query: "VDE-AR-N 4100", apiKey: "" });
    expect(res).toEqual({
      provider: "unconfigured",
      query: "VDE-AR-N 4100",
      sources: [],
      cached: false,
    });
  });

  it("fetches, validates URLs against EvidenceRefSchema, and caches repeated queries", async () => {
    const mockFetch = makeMockFetch({
      answer: "VDE-AR-N 4100 requires modernizing outdated screw-fuse meter cabinets for PV/heat pump loads.",
      results: [
        {
          title: "VDE-AR-N 4100 Guide",
          url: "https://example.org/vde-ar-n-4100",
          content: "Outdated cabinets with wooden boards or screw-in fuses must be replaced.",
        },
        {
          title: "Unsafe link ignored",
          url: "javascript:alert(1)",
          content: "Should be filtered out.",
        },
      ],
    });

    const first = await researchWithTavily({
      query: "VDE-AR-N 4100 meter cabinet",
      includeAnswer: true,
      apiKey: "tvly-test-key",
      fetchFn: mockFetch,
    });

    expect(first.provider).toBe("tavily");
    expect(first.cached).toBe(false);
    expect(first.answer).toContain("VDE-AR-N 4100");
    expect(first.sources).toHaveLength(1);
    expect(() => EvidenceRefSchema.parse(first.sources[0])).not.toThrow();

    const second = await researchWithTavily({
      query: "  vde-ar-n 4100 meter cabinet ",
      includeAnswer: true,
      apiKey: "tvly-test-key",
      fetchFn: mockFetch,
    });
    expect(second.cached).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const legacySources = await lookupRegulatoryGuidance("TRGS 519", {
      apiKey: "tvly-test-key",
      fetchFn: mockFetch,
    });
    expect(legacySources).toHaveLength(1);
  });

  it("enriches high-severity asbestos and meter-cabinet flags without duplicating URLs", async () => {
    const mockFetch = makeMockFetch({
      results: [
        {
          title: "TRGS 519 Asbestos PV Rules",
          url: "https://example.org/trgs-519",
          content: "Mounting PV on asbestos fibre-cement roofs is prohibited under TRGS 519.",
        },
      ],
    });

    const flags: PlannerFlag[] = [
      {
        id: "flag-asbestos-roof.jpg",
        level: "high",
        category: "hazard",
        title: "Possible asbestos corrugated fibre-cement roof",
        text: "Requires remediation before PV installation.",
        relatedItemIds: [],
        evidence: [{ type: "photo", file: "roof.jpg" }],
        resolved: false,
      },
      {
        id: "flag-quality-blur.jpg",
        level: "low",
        category: "photo_quality",
        title: "Photo quality issue (blurry)",
        text: "Blurry photo.",
        relatedItemIds: [],
        evidence: [],
        resolved: false,
      },
    ];

    const res = await enrichFlagsWithResearch(flags, { apiKey: "tvly-test-key", fetchFn: mockFetch });
    expect(res.usedTavily).toBe(true);
    expect(res.citationsAdded).toBe(1);
    expect(res.flags[0]?.evidence).toHaveLength(2);
    expect(res.flags[0]?.evidence[1]?.type).toBe("external_rule");
    expect(res.flags[1]?.evidence).toHaveLength(0);
  });

  describe("POST /api/research", () => {
    let db: Db;
    beforeAll(async () => { db = await createDb(); });
    afterAll(async () => { await db.close(); });

    it("returns grounded citations for authenticated backend/UI research queries", async () => {
      const mockFetch = makeMockFetch({
        answer: "§ 14a EnWG offers Module 1 flat discount or Module 2 metered rate.",
        results: [
          {
            title: "Bundesnetzagentur § 14a EnWG",
            url: "https://example.org/14a-enwg",
            content: "Controllable consumption devices including heat pumps and wallboxes.",
          },
        ],
      });

      const app = createApp(db, {
        research: { apiKey: "tvly-test-key", fetchFn: mockFetch },
      });

      const res = await request(app)
        .post("/api/research")
        .set("x-user-id", "anna")
        .send({ query: "§ 14a EnWG heat pump grid fees", includeAnswer: true });

      expect(res.status).toBe(200);
      expect(res.body.provider).toBe("tavily");
      expect(res.body.sources).toHaveLength(1);

      const bad = await request(app).post("/api/research").set("x-user-id", "anna").send({ query: "x" });
      expect(bad.status).toBe(400);
    });
  });
});
