import { rm, unlink } from "node:fs/promises";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createVisitSyncState } from "../public/sync_state.js";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { createHandlers } from "../src/jobs/handlers.js";
import { enqueue, getJob } from "../src/jobs/queue.js";
import { startWorker } from "../src/jobs/runner.js";
import { FakeLlmClient } from "../src/pipeline/llm_client.js";
import { setup } from "./helpers.js";

const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

function findSlotKey(prompt: string, titleSubstring: string): string {
  const escaped = titleSubstring.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = prompt.match(new RegExp(`- (S\\d{2}): [^\\n]*${escaped}`, "i"));
  if (!match?.[1]) throw new Error(`Slot key not found for "${titleSubstring}"`);
  return match[1];
}

const until = async (check: () => Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out waiting for job");
    await new Promise((r) => setTimeout(r, 20));
  }
};

let t: Awaited<ReturnType<typeof setup>>;

beforeAll(async () => {
  t = await setup();
});

beforeEach(async () => {
  await t.db.query("DELETE FROM jobs");
});

afterAll(async () => {
  await t.db.close();
  await rm(t.uploadDir, { recursive: true, force: true });
});

describe("visits API (Slice A + feedback fixes)", () => {
  it("creates a visit, enforces ownership (404 for others), and returns a valid contract response", async () => {
    const created = await t.as("anna").post("/api/visits", { checklistName: "Becker Site Visit" });
    expect(created.status).toBe(201);
    const visitId = created.body.visitId as string;
    expect(visitId).toBeTruthy();

    const fetched = await t.as("anna").get(`/api/visits/${visitId}`);
    expect(fetched.status).toBe(200);
    const parsed = SiteVisitCopilotResponseSchema.parse(fetched.body);
    expect(parsed.visitId).toBe(visitId);
    expect(parsed.checklistName).toBe("Becker Site Visit");
    expect(parsed.processingStatus).toBe("queued");
    expect(parsed.summary.readyForQuote).toBe(false);

    // Other users receive 404 (not 403)
    expect((await t.as("ben").get(`/api/visits/${visitId}`)).status).toBe(404);
    expect((await t.as("ben").get(`/api/visits/${visitId}/photos`)).status).toBe(404);
    expect(
      (await request(t.app)
        .post(`/api/visits/${visitId}/photos`)
        .set("x-user-id", "ben")
        .attach("photos", FAKE_JPEG, { filename: "meter.jpg", contentType: "image/jpeg" })).status,
    ).toBe(404);
    expect(
      (await t.as("ben").patch(`/api/visits/${visitId}/items/any-item`, { value: "x" })).status,
    ).toBe(404);
  });

  it("rejects empty uploads and unsupported file types with 400", async () => {
    const { body } = await t.as("anna").post("/api/visits", {});
    const visitId = body.visitId as string;

    const empty = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna");
    expect(empty.status).toBe(400);

    const badType = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", Buffer.from("not an image"), { filename: "notes.txt", contentType: "text/plain" });
    expect(badType.status).toBe(400);
    expect(badType.body.error.code).toBe("invalid_file_type");
  });

  it("deduplicates retried captures by captureId, serves original files owner-scoped, and returns 404 on missing disk file", async () => {
    const { body } = await t.as("anna").post("/api/visits", { checklistName: "Capture Dedupe Visit" });
    const visitId = body.visitId as string;

    const first = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .field("captureId", "cap-001")
      .attach("photos", FAKE_JPEG, { filename: "roof.jpg", contentType: "image/jpeg" });
    expect(first.status).toBe(202);

    const retryUpload = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .field("captureId", "cap-001")
      .attach("photos", FAKE_JPEG, { filename: "roof.jpg", contentType: "image/jpeg" });
    expect(retryUpload.status).toBe(202);
    expect(retryUpload.body.photoIds).toEqual(first.body.photoIds);
    expect(retryUpload.body.jobIds).toEqual(first.body.jobIds);

    const photoId = first.body.photoIds[0] as string;
    const fileRes = await t.as("anna").get(`/api/visits/${visitId}/photos/${photoId}/file`);
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers["content-type"]).toContain("image/jpeg");
    expect(Buffer.from(fileRes.body)).toEqual(FAKE_JPEG);

    // Another user cannot open the original photo
    expect((await t.as("ben").get(`/api/visits/${visitId}/photos/${photoId}/file`)).status).toBe(404);

    // Missing file on disk -> 404 (not 500)
    const storageRow = await t.db.query<{ storage_path: string }>(
      `SELECT storage_path FROM photos WHERE id = $1`,
      [photoId],
    );
    await unlink(storageRow.rows[0]!.storage_path);
    expect((await t.as("anna").get(`/api/visits/${visitId}/photos/${photoId}/file`)).status).toBe(404);
  });

  it("surfaces terminal failure with user-safe error when one photo succeeds and another exhausts retries, and allows owner retry", async () => {
    const { body } = await t.as("anna").post("/api/visits", { checklistName: "Partial Failure Visit" });
    const visitId = body.visitId as string;

    const up1 = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", FAKE_JPEG, { filename: "good_cabinet.jpg", contentType: "image/jpeg" });
    const up2 = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", FAKE_JPEG, { filename: "bad_roof.jpg", contentType: "image/jpeg" });

    const goodJobId = up1.body.jobIds[0] as string;
    const badPhotoId = up2.body.photoIds[0] as string;
    const badJobId = up2.body.jobIds[0] as string;
    await t.db.query(`UPDATE jobs SET max_attempts = 1 WHERE id = $1`, [badJobId]);

    let callCount = 0;
    const flakyLlm = new FakeLlmClient((prompt) => {
      callCount += 1;
      if (callCount === 2) {
        throw new Error("Upstream Gemini 503 overloaded: internal stack trace");
      }
      return {
        slotKeys: [findSlotKey(prompt, "Meter cabinet")],
        detectedCategory: "meter_cabinet",
        qualityOk: true,
        qualityIssues: [],
        caption: "Clear meter cabinet.",
        observations: ["Modern meter cabinet"],
        ocrReadings: [],
        hazardsDetected: [],
        confidence: 0.92,
      };
    });

    const worker = startWorker({
      db: t.db,
      handlers: createHandlers({ llm: flakyLlm }),
      concurrency: 1,
      pollMs: 10,
      leaseMs: 5000,
    });

    try {
      await until(async () => {
        const j1 = await getJob(t.db, goodJobId);
        const j2 = await getJob(t.db, badJobId);
        return j1?.status === "done" && j2?.status === "failed";
      });

      const visitRes = await t.as("anna").get(`/api/visits/${visitId}`);
      expect(visitRes.status).toBe(200);
      const parsed = SiteVisitCopilotResponseSchema.parse(visitRes.body);

      // Must NOT stay stuck in "processing"
      expect(parsed.processingStatus).toBe("failed");
      expect(parsed.summary.readyForQuote).toBe(false);
      // Successful photo remains visible
      expect(parsed.photos["good_cabinet.jpg"]?.detectedCategory).toBe("meter_cabinet");
      // Failed photo is surfaced with sanitized message and human-friendly action
      expect(parsed.photos["bad_roof.jpg"]?.detectedCategory).toBe("processing_failed");
      const failFlag = parsed.flags.find((f) => f.id === `flag-processing-photo-${badPhotoId}`);
      expect(failFlag).toBeDefined();
      expect(failFlag!.text).not.toContain("stack trace");
      expect(failFlag!.recommendedAction).not.toContain("/api/visits/");

      // Per-photo status list exposes terminal failure with user-safe error
      const photosList = await t.as("anna").get(`/api/visits/${visitId}/photos`);
      expect(photosList.status).toBe(200);
      const badEntry = (photosList.body.photos as Array<Record<string, unknown>>).find(
        (p) => p.photoId === badPhotoId,
      );
      expect(badEntry).toMatchObject({ status: "failed" });
      expect(String(badEntry?.lastError)).not.toContain("stack trace");

      // Other user cannot retry
      expect((await t.as("ben").post(`/api/visits/${visitId}/photos/${badPhotoId}/retry`, {})).status).toBe(404);

      // Owner retries the failed capture -> callCount becomes 3 and succeeds
      const retried = await t.as("anna").post(`/api/visits/${visitId}/photos/${badPhotoId}/retry`, {});
      expect(retried.status).toBe(202);
      await until(async () => (await getJob(t.db, badJobId))?.status === "done");

      const afterRetry = SiteVisitCopilotResponseSchema.parse(
        (await t.as("anna").get(`/api/visits/${visitId}`)).body,
      );
      expect(afterRetry.processingStatus).toBe("completed");
      expect(afterRetry.flags.find((f) => f.id === `flag-processing-photo-${badPhotoId}`)).toBeUndefined();
    } finally {
      await worker.stop(1000);
    }
  });

  it("does not flag correcting an earlier AI answer, but flags newer contradictory facts and blocks readyForQuote", async () => {
    // Minimal checklist with one Freetext, one Checkbox, and one Image slot (no HAK slot so readyForQuote can become true)
    const minimalChecklist = {
      name: "Mini Readiness Checklist",
      type: "pv",
      blocks: [
        {
          id: "blk-1",
          title: "Main",
          segments: [
            {
              id: "seg-1",
              title: "General",
              items: [
                { id: "item-fuse", type: "Freetext", title: "Main fuse rating", parts: [] },
                {
                  id: "item-opts",
                  type: "Checkbox",
                  title: "Roof obstacles",
                  parts: [
                    { id: "opt-a", text: "Chimney" },
                    { id: "opt-b", text: "Dormer" },
                  ],
                },
                {
                  id: "item-photo",
                  type: "Image",
                  title: "Meter cabinet",
                  parts: [{ id: "part-cab", title: "Meter cabinet" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const { body } = await t.as("anna").post("/api/visits", {
      checklistName: "Override Timing Visit",
      checklist: minimalChecklist,
    });
    const visitId = body.visitId as string;

    // Seed a completed photo (analyzed 30s ago) so readyForQuote is otherwise eligible
    await t.db.query(
      `INSERT INTO photos (id, visit_id, filename, mime_type, storage_path, sha256, status, analyzed_at, analysis_json)
       VALUES ('p-1', $1, 'cab.jpg', 'image/jpeg', '/tmp/cab.jpg', 'abc', 'done', now() - interval '30 seconds', $2)`,
      [
        visitId,
        JSON.stringify({
          file: "cab.jpg",
          qualityOk: true,
          qualityIssues: [],
          assignedItemId: "item-photo",
          assignedPartId: "part-cab",
          detectedCategory: "meter_cabinet",
          observations: ["Modern meter cabinet"],
          hazardsDetected: [],
          confidence: 0.95,
        }),
      ],
    );
    await t.db.query(
      `INSERT INTO jobs (kind, payload, status, visit_id, source_id)
       VALUES ('analyze_photo', '{}', 'done', $1, 'p-1')`,
      [visitId],
    );

    // 1. Insert an EARLIER AI fact (10 seconds in the past)
    await t.db.query(
      `INSERT INTO facts (
         visit_id, source_type, source_id, item_id, field_hint,
         value_json, display_value_json, confidence, evidence_json, created_at
       ) VALUES ($1, 'transcript', 'old-chunk', 'item-fuse', 'Main fuse rating',
                 $2, $2, 0.85, $3, now() - interval '10 seconds')`,
      [
        visitId,
        JSON.stringify("25A"),
        JSON.stringify({ type: "transcript", segmentIndex: 0, timeSeconds: 5, speaker: "Homeowner", quote: "Maybe 25A" }),
      ],
    );

    // 2. Consultant corrects the AI answer -> must NOT raise a contradiction flag
    const corrected = await t.as("anna").patch(`/api/visits/${visitId}/items/item-fuse`, {
      value: "35A main fuse",
      note: "Verified on site",
    });
    expect(corrected.status).toBe(200);
    const afterCorrection = SiteVisitCopilotResponseSchema.parse(corrected.body);
    expect(afterCorrection.items["item-fuse"]).toMatchObject({
      value: "35A main fuse",
      displayValue: "35A main fuse",
      status: "filled",
      userOverridden: true,
      evidence: [],
      note: "Verified on site",
    });
    expect(afterCorrection.flags.some((f) => f.id.startsWith("flag-override-contradiction-item-fuse"))).toBe(false);
    expect(afterCorrection.summary.readyForQuote).toBe(true);

    // 3. Re-running an ALREADY-ANALYZED photo (deleting & re-inserting facts with fresh facts.created_at)
    // must NOT raise a false contradiction because photos.analyzed_at precedes overrides.updated_at.
    await t.db.query(
      `INSERT INTO facts (
         visit_id, source_type, source_id, item_id, field_hint,
         value_json, display_value_json, confidence, evidence_json, created_at
       ) VALUES ($1, 'photo', 'p-1', 'item-fuse', 'Main fuse rating',
                 $2, $2, 0.9, $3, now() + interval '5 seconds')`,
      [visitId, JSON.stringify("25A"), JSON.stringify({ type: "photo", file: "cab.jpg" })],
    );
    const afterRerunEarlierPhoto = SiteVisitCopilotResponseSchema.parse(
      (await t.as("anna").get(`/api/visits/${visitId}`)).body,
    );
    expect(afterRerunEarlierPhoto.flags.some((f) => f.id.startsWith("flag-override-contradiction-item-fuse"))).toBe(false);
    expect(afterRerunEarlierPhoto.summary.readyForQuote).toBe(true);

    // 4. Checkbox override with same options in reversed order later -> must NOT raise a false conflict
    await t.as("anna").patch(`/api/visits/${visitId}/items/item-opts`, { value: ["opt-a", "opt-b"] });
    await t.db.query(
      `INSERT INTO transcript_chunks (id, visit_id, source_type, raw_text, created_at)
       VALUES ('chunk-checkbox', $1, 'note', 'Chimney and dormer', now() + interval '10 seconds')`,
      [visitId],
    );
    await t.db.query(
      `INSERT INTO facts (
         visit_id, source_type, source_id, item_id, field_hint,
         value_json, display_value_json, confidence, evidence_json, created_at
       ) VALUES ($1, 'note', 'chunk-checkbox', 'item-opts', 'Roof obstacles',
                 $2, $2, 0.9, $3, now() + interval '10 seconds')`,
      [visitId, JSON.stringify(["opt-b", "opt-a"]), JSON.stringify({ type: "photo", file: "cab.jpg" })],
    );
    const afterReorderedCheckbox = SiteVisitCopilotResponseSchema.parse(
      (await t.as("anna").get(`/api/visits/${visitId}`)).body,
    );
    expect(afterReorderedCheckbox.flags.some((f) => f.id.startsWith("flag-override-contradiction-item-opts"))).toBe(false);

    // 5. Later contradicting fact arrives AFTER the override -> MUST raise conflict flag and block readyForQuote
    await t.db.query(
      `INSERT INTO transcript_chunks (id, visit_id, source_type, raw_text, created_at)
       VALUES ('new-chunk-1', $1, 'transcript', '63A', now() + interval '10 seconds')`,
      [visitId],
    );
    await t.db.query(
      `INSERT INTO facts (
         visit_id, source_type, source_id, item_id, field_hint,
         value_json, display_value_json, confidence, evidence_json, created_at
       ) VALUES ($1, 'transcript', 'new-chunk-1', 'item-fuse', 'Main fuse rating',
                 $2, $2, 0.9, $3, now() + interval '10 seconds')`,
      [
        visitId,
        JSON.stringify("63A main fuse"),
        JSON.stringify({
          type: "transcript",
          segmentIndex: 2,
          timeSeconds: 42,
          speaker: "Homeowner",
          quote: "The electrician said it is a 63A main fuse.",
        }),
      ],
    );

    const afterNewConflict = SiteVisitCopilotResponseSchema.parse(
      (await t.as("anna").get(`/api/visits/${visitId}`)).body,
    );
    expect(afterNewConflict.items["item-fuse"]).toMatchObject({
      value: "35A main fuse",
      displayValue: "35A main fuse",
      status: "filled",
      userOverridden: true,
      evidence: [],
    });
    const contradictionFlag = afterNewConflict.flags.find((f) =>
      f.id.startsWith("flag-override-contradiction-item-fuse-"),
    );
    expect(contradictionFlag).toBeDefined();
    expect(contradictionFlag!.category).toBe("conflict");
    expect(contradictionFlag!.evidence).toHaveLength(1);
    expect(afterNewConflict.summary.readyForQuote).toBe(false);

    // 6. Resolving that specific contradiction flag unblocks readyForQuote
    const resolved = await t.as("anna").patch(`/api/visits/${visitId}/items/item-fuse`, {
      value: "35A main fuse",
      note: "Double checked breaker label",
      resolveFlagIds: [contradictionFlag!.id],
    });
    const afterResolve = SiteVisitCopilotResponseSchema.parse(resolved.body);
    expect(afterResolve.summary.readyForQuote).toBe(true);

    // 7. A SECOND, different newer contradicting fact arrives -> MUST reopen conflict with a new flag ID & block readyForQuote
    await t.db.query(
      `INSERT INTO transcript_chunks (id, visit_id, source_type, raw_text, created_at)
       VALUES ('new-chunk-2', $1, 'transcript', '50A', now() + interval '20 seconds')`,
      [visitId],
    );
    await t.db.query(
      `INSERT INTO facts (
         visit_id, source_type, source_id, item_id, field_hint,
         value_json, display_value_json, confidence, evidence_json, created_at
       ) VALUES ($1, 'transcript', 'new-chunk-2', 'item-fuse', 'Main fuse rating',
                 $2, $2, 0.92, $3, now() + interval '20 seconds')`,
      [
        visitId,
        JSON.stringify("50A main fuse"),
        JSON.stringify({
          type: "transcript",
          segmentIndex: 5,
          timeSeconds: 95,
          speaker: "Electrician",
          quote: "Actually the main fuse is 50A.",
        }),
      ],
    );

    const afterSecondConflict = SiteVisitCopilotResponseSchema.parse(
      (await t.as("anna").get(`/api/visits/${visitId}`)).body,
    );
    const secondFlag = afterSecondConflict.flags.find((f) =>
      f.id.startsWith("flag-override-contradiction-item-fuse-"),
    );
    expect(secondFlag).toBeDefined();
    expect(secondFlag!.id).not.toBe(contradictionFlag!.id);
    expect(secondFlag!.resolved).toBe(false);
    expect(afterSecondConflict.summary.readyForQuote).toBe(false);
  });

  it("uploads a photo, processes it via analyze_photo worker, supports idempotent re-runs, and persists overrides", async () => {
    const { body } = await t.as("anna").post("/api/visits", { checklistName: "Live Photo Visit" });
    const visitId = body.visitId as string;

    const fakeLlm = new FakeLlmClient((prompt) => ({
      slotKeys: [findSlotKey(prompt, "Meter cabinet")],
      detectedCategory: "meter_cabinet",
      qualityOk: true,
      qualityIssues: [],
      caption: "Old wooden meter cabinet with screw-in fuses.",
      observations: ["Old meter cabinet with screw fuses", "No spare meter bay"],
      ocrReadings: [],
      hazardsDetected: ["outdated_meter_cabinet_screw_fuses"],
      confidence: 0.94,
    }));

    const worker = startWorker({
      db: t.db,
      handlers: createHandlers({ llm: fakeLlm }),
      concurrency: 2,
      pollMs: 10,
      leaseMs: 5000,
    });

    try {
      const uploaded = await request(t.app)
        .post(`/api/visits/${visitId}/photos`)
        .set("x-user-id", "anna")
        .attach("photos", FAKE_JPEG, { filename: "cabinet.jpg", contentType: "image/jpeg" });

      expect(uploaded.status).toBe(202);
      const photoId = uploaded.body.photoIds[0] as string;
      const jobId = uploaded.body.jobIds[0] as string;

      await until(async () => (await getJob(t.db, jobId))?.status === "done");

      const afterPhoto = SiteVisitCopilotResponseSchema.parse(
        (await t.as("anna").get(`/api/visits/${visitId}`)).body,
      );
      expect(afterPhoto.processingStatus).toBe("completed");
      const cabinetFlag = afterPhoto.flags.find((f) => f.id === "flag-meter-cabinet-cabinet.jpg");
      expect(cabinetFlag).toBeDefined();

      // Idempotency: re-running analyze_photo for the same photo must not duplicate facts
      const factsBefore = await t.db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM facts WHERE visit_id = $1 AND source_type = 'photo' AND source_id = $2`,
        [visitId, photoId],
      );
      const rerun = await enqueue(
        t.db,
        "analyze_photo",
        { visitId, photoId },
        { visitId, sourceId: photoId },
      );
      await until(async () => (await getJob(t.db, rerun.id))?.status === "done");

      const factsAfter = await t.db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM facts WHERE visit_id = $1 AND source_type = 'photo' AND source_id = $2`,
        [visitId, photoId],
      );
      expect(factsAfter.rows[0]!.n).toBe(factsBefore.rows[0]!.n);

      // PATCH override + resolveFlagIds
      const freetextItem = Object.values(afterPhoto.items).find((it) => it.itemType === "Freetext")!;
      const patched = await t.as("anna").patch(`/api/visits/${visitId}/items/${freetextItem.itemId}`, {
        value: "Confirmed 35A main fuse on site",
        note: "Verified by installer",
        resolveFlagIds: [cabinetFlag!.id],
      });
      expect(patched.status).toBe(200);
      const afterPatch = SiteVisitCopilotResponseSchema.parse(patched.body);
      expect(afterPatch.flags.find((f) => f.id === cabinetFlag!.id)?.resolved).toBe(true);
    } finally {
      await worker.stop(1000);
    }
  });

  it("surfaces contradiction when an in-flight photo finishes its FIRST analysis after Save, but suppresses real worker re-runs", async () => {
    const miniChecklist = {
      name: "In-Flight Photo Checklist",
      type: "pv",
      blocks: [
        {
          id: "blk-1",
          title: "Roof",
          segments: [
            {
              id: "seg-1",
              title: "Material",
              items: [
                {
                  id: "item-roof-tile",
                  type: "Radio",
                  title: "Roof tile type",
                  parts: [
                    { id: "opt-clay", text: "Clay tiles" },
                    { id: "opt-metal", text: "Metal standing seam" },
                  ],
                },
                {
                  id: "item-roof-img",
                  type: "Image",
                  title: "Roof surface",
                  parts: [{ id: "part-roof", title: "Roof surface" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const { body } = await t.as("anna").post("/api/visits", {
      checklistName: "In-Flight Contradiction Visit",
      checklist: miniChecklist,
    });
    const visitId = body.visitId as string;

    // 1. Photo is captured BEFORE Save (still queued / unanalyzed)
    const up = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", FAKE_JPEG, { filename: "roof_inflight.jpg", contentType: "image/jpeg" });
    expect(up.status).toBe(202);
    const photoId = up.body.photoIds[0] as string;
    const jobId = up.body.jobIds[0] as string;

    // 2. Consultant saves manual answer while the photo is still processing (never saw photo result)
    await t.as("anna").patch(`/api/visits/${visitId}/items/item-roof-tile`, {
      value: "opt-clay",
      note: "Consultant initial guess",
    });
    // Backdate override by 2s so first analysis clearly lands after Save even on fast clocks
    await t.db.query(
      `UPDATE overrides SET updated_at = now() - interval '2 seconds' WHERE visit_id = $1 AND item_id = 'item-roof-tile'`,
      [visitId],
    );

    // 3. Worker finishes the photo's FIRST analysis with a contradicting visual item answer ("opt-metal")
    const llm = new FakeLlmClient((prompt) => ({
      slotKeys: [findSlotKey(prompt, "Roof surface")],
      detectedCategory: "roof_surface",
      qualityOk: true,
      qualityIssues: [],
      caption: "Metal standing seam roof clearly visible.",
      observations: ["Metal standing seam roof"],
      ocrReadings: [],
      hazardsDetected: [],
      itemFacts: [
        {
          itemKey: "I01",
          optionKeys: ["O2"],
          confidence: 0.95,
        },
      ],
      confidence: 0.95,
    }));

    const worker = startWorker({
      db: t.db,
      handlers: createHandlers({ llm }),
      concurrency: 1,
      pollMs: 10,
      leaseMs: 5000,
    });

    try {
      await until(async () => (await getJob(t.db, jobId))?.status === "done");

      const afterFirstAnalysis = SiteVisitCopilotResponseSchema.parse(
        (await t.as("anna").get(`/api/visits/${visitId}`)).body,
      );
      // Unseen contradiction MUST surface and block readyForQuote
      const conflictFlag = afterFirstAnalysis.flags.find((f) =>
        f.id.startsWith("flag-override-contradiction-item-roof-tile-"),
      );
      expect(conflictFlag).toBeDefined();
      expect(afterFirstAnalysis.summary.readyForQuote).toBe(false);

      // 4. Consultant reviews and re-saves override AFTER seeing the analysis
      await t.db.query(
        `UPDATE photos SET analyzed_at = now() - interval '5 seconds' WHERE id = $1`,
        [photoId],
      );
      const afterReview = SiteVisitCopilotResponseSchema.parse(
        (await t.as("anna").patch(`/api/visits/${visitId}/items/item-roof-tile`, {
          value: "opt-clay",
          note: "Confirmed clay tiles on main roof",
        })).body,
      );
      expect(afterReview.flags.some((f) => f.id.startsWith("flag-override-contradiction-item-roof-tile-"))).toBe(false);
      expect(afterReview.summary.readyForQuote).toBe(true);

      // 5. Real worker RE-RUN of that same photo preserves analyzed_at -> NO false contradiction!
      const rerun = await enqueue(
        t.db,
        "analyze_photo",
        { visitId, photoId },
        { visitId, sourceId: photoId },
      );
      await until(async () => (await getJob(t.db, rerun.id))?.status === "done");

      const afterRerun = SiteVisitCopilotResponseSchema.parse(
        (await t.as("anna").get(`/api/visits/${visitId}`)).body,
      );
      expect(afterRerun.flags.some((f) => f.id.startsWith("flag-override-contradiction-item-roof-tile-"))).toBe(false);
      expect(afterRerun.summary.readyForQuote).toBe(true);
    } finally {
      await worker.stop(1000);
    }
  });

  it("client sync state prevents a stale poll from hiding a successful Save and preserves newer drafts", () => {
    const sync = createVisitSyncState();
    sync.switchVisit("visit-1");

    // 1. User types and clicks Save
    sync.setDraft("item-1", "35A");
    const writeTok = sync.beginWrite("item-1");

    // 2. A poll starts AFTER Save began, reads the OLD value, and responds FIRST
    const overlappingPollTok = sync.beginPoll();
    const staleVisit = { visitId: "visit-1", items: { "item-1": { value: "25A" } } };
    expect(sync.applyPollResult(overlappingPollTok, staleVisit, [])).toBe(false);

    // 3. User keeps typing while Save is still pending
    sync.setDraft("item-1", "35A confirmed");

    // 4. Save responds SECOND -> MUST be applied (never hidden by the overlapping poll)
    const savedVisit = { visitId: "visit-1", items: { "item-1": { value: "35A" } } };
    expect(sync.applyWriteResult(writeTok, savedVisit)).toBe(true);
    expect(sync.latestVisit).toEqual(savedVisit);
    // Newer draft typed while Save was pending MUST be preserved
    expect(sync.draftValues.get("item-1")).toBe("35A confirmed");

    // 5. A poll started BEFORE a subsequent Save that arrives AFTER that Save completes is also discarded
    const earlyPollTok = sync.beginPoll();
    const writeTok2 = sync.beginWrite("item-1");
    const savedVisit2 = { visitId: "visit-1", items: { "item-1": { value: "35A confirmed" } } };
    expect(sync.applyWriteResult(writeTok2, savedVisit2)).toBe(true);
    expect(sync.draftValues.has("item-1")).toBe(false);
    expect(sync.applyPollResult(earlyPollTok, staleVisit, [])).toBe(false);
    expect(sync.latestVisit).toEqual(savedVisit2);

    // 6. Switching visits discards any late response from the old visit
    const oldVisitPoll = sync.beginPoll();
    sync.switchVisit("visit-2");
    expect(sync.applyPollResult(oldVisitPoll, savedVisit2, [])).toBe(false);
    expect(sync.latestVisit).toBeNull();
  });
});
