import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { ItemOverrideRequestSchema } from "../../shared/contract.schema.js";
import type { Db } from "../db.js";
import { HttpError, notFound } from "../errors.js";
import { enqueue, retry } from "../jobs/queue.js";
import { log } from "../log.js";
import {
  buildVisitResponse,
  getOwnedVisit,
  listVisitPhotos,
  loadDefaultChecklist,
} from "../visits/service.js";

const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png"]);
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_PHOTOS_PER_REQUEST = 20;

const CreateVisitBody = z
  .object({
    checklistType: z.string().min(1).max(100).optional(),
    checklistName: z.string().min(1).max(200).optional(),
    checklist: z.record(z.string(), z.unknown()).optional(),
  })
  .default({});

const VisitIdParam = z.string().min(1).max(128);
const PhotoIdParam = z.string().min(1).max(128);
const ItemIdParam = z.string().min(1).max(128);
const CaptureIdSchema = z.string().min(1).max(128);

function extForMime(mime: string): string {
  return mime === "image/png" ? ".png" : ".jpg";
}

function sanitizeFilename(original: string, fallbackExt: string): string {
  const base = path.basename(original || `photo${fallbackExt}`).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.length > 0 ? base.slice(0, 180) : `photo${fallbackExt}`;
}

function parseCaptureIds(body: Record<string, unknown> | undefined, headerVal: string | undefined, fileCount: number): Array<string | null> {
  const rawList = body?.captureIds ?? body?.captureId ?? headerVal;
  if (rawList === undefined || rawList === null || rawList === "") {
    return Array.from({ length: fileCount }, () => null);
  }
  const arr = Array.isArray(rawList) ? rawList : [rawList];
  return Array.from({ length: fileCount }, (_, idx) => {
    const val = arr[idx];
    if (val === undefined || val === null || val === "") return null;
    return CaptureIdSchema.parse(String(val));
  });
}

function collectChecklistItemIds(checklist: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  const blocks = Array.isArray(checklist.blocks) ? checklist.blocks : [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const segments = Array.isArray((block as Record<string, unknown>).segments)
      ? ((block as Record<string, unknown>).segments as unknown[])
      : [];
    for (const seg of segments) {
      if (!seg || typeof seg !== "object") continue;
      const items = Array.isArray((seg as Record<string, unknown>).items)
        ? ((seg as Record<string, unknown>).items as unknown[])
        : [];
      for (const item of items) {
        if (item && typeof item === "object" && typeof (item as Record<string, unknown>).id === "string") {
          ids.add((item as Record<string, unknown>).id as string);
        }
      }
    }
  }
  return ids;
}

export interface VisitsRoutesOptions {
  uploadDir?: string;
}

