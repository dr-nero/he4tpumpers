import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { enqueue } from "../src/jobs/queue.js";
import { drain } from "../src/jobs/runner.js";
import type { ExtractedFact } from "../src/pipeline/llm_client.js";
import { setup } from "./helpers.js";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.db.close(); });
beforeEach(async () => { await t.db.query("DELETE FROM visits"); await t.db.query("DELETE FROM jobs"); });

const transcript1 = JSON.parse(readFileSync(path.resolve("fixtures/reonic/transcripts/transcript-1.json"), "utf8"));

// Real ids from fixtures/reonic/checklist/checklist.example.en.json
const SYSTEM_SIZE = "6c27d96c-a094-4a04-a792-66b929c22029"; // Radio "Desired system size in kWp"
const SIZE_5_7 = "868861be-1ddf-42f9-94f6-cdf56288e0ba";
const SIZE_7_10 = "20008972-5d23-4df1-8f6b-8f0933b4e24c";

const quoteFact = (value: string, seg = 0, text = "We want 5-7 kWp"): ExtractedFact => ({
  fieldHint: SYSTEM_SIZE, value, confidence: 0.9, source: "transcript",
  evidenceRef: { type: "transcript", segmentIndex: seg, timeSeconds: 3.2, speaker: "Speaker 1", quote: text },
});

/** Fake pipeline: answers depend on the first segment's text, so tests can tell transcript versions apart. */
const noPhotos: Pipeline["analyzePhoto"] = async () => { throw new Error("no photos in this test"); };
const fakePipeline = (onCall?: () => void): Pipeline => ({
  models: ["fake"],
  analyzePhoto: noPhotos,
  parseTranscript: async ({ transcript }) => {
    onCall?.();
    const big = transcript.segments[0]!.text.includes("bigger");
    return [
      quoteFact(big ? SIZE_7_10 : SIZE_5_7),
      { ...quoteFact(SIZE_5_7), fieldHint: "not-an-item" }, // dropped: unknown item
      quoteFact("not-a-part-id"), // dropped: value doesn't fit the Radio
      quoteFact(SIZE_5_7, 99_999), // dropped: quotes a segment that doesn't exist
    ];
  },
});

const run = (p: Pipeline = fakePipeline()) => drain({ db: t.db, handlers, pipeline: p });
const factCount = async () => (await t.db.query<{ n: number }>("SELECT count(*)::int n FROM facts")).rows[0]!.n;
const newVisit = async (user = "anna") => (await t.as(user).post("/api/visits")).body.visitId as string;
const get = (id: string, user = "anna") => t.as(user).get(`/api/visits/${id}`);

describe("visits: transcript end to end", () => {
  it("POST visit → transcript → job → GET shows the item with quote evidence", async () => {
    const created = await t.as("anna").post("/api/visits");
    expect(created.status).toBe(201);
    const id = created.body.visitId as string;

    const empty = await get(id);
    expect(empty.status).toBe(200);
    expect(empty.body.processingStatus).toBe("queued");
    expect(empty.body.items[SYSTEM_SIZE]).toMatchObject({ status: "missing", value: null, evidence: [] });
    SiteVisitCopilotResponseSchema.parse(empty.body);

    expect((await t.as("anna").post(`/api/visits/${id}/transcript`, transcript1)).status).toBe(202);
    expect((await get(id)).body.processingStatus).toBe("processing");

    expect(await run()).toBe(1);
    const done = await get(id);
    expect(done.body.processingStatus).toBe("completed");
    expect(done.body.checklistName).toBe(transcript1.meetingName);
    expect(done.body.items[SYSTEM_SIZE]).toMatchObject({
      status: "filled", value: SIZE_5_7, confidence: 0.9,
      evidence: [{ type: "transcript", segmentIndex: 0, speaker: "Speaker 1", quote: "We want 5-7 kWp" }],
    });
    expect(await factCount()).toBe(1); // the 3 invalid facts were dropped
    SiteVisitCopilotResponseSchema.parse(done.body);
  });

  it("re-running the job does not duplicate facts", async () => {
    const id = await newVisit();
    await t.as("anna").post(`/api/visits/${id}/transcript`, transcript1);
    await run();
    await enqueue(t.db, "extract_transcript", { visitId: id, version: 1 }, { visitId: id }); // same job again (e.g. retry)
    await run();
    expect(await factCount()).toBe(1);
  });

  it("a newer transcript wins; the stale job is skipped without calling the LLM", async () => {
    const id = await newVisit();
    let calls = 0;
    const bigger = { ...transcript1, segments: [{ timeSeconds: 0, speaker: "Speaker 2", text: "we want something bigger" }] };
    await t.as("anna").post(`/api/visits/${id}/transcript`, transcript1);
    await t.as("anna").post(`/api/visits/${id}/transcript`, bigger);
    await run(fakePipeline(() => calls++));
    expect(calls).toBe(1);
    expect((await get(id)).body.items[SYSTEM_SIZE].value).toBe(SIZE_7_10);
    expect(await factCount()).toBe(1);
  });

  it("an LLM that keeps failing → job failed, status failed, earlier facts untouched", async () => {
    const id = await newVisit();
    await t.as("anna").post(`/api/visits/${id}/transcript`, transcript1);
    await run();
    await t.as("anna").post(`/api/visits/${id}/transcript`, transcript1);
    const broken: Pipeline = { models: ["fake"], analyzePhoto: noPhotos, parseTranscript: async () => { throw new Error("gemini 503"); } };
    for (let i = 0; i < 5; i++) {
      await run(broken);
      await t.db.query("UPDATE jobs SET run_at = now() WHERE status = 'queued'"); // skip the backoff
    }
    const res = await get(id);
    expect(res.body.processingStatus).toBe("failed");
    expect(res.body.items[SYSTEM_SIZE].value).toBe(SIZE_5_7);
    expect(await factCount()).toBe(1);
  });
});

