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
import {
  normalizePhoneE164Digits,
  sendMissingInfoRequest,
  type VonageConfigOptions,
} from "../integrations/vonage.js";
import { enqueue } from "../jobs/queue.js";
import { log } from "../log.js";
import { resolveVisitChecklist } from "../visits/build.js";
import { exampleChecklist, type RawChecklist } from "../visits/checklist.js";
import { emitVisitUpdated } from "../visits/events.js";
import { ANALYZE_PHOTO } from "../visits/jobs.js";
import { photoStore } from "../visits/photoStore.js";
import { publicQuickCheck, quickCheckPhoto } from "../visits/quickCheck.js";
import {
  emitRemoteFrame,
  emitRemoteSignal,
  getLatestRemoteFrame,
  subscribeRemoteFrames,
  subscribeRemoteSignals,
  type RemoteSignalEvent,
} from "../visits/remoteEvents.js";
import { VisitId, type Transcript } from "../visits/schemas.js";

const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTO_MAX_FILES_PER_REQ = 5;
const SIGNAL_MAX_PAYLOAD_BYTES = 64_000;
const SSE_POLL_INTERVAL_MS = 1500;
const SSE_KEEPALIVE_MS = 15_000;

const ALLOWED_MIMES = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
]);

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  {
    urls: [
      "stun:stun.l.google.com:19302",
      "stun:stun1.l.google.com:19302",
      "stun:stun.cloudflare.com:3478",
    ],
  },
];

const IceServerSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  username: z.string().optional(),
  credential: z.string().optional(),
});

const IceServersSchema = z.array(IceServerSchema).min(1);

/** Parse `env.ICE_SERVERS_JSON` safely, falling back to Google + Cloudflare public STUN servers. */
export function getConfiguredIceServers(): IceServerConfig[] {
  const raw = env.ICE_SERVERS_JSON?.trim();
  if (!raw) {
    return DEFAULT_ICE_SERVERS.map((s) => ({
      ...s,
      urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
    }));
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = IceServersSchema.safeParse(parsed);
    if (result.success) return result.data;
    log.warn("invalid_ice_servers_json", { reason: "schema_mismatch" });
  } catch {
    log.warn("invalid_ice_servers_json", { reason: "parse_error" });
  }
  return DEFAULT_ICE_SERVERS.map((s) => ({
    ...s,
    urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
  }));
}

type RemoteCallStatus = "waiting" | "connected" | "ended";

type RemoteSessionRow = {
  id: string;
  visit_id: string;
  created_by: string;
  status: RemoteCallStatus;
  guest_label: string | null;
  active_prompt: string | null;
  active_target_item_id: string | null;
  active_target_part_id: string | null;
  max_photos: number;
  photos_uploaded: number;
  guest_connected_at: Date | string | null;
  host_last_seen_at: Date | string | null;
  guest_last_seen_at: Date | string | null;
  expires_at: Date | string;
  revoked: boolean;
  created_at: Date | string;
};

type HostSessionJoinRow = RemoteSessionRow & {
  customer_name: string | null;
  site_address: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  project_tags: unknown;
  recording_consent: boolean | null;
  visit_status: string | null;
  checklist: RawChecklist | null;
  transcript: Transcript | null;
};

type PublicSessionJoinRow = RemoteSessionRow & {
  customer_name: string | null;
  site_address: string | null;
  project_tags: unknown;
  consultant_name: string | null;
};

type SignalRow = {
  seq: string | number;
  session_id: string;
  sender: "host" | "guest" | "system";
  kind: string;
  payload: unknown;
  created_at: Date | string;
};

const uuidOr404 = (raw: string, what = "Not found") => {
  const id = VisitId.safeParse(raw);
  if (!id.success) throw notFound(what);
  return id.data;
};

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return typeof v === "string" ? v : new Date().toISOString();
}

function isoOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return iso(v);
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}

function normalizeVisitStatus(raw: unknown): "capturing" | "review" | "finalized" {
  if (raw === "review" || raw === "finalized") return raw;
  return "capturing";
}

function isAfterLatestQuery(queryVal: unknown): boolean {
  return typeof queryVal === "string" && queryVal.trim().toLowerCase() === "latest";
}

function parseAfterSeq(queryVal: unknown, lastEventId?: string): number {
  const raw =
    typeof queryVal === "string" && queryVal.trim() !== ""
      ? queryVal.trim()
      : typeof lastEventId === "string" && lastEventId.trim() !== ""
        ? lastEventId.trim()
        : "";
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) return 0;
  return n;
}

function setNoLeakHeaders(res: Response): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function formatSessionSummary(row: RemoteSessionRow) {
  const maxPhotos = Number(row.max_photos);
  const photosUploaded = Number(row.photos_uploaded);
  return {
    sessionId: row.id,
    id: row.id,
    visitId: row.visit_id,
    createdBy: row.created_by,
    status: row.status,
    guestLabel: row.guest_label ?? null,
    activePrompt: row.active_prompt ?? null,
    activeTargetItemId: row.active_target_item_id ?? null,
    activeTargetPartId: row.active_target_part_id ?? null,
    maxPhotos,
    photosUploaded,
    remainingPhotos: Math.max(0, maxPhotos - photosUploaded),
    guestConnectedAt: isoOrNull(row.guest_connected_at),
    hostLastSeenAt: isoOrNull(row.host_last_seen_at),
    guestLastSeenAt: isoOrNull(row.guest_last_seen_at),
    expiresAt: iso(row.expires_at),
    revoked: Boolean(row.revoked),
    createdAt: iso(row.created_at),
  };
}

