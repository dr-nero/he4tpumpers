import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { env } from "../src/env.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { drain } from "../src/jobs/runner.js";
import { normalizeAudioForGemini, transcribeAudioWithFallback } from "../src/pipeline/audio_transcribe.js";
import { onsiteRoutes } from "../src/routes/onsite.js";
import { exampleChecklist } from "../src/visits/checklist.js";
import { setup } from "./helpers.js";

// Real IDs from fixtures/reonic/checklist/checklist.example.en.json
const METER_PHOTOS = "9b1143a1-f60c-4c6a-8344-c20a9f6817ee";
const METER_SLOT = exampleChecklist.byId.get(METER_PHOTOS)!.parts[0]!.id;
const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de";
const REPLACEMENT_YES = "b174a574-ffc1-40ec-9b8d-82e9fa590dd1";
const HAK_ITEM = "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287";
const PASSAGE_ITEM = "4de79312-09c1-4786-af04-56ff91d32a12";
const CONSULTANT_SIG = "e0d8bd3b-0d3e-4a17-b804-9d4e11145ecd"; // signingPersonType: "User"
const CUSTOMER_SIG = "44085697-ac56-4715-9bed-c58b9f3d4d1e"; // signingPersonType: "Customer"
const ALL_USER_SIG_IDS = [
  "e0d8bd3b-0d3e-4a17-b804-9d4e11145ecd",
  "b14c6c6c-7d71-40de-8909-6c2b4ff99954",
  "68c09b71-848e-4ce9-aa6e-0ef8574accba",
  "b410e00a-2258-4c9b-b1a6-9a1f691150fe",
  "11344ad3-ca3c-4a8e-b027-a62e2f5d6549",
  "a49dbd1c-c3b1-4a27-a88f-fb47e616b0e3",
];

const minimalJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const SAMPLE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SAMPLE_SVG_DATA_URI = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>";

