import { rm } from "node:fs/promises";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import type { PhotoAnalysis } from "../shared/contract.types.js";
import { env } from "../src/env.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { drain } from "../src/jobs/runner.js";
import { exampleChecklist as checklist } from "../src/visits/checklist.js";
import { setup } from "./helpers.js";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.db.close(); await rm(env.UPLOAD_DIR, { recursive: true, force: true }); });
beforeEach(async () => { await t.db.query("DELETE FROM visits"); await t.db.query("DELETE FROM jobs"); });

// Real ids from the example checklist
const slot = (itemId: string) => checklist.byId.get(itemId)!.parts[0]!.id;
const part = (itemId: string, label: RegExp) => checklist.byId.get(itemId)!.parts.find((p) => label.test(p.label))!.id;
const METER_PHOTOS = "9b1143a1-f60c-4c6a-8344-c20a9f6817ee";
const HAK = "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287";
const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de"; // Radio "Meter cabinet replacement"
const YES = part(REPLACEMENT, /^yes$/i);
const NOT_SURE = part(REPLACEMENT, /not sure/i);
const TILE = "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b";
const FRANKFURT = part(TILE, /frankfurt/i);
const BEAVER = part(TILE, /beaver/i);
const PASSAGE = "4de79312-09c1-4786-af04-56ff91d32a12"; // Freetext
const SIGNATURE = checklist.items.find((i) => i.type === "Signature")!.id;
const METER_FLAG = "flag-meter-cabinet-13_meter_cabinet_old.jpg";

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const analysis = (file: string, itemId: string | null, hazards: string[] = []): PhotoAnalysis => ({
  file, qualityOk: true, qualityIssues: [], assignedItemId: itemId, assignedPartId: itemId ? slot(itemId) : null,
  detectedCategory: "x", observations: [], hazardsDetected: hazards, confidence: 0.9,
});
const fake: Pipeline = {
  models: ["fake"],
  parseTranscript: async () => [{
    fieldHint: TILE, value: BEAVER, confidence: 0.6, source: "transcript",
    evidenceRef: { type: "transcript", segmentIndex: 0, timeSeconds: 3.2, speaker: "Speaker 2", quote: "beaver tails I think" },
  }],
  analyzePhoto: async ({ file }) => {
    if (file.startsWith("13_meter")) return {
      analysis: analysis(file, METER_PHOTOS, ["outdated_meter_cabinet_screw_fuses"]),
      facts: [{ fieldHint: REPLACEMENT, value: YES, confidence: 0.85, source: "photo", evidenceRef: { type: "photo" } }],
    };
    if (file.startsWith("hak")) return { analysis: analysis(file, HAK), facts: [] };
    return {
      analysis: analysis(file, null),
      facts: [{ fieldHint: TILE, value: FRANKFURT, confidence: 0.9, source: "photo", evidenceRef: { type: "photo" } }],
    };
  },
};

/** A processed visit: old meter cabinet + HAK photo, roof photo that conflicts with the transcript. */
async function visit() {
  const id = (await t.as("anna").post("/api/visits")).body.visitId as string;
  await t.as("anna").post(`/api/visits/${id}/transcript`, { segments: [{ timeSeconds: 3.2, speaker: "Speaker 2", text: "beaver tails I think" }] });
  let up = request(t.app).post(`/api/visits/${id}/photos`).set("x-user-id", "anna");
  for (const name of ["13_meter_cabinet_old.jpg", "hak.jpg", "roof.jpg"]) up = up.attach("photos", jpeg, { filename: name, contentType: "image/jpeg" });
  expect((await up).status).toBe(202);
  await drain({ db: t.db, handlers, pipeline: fake });
  return id;
}
const patch = (id: string, itemId: string, body: object, user = "anna") => t.as(user).patch(`/api/visits/${id}/items/${itemId}`, body);
const count = async (sql: string) => (await t.db.query<{ n: number }>(sql)).rows[0]!.n;

