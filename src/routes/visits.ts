import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { ChecklistItemValueSchema } from "../../shared/contract.schema.js";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { HttpError, notFound } from "../errors.js";
import { saveChecklistSnapshot } from "../integrations/clickhouse.js";
import { sendMissingInfoRequest } from "../integrations/vonage.js";
import { enqueue } from "../jobs/queue.js";
import { log } from "../log.js";
import { buildVisitAudit, listVisits } from "../visits/audit.js";
import { buildVisitResponse, resolveVisitChecklist } from "../visits/build.js";
import { exampleChecklist, parseChecklist, valueFits, type RawChecklist } from "../visits/checklist.js";
import { ANALYZE_PHOTO, EXTRACT_TRANSCRIPT } from "../visits/jobs.js";
import { photoStore } from "../visits/photoStore.js";
import { publicQuickCheck, quickCheckPhoto } from "../visits/quickCheck.js";
import { MAX_SEGMENTS, SegmentsChunkSchema, TranscriptSchema, VisitId, type Transcript } from "../visits/schemas.js";

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_MAX_FILES = 20;
const ALLOWED = new Map([["image/jpeg", ".jpg"], ["image/png", ".png"]]);

const multerUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const dir = path.join(env.UPLOAD_DIR, String(req.params.id));
      mkdir(dir, { recursive: true }).then(() => cb(null, dir), (err) => cb(err, dir));
    },
    // Stored under a random id, never the client's filename.
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${ALLOWED.get(file.mimetype)}`),
  }),
  limits: { fileSize: PHOTO_MAX_BYTES, files: PHOTO_MAX_FILES, fields: 5 },
  defParamCharset: "utf8",
  fileFilter: (_req, file, cb) =>
    ALLOWED.has(file.mimetype) ? cb(null, true) : cb(new HttpError(400, "bad_file_type", "Only JPEG and PNG photos")),
}).array("photos", PHOTO_MAX_FILES);

// multer errors → our error format (multer removes the files it already wrote).
const uploadPhotos: RequestHandler = (req, res, next) =>
  multerUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      return next(err.code === "LIMIT_FILE_SIZE"
        ? new HttpError(413, "too_large", `Photos must be at most ${PHOTO_MAX_BYTES / 1024 / 1024} MB`)
        : new HttpError(400, "bad_upload", err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE"
          ? `At most ${PHOTO_MAX_FILES} photos, in the "photos" field` : err.message));
    }
    next(err);
  });

/** The file must really be what its type says (the client-sent mimetype alone is not trusted). */
async function looksLike(file: string, mime: string): Promise<boolean> {
  const fh = await open(file, "r");
  try {
    const { buffer } = await fh.read(Buffer.alloc(8), 0, 8, 0);
    if (mime === "image/jpeg") return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  } finally {
    await fh.close();
  }
}

/** Display filename: no path parts or control characters, at most 200 chars. Empty → 400. */
function safeName(original: string): string {
  const name = path.basename(original.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  if (!name) throw new HttpError(400, "bad_filename", "Photo needs a filename");
  return name;
}

/** ItemOverrideRequest (shared/contract.types.ts) with length limits. `value: null` clears the answer. */
const OverrideBody = z.object({
  value: ChecklistItemValueSchema,
  note: z.string().max(2000).optional(),
  resolveFlagIds: z.array(z.string().min(1).max(200)).max(50).default([]),
});

const CreateVisitBody = z
  .object({
    checklistType: z.string().trim().min(1).max(100).optional(),
    checklist: z
      .object({
        name: z.string().optional(),
        type: z.string(),
        blocks: z.array(z.any()),
      })
      .passthrough()
      .optional(),
  })
  .optional();

const RequestMissingInfoBody = z.object({
  toPhoneNumber: z.string().trim().min(8).max(24),
  missingSummary: z.string().trim().min(2).max(400).optional(),
  uploadUrl: z.string().url().optional(),
});

const ResolveFlagBody = z
  .object({
    note: z.string().max(2000).optional(),
  })
  .optional();

const FlagIdParam = z.string().trim().min(1).max(200);

const ListVisitsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Visits. Access: any signed-in user may use any visit (TASK.md default, no owner column).
// A malformed id is treated like an unknown one: 404.
const visitIdOr404 = (raw: string) => {
  const id = VisitId.safeParse(raw);
  if (!id.success) throw notFound();
  return id.data;
};

export function visitsRoutes(db: Db) {
  const r = Router();
  const defaultChecklist = exampleChecklist;

  r.get("/", async (req, res) => {
    const { limit } = ListVisitsQuery.parse(req.query);
    const visits = await listVisits(db, defaultChecklist, [env.GEMINI_MODEL_FAST], limit);
    res.json({ visits });
  });

  r.post("/", async (req, res) => {
    const body = CreateVisitBody.parse(req.body);
    let customRaw: RawChecklist | null = null;
    let checklistType = body?.checklistType ?? defaultChecklist.type;
    if (body?.checklist) {
      const parsed = parseChecklist(body.checklist as RawChecklist);
      customRaw = body.checklist as RawChecklist;
      checklistType = body.checklistType ?? parsed.type;
    }
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO visits (checklist_type, checklist, created_by) VALUES ($1, $2, $3) RETURNING id",
      [checklistType, customRaw ? JSON.stringify(customRaw) : null, req.user!.id],
    );
    log.info("visit_created", { visitId: rows[0]!.id, userId: req.user!.id });
    res.status(201).json({ visitId: rows[0]!.id });
  });

  // Saving the transcript and enqueuing its job happen in one transaction: no transcript without a job.
  r.post("/:id/transcript", async (req, res) => {
    const visitId = visitIdOr404(req.params.id);
    const transcript = TranscriptSchema.parse(req.body);
    const job = await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ v: number }>(
        "UPDATE visits SET transcript = $2, transcript_version = transcript_version + 1 WHERE id = $1 RETURNING transcript_version AS v",
        [visitId, JSON.stringify(transcript)]);
      if (!rows[0]) throw notFound();
      return enqueue(tx, EXTRACT_TRANSCRIPT, { visitId, version: rows[0].v }, { visitId });
    });
    log.info("transcript_received", { visitId, jobId: job.id, segments: transcript.segments.length });
    res.status(202).json({ visitId, jobId: job.id });
  });

  /**
   * Live replay: append a chunk of segments. One transaction (visit row locked, so chunks never lose each other):
   * bump transcript_version, then point the visit's still-queued extract_transcript job at the new version,
   * or enqueue one if none is queued. A job already running for an older version is left alone; its save is
   * skipped by the version check and the queued job covers the latest transcript.
   */
  r.post("/:id/transcript/segments", async (req, res) => {
    const visitId = visitIdOr404(req.params.id);
    const chunk = SegmentsChunkSchema.parse(req.body);
    const out = await db.transaction(async (tx) => {
      const cur = await tx.query<{ transcript: Transcript | null }>("SELECT transcript FROM visits WHERE id = $1 FOR UPDATE", [visitId]);
      if (!cur.rows[0]) throw notFound();
      const prev = cur.rows[0].transcript;
      if ((prev?.segments.length ?? 0) + chunk.segments.length > MAX_SEGMENTS) throw new HttpError(413, "too_many_segments");
      const transcript = TranscriptSchema.parse({ ...(prev ?? {}), segments: [...(prev?.segments ?? []), ...chunk.segments] });
      const { rows } = await tx.query<{ v: number }>(
        "UPDATE visits SET transcript = $2, transcript_version = transcript_version + 1 WHERE id = $1 RETURNING transcript_version AS v",
        [visitId, JSON.stringify(transcript)]);
      const version = rows[0]!.v;
      const payload = JSON.stringify({ visitId, version });
      // status = 'queued' is re-checked after any row lock a claiming worker holds: a job claimed meanwhile
      // no longer matches, and we enqueue a new one instead.
      const pending = await tx.query<{ id: string }>(
        `UPDATE jobs SET payload = $2, updated_at = now() WHERE visit_id = $1 AND kind = $3 AND status = 'queued' RETURNING id`,
        [visitId, payload, EXTRACT_TRANSCRIPT]);
      const jobId = pending.rows[0]?.id ?? (await enqueue(tx, EXTRACT_TRANSCRIPT, { visitId, version }, { visitId })).id;
      return { version, segmentCount: transcript.segments.length, jobId, reused: pending.rows.length > 0 };
    });
    log.info("transcript_chunk_received", { visitId, jobId: out.jobId, version: out.version, segments: out.segmentCount,
      added: chunk.segments.length, reusedJob: out.reused, final: chunk.final ?? false });
    res.status(202).json({ version: out.version, segmentCount: out.segmentCount });
  });

  // Photos: the visit must exist before multer writes anything to disk.
  r.post("/:id/photos", async (req, _res, next) => {
    const visitId = visitIdOr404(String(req.params.id));
    const { rows } = await db.query("SELECT id FROM visits WHERE id = $1", [visitId]);
    if (!rows[0]) throw notFound();
    next();
  }, uploadPhotos, async (req, res) => {
    const visitId = req.params.id as string;
    const files = (req.files ?? []) as Express.Multer.File[];
    try {
      if (files.length === 0) throw new HttpError(400, "no_files", `Send photos in the "photos" field`);
      const names = new Set<string>();
      for (const f of files) {
        if (!(await looksLike(f.path, f.mimetype))) throw new HttpError(400, "bad_file_type", "File content is not a JPEG or PNG");
        const name = safeName(f.originalname);
        if (names.has(name)) throw new HttpError(409, "duplicate_filename", "Two photos share a filename");
        names.add(name);
      }
      // Quality gate, part 1: a fast plain-code check per photo, before the transaction (CPU work, no locks held).
      const checks = await Promise.all(files.map((f) => quickCheckPhoto(f.path)));
      // Photo rows, their bytes (PHOTO_STORE=db) and their jobs in one transaction: no photo without a job.
      const store = photoStore();
      const photoIds = await db.transaction(async (tx) => {
        const ids: string[] = [];
        for (const [i, f] of files.entries()) {
          const id = path.parse(f.filename).name;
          await tx.query(
            "INSERT INTO photos (id, visit_id, filename, path, mime, size_bytes, quick_check) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            [id, visitId, safeName(f.originalname), store.rowPath(f.path), f.mimetype, f.size, JSON.stringify(checks[i])]);
          await store.save(tx, { id, mime: f.mimetype, uploadedPath: f.path });
          await enqueue(tx, ANALYZE_PHOTO, { photoId: id }, { visitId, photoId: id });
          ids.push(id);
        }
        return ids;
      }).catch((err) => {
        if (err?.code === "23505") throw new HttpError(409, "duplicate_filename", "A photo with this filename already exists");
        throw err;
      });
      await store.afterCommit(files.map((f) => f.path));
      log.info("photos_received", { visitId, count: photoIds.length, store: store.kind, quickCheckFailed: checks.filter((c) => !c.ok).length });
      res.status(202).json({
        visitId,
        photoIds,
        photos: files.map((f, i) => ({ photoId: photoIds[i]!, filename: safeName(f.originalname), quickCheck: publicQuickCheck(checks[i]!) })),
      });
    } catch (err) {
      await Promise.all(files.map((f) => rm(f.path, { force: true }))); // nothing saved → no orphan files
      throw err;
    }
  });

  // Override one item and/or resolve flags. Overrides are append-only (latest wins); raw facts are kept.
  r.patch("/:id/items/:itemId", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const vRow = await db.query<{ checklist: RawChecklist | null }>("SELECT checklist FROM visits WHERE id = $1", [visitId]);
    if (!vRow.rows[0]) throw notFound();
    const checklist = resolveVisitChecklist(vRow.rows[0].checklist, defaultChecklist);
    const item = checklist.byId.get(String(req.params.itemId));
    if (!item) throw notFound("Unknown checklist item");
    const body = OverrideBody.parse(req.body);
    if (item.type === "Signature") throw new HttpError(400, "not_overridable", "Signatures are given by a person");
    if (!valueFits(item, body.value)) throw new HttpError(400, "bad_value", `Value does not fit this ${item.type} item`);

    await db.transaction(async (tx) => {
      const v = await tx.query("SELECT id FROM visits WHERE id = $1 FOR UPDATE", [visitId]);
      if (!v.rows[0]) throw notFound();
      if (item.type === "Image") {
        // Only photos of this visit can go into a slot.
        const files = Object.values(body.value as Record<string, string[]>).flat();
        const known = await tx.query<{ filename: string }>(
          "SELECT filename FROM photos WHERE visit_id = $1 AND filename = ANY($2::text[])", [visitId, files]);
        if (new Set(known.rows.map((r) => r.filename)).size !== new Set(files).size)
          throw new HttpError(400, "unknown_photo", "Only photos uploaded to this visit can be assigned");
      }
      await tx.query(
        "INSERT INTO overrides (visit_id, item_id, value, note, created_by) VALUES ($1, $2, $3, $4, $5)",
        [visitId, item.id, JSON.stringify(body.value), body.note ?? null, req.user!.id]);
      for (const flagId of new Set(body.resolveFlagIds)) {
        await tx.query(
          `INSERT INTO flag_resolutions (visit_id, flag_id, note, created_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (visit_id, flag_id) DO NOTHING`,
          [visitId, flagId, body.note ?? null, req.user!.id]);
      }
    });
    log.info("item_overridden", { visitId, itemId: item.id, userId: req.user!.id, resolvedFlags: body.resolveFlagIds.length });
    const out = await buildVisitResponse(db, visitId, defaultChecklist, [env.GEMINI_MODEL_FAST]);
    if (out) void saveChecklistSnapshot(out, "override_applied");
    res.json(out);
  });

  // Stretch: send SMS follow-up for a visit's open missing_info flags via Vonage.
  r.post("/:id/request-missing-info", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const body = RequestMissingInfoBody.parse(req.body);
    const out = await buildVisitResponse(db, visitId, defaultChecklist, [env.GEMINI_MODEL_FAST]);
    if (!out) throw notFound();
    const missingFlags = out.flags.filter((f) => f.category === "missing_info" && !f.resolved);
    const summary =
      body.missingSummary ??
      (missingFlags.map((f) => f.title).slice(0, 3).join("; ") || "missing site visit photo / detail");
    try {
      const sms = await sendMissingInfoRequest({
        toPhoneNumber: body.toPhoneNumber,
        missingSummary: summary,
        visitId,
        uploadUrl: body.uploadUrl,
      });
      res.status(sms.sent ? 201 : 200).json(sms);
    } catch (err) {
      throw new HttpError(400, "sms_failed", String((err as Error)?.message ?? err));
    }
  });

  // The image itself (dev page thumbnails). Looked up by visit + filename in the DB, never by a client path.
  r.get("/:id/photos/:filename/file", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const { rows } = await db.query<{ id: string; path: string; mime: string }>(
      "SELECT id, path, mime FROM photos WHERE visit_id = $1 AND filename = $2", [visitId, String(req.params.filename)]);
    if (!rows[0]) throw notFound();
    const bytes = await photoStore().read(db, rows[0]);
    if (!bytes) throw notFound();
    res.set({ "content-type": rows[0].mime, "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" });
    res.send(bytes);
  });

  // Direct flag resolution / reopen (works even for flags without relatedItemIds).
  r.post("/:id/flags/:flagId/resolve", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const flagId = FlagIdParam.parse(String(req.params.flagId));
    const body = ResolveFlagBody.parse(req.body);
    const exists = await db.query("SELECT id FROM visits WHERE id = $1", [visitId]);
    if (!exists.rows[0]) throw notFound();
    await db.query(
      `INSERT INTO flag_resolutions (visit_id, flag_id, note, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (visit_id, flag_id) DO UPDATE SET note = EXCLUDED.note, created_by = EXCLUDED.created_by, created_at = now()`,
      [visitId, flagId, body?.note ?? null, req.user!.id],
    );
    log.info("flag_resolved", { visitId, flagId, userId: req.user!.id });
    const out = await buildVisitResponse(db, visitId, defaultChecklist, [env.GEMINI_MODEL_FAST]);
    if (out) void saveChecklistSnapshot(out, "override_applied");
    res.json(out);
  });

  r.delete("/:id/flags/:flagId/resolve", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const flagId = FlagIdParam.parse(String(req.params.flagId));
    const exists = await db.query("SELECT id FROM visits WHERE id = $1", [visitId]);
    if (!exists.rows[0]) throw notFound();
    await db.query("DELETE FROM flag_resolutions WHERE visit_id = $1 AND flag_id = $2", [visitId, flagId]);
    log.info("flag_reopened", { visitId, flagId, userId: req.user!.id });
    const out = await buildVisitResponse(db, visitId, defaultChecklist, [env.GEMINI_MODEL_FAST]);
    if (out) void saveChecklistSnapshot(out, "override_applied");
    res.json(out);
  });

  // Full provenance, citations, transcript, checklist structure, and chronological history for post-interview dashboard.
  r.get("/:id/audit", async (req, res) => {
    const out = await buildVisitAudit(db, visitIdOr404(req.params.id), defaultChecklist);
    if (!out) throw notFound();
    res.json(out);
  });

  r.get("/:id", async (req, res) => {
    const out = await buildVisitResponse(db, visitIdOr404(req.params.id), defaultChecklist, [env.GEMINI_MODEL_FAST]);
    if (!out) throw notFound();
    res.json(out);
  });

  return r;
}
