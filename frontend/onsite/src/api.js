// Live backend API & authenticated SSE client for the Reonic Live On-Site Interview Webapp.

function safeStorageGet(key) {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    if (typeof localStorage === "undefined") return;
    if (value) localStorage.setItem(key, String(value));
    else localStorage.removeItem(key);
  } catch {
    // Ignore restricted storage errors (e.g. private mode / sandboxed iframe)
  }
}

function readConfig() {
  if (typeof window === "undefined") {
    return { base: "", user: "anna", visitId: "", newVisit: false, embed: false };
  }
  const q = new URLSearchParams(window.location.search);
  const injected = window.__REONIC_ONSITE__ || {};
  const base = String(q.get("api") ?? injected.base ?? "").replace(/\/+$/, "");
  const user =
    q.get("user") ||
    injected.user ||
    safeStorageGet("reonic_onsite_user") ||
    safeStorageGet("userId") ||
    "anna";
  const visitId = q.get("visit") || injected.visitId || "";
  const rawNew = q.get("new");
  const newVisit = q.has("new")
    ? rawNew !== "0" && rawNew !== "false"
    : Boolean(injected.newVisit);
  const rawEmbed = (q.get("embed") || "").trim().toLowerCase();
  const embed = Boolean(
    injected.embed === true || rawEmbed === "1" || rawEmbed === "true",
  );
  return { base, user, visitId, newVisit, embed };
}

export const INITIAL_CONFIG = readConfig();

export function getSessionToken() {
  return safeStorageGet("sessionToken") || "";
}

export function setSessionToken(token) {
  safeStorageSet("sessionToken", token ? String(token).trim() : "");
}

export class ApiError extends Error {
  constructor(status, body, fallbackMessage) {
    const msg =
      body?.error?.message ||
      body?.message ||
      fallbackMessage ||
      `HTTP ${status}`;
    super(msg);
    this.name = "ApiError";
    this.status = status;
    this.code = body?.error?.code || body?.code || "";
    this.body = body;
  }
}

const enc = (value) => encodeURIComponent(String(value));

