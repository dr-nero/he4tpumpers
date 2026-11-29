import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Icon, ReonicMark } from "./icons.jsx";
import {
  INITIAL_CONFIG,
  createOnsiteApi,
  getSessionToken,
} from "./api.js";
import {
  countOfflineOps,
  enqueueOfflineOp,
  flushOfflineQueue,
  isNetworkError,
} from "./offlineQueue.js";
import {
  createLiveSpeechSession,
  isSpeechRecognitionSupported,
  startMicMeter,
} from "./audioEngine.js";
import { AuthBanner } from "./components/AuthBanner.jsx";
import { VisitStartModal } from "./components/VisitStartModal.jsx";
import { LiveCameraModal } from "./components/LiveCameraModal.jsx";
import { CapturePanel } from "./components/CapturePanel.jsx";
import { GuidancePanel } from "./components/GuidancePanel.jsx";
import { ChecklistPanel } from "./components/ChecklistPanel.jsx";
import { FollowUpSheet } from "./components/FollowUpSheet.jsx";
import { SignHandoffView } from "./components/SignHandoffView.jsx";

function safeSetUserStorage(nextUser) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("reonic_onsite_user", nextUser);
      localStorage.setItem("userId", nextUser);
    }
  } catch {
    // ignore restricted storage errors
  }
}

function syncVisitUrl(visitId, user) {
  try {
    const url = new URL(window.location.href);
    if (visitId) url.searchParams.set("visit", visitId);
    else url.searchParams.delete("visit");
    if (user) url.searchParams.set("user", user);
    url.searchParams.delete("new");
    window.history.replaceState({}, "", url.pathname + url.search);
  } catch {
    // ignore history errors
  }
}

function isAuthFailure(err) {
  if (!err) return false;
  return (
    err.status === 401 ||
    err.code === "two_factor_required" ||
    err.code === "unauthenticated"
  );
}

