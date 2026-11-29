import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { createApp } from "../src/app.js";
import { hashSecretToken } from "../src/auth.js";
import { createDb, type Db } from "../src/db.js";
import { env } from "../src/env.js";
import type { VonageClientLike } from "../src/integrations/vonage.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { drain } from "../src/jobs/runner.js";
import { exampleChecklist } from "../src/visits/checklist.js";

// Real HAK Image item & slot IDs from fixtures/reonic/checklist/checklist.example.en.json
const HAK_ITEM_ID = "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287"; // Image "Photo of the service connection box"
const HAK_PART_ID = exampleChecklist.byId.get(HAK_ITEM_ID)!.parts[0]!.id;

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

const hakPipeline: Pipeline = {
  models: ["fake-gemini-flash"],
  parseTranscript: async () => [],
  analyzePhoto: async ({ file }) => ({
    analysis: {
      file,
      qualityOk: true,
      qualityIssues: [],
      detectedCategory: "service_connection_box",
      assignedItemId: HAK_ITEM_ID,
      assignedPartId: HAK_PART_ID,
      observations: ["Closed house connection box (HAK), 3x63A sticker legible"],
      hazardsDetected: [],
      confidence: 0.95,
    },
    facts: [],
  }),
};

describe("Closed-loop homeowner SMS magic-link upload", () => {
  let db: Db;
  const smsSend = vi.fn(async (_params: { to: string; from: string; text: string }) => ({
    messages: [{ "message-id": "msg-magic-hak-001", status: "0" }],
  }));
  let app: ReturnType<typeof createApp>;

  const as = (userId: string) => ({
    get: (url: string) => request(app).get(url).set("x-user-id", userId),
    post: (url: string, body?: object) => request(app).post(url).set("x-user-id", userId).send(body),
  });

  const publicUpload = (token: string, files: { name: string; data: Buffer; type: string }[]) => {
    let req = request(app).post(`/public/upload/${token}/photos`);
    for (const f of files) {
      req = req.attach("photos", f.data, { filename: f.name, contentType: f.type });
    }
    return req;
  };

  const filesOnDisk = (visitId: string) => {
    const dir = path.join(env.UPLOAD_DIR, visitId);
    return existsSync(dir) ? readdirSync(dir).length : 0;
  };
  /** Stored photo copies: files under UPLOAD_DIR (PHOTO_STORE=disk) or photo_blobs rows (db, no temp file left). */
  const storedFiles = async (visitId: string) => {
    if (env.PHOTO_STORE !== "db") return filesOnDisk(visitId);
    expect(filesOnDisk(visitId)).toBe(0);
    return (await db.query<{ n: number }>(
      "SELECT count(*)::int n FROM photo_blobs b JOIN photos p ON p.id = b.photo_id WHERE p.visit_id = $1", [visitId])).rows[0]!.n;
  };

  const count = async (table: string) =>
    (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;

  const trackedVisitIds = new Set<string>();
  const cleanTrackedDirs = async () => {
    await Promise.all([...trackedVisitIds].map((id) => rm(path.join(env.UPLOAD_DIR, id), { recursive: true, force: true })));
    trackedVisitIds.clear();
  };

  const newVisit = async () => {
    const res = await as("anna").post("/api/visits");
    expect(res.status).toBe(201);
    const id = res.body.visitId as string;
    trackedVisitIds.add(id);
    return id;
  };

  beforeAll(async () => {
    db = await createDb();
    const vonageClient: VonageClientLike = { sms: { send: smsSend } };
    app = createApp(db, {
      integrations: {
        vonage: { client: vonageClient, fromNumber: "Reonic" },
      },
    });
  });

  afterAll(async () => {
    await cleanTrackedDirs();
    await db.close();
  });

  beforeEach(async () => {
    smsSend.mockClear();
    await cleanTrackedDirs();
    await db.query("DELETE FROM visits");
    await db.query("DELETE FROM jobs");
  });

  it("completes the closed loop: missing HAK flag → SMS magic link → anonymous homeowner upload → worker drain → readyForQuote: true", async () => {
    // 1. Anna creates a visit; initial GET has high missing-HAK flag and readyForQuote: false
    const visitId = await newVisit();

    const initial = await as("anna").get(`/api/visits/${visitId}`);
    expect(initial.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(initial.body);
    expect(initial.body.flags.some((f: { id: string; level: string }) => f.id === `flag-missing-hak-${HAK_ITEM_ID}` && f.level === "high")).toBe(true);
    expect(initial.body.summary.readyForQuote).toBe(false);

    // 2. Anna generates a homeowner magic upload link and sends it via Vonage SMS
    const linkRes = await as("anna").post(`/api/visits/${visitId}/upload-links`, {
      toPhoneNumber: "+491701234567",
      maxFiles: 2,
    });
    expect(linkRes.status).toBe(201);
    expect(linkRes.body).toMatchObject({
      tokenId: expect.any(String),
      token: expect.any(String),
      requestedInfo: "No photo of the service connection box (HAK)",
      maxFiles: 2,
      sms: {
        sent: true,
        provider: "vonage_sms",
        messageId: "msg-magic-hak-001",
      },
    });
    const token = linkRes.body.token as string;
    const uploadUrl = linkRes.body.uploadUrl as string;
    expect(uploadUrl).toContain(`/public/upload/${token}`);

    // Verify Vonage SMS received the generated /public/upload/<token> URL
    expect(smsSend).toHaveBeenCalledTimes(1);
    expect(smsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "491701234567",
        from: "Reonic",
        text: expect.stringContaining(`/public/upload/${token}`),
      }),
    );

    // Verify token is hashed at rest in DB (never raw)
    const dbTok = (await db.query<{ token_hash: string }>("SELECT token_hash FROM visit_upload_tokens WHERE id = $1", [linkRes.body.tokenId])).rows[0]!;
    expect(dbTok.token_hash).toBe(hashSecretToken(token));
    expect(dbTok.token_hash).not.toBe(token);

    // 3. Anonymous homeowner opens GET /public/upload/:token (HTML) and GET /public/upload/:token/info (JSON)
    const pageRes = await request(app).get(`/public/upload/${token}`);
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers["content-type"]).toContain("text/html");
    expect(pageRes.text).toContain("No photo of the service connection box (HAK)");
    expect(pageRes.text).toContain('accept="image/jpeg,image/png"');
    expect(pageRes.text).toContain('capture="environment"');
    expect(pageRes.text).toContain(`/public/upload/${encodeURIComponent(token)}/photos`);

    const infoBefore = await request(app).get(`/public/upload/${token}/info`);
    expect(infoBefore.status).toBe(200);
    expect(infoBefore.body).toMatchObject({
      visitId,
      requestedInfo: "No photo of the service connection box (HAK)",
      maxFiles: 2,
      filesUploaded: 0,
      remainingFiles: 2,
    });

    // 4. Anonymous homeowner uploads hak.jpg to POST /public/upload/:token/photos
    const uploadRes = await publicUpload(token, [
      { name: "hak.jpg", data: jpeg, type: "image/jpeg" },
    ]);
    expect(uploadRes.status).toBe(202);
    expect(uploadRes.body).toMatchObject({
      visitId,
      remainingFiles: 1,
    });
    expect(uploadRes.body.photoIds).toHaveLength(1);
    expect(await storedFiles(visitId)).toBe(1);

    const infoAfter = await request(app).get(`/public/upload/${token}/info`);
    expect(infoAfter.status).toBe(200);
    expect(infoAfter.body).toMatchObject({
      filesUploaded: 1,
      remainingFiles: 1,
    });

    // 5. Worker drains ANALYZE_PHOTO job -> HAK slot is filled, missing-HAK flag disappears, readyForQuote is true
    expect(await drain({ db, handlers, pipeline: hakPipeline })).toBe(1);

    const updated = await as("anna").get(`/api/visits/${visitId}`);
    expect(updated.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(updated.body);
    expect(updated.body.processingStatus).toBe("completed");
    expect(updated.body.items[HAK_ITEM_ID]).toMatchObject({
      status: "filled",
      value: { [HAK_PART_ID]: ["hak.jpg"] },
    });
    expect(updated.body.flags.some((f: { id: string }) => f.id.startsWith("flag-missing-hak-"))).toBe(false);
    expect(updated.body.summary.highFlagsCount).toBe(0);
    expect(updated.body.summary.readyForQuote).toBe(true);
  });

  it("enforces maxFiles quota (400 quota_exceeded) in batch and across requests without leaving orphan files", async () => {
    const visitId = await newVisit();
    const { token } = (await as("anna").post(`/api/visits/${visitId}/upload-links`, { maxFiles: 2 })).body;

    // Uploading 3 files at once against maxFiles: 2 -> 400 quota_exceeded, nothing saved
    const batchOver = await publicUpload(token, [
      { name: "p1.jpg", data: jpeg, type: "image/jpeg" },
      { name: "p2.jpg", data: jpeg, type: "image/jpeg" },
      { name: "p3.jpg", data: jpeg, type: "image/jpeg" },
    ]);
    expect(batchOver.status).toBe(400);
    expect(batchOver.body.error.code).toBe("quota_exceeded");
    expect(await storedFiles(visitId)).toBe(0);
    expect(await count("photos")).toBe(0);
    expect(await count("jobs")).toBe(0);

    // Upload 2 valid files -> 202, remainingFiles: 0
    const ok = await publicUpload(token, [
      { name: "p1.jpg", data: jpeg, type: "image/jpeg" },
      { name: "p2.png", data: png, type: "image/png" },
    ]);
    expect(ok.status).toBe(202);
    expect(ok.body.remainingFiles).toBe(0);
    expect(await storedFiles(visitId)).toBe(2);

    // Uploading 1 more file -> 400 quota_exceeded, still only 2 files on disk
    const extra = await publicUpload(token, [{ name: "p3.jpg", data: jpeg, type: "image/jpeg" }]);
    expect(extra.status).toBe(400);
    expect(extra.body.error.code).toBe("quota_exceeded");
    expect(await storedFiles(visitId)).toBe(2);
    expect(await count("photos")).toBe(2);
  });

  it("returns 404 for unknown tokens and 410 for expired or revoked tokens", async () => {
    // Unknown token -> 404
    expect((await request(app).get("/public/upload/unknown-secret-token-123456/info")).status).toBe(404);
    expect((await request(app).get("/public/upload/unknown-secret-token-123456")).status).toBe(404);
    expect(
      (await publicUpload("unknown-secret-token-123456", [{ name: "a.jpg", data: jpeg, type: "image/jpeg" }])).status,
    ).toBe(404);

    // Expired token -> 410 link_expired
    const visitId = await newVisit();
    const expLink = (await as("anna").post(`/api/visits/${visitId}/upload-links`, { maxFiles: 2 })).body;
    await db.query("UPDATE visit_upload_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1", [
      expLink.tokenId,
    ]);

    const expInfo = await request(app).get(`/public/upload/${expLink.token}/info`);
    expect(expInfo.status).toBe(410);
    expect(expInfo.body.error.code).toBe("link_expired");

    const expHtml = await request(app).get(`/public/upload/${expLink.token}`).set("Accept", "text/html");
    expect(expHtml.status).toBe(410);
    expect(expHtml.headers["content-type"]).toContain("text/html");
    expect(expHtml.text).toContain("Expired");

    const expUpload = await publicUpload(expLink.token, [{ name: "a.jpg", data: jpeg, type: "image/jpeg" }]);
    expect(expUpload.status).toBe(410);
    expect(expUpload.body.error.code).toBe("link_expired");
    expect(await storedFiles(visitId)).toBe(0);

    // Revoked token -> 410 link_revoked
    const revLink = (await as("anna").post(`/api/visits/${visitId}/upload-links`, { maxFiles: 2 })).body;
    await db.query("UPDATE visit_upload_tokens SET revoked = true WHERE id = $1", [revLink.tokenId]);

    const revInfo = await request(app).get(`/public/upload/${revLink.token}/info`);
    expect(revInfo.status).toBe(410);
    expect(revInfo.body.error.code).toBe("link_revoked");

    const revUpload = await publicUpload(revLink.token, [{ name: "a.jpg", data: jpeg, type: "image/jpeg" }]);
    expect(revUpload.status).toBe(410);
    expect(revUpload.body.error.code).toBe("link_revoked");
    expect(await storedFiles(visitId)).toBe(0);
  });

  it("rejects fake JPEG content, non-image mimetypes, >10MB files, duplicate filenames, and escapes XSS in HTML", async () => {
    const visitId = await newVisit();
    const xssPrompt = 'HAK box <script>alert("xss")</script> & main fuse';
    const link = await as("anna").post(`/api/visits/${visitId}/upload-links`, {
      requestedInfo: xssPrompt,
      maxFiles: 3,
      baseUrl: "https://uploads.he4tpumpers.example/",
    });
    expect(link.status).toBe(201);
    const token = link.body.token as string;
    expect(link.body.uploadUrl).toBe(`https://uploads.he4tpumpers.example/public/upload/${token}`);

    // XSS payload must be escaped in HTML page
    const htmlRes = await request(app).get(`/public/upload/${token}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.text).not.toContain("<script>alert");
    expect(htmlRes.text).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; main fuse');

    // Fake JPEG magic bytes -> 400 bad_file_type, 0 orphan files
    const fakeJpeg = await publicUpload(token, [
      { name: "spoofed.jpg", data: Buffer.from("not-really-a-jpeg-header"), type: "image/jpeg" },
    ]);
    expect(fakeJpeg.status).toBe(400);
    expect(fakeJpeg.body.error.code).toBe("bad_file_type");
    expect(await storedFiles(visitId)).toBe(0);

    // Unsupported mimetype -> 400 bad_file_type
    const badMime = await publicUpload(token, [
      { name: "anim.gif", data: Buffer.from("GIF89a12345678"), type: "image/gif" },
    ]);
    expect(badMime.status).toBe(400);
    expect(badMime.body.error.code).toBe("bad_file_type");
    expect(await storedFiles(visitId)).toBe(0);

    // > 10 MB -> 413 too_large
    const overTenMb = Buffer.alloc(10 * 1024 * 1024 + 1, 1);
    overTenMb[0] = 0xff;
    overTenMb[1] = 0xd8;
    overTenMb[2] = 0xff;
    const tooLarge = await publicUpload(token, [{ name: "huge.jpg", data: overTenMb, type: "image/jpeg" }]);
    expect(tooLarge.status).toBe(413);
    expect(await storedFiles(visitId)).toBe(0);

    // Empty upload -> 400 no_files
    const emptyRes = await request(app).post(`/public/upload/${token}/photos`);
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.error.code).toBe("no_files");

    // Duplicate filename -> 409 without consuming quota or leaving extra files
    expect((await publicUpload(token, [{ name: "dup.jpg", data: jpeg, type: "image/jpeg" }])).status).toBe(202);
    const dupRes = await publicUpload(token, [{ name: "dup.jpg", data: jpeg, type: "image/jpeg" }]);
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe("duplicate_filename");
    expect(await storedFiles(visitId)).toBe(1);
    expect((await request(app).get(`/public/upload/${token}/info`)).body.remainingFiles).toBe(2);

    // Link creation auth & validation checks
    expect((await request(app).post(`/api/visits/${visitId}/upload-links`).send({})).status).toBe(401);
    expect((await as("anna").post("/api/visits/not-a-uuid/upload-links", {})).status).toBe(404);
    expect((await as("anna").post("/api/visits/00000000-0000-4000-8000-000000000000/upload-links", {})).status).toBe(404);
    expect((await as("anna").post(`/api/visits/${visitId}/upload-links`, { maxFiles: 25 })).status).toBe(400);
  });
});