async function makeDarkJpeg(): Promise<Buffer> {
  return sharp({
    create: { width: 120, height: 120, channels: 3, background: { r: 8, g: 8, b: 8 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
}

async function makeSharpJpeg(): Promise<Buffer> {
  // High-contrast checkerboard so sharpness and brightness easily pass quickCheck.
  const w = 128;
  const h = 128;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bright = ((Math.floor(x / 8) + Math.floor(y / 8)) % 2) === 0;
      const v = bright ? 200 : 60;
      const idx = (y * w + x) * 3;
      raw[idx] = v;
      raw[idx + 1] = v;
      raw[idx + 2] = v;
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

const fakePipeline: Pipeline = {
  models: ["fake-gemini-4"],
  parseTranscript: async () => [],
  analyzePhoto: async ({ file }) => {
    if (file.includes("meter")) {
      return {
        analysis: {
          file,
          qualityOk: true,
          qualityIssues: [],
          assignedItemId: METER_PHOTOS,
          assignedPartId: METER_SLOT,
          detectedCategory: "meter_cabinet",
          observations: ["Outdated screw-fuse cabinet"],
          hazardsDetected: ["outdated_meter_cabinet_screw_fuses"],
          confidence: 0.92,
        },
        facts: [
          {
            fieldHint: REPLACEMENT,
            value: REPLACEMENT_YES,
            confidence: 0.9,
            source: "photo",
            evidenceRef: { type: "photo", file, caption: "screw fuses visible" },
          },
        ],
      };
    }
    return {
      analysis: {
        file,
        qualityOk: true,
        qualityIssues: [],
        assignedItemId: null,
        assignedPartId: null,
        detectedCategory: "general",
        observations: ["Site overview"],
        hazardsDetected: [],
        confidence: 0.8,
      },
      facts: [],
    };
  },
};

describe("/onsite serves the built Live On-Site Interview Webapp", () => {
  const dist = mkdtempSync(path.join(os.tmpdir(), "onsite-dist-"));
  writeFileSync(path.join(dist, "index.html"), "<html><head><title>onsite</title></head><body></body></html>");
  mkdirSync(path.join(dist, "assets"));
  writeFileSync(path.join(dist, "assets", "app.js"), "console.log('ok');");
  const app = express().use("/onsite", onsiteRoutes(dist));

  afterAll(async () => {
    await rm(dist, { recursive: true, force: true });
  });

  it("redirects /onsite to /onsite/ preserving query string and injects XSS-safe config", async () => {
    const redir = await request(app).get("/onsite?user=ben&visit=abc-123&new=1");
    expect(redir.status).toBe(302);
    expect(redir.headers.location).toBe("/onsite/?user=ben&visit=abc-123&new=1");

    const page = await request(app).get("/onsite/?user=ben&visit=abc-123&new=1");
    expect(page.status).toBe(200);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.text).toContain(
      '<head><script>window.__REONIC_ONSITE__={"base":"","user":"ben","visitId":"abc-123","newVisit":true}</script>',
    );

    const xss = await request(app).get("/onsite/?user=%3C/script%3E&visit=%3Cimg%3E");
    expect(xss.status).toBe(200);
    expect(xss.text).toContain('window.__REONIC_ONSITE__={"base":"","user":"anna"}');
    expect(xss.text).not.toContain("<img");

    expect((await request(app).get("/onsite/assets/app.js")).status).toBe(200);
  });

  it("returns 404 cleanly when dist folder is missing", async () => {
    const res = await request(express().use("/onsite", onsiteRoutes(path.join(dist, "missing")))).get("/onsite/");
    expect(res.status).toBe(404);
  });
});

describe("Live On-Site Interview backend APIs", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  let darkJpeg: Buffer;
  let sharpJpeg: Buffer;

  beforeAll(async () => {
    t = await setup();
    [darkJpeg, sharpJpeg] = await Promise.all([makeDarkJpeg(), makeSharpJpeg()]);
    await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  });

  afterAll(async () => {
    await t.db.close();
    await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await t.db.query("DELETE FROM visits");
    await t.db.query("DELETE FROM jobs");
  });

  it("POST /api/visits with metadata + PATCH /api/visits/:id updates consent, finalized status, tags, and list/audit responses", async () => {
    const createRes = await t.as("anna").post("/api/visits", {
      customerName: "Family Becker",
      siteAddress: "Sonnenweg 14, 80331 Munich",
      customerPhone: "+49 170 5551234",
      customerEmail: "becker@example.de",
      projectTags: ["PV", "Heat Pump", "Wallbox"],
      recordingConsent: false,
    });
    expect(createRes.status).toBe(201);
    const visitId = createRes.body.visitId as string;

    // GET /api/visits/:id stays strictly contract-compliant and uses customerName
    const classic = await t.as("anna").get(`/api/visits/${visitId}`);
    expect(classic.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(classic.body);
    expect(classic.body.checklistName).toBe("Family Becker");

    // PATCH recordingConsent -> true populates consentRecordedAt; status -> finalized populates finalizedAt
    const patch1 = await t.as("anna").patch(`/api/visits/${visitId}`, {
      recordingConsent: true,
      plannerNote: "Confirm 3x63A HAK fuse before finalizing quote.",
      projectTags: ["PV", "Heat Pump"],
      status: "review",
    });
    expect(patch1.status).toBe(200);
    expect(patch1.body).toMatchObject({
      visitId,
      customerName: "Family Becker",
      siteAddress: "Sonnenweg 14, 80331 Munich",
      customerPhone: "+49 170 5551234",
      customerEmail: "becker@example.de",
      projectTags: ["PV", "Heat Pump"],
      status: "review",
      recordingConsent: true,
      plannerNote: "Confirm 3x63A HAK fuse before finalizing quote.",
      finalizedAt: null,
    });
    expect(typeof patch1.body.consentRecordedAt).toBe("string");

    const patch2 = await t.as("anna").patch(`/api/visits/${visitId}`, {
      status: "finalized",
    });
    expect(patch2.status).toBe(200);
    expect(patch2.body.status).toBe("finalized");
    expect(typeof patch2.body.finalizedAt).toBe("string");
    expect(patch2.body.consentRecordedAt).toBe(patch1.body.consentRecordedAt);

    // Invalid status -> 400
    expect((await t.as("anna").patch(`/api/visits/${visitId}`, { status: "bogus" })).status).toBe(400);
    expect((await t.as("anna").patch("/api/visits/00000000-0000-4000-8000-000000000000", { status: "review" })).status).toBe(404);

    // GET /api/visits returns additive metadata fields
    const listRes = await t.as("anna").get("/api/visits");
    expect(listRes.status).toBe(200);
    expect(listRes.body.visits[0]).toMatchObject({
      visitId,
      customerName: "Family Becker",
      siteAddress: "Sonnenweg 14, 80331 Munich",
      customerPhone: "+49 170 5551234",
      projectTags: ["PV", "Heat Pump"],
      status: "finalized",
      recordingConsent: true,
      plannerNote: "Confirm 3x63A HAK fuse before finalizing quote.",
      signatureCount: 0,
    });

    // POST transcript/segments preserves optional meetingName
    const vMeeting = (await t.as("anna").post("/api/visits")).body.visitId as string;
    const chunkRes = await t.as("anna").post(`/api/visits/${vMeeting}/transcript/segments`, {
      meetingName: "On-Site Live Transcript",
      segments: [{ timeSeconds: 1, speaker: "Consultant", text: "Checking roof pitch." }],
    });
    expect(chunkRes.status).toBe(202);
    expect((await t.as("anna").get(`/api/visits/${vMeeting}`)).body.checklistName).toBe("On-Site Live Transcript");
  });

  it("GET /api/visits/:id/live returns pendingPhotos BEFORE analysis, live guidance priorities, and hides conditional items", async () => {
    const visitId = (await t.as("anna").post("/api/visits", { customerName: "Live Demo House" })).body.visitId as string;

    // Upload one dark (fails quickCheck) and one sharp meter cabinet photo
    const up = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", darkJpeg, { filename: "dark_basement.jpg", contentType: "image/jpeg" })
      .attach("photos", sharpJpeg, { filename: "meter_cabinet.jpg", contentType: "image/jpeg" });
    expect(up.status).toBe(202);

    // Backward-compat: classic GET /api/visits/:id MUST keep photos: {} before analysis
    const classicBefore = await t.as("anna").get(`/api/visits/${visitId}`);
    expect(classicBefore.body.photos).toEqual({});

    // Live snapshot BEFORE Gemini runs shows pendingPhotos, quickCheck retake, missing HAK high priority, passage high priority
    const liveBefore = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(liveBefore.status).toBe(200);
    expect(liveBefore.body.meta.customerName).toBe("Live Demo House");
    expect(liveBefore.body.checklist.blocks.length).toBeGreaterThanOrEqual(4);
    expect(liveBefore.body.pendingPhotos).toHaveLength(2);
    expect(liveBefore.body.pendingPhotos.every((p: { analyzed: boolean }) => p.analyzed === false)).toBe(true);
    expect(liveBefore.body.jobs).toMatchObject({ queued: 2, running: 0, done: 0, failed: 0 });

    const darkEntry = liveBefore.body.pendingPhotos.find((p: { filename: string }) => p.filename === "dark_basement.jpg");
    expect(darkEntry.quickCheck.ok).toBe(false);
    expect(darkEntry.quickCheck.problems).toContain("too_dark");
    expect(darkEntry.retake.needed).toBe(true);

    // Live guidance surfaces dark retake immediately + missing HAK photo prioritized high + narrowest passage prioritized high
    expect(liveBefore.body.guidance.retakePhotos).toHaveLength(1);
    expect(liveBefore.body.guidance.retakePhotos[0]).toMatchObject({
      filename: "dark_basement.jpg",
      reasons: expect.arrayContaining(["too_dark"]),
    });
    expect(liveBefore.body.guidance.missingPhotos[0]).toMatchObject({
      itemId: HAK_ITEM,
      priority: "high",
    });
    expect(liveBefore.body.guidance.askNext[0]).toMatchObject({
      itemId: PASSAGE_ITEM,
      priority: "high",
    });
    expect(liveBefore.body.guidance.unsignedRoles).toEqual(["User", "Customer"]);
    expect(liveBefore.body.guidance.counts.retakes).toBe(1);
    expect(liveBefore.body.guidance.counts.highRisks).toBeGreaterThanOrEqual(1); // missing HAK

    // Drain jobs -> meter cabinet hazard appears in highRisks with EUR cost range
    await drain({ db: t.db, handlers, pipeline: fakePipeline });
    const liveAfter = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(liveAfter.status).toBe(200);
    expect(liveAfter.body.jobs).toMatchObject({ queued: 0, done: 2, failed: 0 });
    const meterRisk = liveAfter.body.guidance.highRisks.find((r: { flagId: string }) =>
      r.flagId.includes("flag-meter-cabinet-"),
    );
    expect(meterRisk).toBeDefined();
    expect(meterRisk.costRange).toEqual({ minEur: 2500, maxEur: 4500 });

    // Conditional checklist: hidden items must NOT appear in guidance.askNext or guidance.missingPhotos
    const condChecklist = JSON.parse(
      readFileSync(path.resolve("fixtures/synthetic_checklists/conditional_pv_hp_checklist.json"), "utf8"),
    );
    const condId = (await t.as("anna").post("/api/visits", { checklistType: "h360Offer", checklist: condChecklist })).body
      .visitId as string;
    const SCOPE = "c1000000-0000-4000-8000-000000000002";
    const SOLAR_PV = "p1000000-0000-4000-8000-000000000001";
    const HIDDEN_HP_PASSAGE = "c3000000-0000-4000-8000-000000000002";
    await t.as("anna").patch(`/api/visits/${condId}/items/${SCOPE}`, { value: [SOLAR_PV] });
    const condLive = await t.as("anna").get(`/api/visits/${condId}/live`);
    expect(condLive.status).toBe(200);
    expect(condLive.body.guidance.askNext.some((q: { itemId: string }) => q.itemId === HIDDEN_HP_PASSAGE)).toBe(false);
  });

  it("POST /api/visits/:id/photos?autoRename=true disambiguates duplicates while default still returns 409; DELETE cascades facts", async () => {
    const visitId = (await t.as("anna").post("/api/visits")).body.visitId as string;

    // Upload initial camera.jpg
    const first = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", minimalJpeg, { filename: "camera.jpg", contentType: "image/jpeg" });
    expect(first.status).toBe(202);
    expect(first.body.photos[0].filename).toBe("camera.jpg");

    // Without autoRename -> 409 duplicate_filename
    const dupDefault = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", minimalJpeg, { filename: "camera.jpg", contentType: "image/jpeg" });
    expect(dupDefault.status).toBe(409);
    expect(dupDefault.body.error.code).toBe("duplicate_filename");

    // With ?autoRename=true (including duplicate inside the same batch) -> camera_2.jpg & camera_3.jpg
    const renamed = await request(t.app)
      .post(`/api/visits/${visitId}/photos?autoRename=true`)
      .set("x-user-id", "anna")
      .attach("photos", minimalJpeg, { filename: "camera.jpg", contentType: "image/jpeg" })
      .attach("photos", minimalJpeg, { filename: "camera.jpg", contentType: "image/jpeg" });
    expect(renamed.status).toBe(202);
    expect(renamed.body.photos.map((p: { filename: string }) => p.filename)).toEqual(["camera_2.jpg", "camera_3.jpg"]);

    // Upload a meter photo, analyze it to generate facts, then DELETE it -> facts cascade away
    const meterUp = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", sharpJpeg, { filename: "meter_delete_test.jpg", contentType: "image/jpeg" });
    const meterPhotoId = meterUp.body.photoIds[0] as string;
    await drain({ db: t.db, handlers, pipeline: fakePipeline });

    const factsBefore = (
      await t.db.query<{ n: number }>("SELECT count(*)::int AS n FROM facts WHERE photo_id = $1", [meterPhotoId])
    ).rows[0]!.n;
    expect(factsBefore).toBe(1);

    // Wrong visit -> 404
    const otherVisit = (await t.as("anna").post("/api/visits")).body.visitId as string;
    expect(
      (await request(t.app).delete(`/api/visits/${otherVisit}/photos/${meterPhotoId}`).set("x-user-id", "anna")).status,
    ).toBe(404);

    // Correct visit -> 200 and cascades facts
    const delRes = await request(t.app)
      .delete(`/api/visits/${visitId}/photos/${meterPhotoId}`)
      .set("x-user-id", "anna");
    expect(delRes.status).toBe(200);
    expect(delRes.body).toEqual({ deleted: true, photoId: meterPhotoId });

    const factsAfter = (
      await t.db.query<{ n: number }>("SELECT count(*)::int AS n FROM facts WHERE photo_id = $1", [meterPhotoId])
    ).rows[0]!.n;
    expect(factsAfter).toBe(0);
  });

  it("POST/GET/DELETE /api/visits/:id/signatures persists Consultant & Homeowner signatures and validates inputs", async () => {
    const visitId = (await t.as("anna").post("/api/visits")).body.visitId as string;

    // PATCH on a Signature item MUST remain 400 not_overridable
    const patchSig = await t.as("anna").patch(`/api/visits/${visitId}/items/${CONSULTANT_SIG}`, { value: null });
    expect(patchSig.status).toBe(400);
    expect(patchSig.body.error.code).toBe("not_overridable");

    // Non-Signature item -> 400
    const badItem = await t.as("anna").post(`/api/visits/${visitId}/signatures`, {
      signatures: [
        { itemId: REPLACEMENT, signerRole: "User", signerName: "Anna", signatureData: SAMPLE_PNG_DATA_URI },
      ],
    });
    expect(badItem.status).toBe(400);
    expect(badItem.body.error.code).toBe("invalid_signature_item");

    // Invalid data URI -> 400
    const badUri = await t.as("anna").post(`/api/visits/${visitId}/signatures`, {
      signatures: [
        { itemId: CONSULTANT_SIG, signerRole: "User", signerName: "Anna", signatureData: "javascript:alert(1)" },
      ],
    });
    expect(badUri.status).toBe(400);

    // Valid Consultant + Homeowner signatures
    const saveRes = await t.as("anna").post(`/api/visits/${visitId}/signatures`, {
      signatures: [
        { itemId: CONSULTANT_SIG, signerRole: "User", signerName: "Anna Weber", signatureData: SAMPLE_PNG_DATA_URI },
        { itemId: CUSTOMER_SIG, signerRole: "Customer", signerName: "Max Becker", signatureData: SAMPLE_SVG_DATA_URI },
      ],
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.signatures).toHaveLength(2);
    expect(saveRes.body.signatures.map((s: { signerRole: string }) => s.signerRole).sort()).toEqual(["Customer", "User"]);

    // Customer role is now completely signed -> unsignedRoles only lists "User" (other User segments remain)
    const liveMid = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(liveMid.body.guidance.unsignedRoles).toEqual(["User"]);

    // Sign remaining User signature items -> unsignedRoles becomes []
    await t.as("anna").post(`/api/visits/${visitId}/signatures`, {
      signatures: ALL_USER_SIG_IDS.map((itemId) => ({
        itemId,
        signerRole: "User" as const,
        signerName: "Anna Weber",
        signatureData: SAMPLE_PNG_DATA_URI,
      })),
    });
    const liveSigned = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(liveSigned.body.guidance.unsignedRoles).toEqual([]);

    // GET /api/visits/:id/signatures
    const getSigs = await t.as("anna").get(`/api/visits/${visitId}/signatures`);
    expect(getSigs.status).toBe(200);
    expect(getSigs.body.signatures).toHaveLength(ALL_USER_SIG_IDS.length + 1);

    // Audit includes signatures + timeline signed events
    const audit = await t.as("anna").get(`/api/visits/${visitId}/audit`);
    expect(audit.status).toBe(200);
    expect(audit.body.signatures).toHaveLength(ALL_USER_SIG_IDS.length + 1);
    expect(audit.body.timeline.some((e: { kind: string }) => e.kind === "signed")).toBe(true);

    // DELETE one signature -> Customer becomes unsigned again
    const delSig = await request(t.app)
      .delete(`/api/visits/${visitId}/signatures/${CUSTOMER_SIG}`)
      .set("x-user-id", "anna");
    expect(delSig.status).toBe(200);
    expect(delSig.body).toEqual({ deleted: true, itemId: CUSTOMER_SIG });

    const liveAfterDel = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(liveAfterDel.body.guidance.unsignedRoles).toEqual(["Customer"]);
  });

  it("POST /api/visits/:id/retry-failed-jobs lets a regular member re-queue failed jobs", async () => {
    const visitId = (await t.as("anna").post("/api/visits")).body.visitId as string;
    await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", sharpJpeg, { filename: "meter_retry.jpg", contentType: "image/jpeg" });

    // Force job into failed state
    await t.db.query(
      "UPDATE jobs SET status = 'failed', attempts = 5, last_error = 'transient_503' WHERE visit_id = $1",
      [visitId],
    );

    const beforeLive = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(beforeLive.body.jobs.failed).toBe(1);
    expect(beforeLive.body.jobs.recentFailed[0].lastError).toBe("transient_503");

    // Non-admin member ("anna") retries failed jobs
    const retryRes = await t.as("anna").post(`/api/visits/${visitId}/retry-failed-jobs`);
    expect(retryRes.status).toBe(200);
    expect(retryRes.body).toEqual({ visitId, retriedCount: 1 });

    const jobRow = (
      await t.db.query<{ status: string; attempts: number; last_error: string | null }>(
        "SELECT status, attempts, last_error FROM jobs WHERE visit_id = $1",
        [visitId],
      )
    ).rows[0]!;
    expect(jobRow).toEqual({ status: "queued", attempts: 0, last_error: null });

    // Draining succeeds now
    expect(await drain({ db: t.db, handlers, pipeline: fakePipeline })).toBe(1);
    const afterLive = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(afterLive.body.jobs).toMatchObject({ queued: 0, done: 1, failed: 0 });
  });

  it("GET/DELETE /api/visits/:id/upload-links manages magic links and public upload returns photos[].quickCheck", async () => {
    const visitId = (await t.as("anna").post("/api/visits")).body.visitId as string;
    const created = await t.as("anna").post(`/api/visits/${visitId}/upload-links`, {
      requestedInfo: "Close-up photo of HAK box",
      maxFiles: 3,
    });
    expect(created.status).toBe(201);
    const { tokenId, token } = created.body as { tokenId: string; token: string };

    // GET upload-links lists link without ever exposing token_hash
    const listLinks = await t.as("anna").get(`/api/visits/${visitId}/upload-links`);
    expect(listLinks.status).toBe(200);
    expect(listLinks.body.uploadLinks).toHaveLength(1);
    expect(listLinks.body.uploadLinks[0]).toMatchObject({
      id: tokenId,
      requestedInfo: "Close-up photo of HAK box",
      maxFiles: 3,
      filesUploaded: 0,
      remainingFiles: 3,
      revoked: false,
    });
    expect(listLinks.body.uploadLinks[0]).not.toHaveProperty("token_hash");
    expect(listLinks.body.uploadLinks[0]).not.toHaveProperty("tokenHash");

    // Public homeowner upload returns photos[].quickCheck alongside visitId, photoIds, remainingFiles
    const pubUpload = await request(t.app)
      .post(`/public/upload/${token}/photos`)
      .attach("photos", darkJpeg, { filename: "homeowner_dark_hak.jpg", contentType: "image/jpeg" });
    expect(pubUpload.status).toBe(202);
    expect(pubUpload.body.remainingFiles).toBe(2);
    expect(pubUpload.body.photos).toHaveLength(1);
    expect(pubUpload.body.photos[0]).toMatchObject({
      photoId: pubUpload.body.photoIds[0],
      filename: "homeowner_dark_hak.jpg",
      quickCheck: {
        ok: false,
        problems: expect.arrayContaining(["too_dark"]),
      },
    });

    // Live snapshot shows active upload link with updated remainingFiles
    const liveWithLink = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(liveWithLink.body.uploadLinks).toHaveLength(1);
    expect(liveWithLink.body.uploadLinks[0].remainingFiles).toBe(2);

    // Revoke magic link via DELETE
    const delLink = await request(t.app)
      .delete(`/api/visits/${visitId}/upload-links/${tokenId}`)
      .set("x-user-id", "anna");
    expect(delLink.status).toBe(200);
    expect(delLink.body).toEqual({ revoked: true, tokenId });

    // Revoked link is rejected with 410 and omitted from active live snapshot uploadLinks
    expect((await request(t.app).get(`/public/upload/${token}/info`)).status).toBe(410);
    const liveRevoked = await t.as("anna").get(`/api/visits/${visitId}/live`);
    expect(liveRevoked.body.uploadLinks).toHaveLength(0);
  });

  it("GET /api/visits/:id/events streams text/event-stream with initial and live-updated snapshot events", async () => {
    const visitId = (await t.as("anna").post("/api/visits", { customerName: "SSE Initial" })).body.visitId as string;

    // Unknown visit -> 404 JSON
    expect((await t.as("anna").get("/api/visits/00000000-0000-4000-8000-000000000000/events")).status).toBe(404);

    const server = http.createServer(t.app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const ctrl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/visits/${visitId}/events`, {
        headers: { "x-user-id": "anna" },
        signal: ctrl.signal,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const snapshots: Array<{ meta: { customerName: string } }> = [];

      const readUntilSnapshots = async (count: number) => {
        const deadline = Date.now() + 4000;
        while (snapshots.length < count && Date.now() < deadline) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split("\n\n");
          buf = frames.pop() ?? "";
          for (const frame of frames) {
            if (!frame.includes("event: snapshot")) continue;
            const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
            if (dataLine) snapshots.push(JSON.parse(dataLine.slice(6)));
          }
        }
      };

      // 1. Initial snapshot arrives immediately
      await readUntilSnapshots(1);
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]!.meta.customerName).toBe("SSE Initial");

      // 2. Trigger metadata mutation -> debounced snapshot push arrives over SSE
      await t.as("anna").patch(`/api/visits/${visitId}`, { customerName: "SSE Updated" });
      await readUntilSnapshots(2);
      expect(snapshots).toHaveLength(2);
      expect(snapshots[1]!.meta.customerName).toBe("SSE Updated");

      ctrl.abort();
      await reader.cancel().catch(() => {});
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("transcribeAudioWithFallback returns unconfigured when both Gradium and Gemini keys are absent and normalizes PCM", async () => {
    const res = await transcribeAudioWithFallback({
      audioBuffer: Buffer.alloc(32),
      filename: "note.wav",
      gradium: { apiKey: "" },
      geminiApiKey: "",
    });
    expect(res).toEqual({ text: "", segments: [], evidence: [], provider: "unconfigured" });

    const pcmWrapped = normalizeAudioForGemini(Buffer.from([1, 2, 3, 4]), "clip.pcm", "audio/pcm");
    expect(pcmWrapped.mimeType).toBe("audio/wav");
    expect(pcmWrapped.buffer.toString("ascii", 0, 4)).toBe("RIFF");
  });
});
