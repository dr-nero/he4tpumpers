import crypto, { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { Router, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { hashSecretToken } from "../auth.js";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { HttpError, notFound } from "../errors.js";
import { normalizePhoneE164Digits, sendMissingInfoRequest, type VonageConfigOptions } from "../integrations/vonage.js";
import { enqueue } from "../jobs/queue.js";
import { log } from "../log.js";
import { buildVisitResponse } from "../visits/build.js";
import { exampleChecklist } from "../visits/checklist.js";
import { emitVisitUpdated } from "../visits/events.js";
import { ANALYZE_PHOTO } from "../visits/jobs.js";
import { photoStore } from "../visits/photoStore.js";
import { publicQuickCheck, quickCheckPhoto } from "../visits/quickCheck.js";
import { VisitId } from "../visits/schemas.js";

const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTO_MAX_FILES = 20;
const ALLOWED = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
]);

type UploadTokenRow = {
  id: string;
  visit_id: string;
  requested_info: string;
  max_files: number;
  files_uploaded: number;
  expires_at: string | Date;
  revoked: boolean;
};

const requestUploadToken = new WeakMap<Request, UploadTokenRow>();

const multerUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const tok = requestUploadToken.get(req);
      if (!tok) return cb(new Error("Missing upload token context"), "");
      const dir = path.join(env.UPLOAD_DIR, tok.visit_id);
      mkdir(dir, { recursive: true }).then(
        () => cb(null, dir),
        (err) => cb(err, dir),
      );
    },
    // Stored under a random id, never the client's filename.
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${ALLOWED.get(file.mimetype)}`),
  }),
  limits: { fileSize: PHOTO_MAX_BYTES, files: PHOTO_MAX_FILES, fields: 5 },
  defParamCharset: "utf8",
  fileFilter: (_req, file, cb) =>
    ALLOWED.has(file.mimetype)
      ? cb(null, true)
      : cb(new HttpError(400, "bad_file_type", "Only JPEG and PNG photos")),
}).array("photos", PHOTO_MAX_FILES);

const uploadPublicPhotos: RequestHandler = (req, res, next) =>
  multerUpload(req, res, (err: unknown) => {
    if (!err) return next();

    const partialFiles = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
    const finish = (mappedErr: unknown) => {
      if (partialFiles.length === 0) return next(mappedErr);
      void Promise.all(partialFiles.map((f) => rm(f.path, { force: true }))).finally(() => next(mappedErr));
    };

    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return finish(new HttpError(413, "too_large", `Photos must be at most ${PHOTO_MAX_BYTES / 1024 / 1024} MB`));
      }
      if (err.code === "LIMIT_FILE_COUNT") {
        return finish(new HttpError(400, "quota_exceeded", `At most ${PHOTO_MAX_FILES} photos allowed`));
      }
      return finish(
        new HttpError(
          400,
          "bad_upload",
          err.code === "LIMIT_UNEXPECTED_FILE" ? `Send photos in the "photos" field` : err.message,
        ),
      );
    }
    finish(err);
  });

/** Verify magic bytes on disk so client-supplied Content-Type cannot spoof file type. */
async function looksLike(file: string, mime: string): Promise<boolean> {
  const fh = await open(file, "r");
  try {
    const { bytesRead, buffer } = await fh.read(Buffer.alloc(8), 0, 8, 0);
    if (mime === "image/jpeg") {
      return bytesRead >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (mime === "image/png") {
      return (
        bytesRead >= 8 &&
        buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      );
    }
    return false;
  } finally {
    await fh.close();
  }
}

/** Display filename: no path parts or control characters, at most 200 chars. Empty -> 400. */
function safeName(original: string): string {
  const name = path
    .basename(original.replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 200);
  if (!name) throw new HttpError(400, "bad_filename", "Photo needs a filename");
  return name;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const visitIdOr404 = (raw: string) => {
  const id = VisitId.safeParse(raw);
  if (!id.success) throw notFound();
  return id.data;
};

const CreateUploadLinkBody = z.object({
  requestedInfo: z.string().trim().min(1).max(400).optional(),
  maxFiles: z.number().int().min(1).max(20).default(5),
  ttlHours: z.number().int().min(1).max(168).default(48),
  toPhoneNumber: z.string().trim().min(8).max(24).optional(),
  baseUrl: z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "baseUrl must use http or https")
    .optional(),
});

async function loadValidUploadToken(db: Pick<Db, "query">, rawToken: string): Promise<UploadTokenRow> {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length > 256) throw notFound("Upload link not found");
  const tokenHash = hashSecretToken(trimmed);
  const { rows } = await db.query<UploadTokenRow>(
    `SELECT id, visit_id, requested_info, max_files, files_uploaded, expires_at, revoked
     FROM visit_upload_tokens
     WHERE token_hash = $1`,
    [tokenHash],
  );
  const tok = rows[0];
  if (!tok) throw notFound("Upload link not found");
  if (tok.revoked) throw new HttpError(410, "link_revoked", "This upload link has been revoked");
  if (new Date(tok.expires_at).getTime() <= Date.now()) {
    throw new HttpError(410, "link_expired", "This upload link has expired");
  }
  return tok;
}

function setNoLeakHeaders(res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function renderStatusErrorHtml(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 24px 16px; background: #f8fafc; color: #0f172a; }
    .card { max-width: 480px; margin: 32px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 24px; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05); }
    h1 { font-size: 1.25rem; margin: 0 0 8px; color: #991b1b; }
    p { margin: 0; line-height: 1.5; color: #475569; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

function renderUploadPageHtml(opts: {
  token: string;
  requestedInfo: string;
  maxFiles: number;
  remainingFiles: number;
  expiresAtIso: string;
}): string {
  const escapedPrompt = escapeHtml(opts.requestedInfo);
  const uploadEndpoint = `/public/upload/${encodeURIComponent(opts.token)}/photos`;
  const disabledAttr = opts.remainingFiles <= 0 ? " disabled" : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Site Visit Photo Upload</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      margin: 0;
      padding: 20px 14px;
      background: #f1f5f9;
      color: #0f172a;
    }
    .card {
      max-width: 480px;
      margin: 0 auto;
      background: #ffffff;
      border-radius: 16px;
      border: 1px solid #cbd5e1;
      padding: 22px 18px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);
    }
    .badge {
      display: inline-block;
      font-size: 0.75rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      background: #dbeafe;
      color: #1e40af;
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 12px;
    }
    h1 { font-size: 1.3rem; margin: 0 0 8px; }
    .prompt-box {
      background: #f8fafc;
      border-left: 4px solid #2563eb;
      padding: 12px 14px;
      border-radius: 8px;
      margin: 14px 0;
    }
    .prompt-label { font-size: 0.8rem; color: #64748b; margin-bottom: 4px; font-weight: 600; }
    .prompt-text { font-size: 1rem; font-weight: 600; color: #0f172a; line-height: 1.4; }
    .meta { font-size: 0.875rem; color: #475569; margin-bottom: 16px; }
    label.file-picker {
      display: block;
      border: 2px dashed #94a3b8;
      border-radius: 12px;
      padding: 18px 14px;
      text-align: center;
      cursor: pointer;
      background: #f8fafc;
      margin-bottom: 14px;
    }
    input[type="file"] { width: 100%; margin-top: 8px; }
    button {
      width: 100%;
      border: none;
      border-radius: 10px;
      padding: 14px 16px;
      font-size: 1rem;
      font-weight: 600;
      background: #2563eb;
      color: #ffffff;
      cursor: pointer;
    }
    button:disabled { background: #94a3b8; cursor: not-allowed; }
    #status {
      margin-top: 14px;
      padding: 12px;
      border-radius: 10px;
      font-size: 0.925rem;
      line-height: 1.4;
      display: none;
    }
    #status.info { display: block; background: #eff6ff; color: #1e3a8a; }
    #status.ok { display: block; background: #ecfdf5; color: #065f46; }
    #status.err { display: block; background: #fef2f2; color: #991b1b; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Secure Homeowner Upload</span>
    <h1>Send Missing Site Visit Photo</h1>
    <div class="prompt-box">
      <div class="prompt-label">Requested by your energy planner</div>
      <div class="prompt-text">${escapedPrompt}</div>
    </div>
    <p class="meta">
      Remaining photo quota: <strong id="remaining-count">${opts.remainingFiles}</strong> of ${opts.maxFiles}
      &middot; JPEG or PNG (max 10 MB each)
    </p>
    <form id="upload-form">
      <label class="file-picker" for="photo-input">
        Tap to take a photo or choose from library
        <input id="photo-input" name="photos" type="file" accept="image/jpeg,image/png" multiple capture="environment"${disabledAttr}>
      </label>
      <button id="submit-btn" type="submit"${disabledAttr}>Upload Photo</button>
    </form>
    <div id="status" role="status" aria-live="polite"></div>
  </main>
  <script>
    (function () {
      var endpoint = ${JSON.stringify(uploadEndpoint)};
      var remaining = ${opts.remainingFiles};
      var form = document.getElementById("upload-form");
      var input = document.getElementById("photo-input");
      var btn = document.getElementById("submit-btn");
      var countEl = document.getElementById("remaining-count");
      var statusEl = document.getElementById("status");

      function showStatus(kind, text) {
        statusEl.className = kind;
        statusEl.textContent = text;
      }

      if (remaining <= 0) {
        showStatus("ok", "All requested photos for this link have already been uploaded. Thank you!");
      }

      form.addEventListener("submit", async function (e) {
        e.preventDefault();
        var files = input.files;
        if (!files || files.length === 0) {
          showStatus("err", "Please take or select at least one JPEG or PNG photo.");
          return;
        }
        if (files.length > remaining) {
          showStatus("err", "You can upload at most " + remaining + " more photo(s) with this link.");
          return;
        }

        var data = new FormData();
        for (var i = 0; i < files.length; i++) {
          data.append("photos", files[i]);
        }

        btn.disabled = true;
        showStatus("info", "Uploading " + files.length + " photo(s)...");

        try {
          var res = await fetch(endpoint, { method: "POST", body: data });
          var payload = await res.json().catch(function () { return {}; });
          if (!res.ok) {
            var msg = (payload && payload.error && payload.error.message) || ("Upload failed (" + res.status + ")");
            showStatus("err", msg);
            btn.disabled = remaining <= 0;
            return;
          }
          remaining = typeof payload.remainingFiles === "number" ? payload.remainingFiles : Math.max(0, remaining - files.length);
          countEl.textContent = String(remaining);
          input.value = "";
          if (remaining <= 0) {
            input.disabled = true;
            btn.disabled = true;
            showStatus("ok", "Upload complete! Thank you — our planner is analyzing your photo now.");
          } else {
            btn.disabled = false;
            showStatus("ok", "Uploaded successfully! You can upload up to " + remaining + " more photo(s) if needed.");
          }
        } catch (_err) {
          showStatus("err", "Network error while uploading. Please check your connection and try again.");
          btn.disabled = remaining <= 0;
        }
      });
    })();
  </script>
</body>
</html>`;
}