describe("PATCH override + resolveFlagIds", () => {
  it("TASK.md example: confirm meter cabinet replacement, resolve the flag → ready for quote", async () => {
    const id = await visit();
    const before = (await t.as("anna").get(`/api/visits/${id}`)).body;
    expect(before.summary.readyForQuote).toBe(false);
    expect(before.flags.find((f: { id: string }) => f.id === METER_FLAG)).toMatchObject({ level: "high", resolved: false });

    const res = await patch(id, REPLACEMENT, { value: YES, note: "Replacement included in the offer", resolveFlagIds: [METER_FLAG] });
    expect(res.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(res.body);
    expect(res.body.items[REPLACEMENT]).toMatchObject({
      value: YES, status: "filled", userOverridden: true, confidence: 1, note: "Replacement included in the offer",
      evidence: [{ type: "photo", file: "13_meter_cabinet_old.jpg" }], // extracted evidence still shown
    });
    expect(res.body.flags.find((f: { id: string }) => f.id === METER_FLAG))
      .toMatchObject({ resolved: true, resolutionNote: "Replacement included in the offer" });
    expect(res.body.summary).toMatchObject({ readyForQuote: true, highFlagsCount: 0 });

    // The next GET shows the same; raw facts are untouched
    expect((await t.as("anna").get(`/api/visits/${id}`)).body.summary.readyForQuote).toBe(true);
    expect(await count("SELECT count(*)::int n FROM facts WHERE source = 'photo'")).toBe(2);
  });

  it("latest override wins and history is kept; resolving twice stays one row", async () => {
    const id = await visit();
    await patch(id, REPLACEMENT, { value: NOT_SURE, resolveFlagIds: [METER_FLAG] });
    const res = await patch(id, REPLACEMENT, { value: YES, resolveFlagIds: [METER_FLAG, METER_FLAG] });
    expect(res.body.items[REPLACEMENT].value).toBe(YES);
    expect(await count("SELECT count(*)::int n FROM overrides")).toBe(2);
    expect(await count("SELECT count(*)::int n FROM flag_resolutions")).toBe(1);
  });

  it("overriding a conflict settles it: status filled, conflict flag gone, both sources still as evidence", async () => {
    const id = await visit();
    const before = (await t.as("anna").get(`/api/visits/${id}`)).body;
    expect(before.items[TILE].status).toBe("conflict");
    expect(before.flags.map((f: { id: string }) => f.id)).toContain(`flag-conflict-${TILE}`);

    const res = await patch(id, TILE, { value: FRANKFURT });
    expect(res.body.items[TILE]).toMatchObject({ status: "filled", value: FRANKFURT, userOverridden: true });
    expect(res.body.items[TILE].evidence.map((e: { type: string }) => e.type).sort()).toEqual(["photo", "transcript"]);
    expect(res.body.flags.map((f: { id: string }) => f.id)).not.toContain(`flag-conflict-${TILE}`);
  });

  it("answering a missing item removes its flag; clearing it with null is a deliberate answer (no flag)", async () => {
    const id = await visit();
    const flagId = `flag-passage-unmeasured-${PASSAGE}`;
    expect((await patch(id, PASSAGE, { value: "Door 71 cm, beam 185 cm" })).body.flags.map((f: { id: string }) => f.id)).not.toContain(flagId);
    const cleared = await patch(id, PASSAGE, { value: null });
    expect(cleared.body.items[PASSAGE].status).toBe("missing");
    // a deliberately cleared item counts as overridden ("not applicable"), not as "not found"
    expect(cleared.body.items[PASSAGE].userOverridden).toBe(true);
    expect(cleared.body.flags.map((f: { id: string }) => f.id)).not.toContain(flagId);
  });

  it("photos can be moved between slots, but only this visit's photos", async () => {
    const id = await visit();
    const ok = await patch(id, HAK, { value: { [slot(HAK)]: ["hak.jpg", "roof.jpg"] } });
    expect(ok.status).toBe(200);
    expect(ok.body.items[HAK].value).toEqual({ [slot(HAK)]: ["hak.jpg", "roof.jpg"] });
    expect((await patch(id, HAK, { value: { [slot(HAK)]: ["someone-elses.jpg"] } })).status).toBe(400);
  });

  it("any signed-in member may edit (shared access); signed out → 401", async () => {
    const id = await visit();
    expect((await patch(id, REPLACEMENT, { value: YES }, "ben")).status).toBe(200);
    expect((await request(t.app).patch(`/api/visits/${id}/items/${REPLACEMENT}`).send({ value: YES })).status).toBe(401);
  });
});

describe("PATCH bad input", () => {
  it("400 for values that don't fit, signatures, and too many/too long flag ids; 404 for unknown visit or item", async () => {
    const id = await visit();
    expect((await patch(id, REPLACEMENT, { value: "not-a-part" })).status).toBe(400);
    expect((await patch(id, REPLACEMENT, { value: [YES] })).status).toBe(400);
    expect((await patch(id, REPLACEMENT, {})).status).toBe(400); // value is required
    expect((await patch(id, PASSAGE, { value: "x".repeat(4001) })).status).toBe(400);
    expect((await patch(id, SIGNATURE, { value: null })).status).toBe(400);
    expect((await patch(id, REPLACEMENT, { value: YES, note: "x".repeat(2001) })).status).toBe(400);
    expect((await patch(id, REPLACEMENT, { value: YES, resolveFlagIds: Array.from({ length: 51 }, (_, i) => `f${i}`) })).status).toBe(400);
    expect((await patch(id, REPLACEMENT, { value: YES, resolveFlagIds: ["x".repeat(201)] })).status).toBe(400);
    expect((await patch(id, "no-such-item", { value: null })).status).toBe(404);
    expect((await patch("00000000-0000-4000-8000-000000000000", REPLACEMENT, { value: YES })).status).toBe(404);
    expect((await patch("not-a-uuid", REPLACEMENT, { value: YES })).status).toBe(404);
    expect(await count("SELECT count(*)::int n FROM overrides")).toBe(0);
  });
});