export function visitsRoutes(db: Db, opts: VisitsRoutesOptions = {}) {
  const uploadDir = opts.uploadDir ?? path.resolve("data", "uploads");
  const r = Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_PHOTO_BYTES,
      files: MAX_PHOTOS_PER_REQUEST,
    },
    fileFilter: (_req, file, cb) => {
      if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
        cb(new HttpError(400, "invalid_file_type", "Only JPEG and PNG photos are supported"));
        return;
      }
      cb(null, true);
    },
  });

  const handlePhotoUpload: RequestHandler = (req, res, next) => {
    upload.array("photos", MAX_PHOTOS_PER_REQUEST)(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        return next(new HttpError(400, "upload_error", err.message));
      }
      return next(err);
    });
  };

  const ensureOwnedVisit: RequestHandler = async (req, _res, next) => {
    try {
      const visitId = VisitIdParam.parse(req.params.id);
      await getOwnedVisit(db, visitId, req.user!.id);
      next();
    } catch (err) {
      next(err);
    }
  };

  r.post("/", async (req, res) => {
    const body = CreateVisitBody.parse(req.body ?? {});
    const checklist = body.checklist ?? (await loadDefaultChecklist());
    const checklistType = body.checklistType ?? String(checklist.type ?? "pv");
    const checklistName = body.checklistName ?? String(checklist.name ?? "Site Visit");
    const visitId = randomUUID();

    await db.query(
      `INSERT INTO visits (id, checklist_type, checklist_name, checklist_json, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [visitId, checklistType, checklistName, JSON.stringify(checklist), req.user!.id],
    );

    log.info("visit_created", { visitId, userId: req.user!.id, checklistType });
    res.status(201).json({ visitId });
  });

  r.get("/:id", async (req, res) => {
    const visitId = VisitIdParam.parse(req.params.id);
    const response = await buildVisitResponse(db, visitId, req.user!.id);
    res.json(response);
  });

  r.get("/:id/photos", async (req, res) => {
    const visitId = VisitIdParam.parse(req.params.id);
    const photos = await listVisitPhotos(db, visitId, req.user!.id);
    res.json({ photos });
  });

  r.get("/:id/photos/:photoId/file", async (req, res) => {
    const visitId = VisitIdParam.parse(req.params.id);
    const photoId = PhotoIdParam.parse(req.params.photoId);
    await getOwnedVisit(db, visitId, req.user!.id);

    const { rows } = await db.query<{ mime_type: string; storage_path: string; filename: string }>(
      `SELECT mime_type, storage_path, filename FROM photos WHERE id = $1 AND visit_id = $2`,
      [photoId, visitId],
    );
    const photo = rows[0];
    if (!photo) throw notFound("Photo not found");

    let bytes: Buffer;
    try {
      bytes = await readFile(photo.storage_path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw notFound("Photo file not found");
      }
      throw err;
    }
    res.setHeader("content-type", photo.mime_type);
    res.setHeader("cache-control", "private, max-age=300");
    res.send(bytes);
  });

  r.post("/:id/photos", ensureOwnedVisit, handlePhotoUpload, async (req, res) => {
    const visitId = VisitIdParam.parse(req.params.id);

    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) {
      throw new HttpError(400, "no_photos", "Upload at least one JPEG or PNG photo in field 'photos'");
    }

    const captureIds = parseCaptureIds(
      req.body as Record<string, unknown> | undefined,
      req.header("x-capture-id"),
      files.length,
    );

    const visitUploadDir = path.join(uploadDir, visitId);
    await mkdir(visitUploadDir, { recursive: true });

    const photoIds: string[] = [];
    const jobIds: string[] = [];
    const writtenPaths: string[] = [];

    try {
      await db.transaction(async (tx) => {
        // Serialize concurrent uploads for the same visit so filename disambiguation & captureId checks never race.
        await tx.query(`SELECT id FROM visits WHERE id = $1 FOR UPDATE`, [visitId]);

        const existingRows = await tx.query<{ id: string; filename: string; capture_id: string | null }>(
          `SELECT id, filename, capture_id FROM photos WHERE visit_id = $1`,
          [visitId],
        );
        const usedNames = new Set(existingRows.rows.map((row) => row.filename));
        const byCaptureId = new Map<string, string>();
        for (const row of existingRows.rows) {
          if (row.capture_id) byCaptureId.set(row.capture_id, row.id);
        }

        for (let i = 0; i < files.length; i++) {
          const file = files[i]!;
          const captureId = captureIds[i] ?? null;

          // Idempotent capture retry: return existing photo + latest job without creating a duplicate.
          if (captureId && byCaptureId.has(captureId)) {
            const existingPhotoId = byCaptureId.get(captureId)!;
            const jobRow = await tx.query<{ id: string }>(
              `SELECT id::text AS id FROM jobs WHERE visit_id = $1 AND source_id = $2 ORDER BY id DESC LIMIT 1`,
              [visitId, existingPhotoId],
            );
            photoIds.push(existingPhotoId);
            if (jobRow.rows[0]) jobIds.push(jobRow.rows[0].id);
            continue;
          }

          const photoId = randomUUID();
          const ext = extForMime(file.mimetype);
          let filename = sanitizeFilename(file.originalname, ext);
          if (usedNames.has(filename)) {
            const parsed = path.parse(filename);
            filename = `${parsed.name}_${photoId.slice(0, 8)}${parsed.ext || ext}`;
          }
          usedNames.add(filename);
          if (captureId) byCaptureId.set(captureId, photoId);

          const storagePath = path.join(visitUploadDir, `${photoId}${ext}`);
          const sha256 = createHash("sha256").update(file.buffer).digest("hex");
          await writeFile(storagePath, file.buffer);
          writtenPaths.push(storagePath);

          await tx.query(
            `INSERT INTO photos (id, visit_id, capture_id, filename, mime_type, storage_path, sha256, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')`,
            [photoId, visitId, captureId, filename, file.mimetype, storagePath, sha256],
          );
          const job = await enqueue(
            tx,
            "analyze_photo",
            { visitId, photoId },
            { dedupeKey: `photo:${photoId}`, visitId, sourceId: photoId },
          );
          photoIds.push(photoId);
          jobIds.push(job.id);
        }
      });
    } catch (err) {
      await Promise.all(writtenPaths.map((p) => unlink(p).catch(() => {})));
      throw err;
    }

    log.info("visit_photos_uploaded", { visitId, count: photoIds.length });
    res.status(202).json({ photoIds, jobIds });
  });

  r.post("/:id/photos/:photoId/retry", async (req, res) => {
    const visitId = VisitIdParam.parse(req.params.id);
    const photoId = PhotoIdParam.parse(req.params.photoId);
    await getOwnedVisit(db, visitId, req.user!.id);

    const photoRow = await db.query<{ id: string }>(
      `SELECT id FROM photos WHERE id = $1 AND visit_id = $2`,
      [photoId, visitId],
    );
    if (!photoRow.rows[0]) throw notFound("Photo not found");

    const jobRow = await db.query<{ id: string; status: string }>(
      `SELECT id::text AS id, status FROM jobs WHERE visit_id = $1 AND source_id = $2 ORDER BY id DESC LIMIT 1`,
      [visitId, photoId],
    );
    const latestJob = jobRow.rows[0];
    if (!latestJob || latestJob.status !== "failed") {
      throw new HttpError(409, "not_failed", "Only failed photo jobs can be retried");
    }

    const retried = await retry(db, latestJob.id);
    if (!retried) {
      throw new HttpError(409, "not_failed", "Only failed photo jobs can be retried");
    }
    await db.query(`UPDATE photos SET status = 'queued' WHERE id = $1`, [photoId]);

    log.info("visit_photo_retried", { visitId, photoId, jobId: retried.id });
    res.status(202).json({ photoId, jobId: retried.id });
  });

  r.patch("/:id/items/:itemId", async (req, res) => {
    const visitId = VisitIdParam.parse(req.params.id);
    const itemId = ItemIdParam.parse(req.params.itemId);
    const body = ItemOverrideRequestSchema.parse(req.body);

    const visit = await getOwnedVisit(db, visitId, req.user!.id);
    const validItemIds = collectChecklistItemIds(visit.checklist_json);
    if (!validItemIds.has(itemId)) {
      throw notFound("Checklist item not found");
    }

    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO overrides (visit_id, item_id, value_json, note, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (visit_id, item_id) DO UPDATE SET
           value_json = EXCLUDED.value_json,
           note = EXCLUDED.note,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()`,
        [visitId, itemId, JSON.stringify(body.value), body.note ?? null, req.user!.id],
      );

      for (const flagId of body.resolveFlagIds ?? []) {
        await tx.query(
          `INSERT INTO flag_resolutions (visit_id, flag_id, note, resolved_by, resolved_at)
           VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (visit_id, flag_id) DO UPDATE SET
             note = EXCLUDED.note,
             resolved_by = EXCLUDED.resolved_by,
             resolved_at = now()`,
          [visitId, flagId, body.note ?? null, req.user!.id],
        );
      }
    });

    log.info("visit_item_overridden", { visitId, itemId, resolvedFlags: body.resolveFlagIds?.length ?? 0 });
    const response = await buildVisitResponse(db, visitId, req.user!.id);
    res.json(response);
  });

  return r;
}
