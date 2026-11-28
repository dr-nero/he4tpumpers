import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { env } from "../src/env.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { enqueue } from "../src/jobs/queue.js";
import { drain } from "../src/jobs/runner.js";
import { exampleChecklist } from "../src/visits/checklist.js";
import { setup } from "./helpers.js";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); await rm(env.UPLOAD_DIR, { recursive: true, force: true }); });
afterAll(async () => { await t.db.close(); await rm(env.UPLOAD_DIR, { recursive: true, force: true }); });
beforeEach(async () => { await t.db.query("DELETE FROM visits"); await t.db.query("DELETE FROM jobs"); });

// Real ids from the example checklist
const METER_PHOTOS = "9b1143a1-f60c-4c6a-8344-c20a9f6817ee"; // Image "Photos of the meter cabinet"
const METER_SLOT = exampleChecklist.byId.get(METER_PHOTOS)!.parts[0]!.id;
const ROOF_TILE_PHOTO = "8386b490-4831-4fd2-b8b1-2b2029872d15";
const ROOF_TILE_SLOT = exampleChecklist.byId.get(ROOF_TILE_PHOTO)!.parts[0]!.id;
const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de"; // Radio "Meter cabinet replacement"
const YES = "b174a574-ffc1-40ec-9b8d-82e9fa590dd1";

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

const base = { qualityOk: true, qualityIssues: [], detectedCategory: "x", observations: [], hazardsDetected: [], confidence: 0.8 };
/** Fake photo step: the answer depends on the filename. */
const fake: Pipeline = {
  models: ["fake"],
  parseTranscript: async () => [],
  analyzePhoto: async ({ file }) => {
    if (file.includes("meter_cabinet")) return {
      analysis: { ...base, file, assignedItemId: METER_PHOTOS, assignedPartId: METER_SLOT,
        detectedCategory: "meter_cabinet", observations: ["screw fuses"], hazardsDetected: ["outdated_meter_cabinet_screw_fuses"] },
      facts: [{ fieldHint: REPLACEMENT, value: YES, confidence: 0.85, source: "photo", evidenceRef: { type: "photo", file: "made-up.jpg", caption: "screw fuses" } }],
    };
    if (file.includes("roof")) return {
      analysis: { ...base, file, assignedItemId: ROOF_TILE_PHOTO, assignedPartId: ROOF_TILE_SLOT, qualityOk: false, qualityIssues: ["blurry"] },
      facts: [],
    };
    // A slot that doesn't exist in the checklist
    return { analysis: { ...base, file, assignedItemId: "nope", assignedPartId: "nope" }, facts: [] };
  },
};

const run = (p: Pipeline = fake) => drain({ db: t.db, handlers, pipeline: p });
const newVisit = async () => (await t.as("anna").post("/api/visits")).body.visitId as string;
const upload = (visitId: string, files: { name: string; data: Buffer; type: string }[], user = "anna") => {
  let req = request(t.app).post(`/api/visits/${visitId}/photos`).set("x-user-id", user);
  for (const f of files) req = req.attach("photos", f.data, { filename: f.name, contentType: f.type });
  return req;
};
const filesOnDisk = (visitId: string) => {
  const dir = path.join(env.UPLOAD_DIR, visitId);
  return existsSync(dir) ? readdirSync(dir).length : 0;
};
// The same tests run with PHOTO_STORE=disk (default) and PHOTO_STORE=db.
const DB_MODE = env.PHOTO_STORE === "db";
/** Stored copies of a visit's photos: files under UPLOAD_DIR (disk), or photo_blobs rows (db, with no temp file left). */
const storedPhotos = async (visitId: string) => {
  if (!DB_MODE) return filesOnDisk(visitId);
  expect(filesOnDisk(visitId)).toBe(0);
  return (await t.db.query<{ n: number }>(
    "SELECT count(*)::int n FROM photo_blobs b JOIN photos p ON p.id = b.photo_id WHERE p.visit_id = $1", [visitId])).rows[0]!.n;
};
const count = async (table: string) => (await t.db.query<{ n: number }>(`SELECT count(*)::int n FROM ${table}`)).rows[0]!.n;