export function createOnsiteApi(getUserFn) {
  const base = INITIAL_CONFIG.base;

  function resolveUser() {
    if (typeof getUserFn === "function") return getUserFn() || "anna";
    if (typeof getUserFn === "string" && getUserFn) return getUserFn;
    return INITIAL_CONFIG.user || "anna";
  }

  function buildAuthHeaders(extra = {}) {
    const headers = { ...extra };
    const token = getSessionToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    } else {
      headers["x-user-id"] = resolveUser();
    }
    return headers;
  }

  async function req(path, { method = "GET", json, body, headers: extraHeaders, signal } = {}) {
    const headers = buildAuthHeaders(extraHeaders);
    if (json !== undefined) {
      headers["content-type"] = "application/json";
    }
    const res = await fetch(base + path, {
      method,
      headers,
      body: json !== undefined ? JSON.stringify(json) : body,
      signal,
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(res.status, data, res.statusText || `HTTP ${res.status}`);
    }
    return data;
  }

  return {
    getAuthStatus: () => req("/api/auth/status"),

    getMe: () => req("/api/me"),

    start2fa: ({ userId, phoneNumber } = {}) =>
      req("/api/auth/2fa/start", {
        method: "POST",
        json: {
          userId,
          ...(phoneNumber ? { phoneNumber } : {}),
        },
      }),

    verify2fa: ({ challengeId, code } = {}) =>
      req("/api/auth/2fa/verify", {
        method: "POST",
        json: { challengeId, code },
      }),

    logout: () => req("/api/auth/logout", { method: "POST" }),

    listVisits: (limit = 40) => req(`/api/visits?limit=${enc(limit)}`),

    createVisit: (payload = {}) =>
      req("/api/visits", {
        method: "POST",
        json: payload,
      }),

    updateVisit: (visitId, payload = {}) =>
      req(`/api/visits/${enc(visitId)}`, {
        method: "PATCH",
        json: payload,
      }),

    getLiveVisit: (visitId) => req(`/api/visits/${enc(visitId)}/live`),

    getVisit: (visitId) => req(`/api/visits/${enc(visitId)}`),

    appendSegments: (visitId, segments, opts = {}) => {
      const payload = { segments };
      if (opts.final !== undefined) payload.final = Boolean(opts.final);
      if (opts.meetingName) payload.meetingName = opts.meetingName;
      return req(`/api/visits/${enc(visitId)}/transcript/segments`, {
        method: "POST",
        json: payload,
      });
    },

    uploadPhotos: async (visitId, files) => {
      const list = Array.isArray(files)
        ? files
        : files && typeof files.length === "number"
          ? Array.from(files)
          : files
            ? [files]
            : [];
      const form = new FormData();
      for (const file of list) {
        const name = file?.name || `site_photo_${Date.now()}.jpg`;
        form.append("photos", file, name);
      }
      return req(`/api/visits/${enc(visitId)}/photos?autoRename=true`, {
        method: "POST",
        body: form,
      });
    },

    deletePhoto: (visitId, photoId) =>
      req(`/api/visits/${enc(visitId)}/photos/${enc(photoId)}`, {
        method: "DELETE",
      }),

    fetchPhotoBlobUrl: async (visitId, filename) => {
      const res = await fetch(
        `${base}/api/visits/${enc(visitId)}/photos/${enc(filename)}/file`,
        { headers: buildAuthHeaders() },
      );
      if (!res.ok) return null;
      return URL.createObjectURL(await res.blob());
    },

    uploadVoiceNote: async (visitId, fileOrBlob, filename, transcriptText) => {
      if (fileOrBlob) {
        const form = new FormData();
        const safeFilename = filename || fileOrBlob.name || `voice_note_${Date.now()}.wav`;
        form.append("audio", fileOrBlob, safeFilename);
        if (typeof transcriptText === "string" && transcriptText.trim().length > 0) {
          form.append("transcriptText", transcriptText.trim());
        }
        return req(`/api/visits/${enc(visitId)}/voice-notes`, {
          method: "POST",
          body: form,
        });
      }
      return req(`/api/visits/${enc(visitId)}/voice-notes`, {
        method: "POST",
        json: {
          filename: filename || "voice_note.wav",
          transcriptText: transcriptText || "",
        },
      });
    },

    postMessageNote: (visitId, { text, sender, sourceType = "note", subject } = {}) =>
      req(`/api/visits/${enc(visitId)}/messages`, {
        method: "POST",
        json: {
          text,
          body: text,
          sourceType,
          ...(sender ? { sender } : {}),
          ...(subject ? { subject } : {}),
        },
      }),

    transcribeAudio: async (blob, filename, language) => {
      const form = new FormData();
      const safeFilename = filename || blob?.name || `voice_note_${Date.now()}.wav`;
      form.append("audio", blob, safeFilename);
      if (language) form.append("language", language);
      return req("/api/integrations/gradium/transcribe", {
        method: "POST",
        body: form,
      });
    },

    patchItem: (visitId, itemId, { value, note, resolveFlagIds } = {}) => {
      const json = { value };
      if (note !== undefined) json.note = note;
      if (resolveFlagIds !== undefined) json.resolveFlagIds = resolveFlagIds;
      return req(`/api/visits/${enc(visitId)}/items/${enc(itemId)}`, {
        method: "PATCH",
        json,
      });
    },

    resolveFlag: (visitId, flagId, note) =>
      req(`/api/visits/${enc(visitId)}/flags/${enc(flagId)}/resolve`, {
        method: "POST",
        json: note ? { note } : {},
      }),

    reopenFlag: (visitId, flagId) =>
      req(`/api/visits/${enc(visitId)}/flags/${enc(flagId)}/resolve`, {
        method: "DELETE",
      }),

    saveSignatures: (visitId, signatures) =>
      req(`/api/visits/${enc(visitId)}/signatures`, {
        method: "POST",
        json: { signatures },
      }),

    deleteSignature: (visitId, itemId) =>
      req(`/api/visits/${enc(visitId)}/signatures/${enc(itemId)}`, {
        method: "DELETE",
      }),

    createUploadLink: (visitId, payload = {}) =>
      req(`/api/visits/${enc(visitId)}/upload-links`, {
        method: "POST",
        json: payload,
      }),

    listUploadLinks: (visitId) => req(`/api/visits/${enc(visitId)}/upload-links`),

    revokeUploadLink: (visitId, tokenId) =>
      req(`/api/visits/${enc(visitId)}/upload-links/${enc(tokenId)}`, {
        method: "DELETE",
      }),

    requestMissingInfo: (visitId, payload = {}) =>
      req(`/api/visits/${enc(visitId)}/request-missing-info`, {
        method: "POST",
        json: payload,
      }),

    retryFailedJobs: (visitId) =>
      req(`/api/visits/${enc(visitId)}/retry-failed-jobs`, {
        method: "POST",
        json: {},
      }),

    research: (query, opts = {}) =>
      req("/api/research", {
        method: "POST",
        json: { query, maxResults: 3, includeAnswer: true, ...opts },
      }),

    subscribeLiveEvents: (visitId, { onSnapshot, onError, onStatus } = {}) => {
      const BACKOFF_MS = [1000, 2000, 5000, 10000];
      let closed = false;
      let attempt = 0;
      let controller = null;
      let retryTimer = null;

      const emitStatus = (st) => {
        try {
          onStatus?.(st);
        } catch {
          // ignore listener error
        }
      };

      const dispatchFrame = (rawFrame) => {
        const lines = rawFrame.split("\n");
        let eventName = "message";
        const dataLines = [];

        for (const line of lines) {
          if (!line || line.startsWith(":")) continue;
          const colonIdx = line.indexOf(":");
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
          if (value.startsWith(" ")) value = value.slice(1);
          if (field === "event") {
            eventName = value.trim() || "message";
          } else if (field === "data") {
            dataLines.push(value);
          }
        }

        if (dataLines.length === 0) return;
        const rawData = dataLines.join("\n");

        if (eventName === "snapshot") {
          try {
            const parsed = JSON.parse(rawData);
            onSnapshot?.(parsed);
          } catch (err) {
            onError?.(err);
          }
        } else if (eventName === "error") {
          try {
            const parsed = JSON.parse(rawData);
            onError?.(new Error(parsed?.message || parsed?.error?.message || "SSE stream error"));
          } catch {
            onError?.(new Error(rawData || "SSE stream error"));
          }
        } else if (eventName === "message") {
          try {
            const parsed = JSON.parse(rawData);
            if (parsed && typeof parsed === "object" && (parsed.visitId || parsed.blocks || parsed.checklist)) {
              onSnapshot?.(parsed);
            }
          } catch {
            // Non-JSON keepalive / informational message
          }
        }
      };

      const scheduleReconnect = () => {
        if (closed) return;
        const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
        attempt += 1;
        emitStatus("reconnecting");
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!closed) void connect();
        }, delay);
      };

      async function connect() {
        if (closed) return;
        controller = new AbortController();
        const url = `${base}/api/visits/${enc(visitId)}/events`;

        try {
          const res = await fetch(url, {
            method: "GET",
            headers: buildAuthHeaders({ Accept: "text/event-stream" }),
            cache: "no-store",
            signal: controller.signal,
          });

          if (!res.ok) {
            const body = await res.json().catch(() => null);
            const err = new ApiError(res.status, body, `SSE HTTP ${res.status}`);
            onError?.(err);
            // Stop retrying on permanent auth / not-found errors
            if (res.status === 401 || res.status === 403 || res.status === 404) {
              closed = true;
              emitStatus("closed");
              return;
            }
            scheduleReconnect();
            return;
          }

          if (!res.body || typeof res.body.getReader !== "function") {
            throw new Error("ReadableStream not supported for SSE");
          }

          attempt = 0;
          emitStatus("connected");

          const reader = res.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";

          while (!closed) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value) continue;

            buffer += decoder.decode(value, { stream: true });
            // Normalize CRLF/CR to LF while preserving a trailing \r that may pair with \n in the next chunk
            let trailingCr = false;
            if (buffer.endsWith("\r")) {
              trailingCr = true;
              buffer = buffer.slice(0, -1);
            }
            buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

            let sepIdx = buffer.indexOf("\n\n");
            while (sepIdx !== -1) {
              const frame = buffer.slice(0, sepIdx);
              buffer = buffer.slice(sepIdx + 2);
              if (frame.trim().length > 0) {
                dispatchFrame(frame);
              }
              sepIdx = buffer.indexOf("\n\n");
            }
            if (trailingCr) buffer += "\r";
          }

          // Flush any final decoded bytes
          const tail = decoder.decode();
          if (tail) buffer += tail.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
          if (!closed && buffer.trim().length > 0) {
            dispatchFrame(buffer);
          }

          if (!closed) {
            scheduleReconnect();
          }
        } catch (err) {
          if (closed || err?.name === "AbortError") return;
          onError?.(err);
          scheduleReconnect();
        }
      }

      void connect();

      return function close() {
        if (closed) return;
        closed = true;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (controller) {
          try {
            controller.abort();
          } catch {
            // ignore
          }
          controller = null;
        }
        emitStatus("closed");
      };
    },
  };
}