function useIsMobile() {
  const [mobile, setMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 960 : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 959px)");
    const onChange = (e) => setMobile(e.matches);
    setMobile(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return mobile;
}

function PhotoLightboxModal({ photo, photoUrl, onDelete, onRetake, onClose }) {
  useEffect(() => {
    if (!photo) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [photo, onClose]);

  if (!photo) return null;

  const analysis = photo.analysis || null;
  const retakeNeeded = Boolean(photo.retake?.needed || photo.quickCheck?.ok === false);
  const retakeMessage =
    photo.retake?.message ||
    photo.quickCheck?.message ||
    "Image quality check flagged this photo for retake.";
  const observations = analysis?.observations || [];
  const hazards = analysis?.hazardsDetected || [];

  return (
    <div
      className="lightbox-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Photo inspection: ${photo.filename || "site photo"}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="card"
        style={{
          width: "100%",
          maxWidth: 960,
          maxHeight: "90dvh",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          padding: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "12px 16px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <strong className="mono" style={{ fontSize: 13 }}>{photo.filename || "Site Photo"}</strong>
            {analysis?.detectedCategory && (
              <span className="badge badge-info">{analysis.detectedCategory}</span>
            )}
            {retakeNeeded ? (
              <span className="badge badge-bad">Retake Advised</span>
            ) : photo.analyzed ? (
              <span className="badge badge-ok">Analyzed</span>
            ) : (
              <span className="badge badge-mute">Analyzing...</span>
            )}
          </div>
          <button
            type="button"
            className="icon-btn ghost"
            aria-label="Close photo lightbox"
            onClick={() => onClose?.()}
          >
            <Icon n="x" s={18} />
          </button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
            overflowY: "auto",
            minHeight: 0,
          }}
        >
          <div
            style={{
              background: "#020617",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 12,
              minHeight: 260,
            }}
          >
            {photoUrl ? (
              <img
                src={photoUrl}
                alt={photo.filename || "Site photo"}
                className="lightbox-img"
                style={{ maxWidth: "100%", maxHeight: "62dvh" }}
              />
            ) : (
              <div style={{ color: "#94a3b8", display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                <Icon n="camera" s={28} />
                <span>Loading image preview...</span>
              </div>
            )}
          </div>

          <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
            {retakeNeeded && (
              <div className="banner bad">
                <Icon n="alert" s={16} />
                <div>
                  <strong>Retake Recommended</strong>
                  <div style={{ fontSize: 12 }}>{retakeMessage}</div>
                </div>
              </div>
            )}

            {hazards.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-muted)" }}>
                  Hazards Detected
                </span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {hazards.map((hz, i) => (
                    <span key={i} className="badge badge-bad">
                      <Icon n="alert" s={12} /> {String(hz).replace(/_/g, " ")}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {observations.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-muted)" }}>
                  Gemini Vision Observations
                </span>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--ink-secondary)" }}>
                  {observations.map((obs, i) => (
                    <li key={i} style={{ marginBottom: 4 }}>{obs}</li>
                  ))}
                </ul>
              </div>
            )}

            {!retakeNeeded && observations.length === 0 && hazards.length === 0 && (
              <div style={{ fontSize: 13, color: "var(--ink-muted)", fontStyle: "italic" }}>
                {photo.analyzed
                  ? "Photo analyzed and filed with no issues detected."
                  : "Gemini Vision is analyzing this photo in the background..."}
              </div>
            )}

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto", paddingTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onRetake?.(photo)}
              >
                <Icon n="camera" s={14} /> Delete &amp; Retake
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => onDelete?.(photo)}
              >
                <Icon n="trash" s={14} /> Delete Photo
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function App() {
  const isMobile = useIsMobile();

  const [user, setUser] = useState(INITIAL_CONFIG.user || "anna");
  const userRef = useRef(user);
  userRef.current = user;
  const api = useMemo(() => createOnsiteApi(() => userRef.current), []);

  // Auth state
  const [authStatus, setAuthStatus] = useState(null);
  const [currentUserInfo, setCurrentUserInfo] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [sessionTokenState, setSessionTokenState] = useState(() => getSessionToken());

  // Visits & snapshot state
  const [visitsList, setVisitsList] = useState([]);
  const [visitsLoaded, setVisitsLoaded] = useState(false);
  const [activeVisitId, setActiveVisitId] = useState(INITIAL_CONFIG.visitId || "");
  const [snapshot, setSnapshot] = useState(null);
  const [loadingVisit, setLoadingVisit] = useState(false);
  const [sseStatus, setSseStatus] = useState("closed");

  // Navigation & modals
  const [activeTab, setActiveTab] = useState("checklist"); // checklist | guidance | handoff | capture (mobile)
  const [selectedItemId, setSelectedItemId] = useState(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [startModalOpen, setStartModalOpen] = useState(Boolean(INITIAL_CONFIG.newVisit));
  const [creatingVisit, setCreatingVisit] = useState(false);
  const [cameraState, setCameraState] = useState({ open: false, targetSlot: null });
  const [lastCapture, setLastCapture] = useState(null);
  const [followUpState, setFollowUpState] = useState({ open: false, initialPrompt: "" });
  const [lightboxRef, setLightboxRef] = useState(null);

  // Photos cache & optimistic uploads
  const [photoUrls, setPhotoUrls] = useState({});
  const photoUrlsRef = useRef({});
  photoUrlsRef.current = photoUrls;
  const [optimisticPhotos, setOptimisticPhotos] = useState([]);

  // Online / offline queue
  const [online, setOnline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine !== false : true,
  );
  const [offlineCount, setOfflineCount] = useState(0);
  const [syncingOffline, setSyncingOffline] = useState(false);

  // Live audio / speech state
  const speechSupported = useMemo(() => isSpeechRecognitionSupported(), []);
  const [isRecording, setIsRecording] = useState(false);
  const [speechLang, setSpeechLang] = useState("en-US");
  const [activeSpeaker, setActiveSpeaker] = useState("Consultant");
  const [interimText, setInterimText] = useState("");
  const [micLevel, setMicLevel] = useState(0);
  const speakerRef = useRef(activeSpeaker);
  speakerRef.current = activeSpeaker;
  const activeVisitIdRef = useRef(activeVisitId);
  activeVisitIdRef.current = activeVisitId;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const speechSessionRef = useRef(null);
  const micMeterRef = useRef(null);
  const pendingSegmentsRef = useRef([]);
  const flushTimerRef = useRef(null);
  const recordingStartMsRef = useRef(0);
  const lastSegTimeRef = useRef(0);

  // If resizing from mobile capture tab to desktop, bring main pane back to checklist
  useEffect(() => {
    if (!isMobile && activeTab === "capture") {
      setActiveTab("checklist");
    }
  }, [isMobile, activeTab]);

  // Toasts
  const [toasts, setToasts] = useState([]);
  const pushToast = useCallback((text, tone = "ok") => {
    const mappedTone = tone === "error" ? "bad" : tone;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone: mappedTone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshOfflineCount = useCallback(async () => {
    try {
      const n = await countOfflineOps();
      setOfflineCount(typeof n === "number" ? n : 0);
    } catch {
      // ignore IndexedDB errors
    }
  }, []);

  const refreshAuth = useCallback(async () => {
    try {
      const st = await api.getAuthStatus().catch(() => null);
      if (st) setAuthStatus(st);
    } catch {
      // ignore
    }
    try {
      const me = await api.getMe();
      setCurrentUserInfo(me?.user || me);
      setAuthError(null);
    } catch (err) {
      if (isAuthFailure(err)) setAuthError(err);
    }
  }, [api]);

  const refreshVisitsList = useCallback(async () => {
    try {
      const res = await api.listVisits(40);
      const list = Array.isArray(res?.visits) ? res.visits : [];
      setVisitsList(list);
      setVisitsLoaded(true);
      setAuthError(null);
      return list;
    } catch (err) {
      setVisitsLoaded(true);
      if (isAuthFailure(err)) setAuthError(err);
      return null;
    }
  }, [api]);

  const refreshSnapshot = useCallback(
    async (visitId, { silent = false } = {}) => {
      if (!visitId) return null;
      if (!silent) setLoadingVisit(true);
      try {
        const snap = await api.getLiveVisit(visitId);
        if (activeVisitIdRef.current === visitId) {
          setSnapshot(snap);
        }
        setAuthError(null);
        return snap;
      } catch (err) {
        if (isAuthFailure(err)) setAuthError(err);
        else if (!silent) pushToast(err?.message || "Could not load live visit", "bad");
        return null;
      } finally {
        if (!silent) setLoadingVisit(false);
      }
    },
    [api, pushToast],
  );

  // Initial bootstrap & user switch
  useEffect(() => {
    safeSetUserStorage(user);
    void refreshAuth();
    void refreshOfflineCount();
    void (async () => {
      const list = await refreshVisitsList();
      if (!list) return;
      if (!activeVisitIdRef.current) {
        if (list.length > 0 && !INITIAL_CONFIG.newVisit) {
          const firstId = list[0].visitId || list[0].id;
          if (firstId) {
            setActiveVisitId(firstId);
            syncVisitUrl(firstId, user);
          }
        } else if (list.length === 0) {
          setStartModalOpen(true);
        }
      }
    })();
  }, [user, refreshAuth, refreshVisitsList, refreshOfflineCount]);

  useEffect(() => {
    if (activeVisitId) syncVisitUrl(activeVisitId, user);
  }, [activeVisitId, user]);

  // Initial snapshot load + authenticated SSE subscription
  useEffect(() => {
    setSelectedItemId(null);
    setOptimisticPhotos((prev) => {
      for (const p of prev) {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      }
      return [];
    });
    setLastCapture(null);

    if (!activeVisitId) {
      setSnapshot(null);
      setSseStatus("closed");
      return;
    }

    let disposed = false;
    void refreshSnapshot(activeVisitId);

    const closeSse = api.subscribeLiveEvents(activeVisitId, {
      onSnapshot: (snap) => {
        if (disposed || activeVisitIdRef.current !== activeVisitId) return;
        setSnapshot(snap);
        setAuthError(null);
      },
      onStatus: (st) => {
        if (!disposed) setSseStatus(st);
      },
      onError: (err) => {
        if (disposed) return;
        if (isAuthFailure(err)) setAuthError(err);
      },
    });

    return () => {
      disposed = true;
      closeSse?.();
    };
  }, [activeVisitId, user, sessionTokenState, api, refreshSnapshot]);

  // Intelligent fallback polling every 2.5s while processing OR while SSE is not connected
  useEffect(() => {
    if (!activeVisitId || !online || authError) return;
    const procStatus = snapshot?.visit?.processingStatus;
    const needsPoll =
      procStatus === "processing" ||
      procStatus === "queued" ||
      sseStatus !== "connected";
    if (!needsPoll) return;

    const timer = setInterval(() => {
      void refreshSnapshot(activeVisitId, { silent: true });
      if (procStatus === "processing" || procStatus === "queued") {
        void refreshVisitsList();
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [
    activeVisitId,
    online,
    authError,
    sseStatus,
    snapshot?.visit?.processingStatus,
    refreshSnapshot,
    refreshVisitsList,
  ]);

  // Clear optimistic photos once reflected in server pendingPhotos
  useEffect(() => {
    const serverNames = new Set((snapshot?.pendingPhotos || []).map((p) => p.filename));
    if (serverNames.size === 0) return;
    setOptimisticPhotos((prev) => {
      let changed = false;
      const kept = [];
      for (const p of prev) {
        if (serverNames.has(p.filename) && p.status !== "queued_offline") {
          changed = true;
          if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
        } else {
          kept.push(p);
        }
      }
      return changed ? kept : prev;
    });
  }, [snapshot?.pendingPhotos]);

  // Authenticated blob URL cache for visit photos
  useEffect(() => {
    const prevUrls = photoUrlsRef.current;
    if (prevUrls.__visitId && prevUrls.__visitId !== activeVisitId) {
      for (const [k, url] of Object.entries(prevUrls)) {
        if (k !== "__visitId" && typeof url === "string" && url.startsWith("blob:")) {
          URL.revokeObjectURL(url);
        }
      }
      setPhotoUrls({ __visitId: activeVisitId });
    }
  }, [activeVisitId]);

  useEffect(() => {
    return () => {
      for (const [k, url] of Object.entries(photoUrlsRef.current)) {
        if (k !== "__visitId" && typeof url === "string" && url.startsWith("blob:")) {
          URL.revokeObjectURL(url);
        }
      }
    };
  }, []);

  const photoFilenamesKey = useMemo(() => {
    const names = new Set();
    for (const p of snapshot?.pendingPhotos || []) {
      if (p.filename) names.add(p.filename);
    }
    for (const fn of Object.keys(snapshot?.visit?.photos || {})) {
      names.add(fn);
    }
    return Array.from(names).sort().join("|");
  }, [snapshot?.pendingPhotos, snapshot?.visit?.photos]);

  useEffect(() => {
    if (!activeVisitId || !photoFilenamesKey || authError) return;
    const names = photoFilenamesKey.split("|").filter(Boolean);
    const missing = names.filter(
      (fn) => !(photoUrlsRef.current.__visitId === activeVisitId && photoUrlsRef.current[fn]),
    );
    if (missing.length === 0) return;

    let cancelled = false;
    (async () => {
      const additions = {};
      for (const fn of missing) {
        const blobUrl = await api.fetchPhotoBlobUrl(activeVisitId, fn).catch(() => null);
        if (cancelled) {
          if (blobUrl) URL.revokeObjectURL(blobUrl);
          return;
        }
        if (blobUrl) additions[fn] = blobUrl;
      }
      if (!cancelled && Object.keys(additions).length > 0) {
        setPhotoUrls((prev) => ({
          ...(prev.__visitId === activeVisitId ? prev : {}),
          ...additions,
          __visitId: activeVisitId,
        }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeVisitId, photoFilenamesKey, authError, api]);

  // Offline queue sync
  const handleSyncOfflineQueue = useCallback(async () => {
    if (syncingOffline) return;
    setSyncingOffline(true);
    try {
      const res = await flushOfflineQueue(api);
      await refreshOfflineCount();
      if ((res?.synced || 0) > 0) {
        pushToast(`Synced ${res.synced} queued capture${res.synced === 1 ? "" : "s"}`, "ok");
        if (activeVisitIdRef.current) {
          void refreshSnapshot(activeVisitIdRef.current, { silent: true });
          void refreshVisitsList();
        }
      }
      if (res?.errors?.length > 0) {
        pushToast(`${res.errors.length} queued item(s) still pending retry`, "warn");
      }
    } catch (err) {
      pushToast(err?.message || "Offline sync paused — will retry when online", "warn");
    } finally {
      setSyncingOffline(false);
    }
  }, [api, syncingOffline, refreshOfflineCount, pushToast, refreshSnapshot, refreshVisitsList]);

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      pushToast("Back online — syncing queued captures", "ok");
      void handleSyncOfflineQueue();
    };
    const onOffline = () => {
      setOnline(false);
      pushToast("Offline mode — captures will be queued locally", "warn");
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [handleSyncOfflineQueue, pushToast]);

  // Track monotonic transcript timestamp
  useEffect(() => {
    const segs = snapshot?.transcript?.segments || [];
    if (segs.length > 0) {
      const last = segs[segs.length - 1];
      if (typeof last?.timeSeconds === "number") {
        lastSegTimeRef.current = Math.max(lastSegTimeRef.current, last.timeSeconds);
      }
    } else {
      lastSegTimeRef.current = 0;
    }
  }, [snapshot?.transcript?.segments, activeVisitId]);

  const flushSpeechSegments = useCallback(
    async (isFinal = false) => {
      const visitId = activeVisitIdRef.current;
      const batch = pendingSegmentsRef.current.splice(0, pendingSegmentsRef.current.length);
      if (!visitId || batch.length === 0) return;

      try {
        if (!navigator.onLine) throw new TypeError("Offline");
        await api.appendSegments(visitId, batch, isFinal ? { final: true } : {});
        void refreshSnapshot(visitId, { silent: true });
      } catch (err) {
        if (isNetworkError(err)) {
          await enqueueOfflineOp({
            kind: "segments",
            visitId,
            payload: { segments: batch, ...(isFinal ? { final: true } : {}) },
          });
          await refreshOfflineCount();
          pushToast("Transcript chunk queued offline", "warn");
        } else if (isAuthFailure(err)) {
          setAuthError(err);
        } else {
          pushToast(err?.message || "Could not append transcript chunk", "bad");
        }
      }
    },
    [api, refreshSnapshot, refreshOfflineCount, pushToast],
  );

  const stopLiveRecording = useCallback(async () => {
    if (flushTimerRef.current) {
      clearInterval(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    try {
      speechSessionRef.current?.stop?.();
    } catch {
      // ignore
    }
    speechSessionRef.current = null;
    try {
      micMeterRef.current?.stop?.();
    } catch {
      // ignore
    }
    micMeterRef.current = null;
    setIsRecording(false);
    setInterimText("");
    setMicLevel(0);
    await flushSpeechSegments(true);
  }, [flushSpeechSegments]);

  useEffect(() => {
    return () => {
      void stopLiveRecording();
    };
  }, [activeVisitId, stopLiveRecording]);

  const handleToggleRecording = useCallback(async () => {
    if (isRecording) {
      await stopLiveRecording();
      return;
    }
    if (!activeVisitId) return;
    if (!speechSupported) {
      pushToast("Browser live speech recognition is unavailable — use Record Voice Note", "warn");
      return;
    }

    recordingStartMsRef.current = Date.now();
    const session = createLiveSpeechSession({
      lang: speechLang,
      getSpeaker: () => speakerRef.current || "Consultant",
      getElapsedSeconds: () => {
        const elapsed = Math.floor((Date.now() - recordingStartMsRef.current) / 1000);
        const nextSec = Math.max(lastSegTimeRef.current + 1, elapsed);
        lastSegTimeRef.current = nextSec;
        return nextSec;
      },
      onInterim: (txt) => setInterimText(txt || ""),
      onFinalSegment: (seg) => {
        if (!seg?.text) return;
        setInterimText("");
        pendingSegmentsRef.current.push(seg);
      },
      onError: (err) => {
        pushToast(err?.message || "Speech recognition warning", "warn");
      },
    });
    speechSessionRef.current = session;
    const started = session.start();
    if (!started) {
      await stopLiveRecording();
      return;
    }

    setIsRecording(true);
    flushTimerRef.current = setInterval(() => {
      void flushSpeechSegments(false);
    }, 3500);

    try {
      const meter = await startMicMeter({
        onLevel: (lvl) => setMicLevel(Math.max(0, Math.min(1, Number(lvl) || 0))),
      });
      micMeterRef.current = meter;
    } catch {
      // meter is optional
    }
  }, [
    isRecording,
    activeVisitId,
    speechSupported,
    speechLang,
    stopLiveRecording,
    flushSpeechSegments,
    pushToast,
  ]);

  const handleChangeLang = useCallback(
    (nextLang) => {
      setSpeechLang(nextLang);
      if (isRecording && speechSessionRef.current?.setLang) {
        speechSessionRef.current.setLang(nextLang);
      }
    },
    [isRecording],
  );

  // Create visit
  async function handleCreateVisit(formPayload) {
    setCreatingVisit(true);
    try {
      const res = await api.createVisit(formPayload);
      const newId = res?.visitId || res?.id;
      if (!newId) throw new Error("Server did not return a visitId");
      setStartModalOpen(false);
      setActiveVisitId(newId);
      setActiveTab("checklist");
      syncVisitUrl(newId, user);
      pushToast("Live on-site visit created", "ok");
      await refreshVisitsList();
    } catch (err) {
      if (isAuthFailure(err)) {
        setAuthError(err);
        setAuthModalOpen(true);
      }
      throw err;
    } finally {
      setCreatingVisit(false);
    }
  }

  // Update visit metadata / consent / status / plannerNote
  async function handleUpdateVisit(patch) {
    if (!activeVisitId) return;
    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      await api.updateVisit(activeVisitId, patch);
      await refreshSnapshot(activeVisitId, { silent: true });
      await refreshVisitsList();
    } catch (err) {
      if (isNetworkError(err)) {
        await enqueueOfflineOp({ kind: "metadata", visitId: activeVisitId, payload: patch });
        await refreshOfflineCount();
        pushToast("Visit update queued offline", "warn");
      } else if (isAuthFailure(err)) {
        setAuthError(err);
        throw err;
      } else {
        pushToast(err?.message || "Could not update visit", "bad");
        throw err;
      }
    }
  }

  // Photo capture & upload
  async function handleCaptureFile(file, targetSlot) {
    if (!activeVisitId || !file) return;
    const previewUrl = URL.createObjectURL(file);
    const localId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const filename = file.name || `photo_${Date.now()}.jpg`;

    setOptimisticPhotos((prev) => [
      {
        id: localId,
        filename,
        previewUrl,
        status: "uploading",
        createdAt: new Date().toISOString(),
        analyzed: false,
      },
      ...prev,
    ]);

    setLastCapture({ id: localId, filename, previewUrl, status: "uploading" });

    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      const res = await api.uploadPhotos(activeVisitId, [file]);
      const uploaded = res?.photos?.[0];
      const serverFilename = uploaded?.filename || filename;
      const serverPhotoId = uploaded?.photoId || res?.photoIds?.[0];
      const qc = uploaded?.quickCheck || null;
      const retakeAdvised = qc && qc.ok === false;

      setOptimisticPhotos((prev) =>
        prev.map((p) =>
          p.id === localId
            ? {
                ...p,
                id: serverPhotoId || p.id,
                filename: serverFilename,
                quickCheck: qc,
                status: retakeAdvised ? "retake" : "analyzing",
              }
            : p,
        ),
      );

      setLastCapture({
        id: serverPhotoId || localId,
        photoId: serverPhotoId,
        filename: serverFilename,
        previewUrl,
        quickCheck: qc,
        status: retakeAdvised ? "retake" : "analyzing",
        message: qc?.message || "",
      });

      if (targetSlot?.itemId && targetSlot?.partId && !retakeAdvised) {
        const curItem = snapshotRef.current?.visit?.items?.[targetSlot.itemId];
        const prevVal =
          curItem?.value && typeof curItem.value === "object" && !Array.isArray(curItem.value)
            ? { ...curItem.value }
            : {};
        const arr = Array.isArray(prevVal[targetSlot.partId]) ? [...prevVal[targetSlot.partId]] : [];
        if (!arr.includes(serverFilename)) arr.push(serverFilename);
        prevVal[targetSlot.partId] = arr;
        await api.patchItem(activeVisitId, targetSlot.itemId, { value: prevVal }).catch(() => {});
      }

      if (retakeAdvised) {
        pushToast(`Retake advised: ${qc.message || "Check focus/lighting"}`, "warn");
      } else {
        pushToast("Photo uploaded — Gemini Vision analyzing", "ok");
      }
      void refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isNetworkError(err)) {
        await enqueueOfflineOp({
          kind: "photo",
          visitId: activeVisitId,
          blob: file,
          filename,
          mimeType: file.type || "image/jpeg",
          payload: { targetSlot: targetSlot || null },
        });
        await refreshOfflineCount();
        setOptimisticPhotos((prev) =>
          prev.map((p) => (p.id === localId ? { ...p, status: "queued_offline" } : p)),
        );
        setLastCapture({ id: localId, filename, previewUrl, status: "queued_offline" });
        pushToast("Photo saved offline — will upload on reconnect", "warn");
      } else {
        setLastCapture({
          id: localId,
          filename,
          previewUrl,
          status: "error",
          message: err?.message || "Upload failed",
        });
        setOptimisticPhotos((prev) => prev.filter((p) => p.id !== localId));
        if (isAuthFailure(err)) setAuthError(err);
        else pushToast(err?.message || "Photo upload failed", "bad");
      }
    }
  }

  // Delete photo
  async function handleDeletePhoto(photoId, filename) {
    if (!activeVisitId) return;
    setOptimisticPhotos((prev) =>
      prev.filter((p) => {
        const match = (photoId && p.id === photoId) || (filename && p.filename === filename);
        if (match && p.previewUrl) URL.revokeObjectURL(p.previewUrl);
        return !match;
      }),
    );

    const serverPhoto =
      (snapshot?.pendingPhotos || []).find(
        (p) => (photoId && p.id === photoId) || (filename && p.filename === filename),
      ) || null;
    const idToDelete =
      serverPhoto?.id || (photoId && !String(photoId).startsWith("opt-") ? photoId : null);

    if (!idToDelete) return;
    try {
      await api.deletePhoto(activeVisitId, idToDelete);
      pushToast("Photo deleted", "ok");
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isAuthFailure(err)) setAuthError(err);
      else pushToast(err?.message || "Could not delete photo", "bad");
    }
  }

  // Manual spoken utterance
  async function handleAppendManualSegment(speaker, text) {
    if (!activeVisitId || !text.trim()) return;
    const nextSec = lastSegTimeRef.current + 2;
    lastSegTimeRef.current = nextSec;
    const seg = { timeSeconds: nextSec, speaker: speaker || "Consultant", text: text.trim() };
    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      await api.appendSegments(activeVisitId, [seg]);
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isNetworkError(err)) {
        await enqueueOfflineOp({
          kind: "segments",
          visitId: activeVisitId,
          payload: { segments: [seg] },
        });
        await refreshOfflineCount();
        pushToast("Quote queued offline", "warn");
      } else if (isAuthFailure(err)) {
        setAuthError(err);
      } else {
        pushToast(err?.message || "Could not append quote", "bad");
      }
    }
  }

  // Voice note upload
  async function handleUploadVoiceNote(file) {
    if (!activeVisitId || !file) return;
    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      await api.uploadVoiceNote(activeVisitId, file, file.name);
      pushToast("Voice note uploaded — transcribing now", "ok");
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isNetworkError(err)) {
        await enqueueOfflineOp({
          kind: "voice_note",
          visitId: activeVisitId,
          blob: file,
          filename: file.name,
          mimeType: file.type || "audio/wav",
          payload: { filename: file.name },
        });
        await refreshOfflineCount();
        pushToast("Voice note queued offline", "warn");
      } else if (isAuthFailure(err)) {
        setAuthError(err);
      } else {
        pushToast(err?.message || "Voice note upload failed", "bad");
      }
    }
  }

  // Quick field note
  async function handlePostQuickNote(text) {
    if (!activeVisitId || !text.trim()) return;
    const notePayload = { text: text.trim(), sourceType: "note", sender: user };
    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      await api.postMessageNote(activeVisitId, notePayload);
      pushToast("Field note saved & extracting facts", "ok");
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isNetworkError(err)) {
        await enqueueOfflineOp({
          kind: "message",
          visitId: activeVisitId,
          payload: notePayload,
        });
        await refreshOfflineCount();
        pushToast("Field note queued offline", "warn");
      } else if (isAuthFailure(err)) {
        setAuthError(err);
      } else {
        pushToast(err?.message || "Could not save note", "bad");
      }
    }
  }

  // Item override
  async function handleSaveItem(itemId, payload) {
    if (!activeVisitId || !itemId) return;
    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      await api.patchItem(activeVisitId, itemId, payload);
      pushToast("Checklist item updated", "ok");
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isNetworkError(err)) {
        await enqueueOfflineOp({
          kind: "override",
          visitId: activeVisitId,
          payload: { itemId, ...payload },
        });
        await refreshOfflineCount();
        pushToast("Item update queued offline", "warn");
      } else {
        if (isAuthFailure(err)) setAuthError(err);
        throw err;
      }
    }
  }

  async function handleResolveFlag(flagId, note) {
    if (!activeVisitId || !flagId) return;
    try {
      await api.resolveFlag(activeVisitId, flagId, note);
      pushToast("Flag acknowledged & resolved", "ok");
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isAuthFailure(err)) setAuthError(err);
      else pushToast(err?.message || "Could not resolve flag", "bad");
    }
  }

  async function handleResearchNorm(query) {
    return api.research(query, { maxResults: 3, includeAnswer: true });
  }

  async function handleRetryFailedJobs() {
    if (!activeVisitId) return;
    try {
      await api.retryFailedJobs(activeVisitId);
      pushToast("Failed AI jobs re-queued", "ok");
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isAuthFailure(err)) setAuthError(err);
      else pushToast(err?.message || "Could not retry jobs", "bad");
    }
  }

  async function handleSaveSignatures(entries) {
    if (!activeVisitId) return;
    try {
      if (!navigator.onLine) throw new TypeError("Offline");
      await api.saveSignatures(activeVisitId, entries);
      pushToast("Signature saved", "ok");
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isNetworkError(err)) {
        await enqueueOfflineOp({
          kind: "signature",
          visitId: activeVisitId,
          payload: { signatures: entries },
        });
        await refreshOfflineCount();
        pushToast("Signature queued offline", "warn");
      } else {
        if (isAuthFailure(err)) setAuthError(err);
        else pushToast(err?.message || "Could not save signature", "bad");
        throw err;
      }
    }
  }

  async function handleDeleteSignature(itemId) {
    if (!activeVisitId || !itemId) return;
    try {
      await api.deleteSignature(activeVisitId, itemId);
      await refreshSnapshot(activeVisitId, { silent: true });
    } catch (err) {
      if (isAuthFailure(err)) setAuthError(err);
      else pushToast(err?.message || "Could not clear signature", "bad");
    }
  }

  const activeLightboxPhoto = useMemo(() => {
    if (!lightboxRef) return null;
    const byMatch = (snapshot?.pendingPhotos || []).find(
      (p) =>
        (lightboxRef.id && p.id === lightboxRef.id) ||
        (lightboxRef.filename && p.filename === lightboxRef.filename),
    );
    const optMatch = optimisticPhotos.find(
      (p) =>
        (lightboxRef.id && p.id === lightboxRef.id) ||
        (lightboxRef.filename && p.filename === lightboxRef.filename),
    );
    const analysisFallback =
      lightboxRef.filename && snapshot?.visit?.photos?.[lightboxRef.filename]
        ? snapshot.visit.photos[lightboxRef.filename]
        : null;
    return {
      ...lightboxRef,
      ...(optMatch || {}),
      ...(byMatch || {}),
      analysis: byMatch?.analysis || analysisFallback || lightboxRef.analysis || null,
    };
  }, [lightboxRef, snapshot?.pendingPhotos, snapshot?.visit?.photos, optimisticPhotos]);

  const activeLightboxUrl = activeLightboxPhoto
    ? photoUrls[activeLightboxPhoto.filename] || activeLightboxPhoto.previewUrl || null
    : null;

  const meta = snapshot?.meta || {};
  const guidanceCounts = snapshot?.guidance?.counts || {};
  const blockerCount = guidanceCounts.totalBlockers || 0;
  const isProcessing =
    snapshot?.visit?.processingStatus === "processing" ||
    snapshot?.visit?.processingStatus === "queued" ||
    (snapshot?.jobs?.running || 0) > 0 ||
    (snapshot?.jobs?.queued || 0) > 0;

  const activeVisitTitle =
    meta.customerName ||
    snapshot?.visit?.checklistName ||
    (activeVisitId ? `Visit ${activeVisitId.slice(0, 8)}` : "No Visit Selected");

  const dashboardHref = activeVisitId
    ? `/dashboard/?visit=${encodeURIComponent(activeVisitId)}&user=${encodeURIComponent(user)}`
    : `/dashboard/?user=${encodeURIComponent(user)}`;

  return (
    <div className="onsite-shell">
      {/* Mobile Sidebar Backdrop */}
      {mobileDrawerOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileDrawerOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(7, 19, 48, 0.55)",
            zIndex: 105,
          }}
        />
      )}

      {/* Left Reonic Navy Rail */}
      <aside className={"rail" + (mobileDrawerOpen ? " open" : "")} aria-label="Visits and navigation">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <a href="/" className="rail-brand" style={{ flex: 1 }} title="Back to Reonic Home">
            <ReonicMark size={28} />
            <div>
              <div className="rail-brand-title">Reonic</div>
              <div className="rail-brand-sub">Live On-Site Interview</div>
            </div>
          </a>
          {isMobile && (
            <button
              type="button"
              className="icon-btn ghost"
              style={{ color: "#e2e8f0", marginRight: 8 }}
              aria-label="Close navigation menu"
              onClick={() => setMobileDrawerOpen(false)}
            >
              <Icon n="x" s={18} />
            </button>
          )}
        </div>

        <div className="rail-scroll">
          <button
            type="button"
            className="btn btn-primary"
            style={{ width: "100%" }}
            onClick={() => {
              setMobileDrawerOpen(false);
              setStartModalOpen(true);
            }}
          >
            <Icon n="plus" s={16} /> New Live Visit
          </button>

          <div className="rail-section">
            <div className="rail-section-label">
              <span>Live Visits</span>
              <button
                type="button"
                className="icon-btn ghost"
                style={{ width: 24, height: 24, color: "#93b4f8" }}
                title="Refresh visits"
                aria-label="Refresh visits list"
                onClick={() => void refreshVisitsList()}
              >
                <Icon n="refresh" s={13} />
              </button>
            </div>

            {!visitsLoaded ? (
              <div style={{ padding: "8px 10px", fontSize: 12, color: "#9fb5e0" }}>
                Loading visits...
              </div>
            ) : visitsList.length === 0 ? (
              <div style={{ padding: "8px 10px", fontSize: 12, color: "#9fb5e0" }}>
                No visits yet. Start a new live visit above.
              </div>
            ) : (
              visitsList.map((v) => {
                const id = v.visitId || v.id;
                const active = id === activeVisitId;
                const pct = Math.round((v.summary?.completionRate ?? v.completionRate ?? 0) * 100);
                const label = v.customerName || v.checklistName || `Visit ${String(id).slice(0, 8)}`;
                return (
                  <button
                    key={id}
                    type="button"
                    className={"rail-visit" + (active ? " active" : "")}
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      setActiveVisitId(id);
                      setMobileDrawerOpen(false);
                    }}
                  >
                    <div className="rail-visit-title">{label}</div>
                    <div className="rail-visit-meta">
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {v.siteAddress || String(id).slice(0, 8)}
                      </span>
                      <span className="mono">{pct}%</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="rail-section">
            <div className="rail-section-label">
              <span>Workspaces</span>
            </div>
            <a
              href={dashboardHref}
              className="rail-visit"
              style={{ flexDirection: "row", alignItems: "center", gap: 8, textDecoration: "none" }}
            >
              <Icon n="external" s={14} />
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>Post-Interview Dashboard</span>
            </a>
            <a
              href="/app/"
              className="rail-visit"
              style={{ flexDirection: "row", alignItems: "center", gap: 8, textDecoration: "none" }}
            >
              <Icon n="spark" s={14} />
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>Interactive Demo (/app)</span>
            </a>
          </div>
        </div>

        <div className="rail-footer">
          <button
            type="button"
            className="rail-visit"
            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
            onClick={() => {
              setMobileDrawerOpen(false);
              setAuthModalOpen(true);
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <span
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: "50%",
                  background: "var(--primary)",
                  color: "#fff",
                  fontWeight: 700,
                  fontSize: 12,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flex: "none",
                }}
              >
                {(user || "A").slice(0, 1).toUpperCase()}
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="rail-visit-title">{currentUserInfo?.name || user}</div>
                <div style={{ fontSize: 10.5, color: "#93b4f8" }}>
                  {sessionTokenState ? "2FA Verified" : "Switch / 2FA Login"}
                </div>
              </div>
            </div>
            <Icon n="lock" s={14} />
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="main-col">
        {/* Global Auth Banner & 2FA Modal */}
        <AuthBanner
          authError={authError}
          authStatus={authStatus}
          user={user}
          currentUserInfo={currentUserInfo}
          sessionToken={sessionTokenState}
          api={api}
          openModal={authModalOpen}
          onOpenModal={() => setAuthModalOpen(true)}
          onCloseModal={() => setAuthModalOpen(false)}
          onChangeUser={(nextUser) => {
            setUser(nextUser);
            safeSetUserStorage(nextUser);
          }}
          onAuthenticated={(res) => {
            setSessionTokenState(res?.token || getSessionToken());
            setAuthError(null);
            pushToast("2FA session verified", "ok");
            void refreshAuth();
            void refreshVisitsList();
            if (activeVisitIdRef.current) void refreshSnapshot(activeVisitIdRef.current);
          }}
          onLogout={() => {
            setSessionTokenState("");
            setCurrentUserInfo(null);
            pushToast("Signed out of 2FA session", "warn");
            void refreshAuth();
          }}
        />

        {/* Top Bar */}
        <header className="topbar">
          <div className="topbar-left">
            {isMobile && (
              <button
                type="button"
                className="icon-btn ghost"
                aria-label="Open visits drawer"
                onClick={() => setMobileDrawerOpen(true)}
              >
                <Icon n="menu" s={20} />
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <span className="topbar-title">{activeVisitTitle}</span>
                {meta.status === "finalized" && (
                  <span className="badge badge-ok">Finalized</span>
                )}
              </div>
              {meta.siteAddress && <div className="topbar-sub">{meta.siteAddress}</div>}
            </div>
          </div>

          {!isMobile && (
            <div className="topbar-center">
              <div className="seg-tabs" role="tablist" aria-label="Workspace views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "checklist"}
                  className={activeTab === "checklist" ? "active" : ""}
                  onClick={() => setActiveTab("checklist")}
                >
                  <Icon n="list" s={14} /> Checklist
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "guidance"}
                  className={activeTab === "guidance" ? "active" : ""}
                  onClick={() => setActiveTab("guidance")}
                >
                  <Icon n="alert" s={14} /> Before You Leave
                  {blockerCount > 0 && (
                    <span className="badge badge-bad mono" style={{ marginLeft: 5, padding: "1px 6px" }}>
                      {blockerCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "handoff"}
                  className={activeTab === "handoff" ? "active" : ""}
                  onClick={() => setActiveTab("handoff")}
                >
                  <Icon n="sign" s={14} /> Sign &amp; Handoff
                </button>
              </div>
            </div>
          )}

          <div className="topbar-right">
            {isRecording && (
              <button
                type="button"
                className="rec-pill recording"
                onClick={() => void handleToggleRecording()}
                title="Live microphone active — click to pause"
              >
                <span className="live-dot recording" />
                <span>REC</span>
              </button>
            )}

            {isProcessing && (
              <span className="pill" title="Gemini AI pipeline analyzing captures">
                <span className="spinner" />
                {!isMobile && <span>Analyzing...</span>}
              </span>
            )}

            <span
              className={
                "net-pill " +
                (!online ? "offline" : sseStatus === "connected" ? "" : "reconnecting")
              }
              title={
                !online
                  ? "Offline — queuing locally"
                  : sseStatus === "connected"
                    ? "Live SSE connected"
                    : "Live updates syncing via poll/reconnect"
              }
            >
              <Icon n={online ? "wifi" : "wifiOff"} s={13} />
              <span>{!online ? "Offline" : sseStatus === "connected" ? "Live" : "Syncing"}</span>
            </span>

            {offlineCount > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ background: "var(--warn-soft)", borderColor: "var(--warn-border)", color: "var(--warn-ink)" }}
                disabled={syncingOffline || !online}
                onClick={() => void handleSyncOfflineQueue()}
              >
                <Icon n="refresh" s={13} />
                {syncingOffline ? "Syncing..." : `Sync (${offlineCount})`}
              </button>
            )}

            {activeVisitId && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFollowUpState({ open: true, initialPrompt: "" })}
                title="Generate homeowner photo upload magic link"
              >
                <Icon n="link" s={14} />
                {!isMobile && <span>Magic Link</span>}
              </button>
            )}
          </div>
        </header>

        {/* Workspace Split Grid */}
        <div className="workspace-grid">
          {(!isMobile || activeTab !== "capture") && (
            <main className="center-pane">
              {!activeVisitId ? (
                <div
                  className="card"
                  style={{
                    margin: "36px auto",
                    maxWidth: 460,
                    padding: 28,
                    textAlign: "center",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <ReonicMark size={44} />
                  <h2 style={{ margin: 0, fontSize: 19 }}>Start a Live On-Site Interview</h2>
                  <p style={{ margin: 0, fontSize: 13.5, color: "var(--ink-muted)" }}>
                    Capture site photos with instant quality checks, transcribe homeowner conversations live, and resolve every quote blocker before leaving.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setStartModalOpen(true)}
                  >
                    <Icon n="plus" s={16} /> Start New Live Visit
                  </button>
                </div>
              ) : loadingVisit && !snapshot ? (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 10,
                    padding: 48,
                    color: "var(--ink-muted)",
                  }}
                >
                  <span className="spinner" />
                  <span>Loading live site visit...</span>
                </div>
              ) : (
                <>
                  {activeTab === "checklist" && (
                    <ChecklistPanel
                      checklist={snapshot?.checklist}
                      visit={snapshot?.visit}
                      pendingPhotos={snapshot?.pendingPhotos || []}
                      signatures={snapshot?.signatures || []}
                      photoUrls={photoUrls}
                      selectedItemId={selectedItemId}
                      speechLang={speechLang}
                      api={api}
                      onSelectItem={setSelectedItemId}
                      onSaveItem={handleSaveItem}
                      onResolveFlag={handleResolveFlag}
                      onSnapForSlot={(slot) => setCameraState({ open: true, targetSlot: slot })}
                      onOpenLightbox={(photo) => setLightboxRef(photo)}
                      onGoToHandoff={() => setActiveTab("handoff")}
                    />
                  )}

                  {activeTab === "guidance" && (
                    <GuidancePanel
                      guidance={snapshot?.guidance}
                      jobs={snapshot?.jobs}
                      photoUrls={photoUrls}
                      onSnapForSlot={(slot) => setCameraState({ open: true, targetSlot: slot })}
                      onDeletePhoto={handleDeletePhoto}
                      onOpenLightbox={(photo) => setLightboxRef(photo)}
                      onOpenItem={(itemId) => {
                        setActiveTab("checklist");
                        setSelectedItemId(itemId);
                      }}
                      onResolveFlag={handleResolveFlag}
                      onResearchNorm={handleResearchNorm}
                      onSendMagicLink={(mp) =>
                        setFollowUpState({
                          open: true,
                          initialPrompt: `Please upload a clear photo of: ${mp.slotTitle || mp.title}${
                            mp.description ? ` (${mp.description})` : ""
                          }`,
                        })
                      }
                      onRetryFailedJobs={handleRetryFailedJobs}
                      onGoToHandoff={() => setActiveTab("handoff")}
                    />
                  )}

                  {activeTab === "handoff" && (
                    <SignHandoffView
                      visitId={activeVisitId}
                      user={user}
                      snapshot={snapshot}
                      offlineCount={offlineCount}
                      syncingOffline={syncingOffline}
                      onSyncOffline={handleSyncOfflineQueue}
                      onUpdateVisit={handleUpdateVisit}
                      onSaveSignatures={handleSaveSignatures}
                      onDeleteSignature={handleDeleteSignature}
                      onToast={pushToast}
                    />
                  )}
                </>
              )}
            </main>
          )}

          {/* Right Live Capture Pane (always visible on desktop; dedicated tab on mobile) */}
          {(!isMobile || activeTab === "capture") && (
            <aside className="right-pane" aria-label="Live capture tools">
              {activeVisitId ? (
                <CapturePanel
                  visitId={activeVisitId}
                  meta={snapshot?.meta}
                  pendingPhotos={snapshot?.pendingPhotos || []}
                  transcript={snapshot?.transcript}
                  voiceNotes={snapshot?.voiceNotes || []}
                  messages={snapshot?.messages || []}
                  photoUrls={photoUrls}
                  optimisticPhotos={optimisticPhotos}
                  isRecording={isRecording}
                  speechSupported={speechSupported}
                  speechLang={speechLang}
                  activeSpeaker={activeSpeaker}
                  interimText={interimText}
                  micLevel={micLevel}
                  online={online}
                  onToggleRecording={handleToggleRecording}
                  onChangeLang={handleChangeLang}
                  onChangeSpeaker={setActiveSpeaker}
                  onToggleConsent={(val) => handleUpdateVisit({ recordingConsent: Boolean(val) })}
                  onAppendManualSegment={handleAppendManualSegment}
                  onUploadVoiceNote={handleUploadVoiceNote}
                  onPostQuickNote={handlePostQuickNote}
                  onOpenCamera={(slot) => setCameraState({ open: true, targetSlot: slot || null })}
                  onOpenLightbox={(photo) => setLightboxRef(photo)}
                  onDeletePhoto={handleDeletePhoto}
                />
              ) : (
                <div style={{ fontSize: 13, color: "var(--ink-muted)", padding: 12 }}>
                  Start or select a visit to capture photos, live audio, and quick notes.
                </div>
              )}
            </aside>
          )}
        </div>

        {/* Mobile Bottom Thumb-Zone Navigation + Central Shutter FAB */}
        <nav className="mobile-dock" aria-label="Mobile workspace navigation">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{
              flexDirection: "column",
              gap: 2,
              fontSize: 11,
              color: activeTab === "checklist" ? "var(--primary-ink)" : "var(--ink-muted)",
            }}
            onClick={() => setActiveTab("checklist")}
          >
            <Icon n="list" s={18} />
            <span>Checklist</span>
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{
              flexDirection: "column",
              gap: 2,
              fontSize: 11,
              color: activeTab === "capture" ? "var(--primary-ink)" : "var(--ink-muted)",
            }}
            onClick={() => setActiveTab("capture")}
          >
            <Icon n="mic" s={18} />
            <span>Capture</span>
          </button>

          <button
            type="button"
            className="shutter-fab"
            aria-label="Open live camera"
            disabled={!activeVisitId}
            onClick={() => setCameraState({ open: true, targetSlot: null })}
          >
            <Icon n="camera" s={24} />
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{
              position: "relative",
              flexDirection: "column",
              gap: 2,
              fontSize: 11,
              color: activeTab === "guidance" ? "var(--primary-ink)" : "var(--ink-muted)",
            }}
            onClick={() => setActiveTab("guidance")}
          >
            <Icon n="alert" s={18} />
            <span>Guidance</span>
            {blockerCount > 0 && (
              <span
                className="badge badge-bad mono"
                style={{ position: "absolute", top: -2, right: 2, padding: "1px 5px", fontSize: 10 }}
              >
                {blockerCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{
              flexDirection: "column",
              gap: 2,
              fontSize: 11,
              color: activeTab === "handoff" ? "var(--primary-ink)" : "var(--ink-muted)",
            }}
            onClick={() => setActiveTab("handoff")}
          >
            <Icon n="sign" s={18} />
            <span>Handoff</span>
          </button>
        </nav>
      </div>

      {/* Modals & Global Overlays */}
      <VisitStartModal
        open={startModalOpen}
        creating={creatingVisit}
        canClose={Boolean(activeVisitId)}
        onClose={() => setStartModalOpen(false)}
        onCreate={handleCreateVisit}
      />

      <LiveCameraModal
        open={cameraState.open}
        targetSlot={cameraState.targetSlot}
        visitId={activeVisitId}
        photoUrls={photoUrls}
        lastCapture={lastCapture}
        onCaptureFile={handleCaptureFile}
        onDeletePhoto={handleDeletePhoto}
        onClose={() => setCameraState({ open: false, targetSlot: null })}
      />

      <FollowUpSheet
        open={followUpState.open}
        visitId={activeVisitId}
        meta={snapshot?.meta}
        guidance={snapshot?.guidance}
        uploadLinks={snapshot?.uploadLinks || []}
        initialPrompt={followUpState.initialPrompt}
        api={api}
        onRefresh={() => refreshSnapshot(activeVisitId, { silent: true })}
        onToast={pushToast}
        onClose={() => setFollowUpState({ open: false, initialPrompt: "" })}
      />

      <PhotoLightboxModal
        photo={activeLightboxPhoto}
        photoUrl={activeLightboxUrl}
        onClose={() => setLightboxRef(null)}
        onDelete={async (p) => {
          setLightboxRef(null);
          await handleDeletePhoto(p.id, p.filename);
        }}
        onRetake={async (p) => {
          setLightboxRef(null);
          await handleDeletePhoto(p.id, p.filename);
          setCameraState({
            open: true,
            targetSlot: {
              title: `Retake ${p.filename || "photo"}`,
              slotTitle: `Retake: ${p.filename || "photo"}`,
              description: p.retake?.message || p.quickCheck?.message || "",
            },
          });
        }}
      />

      {toasts.length > 0 && (
        <div className="toast-stack" role="region" aria-label="Notifications" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.tone}`}>
              <span>{t.text}</span>
              <button
                type="button"
                className="icon-btn ghost"
                style={{ width: 24, height: 24, color: "#fff" }}
                aria-label="Dismiss notification"
                onClick={() => dismissToast(t.id)}
              >
                <Icon n="x" s={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