describe("photos end to end", () => {
  it("upload → one job per photo → GET shows photos in slots, facts with photo evidence, flags", async () => {
    const id = await newVisit();
    const res = await upload(id, [
      { name: "13_meter_cabinet_old.jpg", data: jpeg, type: "image/jpeg" },
      { name: "05_roof.png", data: png, type: "image/png" },
    ]);
    expect(res.status).toBe(202);
    expect(res.body.photoIds).toHaveLength(2);
    expect(await storedPhotos(id)).toBe(2);

    const pending = (await t.as("anna").get(`/api/visits/${id}`)).body;
    expect(pending.processingStatus).toBe("processing");
    expect(pending.photos).toEqual({});

    expect(await run()).toBe(2);
    const body = (await t.as("anna").get(`/api/visits/${id}`)).body;
    SiteVisitCopilotResponseSchema.parse(body);
    expect(body.processingStatus).toBe("completed");
    expect(Object.keys(body.photos).sort()).toEqual(["05_roof.png", "13_meter_cabinet_old.jpg"]);
    expect(body.items[METER_PHOTOS]).toMatchObject({ status: "filled", value: { [METER_SLOT]: ["13_meter_cabinet_old.jpg"] } });
    expect(body.items[ROOF_TILE_PHOTO].value).toEqual({ [ROOF_TILE_SLOT]: ["05_roof.png"] });
    // Evidence always points at the real photo, not the file name the LLM returned
    expect(body.items[REPLACEMENT]).toMatchObject({
      status: "filled", value: YES, evidence: [{ type: "photo", file: "13_meter_cabinet_old.jpg", caption: "screw fuses" }],
    });
    const flagIds = body.flags.map((f: { id: string }) => f.id);
    expect(flagIds).toContain("flag-meter-cabinet-13_meter_cabinet_old.jpg");
    expect(flagIds).toContain("flag-quality-05_roof.png");
    expect(body.flags[0].level).toBe("high");
    expect(body.summary.readyForQuote).toBe(false);
  });

  it("a slot that isn't in the checklist becomes unassigned", async () => {
    const id = await newVisit();
    await upload(id, [{ name: "random.jpg", data: jpeg, type: "image/jpeg" }]);
    await run();
    const body = (await t.as("anna").get(`/api/visits/${id}`)).body;
    expect(body.photos["random.jpg"]).toMatchObject({ assignedItemId: null, assignedPartId: null });
  });

  it("re-running a photo job replaces its facts and keeps transcript facts", async () => {
    const id = await newVisit();
    const photoId = (await upload(id, [{ name: "13_meter_cabinet_old.jpg", data: jpeg, type: "image/jpeg" }])).body.photoIds[0];
    await t.db.query(
      `INSERT INTO facts (visit_id, item_id, value, source, evidence, confidence) VALUES ($1, $2, '"x"', 'transcript', '[]', 0.5)`,
      [id, "adf45a2f-3f33-4c4f-a737-c1ea25e40034"]);
    await run();
    await enqueue(t.db, "analyze_photo", { photoId }, { visitId: id, photoId }); // same job again
    await run();
    const rows = (await t.db.query<{ source: string; n: number }>(
      "SELECT source, count(*)::int n FROM facts GROUP BY source ORDER BY source")).rows;
    expect(rows).toEqual([{ source: "photo", n: 1 }, { source: "transcript", n: 1 }]);
  });

  it("a photo whose file (or blob) is gone fails permanently, without retries", async () => {
    const id = await newVisit();
    await upload(id, [{ name: "13_meter_cabinet_old.jpg", data: jpeg, type: "image/jpeg" }]);
    await rm(path.join(env.UPLOAD_DIR, id), { recursive: true, force: true });
    await t.db.query("DELETE FROM photo_blobs");
    await run();
    const job = (await t.db.query<{ status: string; attempts: number; last_error: string }>(
      "SELECT status, attempts, last_error FROM jobs WHERE visit_id = $1", [id])).rows[0];
    expect(job).toEqual({ status: "failed", attempts: 1, last_error: DB_MODE ? "photo_blob_missing" : "photo_file_missing" });
    expect((await t.as("anna").get(`/api/visits/${id}`)).body.processingStatus).toBe("failed");
  });
});