function formatHostSessionDetail(row: HostSessionJoinRow) {
  const checklist = resolveVisitChecklist(row.checklist, exampleChecklist);
  const checklistName = row.customer_name?.trim() || (row.transcript?.meetingName ?? checklist.name ?? "Site Visit");
  return {
    ...formatSessionSummary(row),
    visit: {
      visitId: row.visit_id,
      customerName: row.customer_name ?? null,
      siteAddress: row.site_address ?? null,
      customerPhone: row.customer_phone ?? null,
      customerEmail: row.customer_email ?? null,
      projectTags: normalizeTags(row.project_tags),
      recordingConsent: Boolean(row.recording_consent),
      status: normalizeVisitStatus(row.visit_status),
      checklistName,
    },
    iceServers: getConfiguredIceServers(),
  };
}

function formatPublicSessionInfo(row: PublicSessionJoinRow) {
  const maxPhotos = Number(row.max_photos);
  const photosUploaded = Number(row.photos_uploaded);
  return {
    sessionId: row.id,
    status: row.status,
    consultantName: row.consultant_name ?? row.created_by,
    customerName: row.customer_name ?? null,
    siteAddress: row.site_address ?? null,
    projectTags: normalizeTags(row.project_tags),
    activePrompt: row.active_prompt ?? null,
    activeTargetItemId: row.active_target_item_id ?? null,
    activeTargetPartId: row.active_target_part_id ?? null,
    photosUploaded,
    maxPhotos,
    remainingPhotos: Math.max(0, maxPhotos - photosUploaded),
    expiresAt: iso(row.expires_at),
    iceServers: getConfiguredIceServers(),
  };
}

function formatSignalRow(row: SignalRow): RemoteSignalEvent {
  const payload =
    row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? (row.payload as Record<string, unknown>)
      : {};
  return {
    seq: Number(row.seq),
    sessionId: row.session_id,
    sender: row.sender,
    kind: row.kind,
    payload,
    createdAt: iso(row.created_at),
  };
}

function assertPayloadSize(payload: Record<string, unknown>): string {
  const encoded = JSON.stringify(payload);
  if (encoded.length > SIGNAL_MAX_PAYLOAD_BYTES) {
    throw new HttpError(413, "payload_too_large", "Signal payload is too large");
  }
  return encoded;
}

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

/** Auto-disambiguate colliding photo filenames (`remote_snap.jpg` -> `remote_snap-2.jpg`). */
function disambiguateFilename(desired: string, used: Set<string>): string {
  if (!used.has(desired)) {
    used.add(desired);
    return desired;
  }
  const parsed = path.parse(desired);
  const base = parsed.name || "photo";
  const ext = parsed.ext;
  let n = 2;
  while (true) {
    const suffix = `-${n}`;
    const maxBaseLen = Math.max(1, 200 - ext.length - suffix.length);
    const candidate = `${base.slice(0, maxBaseLen)}${suffix}${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    n += 1;
  }
}

function collectUploadedFiles(
  files: Express.Multer.File[] | Record<string, Express.Multer.File[]> | undefined,
): Express.Multer.File[] {
  if (!files) return [];
  if (Array.isArray(files)) return files;
  const out: Express.Multer.File[] = [];
  if (Array.isArray(files.photo)) out.push(...files.photo);
  if (Array.isArray(files.photos)) out.push(...files.photos);
  return out;
}

const requestRemoteSession = new WeakMap<Request, PublicSessionJoinRow>();

const multerRemoteUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const session = requestRemoteSession.get(req);
      if (!session) return cb(new Error("Missing remote session context"), "");
      const dir = path.join(env.UPLOAD_DIR, session.visit_id);
      mkdir(dir, { recursive: true }).then(
        () => cb(null, dir),
        (err) => cb(err, dir),
      );
    },
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${ALLOWED_MIMES.get(file.mimetype)}`),
  }),
  limits: { fileSize: PHOTO_MAX_BYTES, files: PHOTO_MAX_FILES_PER_REQ, fields: 10 },
  defParamCharset: "utf8",
  fileFilter: (_req, file, cb) =>
    ALLOWED_MIMES.has(file.mimetype)
      ? cb(null, true)
      : cb(new HttpError(400, "bad_file_type", "Only JPEG and PNG photos")),
}).fields([
  { name: "photo", maxCount: 1 },
  { name: "photos", maxCount: PHOTO_MAX_FILES_PER_REQ },
]);

const uploadRemotePhotos: RequestHandler = (req, res, next) =>
  multerRemoteUpload(req, res, (err: unknown) => {
    if (!err) return next();
    const partialFiles = collectUploadedFiles(
      req.files as Express.Multer.File[] | Record<string, Express.Multer.File[]> | undefined,
    );
    const finish = (mappedErr: unknown) => {
      if (partialFiles.length === 0) return next(mappedErr);
      void Promise.all(partialFiles.map((f) => rm(f.path, { force: true }))).finally(() => next(mappedErr));
    };

    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return finish(
          new HttpError(413, "too_large", `Photos must be at most ${PHOTO_MAX_BYTES / 1024 / 1024} MB`),
        );
      }
      if (err.code === "LIMIT_FILE_COUNT") {
        return finish(
          new HttpError(400, "too_many_files", `At most ${PHOTO_MAX_FILES_PER_REQ} photos per request`),
        );
      }
      return finish(
        new HttpError(
          400,
          "bad_upload",
          err.code === "LIMIT_UNEXPECTED_FILE"
            ? 'Send photos in the "photo" or "photos" field'
            : err.message,
        ),
      );
    }
    finish(err);
  });

