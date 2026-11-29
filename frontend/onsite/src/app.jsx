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
  if (INITIAL_CONFIG.embed) return;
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

function isHakPhotoSlot(mp) {
  const hay = `${mp?.title || ""} ${mp?.slotTitle || ""} ${mp?.description || ""}`;
  return /\bhak\b|service connection|hausanschluss/i.test(hay);
}

function tagChipStyle(tag) {
  const t = String(tag || "").toLowerCase();
  if (t === "pv" || t.includes("solar")) {
    return { background: "var(--solar-soft)", color: "var(--solar-ink)", borderColor: "transparent" };
  }
  if (t.includes("heat") || t === "hp") {
    return { background: "var(--hp-soft)", color: "var(--hp-ink)", borderColor: "transparent" };
  }
  if (t.includes("battery") || t.includes("storage")) {
    return { background: "var(--battery-soft)", color: "var(--battery-ink)", borderColor: "transparent" };
  }
  return { background: "var(--wallbox-soft)", color: "var(--wallbox-ink)", borderColor: "transparent" };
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
          maxWidth: "100%",
          maxHeight: "100%",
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
            gap: 8,
            padding: "10px 12px",
            borderBottom: "1px solid var(--line)",
            flex: "none",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, minWidth: 0 }}>
            <strong
              className="mono"
              style={{
                fontSize: 12,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: 170,
              }}
            >
              {photo.filename || "Site Photo"}
            </strong>
            {retakeNeeded ? (
              <span className="badge badge-bad">Retake</span>
            ) : photo.analyzed ? (
              <span className="badge badge-ok">Analyzed</span>
            ) : (
              <span className="badge badge-mute">Analyzing…</span>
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

        <div style={{ overflowY: "auto", minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div
            style={{
              background: "#020617",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 10,
              minHeight: 200,
            }}
          >
            {photoUrl ? (
              <img
                src={photoUrl}
                alt={photo.filename || "Site photo"}
                className="lightbox-img"
                style={{ maxWidth: "100%", maxHeight: 300 }}
              />
            ) : (
              <div style={{ color: "#94a3b8", display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                <Icon n="camera" s={24} />
                <span style={{ fontSize: 12 }}>Loading image preview…</span>
              </div>
            )}
          </div>

          <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
            {analysis?.detectedCategory && (
              <div>
                <span className="badge badge-info">{analysis.detectedCategory}</span>
              </div>
            )}

            {retakeNeeded && (
              <div className="banner bad">
                <Icon n="alert" s={15} />
                <div>
                  <strong>Retake recommended</strong>
                  <div style={{ fontSize: 12 }}>{retakeMessage}</div>
                </div>
              </div>
            )}

            {hazards.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-muted)" }}>
                  Hazards Detected
                </span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {hazards.map((hz, i) => (
                    <span key={i} className="badge badge-bad">
                      <Icon n="alert" s={11} /> {String(hz).replace(/_/g, " ")}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {observations.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--ink-muted)" }}>
                  Gemini Vision Observations
                </span>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: "var(--ink-secondary)" }}>
                  {observations.map((obs, i) => (
                    <li key={i} style={{ marginBottom: 3 }}>{obs}</li>
                  ))}
                </ul>
              </div>
            )}

            {!retakeNeeded && observations.length === 0 && hazards.length === 0 && (
              <div style={{ fontSize: 12.5, color: "var(--ink-muted)", fontStyle: "italic" }}>
                {photo.analyzed
                  ? "Photo analyzed and filed with no issues detected."
                  : "Gemini Vision is analyzing this photo in the background…"}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, paddingTop: 4 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ flex: 1 }}
                onClick={() => onRetake?.(photo)}
              >
                <Icon n="camera" s={14} /> Retake
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => onDelete?.(photo)}
              >
                <Icon n="trash" s={14} /> Delete
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function App() {
  const isEmbedded = Boolean(INITIAL_CONFIG.embed);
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

  // 6 Smartphone Screens: start | perm | live | gaps | handoff | sent
  const [screen, setScreen] = useState(() => {
    if (INITIAL_CONFIG.embed && INITIAL_CONFIG.visitId) return "live";
    if (INITIAL_CONFIG.newVisit) return "perm";
    if (INITIAL_CONFIG.visitId) return "live";
    return "start";
  });

  // Visits & snapshot state
  const [visitsList, setVisitsList] = useState([]);
  const [visitsLoaded, setVisitsLoaded] = useState(false);
  const [activeVisitId, setActiveVisitId] = useState(INITIAL_CONFIG.visitId || "");
  const [snapshot, setSnapshot] = useState(null);
  const [loadingVisit, setLoadingVisit] = useState(false);
  const [sseStatus, setSseStatus] = useState("closed");

  // Sheets, modals & transient UI
  const [selectedItemId, setSelectedItemId] = useState(null);
  const [creatingVisit, setCreatingVisit] = useState(false);
  const [cameraState, setCameraState] = useState({ open: false, targetSlot: null });
  const [lastCapture, setLastCapture] = useState(null);
  const [snackDismissedId, setSnackDismissedId] = useState(null);
  const [timelineSheet, setTimelineSheet] = useState({ open: false, tab: "photos" });
  const [followUpState, setFollowUpState] = useState({ open: false, initialPrompt: "" });
  const [lightboxRef, setLightboxRef] = useState(null);
  const [dismissedNudgeIds, setDismissedNudgeIds] = useState({});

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
  const [hasStartedMic, setHasStartedMic] = useState(false);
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
  const autoStartMicForVisitRef = useRef("");

  // Toasts
  const [toasts, setToasts] = useState([]);
  const pushToast = useCallback((text, tone = "ok") => {
    const mappedTone = tone === "error" ? "bad" : tone;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-2), { id, text, tone: mappedTone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const openTimelineSheet = useCallback((tab = "photos") => {
    setTimelineSheet({ open: true, tab });
  }, []);

  const closeTimelineSheet = useCallback(() => {
    setTimelineSheet((prev) => ({ ...prev, open: false }));
  }, []);

  // Close Timeline sheet on Escape
  useEffect(() => {
    if (!timelineSheet.open) return;
    const onKey = (e) => {
      if (e.key === "Escape") closeTimelineSheet();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [timelineSheet.open, closeTimelineSheet]);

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

  // Initial bootstrap & user switch (stays on "start" unless ?visit= or ?new=1)
  useEffect(() => {
    safeSetUserStorage(user);
    void refreshAuth();
    void refreshOfflineCount();
    void refreshVisitsList();
  }, [user, refreshAuth, refreshVisitsList, refreshOfflineCount]);

  useEffect(() => {
    if (screen === "start") {
      syncVisitUrl("", user);
    } else if (activeVisitId) {
      syncVisitUrl(activeVisitId, user);
    }
  }, [screen, activeVisitId, user]);

  // Toggle body/html embed-mode class when embedded inside /remote/ iframe
  useEffect(() => {
    if (!isEmbedded) return;
    document.documentElement.classList.add("embed-mode");
    document.body.classList.add("embed-mode");
    return () => {
      document.documentElement.classList.remove("embed-mode");
      document.body.classList.remove("embed-mode");
    };
  }, [isEmbedded]);

  // Request client-side photo snap from parent /remote/ video call host
  const handleRequestRemotePhoto = useCallback(
    ({ itemId = null, partId = null, label = "" } = {}) => {
      if (!isEmbedded || typeof window === "undefined" || window.parent === window) return;
      const cleanLabel = String(label || "").trim();
      try {
        window.parent.postMessage(
          {
            type: "reonic:request-remote-photo",
            itemId: itemId || null,
            partId: partId || null,
            label: cleanLabel,
          },
          window.location.origin,
        );
        pushToast(
          cleanLabel ? `Asked client to snap: ${cleanLabel}` : "Asked client to snap a photo",
          "ok",
        );
      } catch {
        // ignore postMessage errors
      }
    },
    [isEmbedded, pushToast],
  );

  // Sync live snapshot state up to parent /remote/ host when embedded
  useEffect(() => {
    if (!isEmbedded || typeof window === "undefined" || window.parent === window) return;
    if (!snapshot || !activeVisitId) return;
    const snapVisitId = snapshot?.meta?.visitId || snapshot?.visit?.visitId || activeVisitId;
    if (snapVisitId !== activeVisitId) return;

    const photoKeys = new Set();
    for (const fn of Object.keys(snapshot.visit?.photos || {})) {
      if (fn) photoKeys.add(fn);
    }
    for (const p of snapshot.pendingPhotos || []) {
      const key = p?.filename || p?.id;
      if (key) photoKeys.add(key);
    }

    try {
      window.parent.postMessage(
        {
          type: "reonic:onsite-snapshot",
          visitId: activeVisitId,
          customerName: snapshot.meta?.customerName || "",
          siteAddress: snapshot.meta?.siteAddress || "",
          summary: snapshot.visit?.summary || null,
          missingPhotos: (snapshot.guidance?.missingPhotos || []).slice(0, 8),
          counts: snapshot.guidance?.counts || null,
          photoCount: photoKeys.size,
        },
        window.location.origin,
      );
    } catch {
      // ignore postMessage errors
    }
  }, [isEmbedded, snapshot, activeVisitId]);

  // Same-origin postMessage bridge for parent /remote/ integration
  useEffect(() => {
    function handleWindowMessage(ev) {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data;
      if (!data || typeof data !== "object") return;

      if (data.type === "reonic:select-visit") {
        const nextVisitId = typeof data.visitId === "string" ? data.visitId.trim() : "";
        if (!nextVisitId) return;

        const nextUser =
          typeof data.user === "string" && data.user.trim() ? data.user.trim() : "";
        const userChanged = Boolean(nextUser && nextUser !== userRef.current);
        if (userChanged) {
          userRef.current = nextUser;
          setUser(nextUser);
          safeSetUserStorage(nextUser);
        }

        // Clear active drawers, sheets & modals before showing the selected visit
        setSelectedItemId(null);
        setTimelineSheet((prev) => (prev.open ? { ...prev, open: false } : prev));
        setFollowUpState({ open: false, initialPrompt: "" });
        setLightboxRef(null);
        setCameraState({ open: false, targetSlot: null });
        setAuthModalOpen(false);

        const visitChanged = nextVisitId !== activeVisitIdRef.current;
        if (visitChanged) {
          setSnapshot(null);
          activeVisitIdRef.current = nextVisitId;
          setActiveVisitId(nextVisitId);
        }
        setScreen("live");

        // If neither activeVisitId nor user changed, explicitly refresh snapshot
        if (!visitChanged && !userChanged) {
          void refreshSnapshot(nextVisitId);
        }
        return;
      }

      if (data.type === "reonic:remote-photo-snapped") {
        const targetVisitId = activeVisitIdRef.current;
        if (
          typeof data.visitId === "string" &&
          data.visitId.trim() &&
          targetVisitId &&
          data.visitId.trim() !== targetVisitId
        ) {
          return;
        }

        const filename =
          (typeof data.filename === "string" && data.filename.trim()) ||
          (typeof data.photo?.filename === "string" && data.photo.filename.trim()) ||
          "remote photo";
        const photoId =
          data.photoId || data.photo?.photoId || data.photo?.id || `remote-${Date.now()}`;
        const quickCheck = data.quickCheck || data.photo?.quickCheck || null;
        const retakeAdvised = quickCheck?.ok === false;

        if (retakeAdvised) {
          pushToast(
            `Retake advised for client photo (${filename}): ${quickCheck?.message || "Check focus/lighting"}`,
            "warn",
          );
        } else {
          pushToast(`Photo snapped by client: ${filename}`, "ok");
        }

        setSnackDismissedId(null);
        setLastCapture({
          id: photoId,
          photoId,
          filename,
          previewUrl: typeof data.previewUrl === "string" ? data.previewUrl : null,
          quickCheck,
          status: retakeAdvised ? "retake" : "analyzing",
          source: "remote",
          message: retakeAdvised
            ? quickCheck?.message || "Check focus/lighting"
            : `Photo snapped by client: ${filename}`,
        });

        if (targetVisitId) {
          void refreshSnapshot(targetVisitId, { silent: true });
        }
      }
    }

    window.addEventListener("message", handleWindowMessage);
    return () => window.removeEventListener("message", handleWindowMessage);
  }, [refreshSnapshot, pushToast]);

  // Initial snapshot load + authenticated SSE subscription
  useEffect(() => {
    setSelectedItemId(null);
    setDismissedNudgeIds({});
    setHasStartedMic(false);
    setOptimisticPhotos((prev) => {
      for (const p of prev) {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      }
      return [];
    });
    setLastCapture(null);
    setSnackDismissedId(null);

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

  // Auto-dismiss quiet photo snack ~6s after capture finishes uploading
  useEffect(() => {
    if (!lastCapture || lastCapture.status === "uploading") return;
    const capId = lastCapture.id || lastCapture.photoId || lastCapture.filename;
    if (!capId || snackDismissedId === capId) return;
    const t = setTimeout(() => {
      setSnackDismissedId(capId);
    }, 6000);
    return () => clearTimeout(t);
  }, [lastCapture, snackDismissedId]);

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

  const startLiveRecording = useCallback(async () => {
    if (!activeVisitIdRef.current) return false;
    if (!speechSupported) {
      pushToast("Browser live speech recognition is unavailable — use Voice Note (WAV)", "warn");
      return false;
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
      return false;
    }

    setIsRecording(true);
    setHasStartedMic(true);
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
    return true;
  }, [speechSupported, speechLang, stopLiveRecording, flushSpeechSegments, pushToast]);

  const handleUpdateVisit = useCallback(
    async (patch) => {
      const visitId = activeVisitIdRef.current;
      if (!visitId) return;
      try {
        if (!navigator.onLine) throw new TypeError("Offline");
        await api.updateVisit(visitId, patch);
        await refreshSnapshot(visitId, { silent: true });
        await refreshVisitsList();
      } catch (err) {
        if (isNetworkError(err)) {
          await enqueueOfflineOp({ kind: "metadata", visitId, payload: patch });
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
    },
    [api, refreshSnapshot, refreshVisitsList, refreshOfflineCount, pushToast],
  );

  const handleToggleRecording = useCallback(async () => {
    if (isRecording) {
      await stopLiveRecording();
      return;
    }
    if (!activeVisitIdRef.current) return;

    // 1-tap homeowner consent confirmation when starting live mic
    if (!snapshotRef.current?.meta?.recordingConsent) {
      try {
        await handleUpdateVisit({ recordingConsent: true });
        pushToast("Homeowner recording consent confirmed", "ok");
      } catch {
        return;
      }
    }

    if (!speechSupported) {
      openTimelineSheet("notes");
      pushToast("Browser live STT unavailable — record a 24 kHz WAV voice note", "warn");
      return;
    }

    await startLiveRecording();
  }, [
    isRecording,
    stopLiveRecording,
    handleUpdateVisit,
    pushToast,
    speechSupported,
    openTimelineSheet,
    startLiveRecording,
  ]);

  // Optionally auto-start live mic right after creating a visit if consent & mic test passed
  useEffect(() => {
    if (screen !== "live" || !activeVisitId) return;
    if (autoStartMicForVisitRef.current !== activeVisitId) return;
    autoStartMicForVisitRef.current = "";
    if (!isRecording && speechSupported) {
      void startLiveRecording();
    }
  }, [screen, activeVisitId, isRecording, speechSupported, startLiveRecording]);

  const handleChangeLang = useCallback(
    (nextLang) => {
      setSpeechLang(nextLang);
      if (isRecording && speechSessionRef.current?.setLang) {
        speechSessionRef.current.setLang(nextLang);
      }
    },
    [isRecording],
  );

  // Create visit from New Visit + Hardware Check screen
  async function handleCreateVisit(formPayload, hwStatus) {
    setCreatingVisit(true);
    try {
      const res = await api.createVisit(formPayload);
      const newId = res?.visitId || res?.id;
      if (!newId) throw new Error("Server did not return a visitId");
      if (formPayload.recordingConsent && hwStatus?.micReady && speechSupported) {
        autoStartMicForVisitRef.current = newId;
      }
      setActiveVisitId(newId);
      setScreen("live");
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

    setSnackDismissedId(null);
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

      setSnackDismissedId(null);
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
        setSnackDismissedId(null);
        setLastCapture({ id: localId, filename, previewUrl, status: "queued_offline" });
        pushToast("Photo saved offline — will upload on reconnect", "warn");
      } else {
        setSnackDismissedId(null);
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

  // Voice note upload (24 kHz WAV -> Gradium / Gemini STT)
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

  // Derived metrics & live screen helpers
  const meta = snapshot?.meta || {};
  const visitSummary = snapshot?.visit?.summary || {};
  const guidance = snapshot?.guidance || null;
  const guidanceCounts = guidance?.counts || {};
  const blockerCount = guidanceCounts.totalBlockers || 0;
  const isProcessing =
    snapshot?.visit?.processingStatus === "processing" ||
    snapshot?.visit?.processingStatus === "queued" ||
    (snapshot?.jobs?.running || 0) > 0 ||
    (snapshot?.jobs?.queued || 0) > 0;

  const activeVisitTitle =
    meta.customerName ||
    snapshot?.visit?.checklistName ||
    (activeVisitId ? `Visit ${activeVisitId.slice(0, 8)}` : "Site Visit");

  const dashboardHref = activeVisitId
    ? `/dashboard/?visit=${encodeURIComponent(activeVisitId)}&user=${encodeURIComponent(user)}`
    : `/dashboard/?user=${encodeURIComponent(user)}`;

  const totalPhotosCount = useMemo(() => {
    const keys = new Set();
    for (const p of snapshot?.pendingPhotos || []) keys.add(p.filename || p.id);
    for (const p of optimisticPhotos) keys.add(p.filename || p.id);
    return keys.size;
  }, [snapshot?.pendingPhotos, optimisticPhotos]);

  const timelineBadgeCount =
    totalPhotosCount +
    (snapshot?.transcript?.segments?.length || 0) +
    (snapshot?.voiceNotes?.length || 0) +
    (snapshot?.messages?.length || 0);

  // Single calm dismissible top nudge derived from snapshot.guidance
  const activeNudge = useMemo(() => {
    if (!guidance) return null;

    // 1st priority: retake photo -> Retake
    const rp = (guidance.retakePhotos || []).find(
      (x) => !dismissedNudgeIds[`retake:${x.photoId || x.filename}`],
    );
    if (rp) {
      return {
        id: `retake:${rp.photoId || rp.filename}`,
        tone: "warn",
        icon: "camera",
        text: `Retake photo: ${rp.message || rp.filename || "Blurry or glare"}`,
        actionLabel: "Retake",
        onAction: async () => {
          if (rp.photoId) await handleDeletePhoto(rp.photoId, rp.filename);
          setCameraState({
            open: true,
            targetSlot: {
              title: `Retake ${rp.filename || "photo"}`,
              slotTitle: `Retake: ${rp.filename || "photo"}`,
              description: rp.message || "",
            },
          });
        },
      };
    }

    // 2nd priority: high risk -> Show
    const risk = (guidance.highRisks || []).find(
      (x) => !dismissedNudgeIds[`risk:${x.flagId}`],
    );
    if (risk) {
      return {
        id: `risk:${risk.flagId}`,
        tone: "risk",
        icon: "alert",
        text: `${risk.title}${risk.costRange ? ` (${risk.costRange})` : ""}`,
        actionLabel: "Show",
        onAction: () => {
          if (risk.relatedItemIds?.[0]) {
            setSelectedItemId(risk.relatedItemIds[0]);
          } else {
            setScreen("gaps");
          }
        },
      };
    }

    // 3rd priority: conflict -> Resolve
    const conf = (guidance.conflicts || []).find(
      (x) => !dismissedNudgeIds[`conflict:${x.itemId}`],
    );
    if (conf) {
      return {
        id: `conflict:${conf.itemId}`,
        tone: "risk",
        icon: "sliders",
        text: `Conflict: ${conf.title}`,
        actionLabel: "Resolve",
        onAction: () => {
          setSelectedItemId(conf.itemId);
        },
      };
    }

    // 4th priority: missing HAK photo -> Snap
    const hak = (guidance.missingPhotos || []).find(
      (mp) => isHakPhotoSlot(mp) && !dismissedNudgeIds[`hak:${mp.itemId}:${mp.partId}`],
    );
    if (hak) {
      return {
        id: `hak:${hak.itemId}:${hak.partId}`,
        tone: "warn",
        icon: "camera",
        text: `Missing HAK photo: ${hak.slotTitle || hak.title}`,
        actionLabel: "Snap",
        onAction: () => {
          setCameraState({ open: true, targetSlot: hak });
        },
      };
    }

    return null;
  }, [guidance, dismissedNudgeIds]);

  const activeSnack = useMemo(() => {
    if (screen !== "live" || cameraState.open || !lastCapture) return null;
    const capId = lastCapture.id || lastCapture.photoId || lastCapture.filename;
    if (capId && snackDismissedId === capId) return null;
    return { ...lastCapture, _capId: capId };
  }, [screen, cameraState.open, lastCapture, snackDismissedId]);

  const snackThumb = activeSnack
    ? activeSnack.previewUrl || (activeSnack.filename ? photoUrls[activeSnack.filename] : null)
    : null;
  const snackIsRetake =
    activeSnack &&
    (activeSnack.status === "retake" ||
      activeSnack.quickCheck?.ok === false ||
      activeSnack.retake?.needed);

  const isGerman = String(speechLang || "").toLowerCase().startsWith("de");
  const liveBarHeights = [0.55, 1.0, 0.72, 0.88].map((mult) =>
    Math.max(4, Math.min(16, Math.round((0.25 + micLevel * 0.95) * 16 * mult))),
  );

  // Sent screen summary counts
  const sentStats = useMemo(() => {
    const filled = visitSummary.filledCount ?? 0;
    const total = visitSummary.fillableCount ?? visitSummary.totalItems ?? 0;
    const pct = Math.round((visitSummary.completionRate || 0) * 100);
    const openRisks = (snapshot?.visit?.flags || []).filter((f) => !f.resolved).length;
    const sigs = snapshot?.signatures || [];
    const hasUserSig = sigs.some((s) => s.signerRole === "User");
    const hasCustSig = sigs.some((s) => s.signerRole === "Customer");
    const sigRolesDone =
      Number(hasUserSig) + Number(hasCustSig) || Math.min(2, sigs.length);
    return { filled, total, pct, openRisks, sigRolesDone };
  }, [visitSummary, snapshot?.visit?.flags, snapshot?.signatures]);

  function handleBackToVisits() {
    void stopLiveRecording();
    setSelectedItemId(null);
    closeTimelineSheet();
    setScreen("start");
    void refreshVisitsList();
  }

  return (
    <div className={"phone-stage" + (isEmbedded ? " embed-mode" : "")}>
      <div className="stage-bar">
        <a className="stage-link" href="/" target={isEmbedded ? "_top" : undefined}>
          <Icon n="chevronLeft" s={14} /> Overview
        </a>
        <span className="stage-label" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
          <span className="live-dot ok" /> Live Smartphone Field App
        </span>
        <a className="stage-link" href={dashboardHref} target={isEmbedded ? "_top" : undefined}>
          Dashboard <Icon n="chevronRight" s={14} />
        </a>
      </div>

      <div className="phone-wrap">
        <div className="phone">
          {/* Global Auth Banner & 2FA Sheet */}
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

          {/* SCREEN 1: YOUR LIVE VISITS */}
          {screen === "start" && (
            <div className="screen">
              <header className="phone-hdr">
                <div style={{ display: "flex", alignItems: "center", gap: 9, flex: 1, minWidth: 0 }}>
                  <ReonicMark size={26} />
                  <div style={{ minWidth: 0 }}>
                    <div className="phone-hdr-title">Reonic Field</div>
                    <div className="phone-hdr-sub">Live Site Copilot</div>
                  </div>
                </div>

                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ borderRadius: "var(--r-pill)", padding: "0 10px", gap: 6 }}
                  aria-label="Consultant account and 2FA settings"
                  onClick={() => setAuthModalOpen(true)}
                >
                  <span
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: "50%",
                      background: sessionTokenState ? "var(--ok)" : "var(--primary)",
                      color: "#fff",
                      fontSize: 11,
                      fontWeight: 700,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {(user || "A").slice(0, 1).toUpperCase()}
                  </span>
                  <span style={{ maxWidth: 74, overflow: "hidden", textOverflow: "ellipsis" }}>
                    {currentUserInfo?.name?.split(" ")[0] || user}
                  </span>
                  <Icon n={sessionTokenState ? "shield" : "lock"} s={12} />
                </button>
              </header>

              <div className="phone-scroll">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginBottom: 4,
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-muted)" }}>
                    Live Postgres Visits · {visitsList.length}{" "}
                    {visitsList.length === 1 ? "visit" : "visits"}
                  </span>
                  <button
                    type="button"
                    className="icon-btn ghost"
                    style={{ width: 28, height: 28 }}
                    title="Refresh visits"
                    aria-label="Refresh visits"
                    onClick={() => void refreshVisitsList()}
                  >
                    <Icon n="refresh" s={14} />
                  </button>
                </div>

                <h1
                  style={{
                    margin: "0 0 14px",
                    fontSize: 24,
                    lineHeight: 1.2,
                    fontWeight: 700,
                    letterSpacing: "-0.02em",
                  }}
                >
                  Your visits
                </h1>

                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: "100%", minHeight: 46, marginBottom: 16, fontSize: 14 }}
                  onClick={() => setScreen("perm")}
                >
                  <Icon n="plus" s={17} /> Start new site visit
                </button>

                {!visitsLoaded ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 10,
                      padding: "32px 16px",
                      color: "var(--ink-muted)",
                    }}
                  >
                    <span className="spinner" />
                    <span style={{ fontSize: 13 }}>Loading live Postgres visits…</span>
                  </div>
                ) : visitsList.length === 0 ? (
                  <div
                    className="card"
                    style={{
                      padding: "24px 18px",
                      textAlign: "center",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: "50%",
                        background: "var(--primary-soft)",
                        color: "var(--primary-ink)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon n="camera" s={22} />
                    </span>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>No live visits yet</div>
                    <div style={{ fontSize: 13, color: "var(--ink-muted)" }}>
                      Tap <strong>Start new site visit</strong> above to check camera &amp; mic and
                      start capturing on site.
                    </div>
                  </div>
                ) : (
                  <div className="visit-list" role="list">
                    {visitsList.map((v) => {
                      const id = v.visitId || v.id;
                      const pct = Math.round(
                        (v.summary?.completionRate ?? v.completionRate ?? 0) * 100,
                      );
                      const photoCount = v.photoCount ?? v.summary?.photoCount ?? 0;
                      const tags = Array.isArray(v.projectTags) ? v.projectTags : [];
                      const isFinalized = v.status === "finalized";
                      const title =
                        v.customerName || v.checklistName || `Visit ${String(id).slice(0, 8)}`;

                      return (
                        <button
                          key={id}
                          type="button"
                          className="visit-card"
                          onClick={() => {
                            if (id !== activeVisitId) setSnapshot(null);
                            setActiveVisitId(id);
                            syncVisitUrl(id, user);
                            setScreen("live");
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 10, width: "100%" }}>
                            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 5 }}>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                }}
                              >
                                <span
                                  style={{
                                    fontWeight: 700,
                                    fontSize: 14.5,
                                    color: "var(--ink)",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {title}
                                </span>
                                {isFinalized ? (
                                  <span className="badge badge-ok">Finalized</span>
                                ) : (
                                  <span className="badge badge-info mono">{pct}%</span>
                                )}
                              </div>

                              {v.siteAddress && (
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 5,
                                    fontSize: 12.5,
                                    color: "var(--ink-muted)",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  <Icon n="pin" s={13} />
                                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                    {v.siteAddress}
                                  </span>
                                </div>
                              )}

                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  flexWrap: "wrap",
                                  gap: 5,
                                  marginTop: 2,
                                }}
                              >
                                {tags.map((t) => (
                                  <span key={t} className="badge" style={tagChipStyle(t)}>
                                    {t}
                                  </span>
                                ))}
                                <span
                                  className="mono"
                                  style={{ fontSize: 11.5, color: "var(--ink-muted)", marginLeft: tags.length ? 4 : 0 }}
                                >
                                  {pct}% · {photoCount} photo{photoCount === 1 ? "" : "s"}
                                </span>
                              </div>
                            </div>

                            <Icon n="chevronRight" s={18} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SCREEN 2: NEW VISIT & REAL HARDWARE CHECK */}
          {screen === "perm" && (
            <VisitStartModal
              open={true}
              asScreen={true}
              creating={creatingVisit}
              canClose={true}
              onClose={() => setScreen("start")}
              onCreate={handleCreateVisit}
            />
          )}

          {/* SCREEN 3: QUIET SMARTPHONE LIVE CAPTURE */}
          {screen === "live" && (
            <div className="screen">
              <header className="phone-hdr">
                <button
                  type="button"
                  className="icon-btn ghost"
                  aria-label="Back to visits"
                  onClick={handleBackToVisits}
                >
                  <Icon n="chevronLeft" s={20} />
                </button>

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 14.5,
                        fontWeight: 700,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {activeVisitTitle}
                    </span>
                    {meta.status === "finalized" && (
                      <span className="badge badge-ok" style={{ fontSize: 10 }}>
                        Finalized
                      </span>
                    )}
                  </div>
                  {meta.siteAddress && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--ink-muted)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {meta.siteAddress}
                    </div>
                  )}
                </div>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "none" }}>
                  {blockerCount > 0 && (
                    <button
                      type="button"
                      className="badge badge-bad"
                      style={{ border: "1px solid var(--bad-border)", cursor: "pointer", padding: "4px 8px" }}
                      title="Open Before You Leave blockers"
                      onClick={() => setScreen("gaps")}
                    >
                      <Icon n="alert" s={11} />
                      <span className="mono">{blockerCount}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="icon-btn ghost"
                    aria-label="Send homeowner magic upload link"
                    title="Homeowner magic upload link"
                    disabled={!activeVisitId}
                    onClick={() => setFollowUpState({ open: true, initialPrompt: "" })}
                  >
                    <Icon n="link" s={18} />
                  </button>
                </div>
              </header>

              {/* Calm Recording & Connection Status Card */}
              <div className="status-bar" role="region" aria-label="Recording and sync status">
                <button
                  type="button"
                  className="st-main"
                  onClick={() => void handleToggleRecording()}
                  disabled={!activeVisitId}
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: 0,
                    textAlign: "left",
                  }}
                  title={isRecording ? "Tap to pause live microphone" : "Tap to start live microphone"}
                >
                  <span className={"st-ind" + (!isRecording ? " off" : "")}>
                    {isRecording ? (
                      <span className="live-bars" aria-label="Live microphone level">
                        {liveBarHeights.map((h, i) => (
                          <i key={i} style={{ height: `${h}px` }} />
                        ))}
                      </span>
                    ) : (
                      <Icon n="micOff" s={16} />
                    )}
                  </span>

                  <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 6 }}>
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {isRecording
                        ? "Recording"
                        : meta.recordingConsent
                          ? "Audio paused"
                          : "Photos only"}
                    </span>
                    {isProcessing && (
                      <span
                        className="spinner"
                        style={{ width: 13, height: 13, borderWidth: 2 }}
                        title="Gemini AI analyzing captures"
                      />
                    )}
                  </div>
                </button>

                <button
                  type="button"
                  className={"st-ind" + (!online || offlineCount > 0 ? " warn" : "")}
                  style={{ border: "none", cursor: offlineCount > 0 && online ? "pointer" : "default" }}
                  title={
                    !online
                      ? "Offline — queuing locally"
                      : offlineCount > 0
                        ? `Tap to sync ${offlineCount} queued capture(s)`
                        : sseStatus === "connected"
                          ? "Live SSE connected"
                          : "Live updates syncing"
                  }
                  onClick={() => {
                    if (offlineCount > 0 && online) void handleSyncOfflineQueue();
                  }}
                >
                  <Icon
                    n={!online ? "wifiOff" : syncingOffline ? "refresh" : "wifi"}
                    s={16}
                  />
                  {offlineCount > 0 && (
                    <span className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                      {offlineCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ borderRadius: "var(--r-pill)", padding: "0 14px", minHeight: 34 }}
                  disabled={!activeVisitId}
                  onClick={() => setScreen("gaps")}
                >
                  Finish
                </button>
              </div>

              {/* Compact Voice Language, Speaker & Quick Note Strip */}
              <div className="voice-strip">
                <div className="seg-tabs" role="group" aria-label="Speech language">
                  <button
                    type="button"
                    className={!isGerman ? "active" : ""}
                    style={{ padding: "3px 8px", fontSize: 11.5 }}
                    onClick={() => handleChangeLang("en-US")}
                  >
                    EN
                  </button>
                  <button
                    type="button"
                    className={isGerman ? "active" : ""}
                    style={{ padding: "3px 8px", fontSize: 11.5 }}
                    onClick={() => handleChangeLang("de-DE")}
                  >
                    DE
                  </button>
                </div>

                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ minHeight: 28, padding: "0 9px", fontSize: 11.5, borderRadius: "var(--r-pill)" }}
                  title="Tap to switch active speaker"
                  onClick={() =>
                    setActiveSpeaker((sp) => (sp === "Consultant" ? "Homeowner" : "Consultant"))
                  }
                >
                  <Icon n="user" s={12} />
                  <span>{activeSpeaker}</span>
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  style={{
                    minHeight: 28,
                    padding: "0 9px",
                    fontSize: 11.5,
                    borderRadius: "var(--r-pill)",
                    marginLeft: "auto",
                  }}
                  disabled={!activeVisitId}
                  onClick={() => openTimelineSheet("notes")}
                >
                  <Icon n="note" s={12} />
                  <span>Quick note</span>
                </button>
              </div>

              {/* Live Interim Caption Strip */}
              {(isRecording || interimText) && (
                <button
                  type="button"
                  className="caption-strip"
                  onClick={() => openTimelineSheet("transcript")}
                  title="Tap to open live transcript"
                >
                  <span className="live-dot recording" />
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      textAlign: "left",
                    }}
                  >
                    {interimText ? (
                      <>
                        <strong>{activeSpeaker}:</strong> {interimText}
                      </>
                    ) : (
                      "Listening… speak naturally"
                    )}
                  </span>
                  <Icon n="chevronRight" s={14} />
                </button>
              )}

              {/* Single Calm Dismissible Nudge Bar */}
              {activeNudge && (
                <div
                  className={"nudge-bar" + (activeNudge.tone === "risk" ? " risk" : "")}
                  role="status"
                >
                  <Icon n={activeNudge.icon} s={16} />
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: 12.5,
                      fontWeight: 500,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {activeNudge.text}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ minHeight: 28, padding: "0 9px", fontSize: 11.5 }}
                    onClick={() => void activeNudge.onAction?.()}
                  >
                    {activeNudge.actionLabel}
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost"
                    style={{ width: 28, height: 28 }}
                    aria-label="Dismiss nudge"
                    onClick={() =>
                      setDismissedNudgeIds((prev) => ({ ...prev, [activeNudge.id]: true }))
                    }
                  >
                    <Icon n="x" s={14} />
                  </button>
                </div>
              )}

              {/* Scrollable Live Checklist */}
              <div className="phone-scroll with-dock">
                {loadingVisit && !snapshot ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 10,
                      padding: "44px 16px",
                      color: "var(--ink-muted)",
                    }}
                  >
                    <span className="spinner" />
                    <span style={{ fontSize: 13 }}>Loading live site visit…</span>
                  </div>
                ) : !activeVisitId ? (
                  <div className="card" style={{ textAlign: "center", padding: 22 }}>
                    <div style={{ fontWeight: 700, marginBottom: 8 }}>No active visit</div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setScreen("start")}
                    >
                      Choose a visit
                    </button>
                  </div>
                ) : (
                  <ChecklistPanel
                    checklist={snapshot?.checklist}
                    visit={snapshot?.visit}
                    pendingPhotos={snapshot?.pendingPhotos || []}
                    signatures={snapshot?.signatures || []}
                    photoUrls={photoUrls}
                    selectedItemId={selectedItemId}
                    speechLang={speechLang}
                    api={api}
                    isEmbedded={isEmbedded}
                    onSelectItem={setSelectedItemId}
                    onSaveItem={handleSaveItem}
                    onResolveFlag={handleResolveFlag}
                    onSnapForSlot={(slot) => setCameraState({ open: true, targetSlot: slot })}
                    onRequestRemotePhoto={handleRequestRemotePhoto}
                    onOpenLightbox={(photo) => setLightboxRef(photo)}
                    onGoToHandoff={() => setScreen("handoff")}
                  />
                )}
              </div>

              {/* Quiet Floating Post-Capture Snack */}
              {activeSnack && (
                <div
                  className={"snack" + (snackIsRetake ? " warn" : "")}
                  role="status"
                  aria-live="polite"
                >
                  {snackThumb ? (
                    <img
                      src={snackThumb}
                      alt={activeSnack.filename || "Captured photo"}
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: 8,
                        objectFit: "cover",
                        flex: "none",
                      }}
                    />
                  ) : (
                    <span
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 8,
                        background: "rgba(255,255,255,0.14)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flex: "none",
                      }}
                    >
                      <Icon n="camera" s={18} />
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => openTimelineSheet("photos")}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      border: "none",
                      background: "transparent",
                      color: "inherit",
                      textAlign: "left",
                      padding: 0,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: snackIsRetake ? "#fde68a" : "#ffffff",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {activeSnack.status === "uploading" && "Reading photo…"}
                      {activeSnack.status === "queued_offline" && "Queued offline"}
                      {activeSnack.status === "error" && (activeSnack.message || "Upload failed")}
                      {snackIsRetake &&
                        `${activeSnack.source === "remote" ? "Client photo retake advised" : "Retake advised"}: ${
                          activeSnack.quickCheck?.message ||
                          activeSnack.retake?.message ||
                          activeSnack.message ||
                          "Check focus/lighting"
                        }`}
                      {!snackIsRetake &&
                        (activeSnack.status === "analyzing" || activeSnack.status === "ok") &&
                        (activeSnack.source === "remote"
                          ? `✓ Photo snapped by client: ${activeSnack.filename || "photo"}`
                          : "✓ Photo uploaded — Gemini triaging")}
                    </div>
                  </button>

                  {snackIsRetake && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{
                        background: "#fef3c7",
                        color: "#92400e",
                        borderColor: "#fde68a",
                        minHeight: 30,
                      }}
                      onClick={async () => {
                        setSnackDismissedId(activeSnack._capId);
                        if (activeSnack.photoId || activeSnack.filename) {
                          await handleDeletePhoto(activeSnack.photoId, activeSnack.filename);
                        }
                        if (isEmbedded && activeSnack.source === "remote") {
                          handleRequestRemotePhoto({
                            label: `Retake: ${activeSnack.filename || "photo"}`,
                          });
                        } else {
                          setCameraState({ open: true, targetSlot: null });
                        }
                      }}
                    >
                      {isEmbedded && activeSnack.source === "remote" ? "Ask Retake" : "Retake"}
                    </button>
                  )}

                  <button
                    type="button"
                    className="icon-btn ghost"
                    style={{ width: 28, height: 28, color: "#ffffff" }}
                    aria-label="Dismiss photo status"
                    onClick={() => setSnackDismissedId(activeSnack._capId)}
                  >
                    <Icon n="x" s={14} />
                  </button>
                </div>
              )}

              {/* Smartphone Thumb-Zone Bottom Dock */}
              <nav className="phone-dock" aria-label="Capture controls">
                <button
                  type="button"
                  className={"dock-btn" + (timelineSheet.open ? " active" : "")}
                  aria-haspopup="dialog"
                  disabled={!activeVisitId}
                  onClick={() => openTimelineSheet("photos")}
                >
                  <Icon n="clock" s={21} />
                  {timelineBadgeCount > 0 && (
                    <span className="dock-badge mono">{timelineBadgeCount}</span>
                  )}
                  <span>Timeline</span>
                </button>

                <button
                  type="button"
                  className="cam-fab"
                  aria-label="Open live camera"
                  disabled={!activeVisitId}
                  onClick={() => setCameraState({ open: true, targetSlot: null })}
                >
                  <Icon n="camera" s={28} />
                </button>

                <button
                  type="button"
                  className={
                    "dock-btn" +
                    (isRecording ? " active" : hasStartedMic ? " muted" : "")
                  }
                  aria-pressed={isRecording}
                  disabled={!activeVisitId}
                  onClick={() => void handleToggleRecording()}
                >
                  <Icon n={isRecording ? "mic" : "micOff"} s={21} />
                  <span>
                    {isRecording ? "Mute" : hasStartedMic || meta.recordingConsent ? "Unmute" : "Start Mic"}
                  </span>
                </button>
              </nav>
            </div>
          )}

          {/* SCREEN 4: BEFORE YOU LEAVE */}
          {screen === "gaps" && (
            <div className="screen">
              <header className="phone-hdr">
                <button
                  type="button"
                  className="icon-btn ghost"
                  aria-label="Back to live capture"
                  onClick={() => setScreen("live")}
                >
                  <Icon n="chevronLeft" s={20} />
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.2 }}>
                    Before you leave
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    {blockerCount
                      ? `${blockerCount} item${blockerCount === 1 ? "" : "s"} to check on site`
                      : "Ready for handoff"}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn ghost"
                  aria-label="Send homeowner magic link"
                  onClick={() => setFollowUpState({ open: true, initialPrompt: "" })}
                >
                  <Icon n="link" s={18} />
                </button>
              </header>

              <div className="phone-scroll">
                <GuidancePanel
                  guidance={snapshot?.guidance}
                  jobs={snapshot?.jobs}
                  photoUrls={photoUrls}
                  isEmbedded={isEmbedded}
                  onSnapForSlot={(slot) => setCameraState({ open: true, targetSlot: slot })}
                  onRequestRemotePhoto={handleRequestRemotePhoto}
                  onDeletePhoto={handleDeletePhoto}
                  onOpenLightbox={(photo) => setLightboxRef(photo)}
                  onOpenItem={(itemId) => {
                    setScreen("live");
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
                  onGoToHandoff={() => setScreen("handoff")}
                />
              </div>

              <div className="phone-footer">
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: "100%", minHeight: 44 }}
                  onClick={() => setScreen("handoff")}
                >
                  Continue to handoff <Icon n="chevronRight" s={16} />
                </button>
              </div>
            </div>
          )}

          {/* SCREEN 5: HAND OFF TO PLANNING */}
          {screen === "handoff" && (
            <div className="screen">
              <header className="phone-hdr">
                <button
                  type="button"
                  className="icon-btn ghost"
                  aria-label="Back to Before you leave"
                  onClick={() => setScreen("gaps")}
                >
                  <Icon n="chevronLeft" s={20} />
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.2 }}>
                    Hand off to planning
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: "var(--ink-muted)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {activeVisitTitle}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn ghost"
                  aria-label="Send homeowner magic link"
                  onClick={() => setFollowUpState({ open: true, initialPrompt: "" })}
                >
                  <Icon n="link" s={18} />
                </button>
              </header>

              <div className="phone-scroll">
                <SignHandoffView
                  visitId={activeVisitId}
                  user={user}
                  snapshot={snapshot}
                  isEmbedded={isEmbedded}
                  offlineCount={offlineCount}
                  syncingOffline={syncingOffline}
                  onSyncOffline={handleSyncOfflineQueue}
                  onUpdateVisit={handleUpdateVisit}
                  onSaveSignatures={handleSaveSignatures}
                  onDeleteSignature={handleDeleteSignature}
                  onToast={pushToast}
                  onFinalized={() => setScreen("sent")}
                  onOpenFollowUp={() => setFollowUpState({ open: true, initialPrompt: "" })}
                />
              </div>
            </div>
          )}

          {/* SCREEN 6: SENT TO PLANNING */}
          {screen === "sent" && (
            <div className="screen">
              <header className="phone-hdr">
                <div style={{ flex: 1, fontSize: 15, fontWeight: 700 }}>Visit complete</div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleBackToVisits}
                >
                  Visits
                </button>
              </header>

              <div className="phone-scroll">
                <div className="sent-wrap">
                  <span className="sent-check">
                    <Icon n="check" s={32} />
                  </span>

                  <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em" }}>
                    Handed off to planning
                  </h1>
                  <div style={{ fontSize: 13.5, color: "var(--ink-muted)" }}>
                    {activeVisitTitle}
                    {meta.siteAddress ? ` · ${meta.siteAddress}` : ""}
                  </div>

                  <div
                    className="card"
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: 0,
                      overflow: "hidden",
                      marginTop: 12,
                    }}
                  >
                    {[
                      {
                        label: "Checklist filled",
                        value:
                          sentStats.total > 0
                            ? `${sentStats.filled} / ${sentStats.total} (${sentStats.pct}%)`
                            : `${sentStats.pct}%`,
                      },
                      { label: "Photos captured", value: String(totalPhotosCount) },
                      { label: "Open risk flags", value: String(sentStats.openRisks) },
                      { label: "Signatures saved", value: `${sentStats.sigRolesDone} / 2` },
                    ].map((row, idx) => (
                      <div
                        key={row.label}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "11px 14px",
                          borderTop: idx > 0 ? "1px solid var(--line)" : "none",
                          fontSize: 13,
                        }}
                      >
                        <span style={{ color: "var(--ink-secondary)" }}>{row.label}</span>
                        <strong className="mono">{row.value}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="phone-footer" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <a
                  href={dashboardHref}
                  target={isEmbedded ? "_top" : undefined}
                  className="btn btn-primary"
                  style={{ width: "100%", minHeight: 44, textDecoration: "none" }}
                >
                  Open Post-Interview Dashboard <Icon n="chevronRight" s={16} />
                </a>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ flex: 1, minHeight: 38 }}
                    onClick={() => setFollowUpState({ open: true, initialPrompt: "" })}
                  >
                    <Icon n="link" s={14} /> Magic Link
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ flex: 1, minHeight: 38 }}
                    onClick={handleBackToVisits}
                  >
                    Back to visits
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* SLIDE-UP TIMELINE & CAPTURE BOTTOM SHEET */}
          {timelineSheet.open && activeVisitId && (
            <div
              className="sheet-scrim"
              role="dialog"
              aria-modal="true"
              aria-label="Timeline and capture"
              onClick={(e) => {
                if (e.target === e.currentTarget) closeTimelineSheet();
              }}
            >
              <div className="sheet-panel">
                <div className="sheet-grab" aria-hidden="true" />
                <div className="sheet-head">
                  <div>
                    <div className="phone-hdr-title">Timeline &amp; Capture</div>
                    <div className="phone-hdr-sub">
                      Photos, live transcript, voice notes &amp; quick notes
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-btn ghost"
                    aria-label="Close timeline sheet"
                    onClick={closeTimelineSheet}
                  >
                    <Icon n="x" s={18} />
                  </button>
                </div>

                <div className="sheet-body">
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
                    initialTab={timelineSheet.tab}
                    onToggleRecording={handleToggleRecording}
                    onChangeLang={handleChangeLang}
                    onChangeSpeaker={setActiveSpeaker}
                    onToggleConsent={(val) => handleUpdateVisit({ recordingConsent: Boolean(val) })}
                    onAppendManualSegment={handleAppendManualSegment}
                    onUploadVoiceNote={handleUploadVoiceNote}
                    onPostQuickNote={handlePostQuickNote}
                    onOpenCamera={(slot) => {
                      closeTimelineSheet();
                      setCameraState({ open: true, targetSlot: slot || null });
                    }}
                    onOpenLightbox={(photo) => setLightboxRef(photo)}
                    onDeletePhoto={handleDeletePhoto}
                    onOpenFollowUp={() => {
                      closeTimelineSheet();
                      setFollowUpState({ open: true, initialPrompt: "" });
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* HOMEOWNER MAGIC-LINK SHEET */}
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

          {/* PHOTO LIGHTBOX (CONSTRAINED INSIDE .phone) */}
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

          {/* FULL-SCREEN REAL CAMERA OVERLAY (CONSTRAINED INSIDE .phone) */}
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

          {/* TOAST STACK */}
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
      </div>
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