/**
 * Authenticated routes mounted under `/api/visits` (behind `requireUser`):
 * generates a scoped homeowner upload magic link and optionally sends it via Vonage SMS.
 */
export function visitUploadLinkRoutes(db: Db, vonageOpts?: VonageConfigOptions) {
  const r = Router();

  r.post("/:id/upload-links", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    if (req.body !== undefined && (typeof req.body !== "object" || req.body === null || Array.isArray(req.body))) {
      throw new HttpError(400, "bad_input", "Request body must be a JSON object");
    }
    const body = CreateUploadLinkBody.parse(req.body ?? {});

    const visit = await buildVisitResponse(db, visitId, exampleChecklist, [env.GEMINI_MODEL_FAST]);
    if (!visit) throw notFound();

    let requestedInfo = body.requestedInfo;
    if (!requestedInfo) {
      const missingFlags = visit.flags.filter((f) => f.category === "missing_info" && !f.resolved);
      const highMissing = missingFlags.filter((f) => f.level === "high");
      const prioritized = highMissing.length > 0 ? highMissing : missingFlags;
      requestedInfo = prioritized.map((f) => f.title).slice(0, 3).join("; ") || "Missing site visit photo";
    }

    let toPhoneDigits: string | null = null;
    if (body.toPhoneNumber) {
      try {
        toPhoneDigits = normalizePhoneE164Digits(body.toPhoneNumber);
      } catch (err) {
        throw new HttpError(400, "bad_input", String((err as Error).message));
      }
    }
    const token = crypto.randomBytes(24).toString("base64url");
    const tokenHash = hashSecretToken(token);
    const expiresAt = new Date(Date.now() + body.ttlHours * 3600_000);
    const uploadUrl = `${(body.baseUrl ?? `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "")}/public/upload/${token}`;

    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO visit_upload_tokens (token_hash, visit_id, requested_info, max_files, expires_at, created_by, to_phone)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [tokenHash, visitId, requestedInfo, body.maxFiles, expiresAt.toISOString(), req.user!.id, toPhoneDigits],
    );
    const tokenId = rows[0]!.id;

    let sms: Awaited<ReturnType<typeof sendMissingInfoRequest>> | undefined;
    if (body.toPhoneNumber) {
      try {
        sms = await sendMissingInfoRequest({
          ...vonageOpts,
          toPhoneNumber: body.toPhoneNumber,
          missingSummary: requestedInfo,
          visitId,
          uploadUrl,
        });
      } catch (err) {
        await db.query("DELETE FROM visit_upload_tokens WHERE id = $1", [tokenId]);
        throw new HttpError(400, "sms_failed", String((err as Error)?.message ?? err));
      }
    }

    log.info("upload_link_created", { visitId, tokenId, userId: req.user!.id });
    emitVisitUpdated(visitId, "metadata_updated", { uploadLinkCreated: tokenId });
    res.status(201).json({
      tokenId,
      token,
      uploadUrl,
      requestedInfo,
      maxFiles: body.maxFiles,
      expiresAt: expiresAt.toISOString(),
      ...(sms ? { sms } : {}),
    });
  });

  r.get("/:id/upload-links", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const exists = await db.query("SELECT id FROM visits WHERE id = $1", [visitId]);
    if (!exists.rows[0]) throw notFound();
    const { rows } = await db.query<{
      id: string;
      requested_info: string;
      max_files: number;
      files_uploaded: number;
      expires_at: Date | string;
      revoked: boolean;
      to_phone: string | null;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT id, requested_info, max_files, files_uploaded, expires_at, revoked, to_phone, created_by, created_at
       FROM visit_upload_tokens
       WHERE visit_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [visitId],
    );
    res.json({
      visitId,
      uploadLinks: rows.map((row) => ({
        id: row.id,
        requestedInfo: row.requested_info,
        maxFiles: Number(row.max_files),
        filesUploaded: Number(row.files_uploaded),
        remainingFiles: Math.max(0, Number(row.max_files) - Number(row.files_uploaded)),
        expiresAt: new Date(row.expires_at).toISOString(),
        revoked: Boolean(row.revoked),
        toPhone: row.to_phone,
        createdBy: row.created_by,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    });
  });

  r.delete("/:id/upload-links/:tokenId", async (req, res) => {
    const visitId = visitIdOr404(String(req.params.id));
    const tokenId = visitIdOr404(String(req.params.tokenId));
    const { rows } = await db.query<{ id: string }>(
      `UPDATE visit_upload_tokens
       SET revoked = true
       WHERE visit_id = $1 AND id = $2
       RETURNING id`,
      [visitId, tokenId],
    );
    if (!rows[0]) throw notFound();
    log.info("upload_link_revoked", { visitId, tokenId, userId: req.user!.id });
    emitVisitUpdated(visitId, "metadata_updated", { uploadLinkRevoked: tokenId });
    res.json({ revoked: true, tokenId });
  });

  return r;
}

/**
 * Unauthenticated homeowner routes mounted at `/public/upload` before `/api` auth.
 */
export function publicUploadRoutes(db: Db) {
  const r = Router();

  r.get("/:token/info", async (req, res) => {
    setNoLeakHeaders(res);
    const tok = await loadValidUploadToken(db, String(req.params.token));
    res.json({
      visitId: tok.visit_id,
      requestedInfo: tok.requested_info,
      maxFiles: tok.max_files,
      filesUploaded: tok.files_uploaded,
      remainingFiles: Math.max(0, tok.max_files - tok.files_uploaded),
      expiresAt: new Date(tok.expires_at).toISOString(),
    });
  });

  r.get("/:token", async (req, res) => {
    setNoLeakHeaders(res);
    let tok: UploadTokenRow;
    try {
      tok = await loadValidUploadToken(db, String(req.params.token));
    } catch (err) {
      if (err instanceof HttpError && req.accepts(["json", "html"]) === "html") {
        const title =
          err.status === 410
            ? err.code === "link_revoked"
              ? "Upload Link Revoked"
              : "Upload Link Expired"
            : "Upload Link Not Found";
        res.status(err.status).type("html").send(renderStatusErrorHtml(title, err.message));
        return;
      }
      throw err;
    }

    const remainingFiles = Math.max(0, tok.max_files - tok.files_uploaded);
    res.status(200).type("html").send(
      renderUploadPageHtml({
        token: String(req.params.token).trim(),
        requestedInfo: tok.requested_info,
        maxFiles: tok.max_files,
        remainingFiles,
        expiresAtIso: new Date(tok.expires_at).toISOString(),
      }),
    );
  });

  r.post(
    "/:token/photos",
    async (req, res, next) => {
      setNoLeakHeaders(res);
      const tok = await loadValidUploadToken(db, String(req.params.token));
      requestUploadToken.set(req, tok);
      next();
    },
    uploadPublicPhotos,
    async (req, res) => {
      const initialTok = requestUploadToken.get(req)!;
      const files = (req.files ?? []) as Express.Multer.File[];
      try {
        if (files.length === 0) {
          throw new HttpError(400, "no_files", `Send photos in the "photos" field`);
        }
        const names = new Set<string>();
        for (const f of files) {
          if (!(await looksLike(f.path, f.mimetype))) {
            throw new HttpError(400, "bad_file_type", "File content is not a JPEG or PNG");
          }
          const name = safeName(f.originalname);
          if (names.has(name)) {
            throw new HttpError(409, "duplicate_filename", "Two photos share a filename");
          }
          names.add(name);
        }

        // Quality gate, part 1: fast plain-code check per photo (stored; GET shows it as photos[*].retake).
        const checks = await Promise.all(files.map((f) => quickCheckPhoto(f.path)));
        const store = photoStore();
        const out = await db
          .transaction(async (tx) => {
            const locked = await tx.query<UploadTokenRow>(
              `SELECT id, visit_id, requested_info, max_files, files_uploaded, expires_at, revoked
               FROM visit_upload_tokens
               WHERE id = $1
               FOR UPDATE`,
              [initialTok.id],
            );
            const cur = locked.rows[0];
            if (!cur) throw notFound("Upload link not found");
            if (cur.revoked) throw new HttpError(410, "link_revoked", "This upload link has been revoked");
            if (new Date(cur.expires_at).getTime() <= Date.now()) {
              throw new HttpError(410, "link_expired", "This upload link has expired");
            }
            if (cur.files_uploaded + files.length > cur.max_files) {
              const remaining = Math.max(0, cur.max_files - cur.files_uploaded);
              throw new HttpError(
                400,
                "quota_exceeded",
                `Upload exceeds link quota (${remaining} file${remaining === 1 ? "" : "s"} remaining)`,
              );
            }

            const photoIds: string[] = [];
            for (const [i, f] of files.entries()) {
              const id = path.parse(f.filename).name;
              await tx.query(
                "INSERT INTO photos (id, visit_id, filename, path, mime, size_bytes, quick_check) VALUES ($1, $2, $3, $4, $5, $6, $7)",
                [id, cur.visit_id, safeName(f.originalname), store.rowPath(f.path), f.mimetype, f.size, JSON.stringify(checks[i])],
              );
              await store.save(tx, { id, mime: f.mimetype, uploadedPath: f.path });
              await enqueue(tx, ANALYZE_PHOTO, { photoId: id }, { visitId: cur.visit_id, photoId: id });
              photoIds.push(id);
            }

            const updated = await tx.query<{ files_uploaded: number }>(
              "UPDATE visit_upload_tokens SET files_uploaded = files_uploaded + $2 WHERE id = $1 RETURNING files_uploaded",
              [cur.id, files.length],
            );
            const remainingFiles = cur.max_files - updated.rows[0]!.files_uploaded;
            return { visitId: cur.visit_id, photoIds, remainingFiles, tokenId: cur.id };
          })
          .catch((err) => {
            if (err?.code === "23505") {
              throw new HttpError(409, "duplicate_filename", "A photo with this filename already exists");
            }
            throw err;
          });

        await store.afterCommit(files.map((f) => f.path));
        log.info("public_photos_received", {
          visitId: out.visitId,
          tokenId: out.tokenId,
          count: out.photoIds.length,
        });
        emitVisitUpdated(out.visitId, "photo_uploaded", { publicUpload: true, count: out.photoIds.length });
        res.status(202).json({
          visitId: out.visitId,
          photoIds: out.photoIds,
          remainingFiles: out.remainingFiles,
          photos: files.map((f, i) => ({
            photoId: out.photoIds[i]!,
            filename: safeName(f.originalname),
            quickCheck: publicQuickCheck(checks[i]!),
          })),
        });
      } catch (err) {
        await Promise.all(files.map((f) => rm(f.path, { force: true })));
        throw err;
      }
    },
  );

  r.use((_req, _res, next) => next(notFound()));

  return r;
}