async function loadHostSession(db: Pick<Db, "query">, sessionId: string): Promise<HostSessionJoinRow | null> {
  const { rows } = await db.query<HostSessionJoinRow>(
    `SELECT s.id, s.visit_id, s.created_by, s.status, s.guest_label,
            s.active_prompt, s.active_target_item_id, s.active_target_part_id,
            s.max_photos, s.photos_uploaded, s.guest_connected_at,
            s.host_last_seen_at, s.guest_last_seen_at, s.expires_at, s.revoked, s.created_at,
            v.customer_name, v.site_address, v.customer_phone, v.customer_email,
            v.project_tags, v.recording_consent, v.status AS visit_status,
            v.checklist, v.transcript
     FROM remote_call_sessions s
     JOIN visits v ON v.id = s.visit_id
     WHERE s.id = $1`,
    [sessionId],
  );
  return rows[0] ?? null;
}

async function loadValidRemoteSession(
  db: Pick<Db, "query">,
  rawToken: string,
): Promise<PublicSessionJoinRow> {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length > 256) throw notFound("Remote call link not found");
  const tokenHash = hashSecretToken(trimmed);
  const { rows } = await db.query<PublicSessionJoinRow>(
    `SELECT s.id, s.visit_id, s.created_by, s.status, s.guest_label,
            s.active_prompt, s.active_target_item_id, s.active_target_part_id,
            s.max_photos, s.photos_uploaded, s.guest_connected_at,
            s.host_last_seen_at, s.guest_last_seen_at, s.expires_at, s.revoked, s.created_at,
            v.customer_name, v.site_address, v.project_tags,
            u.name AS consultant_name
     FROM remote_call_sessions s
     JOIN visits v ON v.id = s.visit_id
     LEFT JOIN users u ON u.id = s.created_by
     WHERE s.token_hash = $1`,
    [tokenHash],
  );
  const row = rows[0];
  if (!row) throw notFound("Remote call link not found");
  if (row.revoked) throw new HttpError(410, "session_revoked", "This remote call session has been revoked");
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    throw new HttpError(410, "session_expired", "This remote call session has expired");
  }
  return row;
}

const CreateRemoteSessionBody = z.object({
  maxPhotos: z.number().int().min(1).max(200).default(50),
  ttlHours: z.number().int().min(1).max(72).default(8),
  guestLabel: z.string().trim().max(120).optional(),
  toPhoneNumber: z.string().trim().min(8).max(24).optional(),
  baseUrl: z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "baseUrl must use http or https")
    .optional(),
});

const HostSignalBody = z.object({
  kind: z.enum([
    "host_ready",
    "offer",
    "answer",
    "ice",
    "prompt",
    "clear_prompt",
    "capture_request",
    "host_state",
    "hangup",
  ]),
  payload: z.record(z.string(), z.unknown()).default({}),
});

const GuestSignalBody = z.object({
  kind: z.enum(["guest_joined", "offer", "answer", "ice", "guest_state", "guest_note", "hangup"]),
  payload: z.record(z.string(), z.unknown()).default({}),
});

const FrameBody = z.object({
  dataUrl: z
    .string()
    .min(32)
    .max(260_000)
    .refine((s) => s.startsWith("data:image/jpeg;base64,"), "dataUrl must be a base64 JPEG data URL"),
  width: z.number().int().min(16).max(1920).optional(),
  height: z.number().int().min(16).max(1920).optional(),
  facingMode: z.string().max(32).optional(),
});

const RemotePhotoMetaBody = z.object({
  caption: z.string().trim().max(300).optional(),
  targetItemId: z.string().trim().max(128).optional(),
  targetPartId: z.string().trim().max(128).optional(),
});

/**
 * Authenticated routes mounted under `/api/visits`:
 * create, list, and revoke remote video call sessions for a visit.
 */
