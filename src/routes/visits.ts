import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { HttpError, notFound } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { log } from "../log.js";
import { buildVisitResponse } from "../visits/build.js";
import { exampleChecklist } from "../visits/checklist.js";
import { ANALYZE_PHOTO, EXTRACT_TRANSCRIPT } from "../visits/jobs.js";
import { TranscriptSchema, VisitId } from "../visits/schemas.js";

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

// Visits. Access: any signed-in user may use any visit (TASK.md default, no owner column).
// A malformed id is treated like an unknown one: 404.
const visitIdOr404 = (raw: string) => {
  const id = VisitId.safeParse(raw);
  if (!id.success) throw notFound();
  return id.data;
};

export function visitsRoutes(db: Db) {
  const r = Router();
  const checklist = exampleChecklist;

  r.post("/", async (req, res) => {
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO visits (checklist_type, created_by) VALUES ($1, $2) RETURNING id", [checklist.type, req.user!.id]);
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
      // Photo rows and their jobs in one transaction: no photo without a job.
      const photoIds = await db.transaction(async (tx) => {
        const ids: string[] = [];
        for (const f of files) {
          const id = path.parse(f.filename).name;
          await tx.query(
            "INSERT INTO photos (id, visit_id, filename, path, mime, size_bytes) VALUES ($1, $2, $3, $4, $5, $6)",
            [id, visitId, safeName(f.originalname), f.path, f.mimetype, f.size]);
          await enqueue(tx, ANALYZE_PHOTO, { photoId: id }, { visitId, photoId: id });
          ids.push(id);
        }
        return ids;
      }).catch((err) => {
        if (err?.code === "23505") throw new HttpError(409, "duplicate_filename", "A photo with this filename already exists");
        throw err;
      });
      log.info("photos_received", { visitId, count: photoIds.length });
      res.status(202).json({ visitId, photoIds });
    } catch (err) {
      await Promise.all(files.map((f) => rm(f.path, { force: true }))); // nothing saved → no orphan files
      throw err;
    }
  });

  r.get("/:id", async (req, res) => {
    const out = await buildVisitResponse(db, visitIdOr404(req.params.id), checklist, [env.GEMINI_MODEL_FAST]);
    if (!out) throw notFound();
    res.json(out);
  });

  return r;
}
