// Live backend client for Reonic Post-Interview Planner Dashboard.
// Works seamlessly when served by Express at /dashboard (window.__REONIC_DASHBOARD__)
// or via ?api=<origin>&user=<id>, and degrades gracefully in standalone file mode.

function readConfig() {
  if (typeof window === "undefined") return { base: "", user: "anna", visitId: "", enabled: false };
  const q = new URLSearchParams(window.location.search);
  const injected = window.__REONIC_DASHBOARD__;
  const enabled = Boolean(injected) || q.has("api") || window.location.protocol.startsWith("http");
  const base = (q.get("api") ?? injected?.base ?? "").replace(/\/+$/, "");
  const user =
    q.get("user") ||
    injected?.user ||
    localStorage.getItem("reonic_dash_user") ||
    localStorage.getItem("userId") ||
    "anna";
  const visitId = q.get("visit") || injected?.visitId || "";
  return { base, user, visitId, enabled };
}

export const INITIAL_CONFIG = readConfig();

export function getSessionToken() {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem("sessionToken") || "" : "";
  } catch {
    return "";
  }
}

export function authHeaders(userRef) {
  const token = getSessionToken();
  if (token) return { Authorization: `Bearer ${token}` };
  const resolved = typeof userRef === "function" ? userRef() : userRef;
  let fallback = "anna";
  try {
    if (typeof localStorage !== "undefined") {
      fallback = localStorage.getItem("reonic_dash_user") || localStorage.getItem("userId") || "anna";
    }
  } catch {
    fallback = "anna";
  }
  return { "x-user-id": resolved || fallback };
}

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `HTTP ${status}`);
    this.status = status;
    this.code = body?.error?.code || "";
    this.body = body;
  }
}

export function createApiClient(userRef) {
  const base = INITIAL_CONFIG.base;

  async function req(path, { method = "GET", json, body } = {}) {
    const headers = { ...authHeaders(userRef) };
    if (json !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(base + path, {
      method,
      headers,
      body: json !== undefined ? JSON.stringify(json) : body,
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  return {
    listVisits: () => req("/api/visits"),
    createVisit: (payload = {}) => req("/api/visits", { method: "POST", json: payload }),
    getVisit: (visitId) => req(`/api/visits/${encodeURIComponent(visitId)}`),
    getAudit: (visitId) => req(`/api/visits/${encodeURIComponent(visitId)}/audit`),
    postTranscript: (visitId, transcript) =>
      req(`/api/visits/${encodeURIComponent(visitId)}/transcript`, { method: "POST", json: transcript }),
    postPhotos: async (visitId, files) => {
      const form = new FormData();
      for (const f of files) form.append("photos", f);
      return req(`/api/visits/${encodeURIComponent(visitId)}/photos`, { method: "POST", body: form });
    },
    patchItem: (visitId, itemId, body) =>
      req(`/api/visits/${encodeURIComponent(visitId)}/items/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        json: body,
      }),
    resolveFlag: (visitId, flagId, note) =>
      req(`/api/visits/${encodeURIComponent(visitId)}/flags/${encodeURIComponent(flagId)}/resolve`, {
        method: "POST",
        json: note ? { note } : {},
      }),
    reopenFlag: (visitId, flagId) =>
      req(`/api/visits/${encodeURIComponent(visitId)}/flags/${encodeURIComponent(flagId)}/resolve`, {
        method: "DELETE",
      }),
    requestMissingInfo: (visitId, payload) =>
      req(`/api/visits/${encodeURIComponent(visitId)}/request-missing-info`, { method: "POST", json: payload }),
    sendStandaloneSms: (payload) =>
      req("/api/integrations/vonage/missing-info", { method: "POST", json: payload }),
    createUploadLink: (visitId, payload = {}) =>
      req(`/api/visits/${encodeURIComponent(visitId)}/upload-links`, { method: "POST", json: payload }),
    exportMarkdown: async (visitId) => {
      const res = await fetch(`${base}/api/visits/${encodeURIComponent(visitId)}/export?format=markdown`, {
        headers: authHeaders(userRef),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiError(res.status, data);
      }
      return res.text();
    },
    research: (query, opts = {}) => req("/api/research", { method: "POST", json: { query, maxResults: 3, includeAnswer: true, ...opts } }),
    getSnapshots: (visitId) => req(`/api/analytics/visits/${encodeURIComponent(visitId)}/snapshots`),
    getAnalyticsRoi: () => req("/api/analytics/roi"),
    getAnalyticsEvals: (limit = 10) => req(`/api/analytics/evals?limit=${limit}`),
    fetchPhotoBlobUrl: async (visitId, filename) => {
      const res = await fetch(`${base}/api/visits/${encodeURIComponent(visitId)}/photos/${encodeURIComponent(filename)}/file`, {
        headers: authHeaders(userRef),
      });
      if (!res.ok) return null;
      return URL.createObjectURL(await res.blob());
    },
  };
}
