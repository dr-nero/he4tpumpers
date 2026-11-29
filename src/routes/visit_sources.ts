import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { HttpError, notFound } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { log } from "../log.js";
import { emitVisitUpdated } from "../visits/events.js";
import { EXTRACT_MESSAGE, PROCESS_VOICE_NOTE } from "../visits/jobs.js";
import { VisitId } from "../visits/schemas.js";

export const VOICE_NOTE_MAX_BYTES = 10 * 1024 * 1024;

const AUDIO_MIME_EXT = new Map<string, string>([
  ["audio/wav", ".wav"],
  ["audio/x-wav", ".wav"],
  ["audio/wave", ".wav"],
  ["audio/vnd.wave", ".wav"],
  ["audio/mpeg", ".mp3"],
  ["audio/mp3", ".mp3"],
  ["audio/mp4", ".m4a"],
  ["audio/x-m4a", ".m4a"],
  ["audio/m4a", ".m4a"],
  ["audio/aac", ".m4a"],
  ["audio/ogg", ".ogg"],
  ["audio/vorbis", ".ogg"],
  ["audio/webm", ".webm"],
  ["audio/pcm", ".pcm"],
  ["audio/l16", ".pcm"],
]);

const ALLOWED_AUDIO_EXTS = new Set([".wav", ".mp3", ".m4a", ".ogg", ".webm", ".pcm"]);

function resolveAudioExt(mimetype: string, originalname: string): string | null {
  const baseMime = mimetype.toLowerCase().split(";")[0]!.trim();
  const mapped = AUDIO_MIME_EXT.get(baseMime);
  if (mapped) return mapped;
  if (baseMime === "application/octet-stream") {
    const ext = path.extname(originalname).toLowerCase();
    if (ALLOWED_AUDIO_EXTS.has(ext)) return ext;
  }
  return null;
}

function safeAudioName(original: string, fallbackExt = ".wav"): string {
  const cleaned = path
    .basename(original.replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 200);
  return cleaned || `voice_note${fallbackExt}`;
}

const multerVoiceUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const dir = path.join(env.UPLOAD_DIR, String(req.params.id));
      mkdir(dir, { recursive: true }).then(() => cb(null, dir), (err) => cb(err, dir));
    },
    filename: (_req, file, cb) => {
      const ext = resolveAudioExt(file.mimetype, file.originalname) ?? ".wav";
      cb(null, `${randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: VOICE_NOTE_MAX_BYTES, files: 1, fields: 5 },
  defParamCharset: "utf8",
  fileFilter: (_req, file, cb) => {
    if (resolveAudioExt(file.mimetype, file.originalname)) {
      cb(null, true);
    } else {
      cb(new HttpError(400, "bad_file_type", "Only WAV, MP3, M4A, OGG, WebM, and PCM voice notes are allowed"));
    }
  },
}).single("audio");

const uploadVoiceNote: RequestHandler = (req, res, next) =>
  multerVoiceUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      return next(
        err.code === "LIMIT_FILE_SIZE"
          ? new HttpError(413, "too_large", `Voice notes must be at most ${VOICE_NOTE_MAX_BYTES / 1024 / 1024} MB`)
          : new HttpError(
              400,
              "bad_upload",
              err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE"
                ? `Send one audio file in the "audio" field`
                : err.message,
            ),
      );
    }
    next(err);
  });

const VoiceNoteSegmentSchema = z.object({
  timeSeconds: z.number().min(0),
  text: z.string().trim().min(1).max(4000),
});

const VoiceNoteJsonBody = z
  .object({
    filename: z.string().trim().min(1).max(200).optional(),
    file: z.string().trim().min(1).max(200).optional(),
    transcriptText: z.string().trim().min(1).max(20_000).optional(),
    durationSeconds: z.number().min(0).optional(),
    segments: z.array(VoiceNoteSegmentSchema).min(1).max(1000).optional(),
  })
  .refine((b) => Boolean(b.transcriptText) || Boolean(b.segments && b.segments.length > 0), {
    message: "transcriptText or non-empty segments is required",
  });

const MessageBody = z
  .object({
    sourceType: z.enum(["email", "sms", "whatsapp", "note"]).optional(),
    sender: z.string().trim().max(300).optional(),
    from: z.string().trim().max(300).optional(),
    subject: z.string().trim().max(500).optional(),
    body: z.string().max(20_000).optional(),
    text: z.string().max(20_000).optional(),
  })
  .refine((b) => ((b.body ?? b.text) ?? "").trim().length > 0, {
    message: "Non-empty body or text is required",
  });

const visitIdOr404 = (raw: string) => {
  const id = VisitId.safeParse(raw);
  if (!id.success) throw notFound();
  return id.data;
};

export function visitSourcesRoutes(db: Db) {
  const r = Router();

  // Voice notes: accepts multipart/form-data (`audio`) OR application/json (`transcriptText` / `voice_note.json`).
  r.post(
    "/:id/voice-notes",
    async (req, res, next) => {
      const visitId = visitIdOr404(String(req.params.id));
      if (!req.is("multipart/form-data")) {
        const parsed = VoiceNoteJsonBody.parse(req.body);
        const filename = safeAudioName(parsed.filename ?? parsed.file ?? "voice_note.wav");
        const transcriptText =
          parsed.transcriptText ?? parsed.segments!.map((s) => s.text.trim()).join(" ");
        const out = await db.transaction(async (tx) => {
          const v = await tx.query("SELECT id FROM visits WHERE id = $1", [visitId]);
          if (!v.rows[0]) throw notFound();
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO visit_voice_notes (visit_id, filename, path, mime, transcript_text, segments, created_by)
             VALUES ($1, $2, NULL, NULL, $3, $4, $5) RETURNING id`,
            [
              visitId,
              filename,
              transcriptText,
              parsed.segments ? JSON.stringify(parsed.segments) : null,
              req.user!.id,
            ],
          );
          const voiceNoteId = rows[0]!.id;
          const job = await enqueue(tx, PROCESS_VOICE_NOTE, { voiceNoteId }, { visitId });
          return { voiceNoteId, jobId: job.id };
        });
        log.info("voice_note_received", { visitId, voiceNoteId: out.voiceNoteId, jobId: out.jobId, mode: "json" });
        emitVisitUpdated(visitId, "voice_note_added", { voiceNoteId: out.voiceNoteId });
        res.status(202).json({ visitId, voiceNoteId: out.voiceNoteId, jobId: out.jobId });
        return;
      }

      // Verify visit exists before multer writes audio to disk.
      const { rows } = await db.query("SELECT id FROM visits WHERE id = $1", [visitId]);
      if (!rows[0]) throw notFound();
      next();
    },
    uploadVoiceNote,
    async (req, res) => {
      const visitId = String(req.params.id);
      const file = req.file;
      if (!file) throw new HttpError(400, "no_file", `Send an audio file in the "audio" field`);
      try {
        const ext = resolveAudioExt(file.mimetype, file.originalname) ?? ".wav";
        const filename = safeAudioName(file.originalname, ext);
        const voiceNoteId = path.parse(file.filename).name;
        const transcriptText =
          typeof req.body?.transcriptText === "string" && req.body.transcriptText.trim().length > 0
            ? req.body.transcriptText.trim().slice(0, 20_000)
            : null;
        const baseMime = file.mimetype.toLowerCase().split(";")[0]!.trim();

        const job = await db.transaction(async (tx) => {
          const v = await tx.query("SELECT id FROM visits WHERE id = $1", [visitId]);
          if (!v.rows[0]) throw notFound();
          await tx.query(
            `INSERT INTO visit_voice_notes (id, visit_id, filename, path, mime, transcript_text, segments, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, NULL, $7)`,
            [voiceNoteId, visitId, filename, file.path, baseMime, transcriptText, req.user!.id],
          );
          return enqueue(tx, PROCESS_VOICE_NOTE, { voiceNoteId }, { visitId });
        });

        log.info("voice_note_received", { visitId, voiceNoteId, jobId: job.id, mode: "multipart" });
        emitVisitUpdated(visitId, "voice_note_added", { voiceNoteId });
        res.status(202).json({ visitId, voiceNoteId, jobId: job.id });
      } catch (err) {
        await rm(file.path, { force: true });
        throw err;
      }
    },
  );

  // Follow-up emails / SMS / WhatsApp / text notes attached to an existing visit.
  r.post("/:id/messages", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const parsed = MessageBody.parse(req.body);
    const body = (parsed.body ?? parsed.text)!.trim();
    const sourceType = parsed.sourceType ?? (parsed.subject || parsed.from ? "email" : "note");
    const sender = parsed.sender || parsed.from || null;
    const subject = parsed.subject || null;

    const out = await db.transaction(async (tx) => {
      const v = await tx.query("SELECT id FROM visits WHERE id = $1", [visitId]);
      if (!v.rows[0]) throw notFound();
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO visit_messages (visit_id, source_type, sender, subject, body, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [visitId, sourceType, sender, subject, body, req.user!.id],
      );
      const messageId = rows[0]!.id;
      const job = await enqueue(tx, EXTRACT_MESSAGE, { messageId }, { visitId });
      return { messageId, jobId: job.id };
    });

    log.info("message_received", { visitId, messageId: out.messageId, jobId: out.jobId, sourceType });
    emitVisitUpdated(visitId, "message_added", { messageId: out.messageId });
    res.status(202).json({ visitId, messageId: out.messageId, jobId: out.jobId });
  });

  return r;
}
