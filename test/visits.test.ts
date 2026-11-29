import { readFileSync } from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { enqueue } from "../src/jobs/queue.js";
import { drain } from "../src/jobs/runner.js";
import type { ExtractedFact } from "../src/pipeline/llm_client.js";
import { exampleChecklist } from "../src/visits/checklist.js";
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

// transcript-1 segment 0 is "Oh, that's service. Thank you very much." — quoted with other case/punctuation
const quoteFact = (value: string, seg = 0, text = "THAT'S SERVICE thank you"): ExtractedFact => ({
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
      evidence: [{ type: "transcript", segmentIndex: 0, speaker: "Speaker 1", quote: "THAT'S SERVICE thank you" }],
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

describe("visits: transcript replay in chunks", () => {
  const TILE = "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b"; // Radio "Tile type"
  const BEAVER = exampleChecklist.byId.get(TILE)!.parts.find((p) => /beaver/i.test(p.label))!.id;
  const chunk1 = { segments: [{ timeSeconds: 1, speaker: "Speaker 1", text: "We want 5-7 kWp." }] };
  const chunk2 = { segments: [{ timeSeconds: 9, speaker: "Speaker 2", text: "The tiles are beaver tails, I think." }], final: true };
  const append = (id: string, body: object) => t.as("anna").post(`/api/visits/${id}/transcript/segments`, body);
  // One fact per segment that answers something, quoting that segment.
  const perSegment = (onCall?: (n: number) => Promise<void>): Pipeline => {
    let calls = 0;
    return {
      models: ["fake"], analyzePhoto: noPhotos,
      parseTranscript: async ({ transcript }) => {
        await onCall?.(++calls);
        return transcript.segments.flatMap((s, i): ExtractedFact[] =>
          /kWp/.test(s.text) ? [quoteFact(SIZE_5_7, i, s.text)]
          : /beaver/i.test(s.text) ? [{ ...quoteFact(BEAVER, i, s.text), fieldHint: TILE }] : []);
      },
    };
  };
  const queuedJobs = async (id: string) => (await t.db.query<{ payload: { version: number } }>(
    "SELECT payload FROM jobs WHERE visit_id = $1 AND kind = 'extract_transcript' AND status = 'queued'", [id])).rows;

  it("append twice quickly → both chunks stored, exactly one pending job carrying the latest version", async () => {
    const id = await newVisit();
    const [a, b] = [await append(id, chunk1), await append(id, chunk2)];
    expect(a.status).toBe(202);
    expect(a.body).toEqual({ version: 1, segmentCount: 1 });
    expect(b.body).toEqual({ version: 2, segmentCount: 2 });
    const stored = (await t.db.query<{ transcript: { segments: { text: string }[] } }>("SELECT transcript FROM visits WHERE id = $1", [id])).rows[0]!;
    expect(stored.transcript.segments.map((s) => s.text)).toEqual([chunk1.segments[0]!.text, chunk2.segments[0]!.text]);
    expect((await queuedJobs(id)).map((j) => j.payload.version)).toEqual([2]);
    expect((await append(id, { segments: [] })).status).toBe(400);
    expect((await append("00000000-0000-4000-8000-000000000000", chunk1)).status).toBe(404);
  });

  it("running the job → facts from both chunks, no duplicates (also when it runs again)", async () => {
    const id = await newVisit();
    await append(id, chunk1);
    await append(id, chunk2);
    await drain({ db: t.db, handlers, pipeline: perSegment() });
    await t.db.query("UPDATE jobs SET status = 'queued', run_at = now()"); // run it a second time
    await drain({ db: t.db, handlers, pipeline: perSegment() });
    const facts = (await t.db.query<{ item_id: string; evidence: { segmentIndex: number }[] }>("SELECT item_id, evidence FROM facts ORDER BY item_id")).rows;
    expect(facts.map((f) => [f.item_id, f.evidence[0]!.segmentIndex]).sort()).toEqual([[SYSTEM_SIZE, 0], [TILE, 1]].sort());
    const items = (await get(id)).body.items;
    expect(items[SYSTEM_SIZE]).toMatchObject({ status: "filled", value: SIZE_5_7 });
    expect(items[TILE]).toMatchObject({ status: "filled", value: BEAVER });
  });

  it("append while a job is running → that job's save is skipped; a new pending job has the latest version", async () => {
    const id = await newVisit();
    await append(id, chunk1);
    let pendingDuringRun: number[] = [];
    // While the v1 job is inside the LLM call, the next chunk arrives.
    await drain({ db: t.db, handlers, pipeline: perSegment(async (n) => {
      if (n !== 1) return;
      expect((await append(id, chunk2)).body.version).toBe(2);
      pendingDuringRun = (await queuedJobs(id)).map((j) => j.payload.version);
    }) });
    expect(pendingDuringRun).toEqual([2]); // the running job wasn't touched; a new one was enqueued
    const jobs = (await t.db.query<{ status: string; payload: { version: number } }>(
      "SELECT status, payload FROM jobs WHERE visit_id = $1 ORDER BY id", [id])).rows;
    expect(jobs).toEqual([{ status: "done", payload: { visitId: id, version: 1 } }, { status: "done", payload: { visitId: id, version: 2 } }]);
    // Only the v2 run saved: facts cover both chunks, once each.
    expect((await t.db.query("SELECT item_id FROM facts ORDER BY item_id")).rows.map((r) => r.item_id).sort()).toEqual([SYSTEM_SIZE, TILE].sort());
  });
});

describe("visits: custom checklist reaches the pipeline", () => {
  // A tiny per-visit checklist: one Radio, one photo slot. None of these ids exist in the example checklist.
  const RADIO = "a1111111-1111-4111-8111-111111111111";
  const RADIO_YES = "a2222222-2222-4222-8222-222222222222";
  const RADIO_NO = "a3333333-3333-4333-8333-333333333333";
  const PHOTO_ITEM = "a4444444-4444-4444-8444-444444444444";
  const PHOTO_SLOT = "a5555555-5555-4555-8555-555555555555";
  const custom = {
    name: "Mini check", type: "miniCheck",
    blocks: [{ segments: [{ items: [
      { id: RADIO, type: "Radio", title: "Is there a garden?", required: true, parts: [{ id: RADIO_YES, text: "Yes" }, { id: RADIO_NO, text: "No" }] },
      { id: PHOTO_ITEM, type: "Image", title: "Photo of the garden", parts: [{ id: PHOTO_SLOT, title: "Garden", description: "Garden from the house", required: true }] },
    ] }] }],
  };
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

  it("the transcript and photo jobs pass the visit's own item ids, slots and raw checklist", async () => {
    const id = (await t.as("anna").post("/api/visits", { checklist: custom })).body.visitId as string;
    await t.as("anna").post(`/api/visits/${id}/transcript`, { segments: [{ timeSeconds: 1, speaker: "S1", text: "Yes, there is a garden." }] });
    await request(t.app).post(`/api/visits/${id}/photos`).set("x-user-id", "anna")
      .attach("photos", jpeg, { filename: "garden.jpg", contentType: "image/jpeg" });

    const seen: { summary?: string; transcriptRaw?: unknown; slots?: { itemId: string; partId: string }[]; photoRaw?: unknown } = {};
    await run({
      models: ["fake"],
      parseTranscript: async ({ checklistSummary, rawChecklist }) => {
        seen.summary = checklistSummary;
        seen.transcriptRaw = rawChecklist;
        return [{ fieldHint: RADIO, value: RADIO_YES, confidence: 0.9, source: "transcript",
          evidenceRef: { type: "transcript", segmentIndex: 0, timeSeconds: 1, speaker: "S1", quote: "there is a garden" } }];
      },
      analyzePhoto: async ({ file, slotCandidates, rawChecklist }) => {
        seen.slots = slotCandidates;
        seen.photoRaw = rawChecklist;
        return { analysis: { file, qualityOk: true, qualityIssues: [], assignedItemId: PHOTO_ITEM, assignedPartId: PHOTO_SLOT,
          detectedCategory: "garden", observations: [], hazardsDetected: [], confidence: 0.9 }, facts: [] };
      },
    });

    expect(seen.transcriptRaw).toEqual(custom);
    expect(seen.photoRaw).toEqual(custom);
    expect(seen.summary).toContain(RADIO);
    expect(seen.summary).not.toContain(SYSTEM_SIZE); // no example-checklist ids
    expect(seen.slots?.map((s) => [s.itemId, s.partId])).toEqual([[PHOTO_ITEM, PHOTO_SLOT]]);

    const body = (await get(id)).body;
    expect(body.items[RADIO]).toMatchObject({ status: "filled", value: RADIO_YES, displayValue: "Yes" });
    expect(body.items[PHOTO_ITEM]).toMatchObject({ status: "filled", value: { [PHOTO_SLOT]: ["garden.jpg"] } });
    expect(body.items[SYSTEM_SIZE]).toBeUndefined();
  });
});