describe("photos: PHOTO_STORE=db", () => {
  // Cloud Run: the API and the worker don't share a disk, so the bytes must travel through Postgres.
  const store = env as { PHOTO_STORE: "disk" | "db" };
  let before: "disk" | "db";
  beforeAll(() => { before = store.PHOTO_STORE; store.PHOTO_STORE = "db"; });
  afterAll(() => { store.PHOTO_STORE = before; });

  it("upload stores the bytes in photo_blobs (no file left on disk); the job reads them and saves the analysis", async () => {
    const id = await newVisit();
    const res = await upload(id, [{ name: "13_meter_cabinet_old.jpg", data: jpeg, type: "image/jpeg" }]);
    expect(res.status).toBe(202);
    expect(filesOnDisk(id)).toBe(0);
    const blob = (await t.db.query<{ mime: string; bytes: Uint8Array }>("SELECT mime, bytes FROM photo_blobs")).rows;
    expect(blob).toHaveLength(1);
    expect(blob[0]!.mime).toBe("image/jpeg");
    expect(Buffer.from(blob[0]!.bytes).equals(jpeg)).toBe(true);

    let sentToLlm = "";
    await run({ ...fake, analyzePhoto: async (input) => { sentToLlm = input.base64Data; return fake.analyzePhoto(input); } });
    expect(sentToLlm).toBe(jpeg.toString("base64"));
    const body = (await t.as("anna").get(`/api/visits/${id}`)).body;
    expect(body.processingStatus).toBe("completed");
    expect(body.photos["13_meter_cabinet_old.jpg"]).toMatchObject({ assignedItemId: METER_PHOTOS, assignedPartId: METER_SLOT });

    const file = await t.as("anna").get(`/api/visits/${id}/photos/13_meter_cabinet_old.jpg/file`);
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.compare(file.body as Buffer, jpeg)).toBe(0);

    await t.db.query("DELETE FROM visits WHERE id = $1", [id]);
    expect(await count("photo_blobs")).toBe(0); // removed with the photo
  });
});

describe("photos: bad input", () => {
  it("rejects non-jpeg/png types and fake content with 400, leaving nothing behind", async () => {
    const id = await newVisit();
    expect((await upload(id, [{ name: "a.gif", data: Buffer.from("GIF89a....."), type: "image/gif" }])).status).toBe(400);
    const fakeJpeg = await upload(id, [{ name: "b.jpg", data: Buffer.from("not really a jpeg"), type: "image/jpeg" }]);
    expect(fakeJpeg.status).toBe(400);
    expect(fakeJpeg.body.error.code).toBe("bad_file_type");
    expect(await storedPhotos(id)).toBe(0);
    expect(await count("photos")).toBe(0);
    expect(await count("jobs")).toBe(0);
  });

  it("duplicate filenames → 409, in one request or across requests", async () => {
    const id = await newVisit();
    const same = { name: "a.jpg", data: jpeg, type: "image/jpeg" };
    expect((await upload(id, [same, same])).status).toBe(409);
    expect((await upload(id, [same])).status).toBe(202);
    expect((await upload(id, [same])).status).toBe(409);
    expect(await count("photos")).toBe(1);
    expect(await storedPhotos(id)).toBe(1);
  });

  it("no files → 400; unknown visit → 404; signed out → 401", async () => {
    const id = await newVisit();
    expect((await t.as("anna").post(`/api/visits/${id}/photos`)).status).toBe(400);
    expect((await upload("00000000-0000-4000-8000-000000000000", [{ name: "a.jpg", data: jpeg, type: "image/jpeg" }])).status).toBe(404);
    expect((await request(t.app).post(`/api/visits/${id}/photos`).attach("photos", jpeg, "a.jpg")).status).toBe(401);
  });

  it("limit edges: exactly 10 MB → 202, 10 MB + 1 byte → 413; 20 files ok, 21 → 400", async () => {
    const id = await newVisit();
    const tenMb = Buffer.alloc(10 * 1024 * 1024, 1);
    tenMb[0] = 0xff;
    tenMb[1] = 0xd8;
    tenMb[2] = 0xff;
    const overTenMb = Buffer.concat([tenMb, Buffer.from([1])]);

    expect((await upload(id, [{ name: "exact10mb.jpg", data: tenMb, type: "image/jpeg" }])).status).toBe(202);
    expect((await upload(id, [{ name: "over10mb.jpg", data: overTenMb, type: "image/jpeg" }])).status).toBe(413);

    const id20 = await newVisit();
    const twenty = Array.from({ length: 20 }, (_, i) => ({ name: `p${i}.jpg`, data: jpeg, type: "image/jpeg" }));
    expect((await upload(id20, twenty)).status).toBe(202);

    const id21 = await newVisit();
    const twentyOne = Array.from({ length: 21 }, (_, i) => ({ name: `p${i}.jpg`, data: jpeg, type: "image/jpeg" }));
    expect((await upload(id21, twentyOne)).status).toBe(400);
  });
});
