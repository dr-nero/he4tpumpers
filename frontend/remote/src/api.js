// Backend API & resilient SSE clients for Reonic Remote Video Call Studio (Host)
// and Homeowner Mobile Camera App (Guest).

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
    // Ignore storage errors (private mode / restricted iframe)
  }
}

function readConfig() {
  if (typeof window === "undefined") {
    return { mode: "host", base: "", user: "anna", visitId: "", newVisit: false, token: "" };
  }
  const q = new URLSearchParams(window.location.search);
  const injected = window.__REONIC_REMOTE__ || {};

  // Fallback path detection for /remote/join/:token
  let pathToken = "";
  const m = window.location.pathname.match(/\/remote\/join\/([^/?#]+)/);
  if (m && m[1]) {
    try {
      pathToken = decodeURIComponent(m[1]);
    } catch {
      pathToken = m[1];
    }
  }

  const token = String(injected.token || q.get("token") || pathToken || "").trim();
  const mode = injected.mode === "guest" || (!injected.mode && token) ? "guest" : "host";
  const base = String(q.get("api") ?? injected.base ?? "").replace(/\/+$/, "");
  const user =
    q.get("user") ||
    injected.user ||
    safeStorageGet("userId") ||
    safeStorageGet("reonic_onsite_user") ||
    "anna";
  const visitId = q.get("visit") || injected.visitId || "";
  const rawNew = q.get("new");
  const newVisit = q.has("new")
    ? rawNew !== "0" && rawNew !== "false"
    : Boolean(injected.newVisit);

  if (mode === "host" && user) {
    safeStorageSet("userId", user);
  }

  return { mode, base, user, visitId, newVisit, token };
}

export const INITIAL_CONFIG = readConfig();

export function getSessionToken() {
  return safeStorageGet("sessionToken") || "";
}

export function setSessionToken(token) {
  safeStorageSet("sessionToken", token ? String(token).trim() : "");
}

export function persistUserId(userId) {
  safeStorageSet("userId", userId ? String(userId).trim() : "");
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

/**
 * Generic resilient Fetch-based SSE subscriber supporting custom auth headers,
 * `after=<seq>` cursor resumption, and automatic exponential backoff reconnect.
 */
function subscribeSse({
  buildUrl,
  getHeaders,
  onEvent,
  onError,
  onStatus,
  initialAfter = 0,
  stopOnStatus = [401, 403, 404, 410],
}) {
  const BACKOFF_MS = [1000, 2000, 4000, 8000];
  let closed = false;
  let attempt = 0;
  let controller = null;
  let retryTimer = null;
  let hasConnectedOnce = false;
  let lastSeq =
    typeof initialAfter === "number" && Number.isFinite(initialAfter) ? initialAfter : null;

  const emitStatus = (st) => {
    try {
      onStatus?.(st);
    } catch {
      // ignore
    }
  };

  const dispatchFrame = (rawFrame) => {
    const lines = rawFrame.split("\n");
    let eventName = "message";
    let eventId = "";
    const dataLines = [];

    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      const colonIdx = line.indexOf(":");
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") {
        eventName = value.trim() || "message";
      } else if (field === "id") {
        eventId = value.trim();
      } else if (field === "data") {
        dataLines.push(value);
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");
    let parsed = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // keep raw string
    }

    // Track highest sequence number for gapless reconnect
    if (eventName === "session") {
      if (
        lastSeq === null &&
        typeof parsed?.latestSeq === "number" &&
        Number.isFinite(parsed.latestSeq)
      ) {
        lastSeq = parsed.latestSeq;
      }
    } else if (eventName === "signal") {
      const rawSeq = parsed?.seq ?? (eventId !== "" ? eventId : null);
      const candidateSeq = rawSeq !== null ? Number(rawSeq) : NaN;
      if (Number.isFinite(candidateSeq) && (lastSeq === null || candidateSeq > lastSeq)) {
        lastSeq = candidateSeq;
      }
    }

    try {
      onEvent?.(eventName, parsed);
    } catch (err) {
      onError?.(err);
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
    const afterParam =
      !hasConnectedOnce && initialAfter === "latest" && lastSeq === null
        ? "latest"
        : (lastSeq ?? 0);
    const url = buildUrl(afterParam);

    try {
      const res = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          ...(getHeaders ? getHeaders() : {}),
        },
        cache: "no-store",
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const err = new ApiError(res.status, body, `SSE HTTP ${res.status}`);
        onError?.(err);
        if (stopOnStatus.includes(res.status)) {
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

      hasConnectedOnce = true;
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
}

/**
 * Authenticated Host API client for Consultant Studio (/remote/).
 */
export function createHostApi(getUserFn) {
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
        json: { userId, ...(phoneNumber ? { phoneNumber } : {}) },
      }),
    verify2fa: ({ challengeId, code } = {}) =>
      req("/api/auth/2fa/verify", {
        method: "POST",
        json: { challengeId, code },
      }),
    logout: () => req("/api/auth/logout", { method: "POST" }),

    listVisits: (limit = 40) => req(`/api/visits?limit=${enc(limit)}`),
    createVisit: (payload = {}) =>
      req("/api/visits", { method: "POST", json: payload }),
    getLiveVisit: (visitId) => req(`/api/visits/${enc(visitId)}/live`),
    updateVisit: (visitId, payload = {}) =>
      req(`/api/visits/${enc(visitId)}`, { method: "PATCH", json: payload }),

    uploadPhotos: async (visitId, files) => {
      const list = Array.isArray(files) ? files : files ? [files] : [];
      const form = new FormData();
      for (const file of list) {
        const name = file?.name || `remote_host_snap_${Date.now()}.jpg`;
        form.append("photos", file, name);
      }
      return req(`/api/visits/${enc(visitId)}/photos?autoRename=true`, {
        method: "POST",
        body: form,
      });
    },

    fetchPhotoBlobUrl: async (visitId, filename) => {
      const res = await fetch(
        `${base}/api/visits/${enc(visitId)}/photos/${enc(filename)}/file`,
        { headers: buildAuthHeaders() },
      );
      if (!res.ok) return null;
      return URL.createObjectURL(await res.blob());
    },

    appendSegments: (visitId, segments, opts = {}) => {
      const payload = { segments };
      if (opts.final !== undefined) payload.final = Boolean(opts.final);
      return req(`/api/visits/${enc(visitId)}/transcript/segments`, {
        method: "POST",
        json: payload,
      });
    },

    uploadVoiceNote: async (visitId, blob, filename, transcriptText) => {
      if (blob) {
        const form = new FormData();
        const safeFilename = filename || blob.name || `call_clip_${Date.now()}.wav`;
        form.append("audio", blob, safeFilename);
        if (typeof transcriptText === "string" && transcriptText.trim()) {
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
          filename: filename || `call_clip_${Date.now()}.wav`,
          transcriptText: transcriptText || "",
        },
      });
    },

    // Remote Video Session endpoints
    createRemoteSession: (visitId, payload = {}) =>
      req(`/api/visits/${enc(visitId)}/remote-sessions`, {
        method: "POST",
        json: payload,
      }),

    listRemoteSessions: (visitId) =>
      req(`/api/visits/${enc(visitId)}/remote-sessions`),

    revokeRemoteSession: (visitId, sessionId) =>
      req(`/api/visits/${enc(visitId)}/remote-sessions/${enc(sessionId)}`, {
        method: "DELETE",
      }),

    sendHostSignal: (sessionId, kind, payload = {}) =>
      req(`/api/remote-sessions/${enc(sessionId)}/signal`, {
        method: "POST",
        json: { kind, payload },
      }),

    subscribeHostSessionEvents: (
      sessionId,
      { onSession, onSignal, onFrame, onError, onStatus, initialAfter = 0 } = {},
    ) =>
      subscribeSse({
        initialAfter,
        buildUrl: (afterSeq) =>
          `${base}/api/remote-sessions/${enc(sessionId)}/events?after=${enc(afterSeq)}`,
        getHeaders: () => buildAuthHeaders(),
        onEvent: (eventName, data) => {
          if (eventName === "session") onSession?.(data);
          else if (eventName === "signal") onSignal?.(data);
          else if (eventName === "frame") onFrame?.(data);
          else if (eventName === "error") {
            onError?.(new Error(data?.message || data?.error?.message || "Remote session error"));
          }
        },
        onError,
        onStatus,
      }),
  };
}

/**
 * Unauthenticated Public Guest API client for Homeowner Mobile Camera App (/remote/join/:token).
 */
export function createGuestApi(token) {
  const base = INITIAL_CONFIG.base;
  const safeToken = enc(token);

  async function req(path, { method = "GET", json, body, signal } = {}) {
    const headers = {};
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
    getInfo: () => req(`/public/remote/${safeToken}/info`),

    sendGuestSignal: (kind, payload = {}) =>
      req(`/public/remote/${safeToken}/signal`, {
        method: "POST",
        json: { kind, payload },
      }),

    postFrame: ({ dataUrl, width, height, facingMode }) =>
      req(`/public/remote/${safeToken}/frame`, {
        method: "POST",
        json: { dataUrl, width, height, facingMode },
      }),

    uploadPhoto: async (fileOrBlob, { filename, caption, targetItemId, targetPartId } = {}) => {
      const form = new FormData();
      const safeName = filename || fileOrBlob?.name || `remote_snap_${Date.now()}.jpg`;
      form.append("photo", fileOrBlob, safeName);
      if (caption) form.append("caption", String(caption));
      if (targetItemId) form.append("targetItemId", String(targetItemId));
      if (targetPartId) form.append("targetPartId", String(targetPartId));
      return req(`/public/remote/${safeToken}/photos`, {
        method: "POST",
        body: form,
      });
    },

    subscribeGuestEvents: ({ onSession, onSignal, onError, onStatus, initialAfter = 0 } = {}) =>
      subscribeSse({
        initialAfter,
        buildUrl: (afterSeq) =>
          `${base}/public/remote/${safeToken}/events?after=${enc(afterSeq)}`,
        getHeaders: () => ({}),
        onEvent: (eventName, data) => {
          if (eventName === "session") onSession?.(data);
          else if (eventName === "signal") onSignal?.(data);
          else if (eventName === "error") {
            onError?.(new Error(data?.message || data?.error?.message || "Connection error"));
          }
        },
        onError,
        onStatus,
      }),
  };
}
