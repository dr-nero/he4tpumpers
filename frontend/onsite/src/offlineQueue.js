// IndexedDB-backed offline capture queue for the Reonic Live On-Site Interview Webapp.
// Safely falls back to in-memory storage if IndexedDB is unavailable (e.g. private browsing).

const DB_NAME = "reonic-onsite-offline-v1";
const DB_VERSION = 1;
const STORE_NAME = "queue";

let dbPromise = null;
let useMemoryFallback = false;
const memoryStore = new Map();
const inFlightIds = new Set();

function generateOpId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `op_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function openDb() {
  if (useMemoryFallback || typeof indexedDB === "undefined") {
    useMemoryFallback = true;
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("visitId", "visitId", { unique: false });
          store.createIndex("createdAt", "createdAt", { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        useMemoryFallback = true;
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        useMemoryFallback = true;
        dbPromise = null;
        resolve(null);
      };
    } catch {
      useMemoryFallback = true;
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function runTx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    let result;
    try {
      result = fn(store);
    } catch (err) {
      reject(err);
      return;
    }
    if (result && typeof result.onsuccess !== "undefined") {
      let reqVal;
      result.onsuccess = () => {
        reqVal = result.result;
      };
      result.onerror = () => reject(result.error);
      tx.oncomplete = () => resolve(reqVal);
    } else {
      tx.oncomplete = () => resolve(result);
    }
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

function sortByCreatedAsc(ops) {
  return ops.sort((a, b) => {
    const diff = (a.createdAt || 0) - (b.createdAt || 0);
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });
}

export async function enqueueOfflineOp(op) {
  const entry = {
    id: op?.id || generateOpId(),
    visitId: op?.visitId || "",
    kind: op?.kind || "message",
    payload: op?.payload ?? null,
    blob: op?.blob ?? null,
    filename: op?.filename ?? (op?.blob?.name || null),
    mimeType: op?.mimeType ?? (op?.blob?.type || null),
    createdAt: typeof op?.createdAt === "number" ? op.createdAt : Date.now(),
  };

  const db = await openDb();
  if (!db) {
    memoryStore.set(entry.id, entry);
    return entry;
  }

  try {
    await runTx(db, "readwrite", (store) => store.put(entry));
    return entry;
  } catch {
    useMemoryFallback = true;
    memoryStore.set(entry.id, entry);
    return entry;
  }
}

export async function listOfflineOps(visitId) {
  const db = await openDb();
  let all = [];

  if (!db) {
    all = Array.from(memoryStore.values());
  } else {
    try {
      all = (await runTx(db, "readonly", (store) => store.getAll())) || [];
    } catch {
      all = Array.from(memoryStore.values());
    }
  }

  const filtered = visitId ? all.filter((op) => op.visitId === visitId) : all;
  return sortByCreatedAsc(filtered);
}

export async function removeOfflineOp(id) {
  memoryStore.delete(id);
  const db = await openDb();
  if (!db) return;
  try {
    await runTx(db, "readwrite", (store) => store.delete(id));
  } catch {
    // Ignore cleanup errors if DB is unavailable
  }
}

export async function countOfflineOps(visitId) {
  const ops = await listOfflineOps(visitId);
  return ops.length;
}

export function isNetworkError(err) {
  if (err && typeof err.status === "number") {
    // Explicit HTTP errors: only gateway/timeout/offline statuses count as transient network failures.
    // 400, 401, 403, 404, 409, 413, 422, etc. are NOT network errors.
    return err.status === 0 || err.status === 408 || err.status === 502 || err.status === 503 || err.status === 504;
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }

  if (!err) return false;
  if (err instanceof TypeError || err.name === "TypeError" || err.name === "NetworkError") {
    return true;
  }

  const msg = String(err.message || "");
  return /failed to fetch|networkerror|network request failed|load failed|err_internet_disconnected|offline/i.test(
    msg,
  );
}

function makeFileFromOp(op, defaultName, defaultMime) {
  const blob = op.blob || op.payload?.file || op.payload?.blob;
  if (!blob) return null;
  const filename = op.filename || blob.name || defaultName;
  const mimeType = op.mimeType || blob.type || defaultMime;
  if (typeof File !== "undefined") {
    try {
      return new File([blob], filename, { type: mimeType, lastModified: op.createdAt || Date.now() });
    } catch {
      return blob;
    }
  }
  return blob;
}

async function dispatchOfflineOp(api, op) {
  const { visitId, kind, payload } = op;

  switch (kind) {
    case "photo": {
      const file = makeFileFromOp(op, `site_photo_${op.createdAt || Date.now()}.jpg`, "image/jpeg");
      if (!file) {
        const err = new Error("Queued photo is missing image data");
        err.status = 400;
        throw err;
      }
      return api.uploadPhotos(visitId, [file]);
    }

    case "segments": {
      const segments = Array.isArray(payload) ? payload : payload?.segments || [];
      const opts = Array.isArray(payload)
        ? {}
        : {
            ...(payload?.opts || {}),
            ...(payload?.final !== undefined ? { final: payload.final } : {}),
            ...(payload?.meetingName ? { meetingName: payload.meetingName } : {}),
          };
      return api.appendSegments(visitId, segments, opts);
    }

    case "voice_note": {
      const audio = op.blob || payload?.blob || null;
      const filename = op.filename || payload?.filename || `voice_note_${op.createdAt || Date.now()}.wav`;
      const transcriptText = payload?.transcriptText || "";
      return api.uploadVoiceNote(visitId, audio, filename, transcriptText);
    }

    case "message": {
      return api.postMessageNote(visitId, payload || {});
    }

    case "override": {
      return api.patchItem(visitId, payload?.itemId, {
        value: payload?.value,
        note: payload?.note,
        resolveFlagIds: payload?.resolveFlagIds,
      });
    }

    case "signature": {
      const signatures = Array.isArray(payload) ? payload : payload?.signatures || [];
      return api.saveSignatures(visitId, signatures);
    }

    case "metadata": {
      return api.updateVisit(visitId, payload || {});
    }

    default: {
      const err = new Error(`Unsupported offline operation kind: ${kind}`);
      err.status = 400;
      throw err;
    }
  }
}

export async function flushOfflineQueue(
  api,
  visitId,
  { onProgress, onOpSynced, onOpFailed } = {},
) {
  const ops = await listOfflineOps(visitId);
  const total = ops.length;
  let synced = 0;
  const errors = [];

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      break;
    }
    if (inFlightIds.has(op.id)) {
      continue;
    }

    inFlightIds.add(op.id);
    try {
      onProgress?.({ current: i + 1, total, synced, op });
      const result = await dispatchOfflineOp(api, op);
      await removeOfflineOp(op.id);
      synced += 1;
      onOpSynced?.(op, result);
    } catch (err) {
      if (isNetworkError(err)) {
        errors.push({ op, error: err, transient: true });
        break;
      }

      const status = typeof err?.status === "number" ? err.status : 0;
      const isPermanentClientError = status >= 400 && status < 500 && status !== 408 && status !== 429;

      if (isPermanentClientError) {
        // Drop permanent 4xx errors so one invalid item does not block the rest of the queue
        await removeOfflineOp(op.id);
        errors.push({ op, error: err, dropped: true });
        onOpFailed?.(op, err, { dropped: true });
      } else {
        errors.push({ op, error: err, dropped: false });
        onOpFailed?.(op, err, { dropped: false });
        break;
      }
    } finally {
      inFlightIds.delete(op.id);
    }
  }

  const remaining = await countOfflineOps(visitId);
  return { synced, remaining, errors };
}