describe("visits: access and input", () => {
  it("needs a signed-in user; any member can read any visit; unknown or malformed id → 404", async () => {
    const id = await newVisit("anna");
    expect((await t.anon.get(`/api/visits/${id}`)).status).toBe(401);
    expect((await t.anon.post("/api/visits")).status).toBe(401);
    expect((await get(id, "ben")).status).toBe(200);
    expect((await get("00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await get("not-a-uuid")).status).toBe(404);
  });

  it("rejects bad transcripts with 400 and unknown visits with 404", async () => {
    const id = await newVisit();
    expect((await t.as("anna").post(`/api/visits/${id}/transcript`, { segments: [] })).status).toBe(400);
    expect((await t.as("anna").post(`/api/visits/${id}/transcript`, { segments: [{ timeSeconds: -1, speaker: "x", text: "" }] })).status).toBe(400);
    expect((await t.as("anna").post("/api/visits/00000000-0000-4000-8000-000000000000/transcript", transcript1)).status).toBe(404);
    expect((await t.db.query("SELECT count(*)::int n FROM jobs")).rows[0]).toEqual({ n: 0 });
  });

  it("supports custom conditional checklists (visit_08) and missing-info SMS dry-run", async () => {
    const condChecklist = JSON.parse(readFileSync(path.resolve("fixtures/synthetic_checklists/conditional_pv_hp_checklist.json"), "utf8"));
    const created = await t.as("anna").post("/api/visits", { checklistType: "h360Offer", checklist: condChecklist });
    expect(created.status).toBe(201);
    const id = created.body.visitId as string;

    const SCOPE = "c1000000-0000-4000-8000-000000000002"; // Checkbox: Solar PV vs Heat pump
    const SOLAR_PV = "p1000000-0000-4000-8000-000000000001";
    const ROOF_TYPE = "c2000000-0000-4000-8000-000000000001";
    const FLAT_ROOF = "p2000000-0000-4000-8000-000000000002";
    const HIDDEN_TILE = "c2000000-0000-4000-8000-000000000002"; // hidden when Flat roof selected
    const HIDDEN_HP_PASSAGE = "c3000000-0000-4000-8000-000000000002"; // hidden when Heat pump unchecked

    await t.as("anna").post(`/api/visits/${id}/transcript`, transcript1);
    await run({
      models: ["fake"],
      analyzePhoto: noPhotos,
      parseTranscript: async () => [
        { fieldHint: SCOPE, value: [SOLAR_PV], confidence: 0.95, source: "transcript", evidenceRef: { type: "transcript", segmentIndex: 0, timeSeconds: 1, speaker: "S1", quote: "Solar PV only" } },
        { fieldHint: ROOF_TYPE, value: FLAT_ROOF, confidence: 0.9, source: "transcript", evidenceRef: { type: "transcript", segmentIndex: 0, timeSeconds: 2, speaker: "S1", quote: "flat roof" } },
        // Hallucinated fact on a conditionally hidden item must be cleared by decideChecklist
        { fieldHint: HIDDEN_TILE, value: "p2000000-0000-4000-8000-000000000003", confidence: 0.8, source: "transcript", evidenceRef: { type: "transcript", segmentIndex: 0, timeSeconds: 3, speaker: "S1", quote: "tile" } },
      ],
    });

    const body = (await get(id)).body;
    SiteVisitCopilotResponseSchema.parse(body);
    expect(body.items[SCOPE]).toMatchObject({ status: "filled", value: [SOLAR_PV] });
    expect(body.items[ROOF_TYPE]).toMatchObject({ status: "filled", value: FLAT_ROOF });
    expect(body.items[HIDDEN_TILE]).toMatchObject({ status: "missing", value: null, evidence: [] });
    expect(body.items[HIDDEN_HP_PASSAGE]).toMatchObject({ status: "missing", value: null });
    // Hidden passage item must not trigger a missing passage flag
    expect(body.flags.some((f: { id: string }) => f.id.includes(HIDDEN_HP_PASSAGE))).toBe(false);

    // Request missing info SMS dry-run on the visit
    const sms = await t.as("anna").post(`/api/visits/${id}/request-missing-info`, {
      toPhoneNumber: "+491701234567",
    });
    expect(sms.status).toBe(200);
    expect(sms.body.previewText).toContain("Quick follow-up");
  });
});