export function visitRemoteSessionRoutes(db: Db, vonageOpts?: VonageConfigOptions): Router {
  const r = Router();

  r.post("/:id/remote-sessions", async (req, res) => {
    const visitId = uuidOr404(String(req.params.id));
    if (req.body !== undefined && (typeof req.body !== "object" || req.body === null || Array.isArray(req.body))) {
      throw new HttpError(400, "bad_input", "Request body must be a JSON object");
    }
    const body = CreateRemoteSessionBody.parse(req.body ?? {});

    const exists = await db.query("SELECT id FROM visits WHERE id = $1", [visitId]);
    if (!exists.rows[0]) throw notFound();

    if (body.toPhoneNumber) {
      try {
        normalizePhoneE164Digits(body.toPhoneNumber);
      } catch (err) {
        throw new HttpError(400, "bad_input", String((err as Error).message));
      }
    }

    const token = crypto.randomBytes(24).toString("base64url");
    const tokenHash = hashSecretToken(token);
    const expiresAt = new Date(Date.now() + body.ttlHours * 3600_000);
    const guestLabel = body.guestLabel && body.guestLabel.length > 0 ? body.guestLabel : null;
    const base = (body.baseUrl ?? `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
    const joinPath = `/remote/join/${token}`;
    const joinUrl = `${base}${joinPath}`;

    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO remote_call_sessions (
         token_hash, visit_id, created_by, guest_label, max_photos, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [tokenHash, visitId, req.user!.id, guestLabel, body.maxPhotos, expiresAt.toISOString()],
    );
    const sessionId = rows[0]!.id;

    let sms: Awaited<ReturnType<typeof sendMissingInfoRequest>> | undefined;
    if (body.toPhoneNumber) {
      try {
        sms = await sendMissingInfoRequest({
          ...vonageOpts,
          toPhoneNumber: body.toPhoneNumber,
          missingSummary: "Live video site-visit walkthrough",
          visitId,
          uploadUrl: joinUrl,
        });
      } catch (err) {
        await db.query("DELETE FROM remote_call_sessions WHERE id = $1", [sessionId]);
        throw new HttpError(400, "sms_failed", String((err as Error)?.message ?? err));
      }
    }

    log.info("remote_session_created", { visitId, sessionId, userId: req.user!.id });
    emitVisitUpdated(visitId, "metadata_updated", { remoteSessionCreated: sessionId });
    res.status(201).json({
      sessionId,
      visitId,
      token,
      joinUrl,
      joinPath,
      status: "waiting" as const,
      maxPhotos: body.maxPhotos,
      photosUploaded: 0,
      expiresAt: expiresAt.toISOString(),
      iceServers: getConfiguredIceServers(),
      ...(sms ? { sms } : {}),
    });
  });

  r.get("/:id/remote-sessions", async (req, res) => {
    const visitId = uuidOr404(String(req.params.id));
    const exists = await db.query("SELECT id FROM visits WHERE id = $1", [visitId]);
    if (!exists.rows[0]) throw notFound();

    const { rows } = await db.query<RemoteSessionRow>(
      `SELECT id, visit_id, created_by, status, guest_label,
              active_prompt, active_target_item_id, active_target_part_id,
              max_photos, photos_uploaded, guest_connected_at,
              host_last_seen_at, guest_last_seen_at, expires_at, revoked, created_at
       FROM remote_call_sessions
       WHERE visit_id = $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [visitId],
    );
    res.json({
      visitId,
      iceServers: getConfiguredIceServers(),
      sessions: rows.map(formatSessionSummary),
    });
  });

  r.delete("/:id/remote-sessions/:sessionId", async (req, res) => {
    const visitId = uuidOr404(String(req.params.id));
    const sessionId = uuidOr404(String(req.params.sessionId));

    const signalEvent = await db.transaction(async (tx) => {
      const updated = await tx.query<{ id: string }>(
        `UPDATE remote_call_sessions
         SET revoked = true, status = 'ended'
         WHERE visit_id = $1 AND id = $2
         RETURNING id`,
        [visitId, sessionId],
      );
      if (!updated.rows[0]) throw notFound();

      const payload = { reason: "revoked" };
      const sig = await tx.query<{ seq: string | number; created_at: Date | string }>(
        `INSERT INTO remote_call_signals (session_id, sender, kind, payload)
         VALUES ($1, 'system', 'session_ended', $2)
         RETURNING seq, created_at`,
        [sessionId, JSON.stringify(payload)],
      );
      return {
        seq: Number(sig.rows[0]!.seq),
        sessionId,
        sender: "system" as const,
        kind: "session_ended",
        payload,
        createdAt: iso(sig.rows[0]!.created_at),
      };
    });

    emitRemoteSignal(sessionId, signalEvent);
    emitVisitUpdated(visitId, "metadata_updated", { remoteSessionRevoked: sessionId });
    log.info("remote_session_revoked", { visitId, sessionId, userId: req.user!.id });
    res.json({ ok: true, sessionId, revoked: true });
  });

  return r;
}

/**
 * Authenticated consultant routes mounted under `/api/remote-sessions`.
 */
