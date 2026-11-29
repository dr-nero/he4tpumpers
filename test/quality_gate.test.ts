// Photo quality gate: the fast upload-time check (sharpness, brightness, glare) on synthetic images,
// the quickCheck in the POST photos response, and photos[*].retake in GET (quick check + Gemini's verdict).
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PhotoAnalysis } from "../shared/contract.types.js";
import { env } from "../src/env.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { drain } from "../src/jobs/runner.js";
import { judgePhoto, measurePhoto, quickCheckPhoto, retakeFor } from "../src/visits/quickCheck.js";
import { setup } from "./helpers.js";

/** A photo-like test image: 10 px blocks of random grey (lots of edges), deterministic. */
async function blocks(map: (v: number) => number = (v) => v): Promise<Buffer> {
  const w = 400, h = 300, px = Buffer.alloc(w * h * 3);
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const grid: number[] = Array.from({ length: (w / 10) * (h / 10) }, () => 30 + Math.floor(rand() * 190));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = map(grid[Math.floor(y / 10) * (w / 10) + Math.floor(x / 10)]!);
    px.fill(v, (y * w + x) * 3, (y * w + x) * 3 + 3);
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

let t: Awaited<ReturnType<typeof setup>>;
let good: Buffer, blurred: Buffer, dark: Buffer, overexposed: Buffer;
beforeAll(async () => {
  t = await setup(); // start the in-memory database before sharp allocates native memory (PGlite is picky on Windows)
  good = await blocks();
  blurred = await sharp(good).blur(10).jpeg({ quality: 90 }).toBuffer();
  dark = await blocks((v) => Math.round(v * 0.12));
  overexposed = await blocks((v) => 236 + Math.round((v / 255) * 19));
});

describe("quick check (plain code)", () => {
  it("a sharp, well-lit image passes; blurred, dark and overexposed copies fail with the right problem", async () => {
    expect(await quickCheckPhoto(good)).toMatchObject({ ok: true, problems: [], message: "" });
    expect(await quickCheckPhoto(blurred)).toMatchObject({ ok: false, problems: ["blurry"] });
    expect(await quickCheckPhoto(dark)).toMatchObject({ ok: false, problems: ["too_dark"] });
    expect(await quickCheckPhoto(overexposed)).toMatchObject({ ok: false, problems: ["overexposed"] });
    expect((await quickCheckPhoto(blurred)).message).toMatch(/^Please retake: the photo is blurry/);
  });

  it("real fixture photos pass; the synthetic dark and overexposed fixtures fail", async () => {
    const real = path.resolve("fixtures/reonic/images/Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg");
    expect((await quickCheckPhoto(real)).ok).toBe(true);
    expect((await quickCheckPhoto(path.resolve("fixtures/synthetic_images/boiler_room_too_dark.jpeg"))).problems).toContain("too_dark");
    expect((await quickCheckPhoto(path.resolve("fixtures/synthetic_images/meter_overexposed.jpeg"))).problems).toContain("overexposed");
  });

  it("strong glare without overall overexposure is reported as glare", () => {
    expect(judgePhoto({ sharpness: 900, brightness: 150, nearWhiteShare: 0.4 })).toEqual(["glare_reflection"]);
  });

  it("an image sharp can't read is not blocked (Gemini still checks it)", async () => {
    expect(await quickCheckPhoto(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))).toMatchObject({ ok: true, problems: [] });
  });

  it("measures in well under a second on a full-size fixture photo", async () => {
    const t0 = Date.now();
    await measurePhoto(readFileSync(path.resolve("fixtures/reonic/images/Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg")));
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("retake = quick check + Gemini", () => {
  const analysis = (qualityOk: boolean, qualityIssues: PhotoAnalysis["qualityIssues"] = []): PhotoAnalysis => ({
    file: "a.jpg", qualityOk, qualityIssues, assignedItemId: null, assignedPartId: null,
    detectedCategory: "x", observations: [], hazardsDetected: [], confidence: 0.9,
  });
  it("either source can ask for a retake; reasons are combined without duplicates", () => {
    expect(retakeFor(analysis(true), { ok: true, problems: [] })).toEqual({ needed: false, reasons: [], message: "" });
    expect(retakeFor(analysis(true), { ok: false, problems: ["blurry"] })).toMatchObject({ needed: true, reasons: ["blurry"] });
    expect(retakeFor(analysis(false, ["blurry", "glare_reflection"]), { ok: false, problems: ["blurry"] }))
      .toMatchObject({ needed: true, reasons: ["blurry", "glare_reflection"] });
    expect(retakeFor(analysis(false, ["cut_off"]), null)).toMatchObject({ needed: true, reasons: ["cut_off"], message: expect.stringMatching(/cut off/) });
    expect(retakeFor(analysis(false), null).message).toBe("Please retake this photo.");
  });
});

describe("quality gate through the API", () => {
  afterAll(async () => { await t.db.close(); await rm(env.UPLOAD_DIR, { recursive: true, force: true }); });

  it("POST returns quickCheck per photo right away; GET adds retake combining it with Gemini's verdict", async () => {
    const id = (await t.as("anna").post("/api/visits")).body.visitId as string;
    let req = request(t.app).post(`/api/visits/${id}/photos`).set("x-user-id", "anna");
    for (const [name, data] of [["good.jpg", good], ["blurred.jpg", blurred], ["dark.jpg", dark], ["glare.jpg", good]] as const)
      req = req.attach("photos", data, { filename: name, contentType: "image/jpeg" });
    const res = await req;
    expect(res.status).toBe(202);
    const byName = Object.fromEntries((res.body.photos as { filename: string; quickCheck: unknown }[]).map((p) => [p.filename, p.quickCheck]));
    expect(byName["good.jpg"]).toEqual({ ok: true, problems: [], message: "" });
    expect(byName["blurred.jpg"]).toMatchObject({ ok: false, problems: ["blurry"], message: expect.stringMatching(/blurry/) });
    expect(byName["dark.jpg"]).toMatchObject({ ok: false, problems: ["too_dark"] });

    // Gemini (fake) sees everything as fine, except a reflection on glare.jpg that the quick check can't see.
    const fake: Pipeline = {
      models: ["fake"], parseTranscript: async () => [],
      analyzePhoto: async ({ file }) => ({
        analysis: { file, qualityOk: file !== "glare.jpg", qualityIssues: file === "glare.jpg" ? ["glare_reflection"] : [],
          assignedItemId: null, assignedPartId: null, detectedCategory: "x", observations: [], hazardsDetected: [], confidence: 0.9 },
        facts: [],
      }),
    };
    await drain({ db: t.db, handlers, pipeline: fake });
    const photos = (await t.as("anna").get(`/api/visits/${id}`)).body.photos;
    expect(photos["good.jpg"].retake).toEqual({ needed: false, reasons: [], message: "" });
    expect(photos["blurred.jpg"].retake).toMatchObject({ needed: true, reasons: ["blurry"] }); // quick check only
    expect(photos["dark.jpg"].retake).toMatchObject({ needed: true, reasons: ["too_dark"] });
    expect(photos["glare.jpg"].retake).toMatchObject({ needed: true, reasons: ["glare_reflection"], message: expect.stringMatching(/glare/) });
  });
});
