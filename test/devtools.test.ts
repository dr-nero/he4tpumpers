import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../src/env.js";
import { FAKE_IDS, fakePipeline } from "../src/jobs/fakePipeline.js";
import { handlers } from "../src/jobs/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { setup } from "./helpers.js";

// Backend pieces behind public/dev.html: shared fake pipeline, photo file endpoint, displayValue.
let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.db.close(); await rm(env.UPLOAD_DIR, { recursive: true, force: true }); });

const OLD_CABINET = "Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg"; // image_catalog.json: old meter cabinet, screw fuses
const cabinetBytes = readFileSync(path.resolve("fixtures/reonic/images", OLD_CABINET));
const transcript1 = JSON.parse(readFileSync(path.resolve("fixtures/reonic/transcripts/transcript-1.json"), "utf8"));

async function processedVisit() {
  const id = (await t.as("anna").post("/api/visits")).body.visitId as string;
  await t.as("anna").post(`/api/visits/${id}/transcript`, transcript1);
  await request(t.app).post(`/api/visits/${id}/photos`).set("x-user-id", "anna")
    .attach("photos", cabinetBytes, { filename: OLD_CABINET, contentType: "image/jpeg" });
  await drain({ db: t.db, handlers, pipeline: fakePipeline() });
  return id;
}

describe("dev tooling", () => {
  it("fake pipeline: a real fixture photo is sorted via image_catalog.json and raises the meter cabinet flag", async () => {
    const body = (await t.as("anna").get(`/api/visits/${await processedVisit()}`)).body;
    expect(body.processingStatus).toBe("completed");
    expect(body.photos[OLD_CABINET]).toMatchObject({ assignedItemId: FAKE_IDS.METER_PHOTOS, hazardsDetected: ["outdated_meter_cabinet_screw_fuses"] });
    expect(body.flags[0]).toMatchObject({ id: `flag-meter-cabinet-${OLD_CABINET}`, level: "high" });
    // fake transcript answers quote the segments of transcript-1 that really contain them
    expect(body.items[FAKE_IDS.TILE].evidence[0]).toMatchObject({ type: "transcript", segmentIndex: 211, quote: transcript1.segments[211].text });
    expect(body.items[FAKE_IDS.SYSTEM_SIZE].evidence[0]).toMatchObject({ segmentIndex: 222 });
    expect(body.items[FAKE_IDS.SYSTEM_SIZE].note).toBeUndefined(); // quote check passed
  });

  it("items carry option labels in displayValue", async () => {
    const body = (await t.as("anna").get(`/api/visits/${await processedVisit()}`)).body;
    expect(body.items[FAKE_IDS.REPLACEMENT].displayValue).toBe("Yes");
    expect(body.items[FAKE_IDS.HOT_WATER].displayValue).toEqual(["Hot water storage tank"]);
  });

  it("photo file endpoint serves this visit's photo by filename; unknown file or visit → 404", async () => {
    const id = await processedVisit();
    const ok = await t.as("anna").get(`/api/visits/${id}/photos/${OLD_CABINET}/file`);
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.compare(ok.body as Buffer, cabinetBytes)).toBe(0);
    expect((await t.as("anna").get(`/api/visits/${id}/photos/nope.jpg/file`)).status).toBe(404);
    expect((await t.as("anna").get(`/api/visits/${id}/photos/..%2F..%2F.env/file`)).status).toBe(404);
    expect((await request(t.app).get(`/api/visits/${id}/photos/${OLD_CABINET}/file`)).status).toBe(401);
  });

  it("an override with an empty value counts as missing, not filled", async () => {
    const id = await processedVisit();
    const res = await t.as("anna").patch(`/api/visits/${id}/items/${FAKE_IDS.HAK}`, { value: {} });
    expect(res.body.items[FAKE_IDS.HAK]).toMatchObject({ status: "missing", userOverridden: true });
  });
});