export function remoteSessionHostRoutes(db: Db): Router {
  const r = Router();

  r.get("/:sessionId", async (req, res) => {
    const sessionId = uuidOr404(String(req.params.sessionId));
    const session = await loadHostSession(db, sessionId);
    if (!session) throw notFound();

    const after = parseAfterSeq(req.query.after);
    const sigRes =
      after > 0
        ? await db.query<SignalRow>(
            `SELECT seq, session_id, sender, kind, payload, created_at
             FROM remote_call_signals
             WHERE session_id = $1 AND seq > $2
             ORDER BY seq ASC
             LIMIT 200`,
            [sessionId, after],
          )
        : await db.query<SignalRow>(
            `SELECT seq, session_id, sender, kind, payload, created_at
             FROM (
               SELECT seq, session_id, sender, kind, payload, created_at
               FROM remote_call_signals
               WHERE session_id = $1
               ORDER BY seq DESC
               LIMIT 200
             ) recent
             ORDER BY seq ASC`,
            [sessionId],
          );

    res.json({
      ...formatHostSessionDetail(session),
      signals: sigRes.rows.map(formatSignalRow),
    });
  });

  r.post("/:sessionId/signal", async (req, res) => {
    const sessionId = uuidOr404(String(req.params.sessionId));
    const body = HostSignalBody.parse(req.body);

    let normalizedPayload: Record<string, unknown> = body.payload;
    let promptText: string | null = null;
    let promptTargetItemId: string | null = null;
    let promptTargetPartId: string | null = null;

    if (body.kind === "prompt") {
      promptText = String(body.payload.text ?? "").trim().slice(0, 300);
      promptTargetItemId =
        typeof body.payload.targetItemId === "string" && body.payload.targetItemId.trim()
          ? body.payload.targetItemId.trim().slice(0, 128)
          : null;
      promptTargetPartId =
        typeof body.payload.targetPartId === "string" && body.payload.targetPartId.trim()
          ? body.payload.targetPartId.trim().slice(0, 128)
          : null;
      normalizedPayload = {
        ...body.payload,
        text: promptText,
        targetItemId: promptTargetItemId,
        targetPartId: promptTargetPartId,
      };
    }

    const encodedPayload = assertPayloadSize(normalizedPayload);

    const signalEvent = await db.transaction(async (tx) => {
      const locked = await tx.query<{
        id: string;
        revoked: boolean;
        expires_at: Date | string;
      }>(
        `SELECT id, revoked, expires_at
         FROM remote_call_sessions
         WHERE id = $1
         FOR UPDATE`,
        [sessionId],
      );
      const cur = locked.rows[0];
      if (!cur) throw notFound();
      if (cur.revoked) {
        throw new HttpError(410, "session_revoked", "This remote call session has been revoked");
      }
      if (new Date(cur.expires_at).getTime() <= Date.now()) {
        throw new HttpError(410, "session_expired", "This remote call session has expired");
      }

      if (body.kind === "prompt") {
        await tx.query(
          `UPDATE remote_call_sessions
           SET active_prompt = $2,
               active_target_item_id = $3,
               active_target_part_id = $4,
               host_last_seen_at = now()
           WHERE id = $1`,
          [sessionId, promptText, promptTargetItemId, promptTargetPartId],
        );
      } else if (body.kind === "clear_prompt") {
        await tx.query(
          `UPDATE remote_call_sessions
           SET active_prompt = NULL,
               active_target_item_id = NULL,
               active_target_part_id = NULL,
               host_last_seen_at = now()
           WHERE id = $1`,
          [sessionId],
        );
      } else if (body.kind === "hangup") {
        await tx.query(
          `UPDATE remote_call_sessions
           SET status = 'waiting',
               host_last_seen_at = now()
           WHERE id = $1`,
          [sessionId],
        );
      } else {
        await tx.query(
          `UPDATE remote_call_sessions
           SET host_last_seen_at = now()
           WHERE id = $1`,
          [sessionId],
        );
      }

      const sig = await tx.query<{ seq: string | number; created_at: Date | string }>(
        `INSERT INTO remote_call_signals (session_id, sender, kind, payload)
         VALUES ($1, 'host', $2, $3)
         RETURNING seq, created_at`,
        [sessionId, body.kind, encodedPayload],
      );
      return {
        seq: Number(sig.rows[0]!.seq),
        sessionId,
        sender: "host" as const,
        kind: body.kind,
        payload: normalizedPayload,
        createdAt: iso(sig.rows[0]!.created_at),
      };
    });

    emitRemoteSignal(sessionId, signalEvent);
    log.info("remote_host_signal", {
      sessionId,
      seq: signalEvent.seq,
      kind: signalEvent.kind,
      userId: req.user!.id,
    });
    res.status(202).json({ ok: true, seq: signalEvent.seq, kind: signalEvent.kind });
  });

  r.get("/:sessionId/events", async (req, res) => {
    const sessionId = uuidOr404(String(req.params.sessionId));
    const session = await loadHostSession(db, sessionId);
    if (!session) throw notFound();

    const afterLatest = isAfterLatestQuery(req.query.after);
    const after = afterLatest ? 0 : parseAfterSeq(req.query.after, req.header("last-event-id"));
    await db.query("UPDATE remote_call_sessions SET host_last_seen_at = now() WHERE id = $1", [sessionId]);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    let closed = false;
    let replaying = true;
    let lastSentSeq = after;
    const bufferedSignals: RemoteSignalEvent[] = [];
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let pollInFlight = false;

    const sendSignal = (ev: RemoteSignalEvent) => {
      if (closed || ev.sender === "host" || ev.seq <= lastSentSeq) return;
      lastSentSeq = ev.seq;
      res.write(`id: ${ev.seq}\nevent: signal\ndata: ${JSON.stringify(ev)}\n\n`);
    };

    const unsubSignals = subscribeRemoteSignals(sessionId, (ev) => {
      if (closed || ev.sender === "host") return;
      if (replaying) {
        bufferedSignals.push(ev);
        return;
      }
      sendSignal(ev);
    });

    const unsubFrames = subscribeRemoteFrames(sessionId, (frame) => {
      if (closed || replaying) return;
      res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`);
    });

    const keepalive = setInterval(() => {
      if (!closed) res.write(": keepalive\n\n");
    }, SSE_KEEPALIVE_MS);
    keepalive.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      clearInterval(keepalive);
      unsubSignals();
      unsubFrames();
    };
    req.on("close", cleanup);

    try {
      const maxRes = await db.query<{ max_seq: string | number }>(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM remote_call_signals WHERE session_id = $1",
        [sessionId],
      );
      if (closed) return;
      const latestSeq = Number(maxRes.rows[0]?.max_seq ?? 0);
      if (afterLatest) {
        lastSentSeq = latestSeq;
      }

      res.write(
        `event: session\ndata: ${JSON.stringify({
          ...formatHostSessionDetail(session),
          latestSeq,
        })}\n\n`,
      );

      if (!afterLatest) {
        const replay = await db.query<SignalRow>(
          `SELECT seq, session_id, sender, kind, payload, created_at
           FROM remote_call_signals
           WHERE session_id = $1 AND seq > $2 AND sender <> 'host'
           ORDER BY seq ASC
           LIMIT 200`,
          [sessionId, after],
        );
        if (closed) return;
        for (const row of replay.rows) {
          sendSignal(formatSignalRow(row));
        }
      }
      replaying = false;
      for (const ev of bufferedSignals) {
        sendSignal(ev);
      }
      bufferedSignals.length = 0;

      const latestFrame = getLatestRemoteFrame(sessionId);
      if (latestFrame && !closed) {
        res.write(`event: frame\ndata: ${JSON.stringify(latestFrame)}\n\n`);
      }

      if (env.DATABASE_URL && !closed) {
        pollTimer = setInterval(() => {
          if (closed || pollInFlight) return;
          pollInFlight = true;
          void db
            .query<SignalRow>(
              `SELECT seq, session_id, sender, kind, payload, created_at
               FROM remote_call_signals
               WHERE session_id = $1 AND seq > $2 AND sender <> 'host'
               ORDER BY seq ASC
               LIMIT 100`,
              [sessionId, lastSentSeq],
            )
            .then(({ rows }) => {
              for (const row of rows) sendSignal(formatSignalRow(row));
            })
            .catch((err) => {
              log.warn("remote_host_sse_poll_error", {
                sessionId,
                message: String((err as Error)?.message ?? err),
              });
            })
            .finally(() => {
              pollInFlight = false;
            });
        }, SSE_POLL_INTERVAL_MS);
        pollTimer.unref?.();
      }
    } catch (err) {
      log.warn("remote_host_sse_error", {
        sessionId,
        message: String((err as Error)?.message ?? err),
      });
      cleanup();
      if (!res.writableEnded) res.end();
    }
  });

  return r;
}

/**
 * Unauthenticated homeowner routes mounted under `/public/remote`, scoped by cryptographic session token.
 */
export function publicRemoteCallRoutes(db: Db): Router {
  const r = Router();

  r.get("/:token/info", async (req, res) => {
    setNoLeakHeaders(res);
    const session = await loadValidRemoteSession(db, String(req.params.token));
    res.json(formatPublicSessionInfo(session));
  });

  r.post("/:token/signal", async (req, res) => {
    setNoLeakHeaders(res);
    const initial = await loadValidRemoteSession(db, String(req.params.token));
    const body = GuestSignalBody.parse(req.body);
    const encodedPayload = assertPayloadSize(body.payload);

    const guestLabel =
      body.kind === "guest_joined"
        ? typeof body.payload.guestLabel === "string" && body.payload.guestLabel.trim()
          ? body.payload.guestLabel.trim().slice(0, 120)
          : typeof body.payload.label === "string" && body.payload.label.trim()
            ? body.payload.label.trim().slice(0, 120)
            : null
        : null;

    const signalEvent = await db.transaction(async (tx) => {
      const locked = await tx.query<{
        id: string;
        revoked: boolean;
        expires_at: Date | string;
      }>(
        `SELECT id, revoked, expires_at
         FROM remote_call_sessions
         WHERE id = $1
         FOR UPDATE`,
        [initial.id],
      );
      const cur = locked.rows[0];
      if (!cur) throw notFound("Remote call link not found");
      if (cur.revoked) {
        throw new HttpError(410, "session_revoked", "This remote call session has been revoked");
      }
      if (new Date(cur.expires_at).getTime() <= Date.now()) {
        throw new HttpError(410, "session_expired", "This remote call session has expired");
      }

      if (body.kind === "guest_joined") {
        await tx.query(
          `UPDATE remote_call_sessions
           SET status = 'connected',
               guest_connected_at = COALESCE(guest_connected_at, now()),
               guest_last_seen_at = now(),
               guest_label = COALESCE($2, guest_label)
           WHERE id = $1`,
          [cur.id, guestLabel],
        );
      } else if (body.kind === "hangup") {
        await tx.query(
          `UPDATE remote_call_sessions
           SET status = 'waiting',
               guest_last_seen_at = now()
           WHERE id = $1`,
          [cur.id],
        );
      } else {
        await tx.query(
          `UPDATE remote_call_sessions
           SET guest_last_seen_at = now()
           WHERE id = $1`,
          [cur.id],
        );
      }

      const sig = await tx.query<{ seq: string | number; created_at: Date | string }>(
        `INSERT INTO remote_call_signals (session_id, sender, kind, payload)
         VALUES ($1, 'guest', $2, $3)
         RETURNING seq, created_at`,
        [cur.id, body.kind, encodedPayload],
      );
      return {
        seq: Number(sig.rows[0]!.seq),
        sessionId: cur.id,
        sender: "guest" as const,
        kind: body.kind,
        payload: body.payload,
        createdAt: iso(sig.rows[0]!.created_at),
      };
    });

    emitRemoteSignal(initial.id, signalEvent);
    log.info("remote_guest_signal", {
      sessionId: initial.id,
      seq: signalEvent.seq,
      kind: signalEvent.kind,
    });
    res.status(202).json({ ok: true, seq: signalEvent.seq, kind: signalEvent.kind });
  });

  r.get("/:token/events", async (req, res) => {
    setNoLeakHeaders(res);
    const session = await loadValidRemoteSession(db, String(req.params.token));
    const afterLatest = isAfterLatestQuery(req.query.after);
    const after = afterLatest ? 0 : parseAfterSeq(req.query.after, req.header("last-event-id"));

    await db.query("UPDATE remote_call_sessions SET guest_last_seen_at = now() WHERE id = $1", [session.id]);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-store, no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.flushHeaders?.();

    let closed = false;
    let replaying = true;
    let lastSentSeq = after;
    const bufferedSignals: RemoteSignalEvent[] = [];
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let pollInFlight = false;

    const sendSignal = (ev: RemoteSignalEvent) => {
      if (closed || ev.sender === "guest" || ev.seq <= lastSentSeq) return;
      lastSentSeq = ev.seq;
      res.write(`id: ${ev.seq}\nevent: signal\ndata: ${JSON.stringify(ev)}\n\n`);
    };

    const unsubSignals = subscribeRemoteSignals(session.id, (ev) => {
      if (closed || ev.sender === "guest") return;
      if (replaying) {
        bufferedSignals.push(ev);
        return;
      }
      sendSignal(ev);
    });

    const keepalive = setInterval(() => {
      if (!closed) res.write(": keepalive\n\n");
    }, SSE_KEEPALIVE_MS);
    keepalive.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      clearInterval(keepalive);
      unsubSignals();
    };
    req.on("close", cleanup);

    try {
      const maxRes = await db.query<{ max_seq: string | number }>(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM remote_call_signals WHERE session_id = $1",
        [session.id],
      );
      if (closed) return;
      const latestSeq = Number(maxRes.rows[0]?.max_seq ?? 0);
      if (afterLatest) {
        lastSentSeq = latestSeq;
      }

      res.write(
        `event: session\ndata: ${JSON.stringify({
          ...formatPublicSessionInfo(session),
          latestSeq,
        })}\n\n`,
      );

      if (!afterLatest) {
        const replay = await db.query<SignalRow>(
          `SELECT seq, session_id, sender, kind, payload, created_at
           FROM remote_call_signals
           WHERE session_id = $1 AND seq > $2 AND sender <> 'guest'
           ORDER BY seq ASC
           LIMIT 200`,
          [session.id, after],
        );
        if (closed) return;
        for (const row of replay.rows) {
          sendSignal(formatSignalRow(row));
        }
      }
      replaying = false;
      for (const ev of bufferedSignals) {
        sendSignal(ev);
      }
      bufferedSignals.length = 0;

      if (env.DATABASE_URL && !closed) {
        pollTimer = setInterval(() => {
          if (closed || pollInFlight) return;
          pollInFlight = true;
          void db
            .query<SignalRow>(
              `SELECT seq, session_id, sender, kind, payload, created_at
               FROM remote_call_signals
               WHERE session_id = $1 AND seq > $2 AND sender <> 'guest'
               ORDER BY seq ASC
               LIMIT 100`,
              [session.id, lastSentSeq],
            )
            .then(({ rows }) => {
              for (const row of rows) sendSignal(formatSignalRow(row));
            })
            .catch((err) => {
              log.warn("remote_guest_sse_poll_error", {
                sessionId: session.id,
                message: String((err as Error)?.message ?? err),
              });
            })
            .finally(() => {
              pollInFlight = false;
            });
        }, SSE_POLL_INTERVAL_MS);
        pollTimer.unref?.();
      }
    } catch (err) {
      log.warn("remote_guest_sse_error", {
        sessionId: session.id,
        message: String((err as Error)?.message ?? err),
      });
      cleanup();
      if (!res.writableEnded) res.end();
    }
  });

  r.post("/:token/frame", async (req, res) => {
    setNoLeakHeaders(res);
    const session = await loadValidRemoteSession(db, String(req.params.token));
    const body = FrameBody.parse(req.body);

    emitRemoteFrame(session.id, {
      sessionId: session.id,
      dataUrl: body.dataUrl,
      ...(body.width !== undefined ? { width: body.width } : {}),
      ...(body.height !== undefined ? { height: body.height } : {}),
      ...(body.facingMode !== undefined ? { facingMode: body.facingMode } : {}),
      ts: Date.now(),
    });
    res.status(204).end();
  });

  r.post(
    "/:token/photos",
    async (req, res, next) => {
      setNoLeakHeaders(res);
      const session = await loadValidRemoteSession(db, String(req.params.token));
      if (session.status === "ended") {
        throw new HttpError(410, "session_ended", "This remote call session has ended");
      }
      requestRemoteSession.set(req, session);
      next();
    },
    uploadRemotePhotos,
    async (req, res) => {
      const initial = requestRemoteSession.get(req)!;
      const files = collectUploadedFiles(
        req.files as Express.Multer.File[] | Record<string, Express.Multer.File[]> | undefined,
      );
      try {
        if (files.length === 0) {
          throw new HttpError(400, "no_files", 'Send photos in the "photo" or "photos" field');
        }
        const meta = RemotePhotoMetaBody.parse(req.body ?? {});
        const baseNames: string[] = [];
        for (const f of files) {
          if (!(await looksLike(f.path, f.mimetype))) {
            throw new HttpError(400, "bad_file_type", "File content is not a JPEG or PNG");
          }
          baseNames.push(safeName(f.originalname));
        }

        // Fast plain-code quality check per photo before opening the DB transaction.
        const checks = await Promise.all(files.map((f) => quickCheckPhoto(f.path)));
        const store = photoStore();

        const out = await db.transaction(async (tx) => {
          const locked = await tx.query<{
            id: string;
            visit_id: string;
            status: RemoteCallStatus;
            max_photos: number;
            photos_uploaded: number;
            expires_at: Date | string;
            revoked: boolean;
            active_target_item_id: string | null;
            active_target_part_id: string | null;
          }>(
            `SELECT id, visit_id, status, max_photos, photos_uploaded, expires_at, revoked,
                    active_target_item_id, active_target_part_id
             FROM remote_call_sessions
             WHERE id = $1
             FOR UPDATE`,
            [initial.id],
          );
          const cur = locked.rows[0];
          if (!cur) throw notFound("Remote call link not found");
          if (cur.revoked) {
            throw new HttpError(410, "session_revoked", "This remote call session has been revoked");
          }
          if (cur.status === "ended") {
            throw new HttpError(410, "session_ended", "This remote call session has ended");
          }
          if (new Date(cur.expires_at).getTime() <= Date.now()) {
            throw new HttpError(410, "session_expired", "This remote call session has expired");
          }

          const maxPhotos = Number(cur.max_photos);
          const currentUploaded = Number(cur.photos_uploaded);
          if (currentUploaded + files.length > maxPhotos) {
            const remaining = Math.max(0, maxPhotos - currentUploaded);
            throw new HttpError(
              409,
              "quota_exceeded",
              `Upload exceeds call photo quota (${remaining} photo${remaining === 1 ? "" : "s"} remaining)`,
            );
          }

          // Lock parent visit so concurrent uploads cannot collide on UNIQUE (visit_id, filename).
          const visitLock = await tx.query("SELECT id FROM visits WHERE id = $1 FOR UPDATE", [cur.visit_id]);
          if (!visitLock.rows[0]) throw notFound();

          const existing = await tx.query<{ filename: string }>(
            "SELECT filename FROM photos WHERE visit_id = $1",
            [cur.visit_id],
          );
          const usedNames = new Set(existing.rows.map((row) => row.filename));

          const caption = meta.caption && meta.caption.length > 0 ? meta.caption : undefined;
          const targetItemId =
            (meta.targetItemId && meta.targetItemId.length > 0 ? meta.targetItemId : null) ??
            cur.active_target_item_id ??
            undefined;
          const targetPartId =
            (meta.targetPartId && meta.targetPartId.length > 0 ? meta.targetPartId : null) ??
            cur.active_target_part_id ??
            undefined;

          const photoIds: string[] = [];
          const savedMeta: Array<{
            photoId: string;
            filename: string;
            mime: string;
            sizeBytes: number;
            quickCheck: ReturnType<typeof publicQuickCheck>;
            caption?: string;
            targetItemId?: string;
            targetPartId?: string;
          }> = [];

          for (const [i, f] of files.entries()) {
            const id = path.parse(f.filename).name;
            const finalName = disambiguateFilename(baseNames[i]!, usedNames);
            await tx.query(
              `INSERT INTO photos (id, visit_id, filename, path, mime, size_bytes, quick_check)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [id, cur.visit_id, finalName, store.rowPath(f.path), f.mimetype, f.size, JSON.stringify(checks[i])],
            );
            await store.save(tx, { id, mime: f.mimetype, uploadedPath: f.path });
            await enqueue(
              tx,
              ANALYZE_PHOTO,
              { visitId: cur.visit_id, photoId: id },
              { visitId: cur.visit_id, photoId: id, dedupeKey: `analyze_photo:${cur.visit_id}:${id}` },
            );
            photoIds.push(id);
            savedMeta.push({
              photoId: id,
              filename: finalName,
              mime: f.mimetype,
              sizeBytes: f.size,
              quickCheck: publicQuickCheck(checks[i]!),
              ...(caption ? { caption } : {}),
              ...(targetItemId ? { targetItemId } : {}),
              ...(targetPartId ? { targetPartId } : {}),
            });
          }

          const updated = await tx.query<{ photos_uploaded: number }>(
            `UPDATE remote_call_sessions
             SET photos_uploaded = photos_uploaded + $2,
                 guest_last_seen_at = now()
             WHERE id = $1
             RETURNING photos_uploaded`,
            [cur.id, files.length],
          );
          const photosUploaded = Number(updated.rows[0]!.photos_uploaded);
          const remainingPhotos = Math.max(0, maxPhotos - photosUploaded);

          const signalPayload = {
            visitId: cur.visit_id,
            photos: savedMeta,
            photosUploaded,
            remainingPhotos,
            maxPhotos,
          };
          const sig = await tx.query<{ seq: string | number; created_at: Date | string }>(
            `INSERT INTO remote_call_signals (session_id, sender, kind, payload)
             VALUES ($1, 'system', 'photo_snapped', $2)
             RETURNING seq, created_at`,
            [cur.id, JSON.stringify(signalPayload)],
          );
          const signalEvent: RemoteSignalEvent = {
            seq: Number(sig.rows[0]!.seq),
            sessionId: cur.id,
            sender: "system",
            kind: "photo_snapped",
            payload: signalPayload,
            createdAt: iso(sig.rows[0]!.created_at),
          };

          return {
            visitId: cur.visit_id,
            sessionId: cur.id,
            photoIds,
            savedMeta,
            photosUploaded,
            remainingPhotos,
            maxPhotos,
            signalEvent,
          };
        });

        await store.afterCommit(files.map((f) => f.path));
        log.info("remote_photos_snapped", {
          visitId: out.visitId,
          sessionId: out.sessionId,
          count: out.savedMeta.length,
          store: store.kind,
          quickCheckFailed: checks.filter((c) => !c.ok).length,
        });
        emitVisitUpdated(out.visitId, "photo_uploaded", {
          remoteCall: true,
          sessionId: out.sessionId,
          count: out.savedMeta.length,
          filenames: out.savedMeta.map((s) => s.filename),
        });
        emitRemoteSignal(out.sessionId, out.signalEvent);

        res.status(202).json({
          ok: true,
          visitId: out.visitId,
          sessionId: out.sessionId,
          photoIds: out.photoIds,
          photos: out.savedMeta,
          photosUploaded: out.photosUploaded,
          remainingPhotos: out.remainingPhotos,
          maxPhotos: out.maxPhotos,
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
