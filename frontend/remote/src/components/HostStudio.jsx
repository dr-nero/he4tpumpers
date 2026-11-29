import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  INITIAL_CONFIG,
  createHostApi,
  persistUserId,
  setSessionToken,
} from "../api.js";
import { Icon, ReonicMark } from "../icons.jsx";
import {
  captureImageElementAsFile,
  captureVideoFrameAsFile,
  createHostRtcPeer,
  openHostMedia,
  stopMediaStream,
} from "../rtcEngine.js";
import {
  createLiveCallTranscriber,
  isSpeechRecognitionSupported,
  startMixedCallRecorder,
} from "../audioCall.js";

const PROJECT_TAGS = ["PV", "Heat Pump", "Battery", "Wallbox", "Renovation"];

const DEFAULT_SHOT_CHIPS = [
  { id: "default-meter", label: "Meter Cabinet", text: "Please photograph the Meter Cabinet (Zählerschrank) with the door open." },
  { id: "default-hak", label: "HAK Box", text: "Please photograph the House Connection Box (HAK) and main fuse." },
  { id: "default-boiler", label: "Heating System", text: "Please show the existing heating system / boiler and nameplate." },
  { id: "default-roof", label: "Roof & Tiles", text: "Please show the roof orientation, shading, and roof tiles." },
];

function formatDuration(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function formatExpiry(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "Expired";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins}m left`;
  const hrs = Math.round(mins / 60);
  return `${hrs}h left`;
}

function buildAbsoluteJoinUrl(session) {
  if (!session) return "";
  if (session.joinUrl && /^https?:\/\//i.test(session.joinUrl)) return session.joinUrl;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  if (session.joinPath) {
    return `${origin}${session.joinPath.startsWith("/") ? "" : "/"}${session.joinPath}`;
  }
  if (session.token) {
    return `${origin}/remote/join/${encodeURIComponent(session.token)}`;
  }
  return "";
}

function cacheSessionLink(visitId, session) {
  try {
    if (!visitId || !session?.sessionId) return;
    const url = buildAbsoluteJoinUrl(session);
    if (!url && !session.token) return;
    sessionStorage.setItem(
      `reonic_remote_link:${visitId}:${session.sessionId}`,
      JSON.stringify({
        token: session.token || "",
        joinUrl: session.joinUrl || url,
        joinPath: session.joinPath || "",
        ...(Array.isArray(session.iceServers) && session.iceServers.length > 0
          ? { iceServers: session.iceServers }
          : {}),
      }),
    );
  } catch {
    // ignore storage errors
  }
}

function loadCachedSessionLink(visitId, sessionId) {
  try {
    if (!visitId || !sessionId) return null;
    const raw = sessionStorage.getItem(`reonic_remote_link:${visitId}:${sessionId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function syncHostUrl(visitId, user) {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (visitId) url.searchParams.set("visit", visitId);
    else url.searchParams.delete("visit");
    if (user) url.searchParams.set("user", user);
    url.searchParams.delete("new");
    window.history.replaceState({}, "", url.pathname + url.search);
  } catch {
    // ignore
  }
}

export function HostStudio() {
  const [user, setUser] = useState(INITIAL_CONFIG.user || "anna");
  const userRef = useRef(user);
  userRef.current = user;

  const api = useMemo(() => createHostApi(() => userRef.current), []);

  // Auth / 2FA state
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authStep, setAuthStep] = useState("start"); // start | verify
  const [authUserInput, setAuthUserInput] = useState(INITIAL_CONFIG.user || "anna");
  const [authPhone, setAuthPhone] = useState("");
  const [authChallengeId, setAuthChallengeId] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [meInfo, setMeInfo] = useState(null);

  // Visits & Live Visit state
  const [visits, setVisits] = useState([]);
  const [visitsLoading, setVisitsLoading] = useState(true);
  const [activeVisitId, setActiveVisitId] = useState(INITIAL_CONFIG.visitId || "");
  const [liveSnapshot, setLiveSnapshot] = useState(null);
  const [iframeStats, setIframeStats] = useState(null);

  // New Visit modal
  const [newVisitOpen, setNewVisitOpen] = useState(Boolean(INITIAL_CONFIG.newVisit));
  const [nvCustomer, setNvCustomer] = useState("");
  const [nvAddress, setNvAddress] = useState("");
  const [nvPhone, setNvPhone] = useState("");
  const [nvEmail, setNvEmail] = useState("");
  const [nvTags, setNvTags] = useState(["PV", "Heat Pump"]);
  const [nvConsent, setNvConsent] = useState(true);
  const [nvBusy, setNvBusy] = useState(false);
  const [nvError, setNvError] = useState("");

  // Remote Session state
  const [session, setSession] = useState(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [smsPhone, setSmsPhone] = useState("");
  const [smsBusy, setSmsBusy] = useState(false);
  const [smsFeedback, setSmsFeedback] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);

  // SSE + WebRTC + Fallback Relay state
  const [sseStatus, setSseStatus] = useState("idle"); // idle | connected | reconnecting | closed
  const [rtcState, setRtcState] = useState("new");
  const [guestJoined, setGuestJoined] = useState(false);
  const [guestState, setGuestState] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [webrtcVideoReady, setWebrtcVideoReady] = useState(false);
  const [fallbackFrame, setFallbackFrame] = useState(null);
  const [fallbackFrameAt, setFallbackFrameAt] = useState(0);
  const [callSeconds, setCallSeconds] = useState(0);
  const [speakerMuted, setSpeakerMuted] = useState(false);

  // Consultant local media
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [localStream, setLocalStream] = useState(null);
  const localStreamRef = useRef(null);

  // Active Prompt & Custom Prompt Input
  const [activePrompt, setActivePrompt] = useState(null); // { text, targetItemId, targetPartId }
  const [customPrompt, setCustomPrompt] = useState("");
  const [promptFlash, setPromptFlash] = useState("");

  // Live Transcription & Mixed Call Clip Recording
  const [transcriptOn, setTranscriptOn] = useState(false);
  const [transcriptLang, setTranscriptLang] = useState("en");
  const [transcriptSpeaker, setTranscriptSpeaker] = useState("Consultant");
  const [transcriptInterim, setTranscriptInterim] = useState("");
  const [transcriptCount, setTranscriptCount] = useState(0);
  const transcriberRef = useRef(null);
  const transcriptSpeakerRef = useRef(transcriptSpeaker);
  transcriptSpeakerRef.current = transcriptSpeaker;

  const [clipRecording, setClipRecording] = useState(false);
  const [clipSeconds, setClipSeconds] = useState(0);
  const [clipUploading, setClipUploading] = useState(false);
  const clipRecorderRef = useRef(null);

  // Photos Filmstrip & Lightbox
  const [photoUrls, setPhotoUrls] = useState({});
  const photoUrlsRef = useRef({});
  const [filmstripOpen, setFilmstripOpen] = useState(true);
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [snapBusy, setSnapBusy] = useState(false);

  // Responsive Layout & Panel visibility
  const [panelOpen, setPanelOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState("call"); // call | checklist (for < 1040px)

  // Toasts & Guest Notes
  const [toast, setToast] = useState(null);
  const [guestNote, setGuestNote] = useState(null);

  // Refs
  const remoteVideoRef = useRef(null);
  const relayImgRef = useRef(null);
  const localVideoRef = useRef(null);
  const iframeRef = useRef(null);
  const rtcPeerRef = useRef(null);
  const sseUnsubRef = useRef(null);
  const sessionRef = useRef(null);
  sessionRef.current = session;
  const activeVisitIdRef = useRef(activeVisitId);
  activeVisitIdRef.current = activeVisitId;
  const rtcStateRef = useRef(rtcState);
  rtcStateRef.current = rtcState;
  const speakerMutedRef = useRef(speakerMuted);
  speakerMutedRef.current = speakerMuted;
  const camOnRef = useRef(camOn);
  camOnRef.current = camOn;
  const micOnRef = useRef(micOn);
  micOnRef.current = micOn;
  const meInfoRef = useRef(meInfo);
  meInfoRef.current = meInfo;
  const pendingSessionByVisitRef = useRef(new Map());
  const toastTimerRef = useRef(null);
  const flashTimerRef = useRef(null);

  const showToast = useCallback((text, tone = "info", durationMs = 4200) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ text, tone, id: Date.now() });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, durationMs);
  }, []);

  const flashBanner = useCallback((text) => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    setPromptFlash(text);
    flashTimerRef.current = setTimeout(() => {
      setPromptFlash("");
    }, 3200);
  }, []);

  // Derive active visit metadata & stats
  const visitMeta = useMemo(() => {
    return liveSnapshot?.meta || liveSnapshot?.metadata || {};
  }, [liveSnapshot]);

  const visitSummary = useMemo(() => {
    const baseSummary = liveSnapshot?.visit?.summary || {};
    const pct =
      iframeStats?.completionPct !== undefined
        ? iframeStats.completionPct
        : Math.round((baseSummary.completionRate || 0) * 100);
    const risks =
      iframeStats?.openRisks !== undefined
        ? iframeStats.openRisks
        : (liveSnapshot?.visit?.flags || []).filter((f) => !f.resolved).length;
    const blockers =
      iframeStats?.blockerCount !== undefined
        ? iframeStats.blockerCount
        : liveSnapshot?.guidance?.counts?.totalBlockers || 0;
    return { pct, risks, blockers };
  }, [liveSnapshot, iframeStats]);

  const activeVisitTitle = useMemo(() => {
    const listMatch = visits.find((v) => (v.visitId || v.id) === activeVisitId);
    return (
      visitMeta.customerName ||
      listMatch?.customerName ||
      liveSnapshot?.visit?.checklistName ||
      listMatch?.checklistName ||
      (activeVisitId ? `Visit ${activeVisitId.slice(0, 8)}` : "Select a visit")
    );
  }, [visitMeta, visits, activeVisitId, liveSnapshot]);

  // Quick shot prompt chips merged from onsite-snapshot + live guidance + defaults
  const shotChips = useMemo(() => {
    const missing =
      iframeStats?.missingPhotos ||
      liveSnapshot?.guidance?.missingPhotos ||
      [];
    const chips = [];
    const seen = new Set();

    for (const mp of missing) {
      const label = mp.slotTitle || mp.title || mp.label || "";
      if (!label) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      chips.push({
        id: `mp-${mp.itemId || ""}-${mp.partId || label}`,
        label: label.length > 26 ? `${label.slice(0, 24)}…` : label,
        fullLabel: label,
        text: `Please photograph: ${label}`,
        targetItemId: mp.itemId || mp.targetItemId || undefined,
        targetPartId: mp.partId || mp.targetPartId || undefined,
        isMissing: true,
      });
      if (chips.length >= 6) break;
    }

    for (const def of DEFAULT_SHOT_CHIPS) {
      if (chips.length >= 6) break;
      if (!seen.has(def.label.toLowerCase())) {
        chips.push(def);
      }
    }
    return chips;
  }, [iframeStats, liveSnapshot]);

  // Photos list from liveSnapshot (handles Record<string, PhotoAnalysis> or Array)
  const visitPhotos = useMemo(() => {
    const pending = Array.isArray(liveSnapshot?.pendingPhotos) ? liveSnapshot.pendingPhotos : [];
    const rawCommitted = liveSnapshot?.visit?.photos;
    const committed = Array.isArray(rawCommitted)
      ? rawCommitted
      : rawCommitted && typeof rawCommitted === "object"
        ? Object.entries(rawCommitted).map(([nameKey, val]) =>
            val && typeof val === "object"
              ? { ...val, filename: val.filename || val.file || nameKey }
              : { filename: nameKey },
          )
        : [];
    const map = new Map();
    for (const p of [...pending, ...committed]) {
      if (!p || typeof p !== "object") continue;
      const filename = p.filename || p.file || "";
      const key = filename || p.id || p.photoId;
      if (!key) continue;
      const normalized = filename && !p.filename ? { ...p, filename } : p;
      if (!map.has(key)) {
        map.set(key, normalized);
      } else {
        const existing = map.get(key);
        map.set(key, {
          ...normalized,
          ...existing,
          retake: existing.retake || normalized.retake,
        });
      }
    }
    return Array.from(map.values()).reverse();
  }, [liveSnapshot]);

  // Sync customer phone into SMS input when visit loads
  useEffect(() => {
    if (visitMeta.customerPhone) {
      setSmsPhone(visitMeta.customerPhone);
    }
  }, [visitMeta.customerPhone, activeVisitId]);

  // Cleanup helpers
  const cleanupCallMedia = useCallback(() => {
    if (rtcPeerRef.current) {
      rtcPeerRef.current.close();
      rtcPeerRef.current = null;
    }
    if (sseUnsubRef.current) {
      sseUnsubRef.current();
      sseUnsubRef.current = null;
    }
    setSseStatus("idle");
    setRtcState("new");
    setGuestJoined(false);
    setGuestState(null);
    setRemoteStream(null);
    setWebrtcVideoReady(false);
    setFallbackFrame(null);
    setFallbackFrameAt(0);
    setCallSeconds(0);
    setActivePrompt(null);
  }, []);

  const stopLocalMedia = useCallback(() => {
    stopMediaStream(localStreamRef.current);
    localStreamRef.current = null;
    setLocalStream(null);
    setMicOn(false);
    setCamOn(false);
    camOnRef.current = false;
    micOnRef.current = false;
    void rtcPeerRef.current?.setLocalTrack("video", null, { renegotiate: false });
    void rtcPeerRef.current?.setLocalTrack("audio", null, { renegotiate: false });
  }, []);

  // Load initial auth & visits list
  const loadVisits = useCallback(
    async ({ autoSelect = false } = {}) => {
      setVisitsLoading(true);
      try {
        const [meRes, listRes] = await Promise.all([
          api.getMe().catch((err) => {
            if (err?.status === 401) throw err;
            return null;
          }),
          api.listVisits(40),
        ]);
        if (meRes) setMeInfo(meRes);
        const list = Array.isArray(listRes?.visits) ? listRes.visits : [];
        setVisits(list);
        if (autoSelect && !activeVisitIdRef.current && !INITIAL_CONFIG.newVisit && list.length > 0) {
          const firstId = list[0].visitId || list[0].id;
          if (firstId) {
            setActiveVisitId(firstId);
            syncHostUrl(firstId, userRef.current);
          }
        }
      } catch (err) {
        if (err?.status === 401) {
          setAuthModalOpen(true);
        } else {
          showToast(err?.message || "Failed to load visits.", "error");
        }
      } finally {
        setVisitsLoading(false);
      }
    },
    [api, showToast],
  );

  useEffect(() => {
    void loadVisits({ autoSelect: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh live snapshot for active visit
  const refreshLiveVisit = useCallback(
    async (visitId) => {
      const targetId = visitId || activeVisitIdRef.current;
      if (!targetId) return;
      try {
        const snap = await api.getLiveVisit(targetId);
        if (activeVisitIdRef.current === targetId) {
          setLiveSnapshot(snap);
        }
      } catch (err) {
        if (err?.status === 401) setAuthModalOpen(true);
      }
    },
    [api],
  );

  // Fetch authenticated thumbnail blob URLs for filmstrip photos
  useEffect(() => {
    if (!activeVisitId || visitPhotos.length === 0) return;
    let cancelled = false;
    const toFetch = visitPhotos
      .map((p) => p.filename)
      .filter((fn) => fn && !photoUrlsRef.current[fn])
      .slice(0, 80);

    if (toFetch.length === 0) return;

    (async () => {
      for (const filename of toFetch) {
        if (cancelled) break;
        const url = await api.fetchPhotoBlobUrl(activeVisitId, filename).catch(() => null);
        if (url && !cancelled) {
          photoUrlsRef.current = { ...photoUrlsRef.current, [filename]: url };
          setPhotoUrls((prev) => ({ ...prev, [filename]: url }));
        } else if (url && cancelled) {
          URL.revokeObjectURL(url);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeVisitId, visitPhotos, api]);

  // Revoke photo blob URLs when switching visit or unmounting
  useEffect(() => {
    return () => {
      const existing = photoUrlsRef.current;
      photoUrlsRef.current = {};
      for (const u of Object.values(existing)) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      }
    };
  }, [activeVisitId]);

  // Load existing remote session & live snapshot whenever activeVisitId changes
  useEffect(() => {
    // Immediately clear visit-scoped UI state so stale data from previous visit never lingers
    setLiveSnapshot(null);
    setTranscriptOn(false);
    setTranscriptInterim("");
    setTranscriptCount(0);
    setClipRecording(false);
    setClipSeconds(0);
    setLightboxPhoto(null);
    setGuestNote(null);

    if (!activeVisitId) {
      cleanupCallMedia();
      setSession(null);
      setIframeStats(null);
      return;
    }

    let cancelled = false;
    cleanupCallMedia();
    setSession(null);
    setIframeStats(null);
    setPhotoUrls({});
    photoUrlsRef.current = {};
    syncHostUrl(activeVisitId, userRef.current);

    void refreshLiveVisit(activeVisitId);

    // If handleCreateVisitSubmit pre-created & cached the session for this visit, adopt it cleanly
    const precreated = pendingSessionByVisitRef.current.get(activeVisitId) || null;
    if (precreated) {
      pendingSessionByVisitRef.current.delete(activeVisitId);
      setSession(precreated);
      setSessionLoading(false);
      if (precreated.activePrompt) {
        setActivePrompt({
          text: precreated.activePrompt,
          targetItemId: precreated.activeTargetItemId,
          targetPartId: precreated.activeTargetPartId,
        });
      }
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      setSessionLoading(true);
      try {
        const res = await api.listRemoteSessions(activeVisitId);
        if (cancelled) return;
        const list = Array.isArray(res?.sessions) ? res.sessions : [];
        const listIceServers =
          Array.isArray(res?.iceServers) && res.iceServers.length > 0 ? res.iceServers : undefined;
        const active = list.find(
          (s) =>
            s &&
            !s.revoked &&
            s.status !== "revoked" &&
            s.status !== "expired" &&
            s.status !== "ended" &&
            (!s.expiresAt || Date.parse(s.expiresAt) > Date.now()),
        );
        if (active) {
          const cached = loadCachedSessionLink(activeVisitId, active.sessionId);
          const mergedIce =
            (Array.isArray(active.iceServers) && active.iceServers.length > 0 && active.iceServers) ||
            listIceServers ||
            (Array.isArray(cached?.iceServers) && cached.iceServers.length > 0 && cached.iceServers) ||
            undefined;
          setSession({
            ...active,
            ...(cached || {}),
            ...(mergedIce ? { iceServers: mergedIce } : {}),
          });
          if (active.activePrompt) {
            setActivePrompt({
              text: active.activePrompt,
              targetItemId: active.activeTargetItemId,
              targetPartId: active.activeTargetPartId,
            });
          }
        }
      } catch (err) {
        if (!cancelled && err?.status === 401) {
          setAuthModalOpen(true);
        }
      } finally {
        if (!cancelled) setSessionLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeVisitId, api, cleanupCallMedia, refreshLiveVisit]);

  // Generate QR code whenever session join URL changes
  const joinUrl = useMemo(() => buildAbsoluteJoinUrl(session), [session]);
  useEffect(() => {
    if (!joinUrl) {
      setQrDataUrl("");
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(joinUrl, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#0b1d4a", light: "#ffffff" },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [joinUrl]);

  // Subscribe to host session SSE & attach WebRTC peer controller whenever sessionId changes
  const sessionId = session?.sessionId || "";
  const sessionIceServers = session?.iceServers;

  useEffect(() => {
    if (!sessionId) return;

    const peer = createHostRtcPeer({
      iceServers: sessionIceServers,
      sendSignal: (kind, payload) => api.sendHostSignal(sessionId, kind, payload),
      onRemoteStream: (stream) => {
        setRemoteStream(stream);
      },
      onConnectionState: (state) => {
        setRtcState(state);
        if (state === "connected") {
          if (remoteVideoRef.current && remoteVideoRef.current.videoWidth > 0) {
            setWebrtcVideoReady(true);
          }
        } else if (state === "disconnected" || state === "failed" || state === "closed") {
          setWebrtcVideoReady(false);
        }
      },
      onError: (err) => {
        showToast(err?.message || "Video stream error", "warn");
      },
    });
    rtcPeerRef.current = peer;

    // Attach already-open consultant camera/mic tracks if consultant kept them on
    if (localStreamRef.current) {
      const vt = localStreamRef.current.getVideoTracks()[0] || null;
      const at = localStreamRef.current.getAudioTracks()[0] || null;
      if (vt) void peer.setLocalTrack("video", vt, { renegotiate: false });
      if (at) void peer.setLocalTrack("audio", at, { renegotiate: false });
    }

    let sentInitialHostReady = false;

    const unsub = api.subscribeHostSessionEvents(sessionId, {
      initialAfter: "latest",
      onStatus: (st) => {
        setSseStatus(st);
        if (st === "connected") {
          if (!sentInitialHostReady || rtcStateRef.current !== "connected") {
            sentInitialHostReady = true;
            void api
              .sendHostSignal(sessionId, "host_ready", {
                consultantName: meInfoRef.current?.name || userRef.current,
                camOn: camOnRef.current,
                micOn: micOnRef.current,
              })
              .catch(() => {});
          }
        }
      },
      onSession: (data) => {
        if (!data || typeof data !== "object") return;
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          peer.setIceServers(data.iceServers);
        }
        setSession((prev) => (prev ? { ...prev, ...data } : data));
        if (data.activePrompt !== undefined) {
          setActivePrompt(
            data.activePrompt
              ? {
                  text: data.activePrompt,
                  targetItemId: data.activeTargetItemId,
                  targetPartId: data.activeTargetPartId,
                }
              : null,
          );
        }
      },
      onFrame: (data) => {
        if (!data?.dataUrl) return;
        setFallbackFrame(data.dataUrl);
        setFallbackFrameAt(Date.now());
        setGuestJoined(true);
      },
      onSignal: (sig) => {
        if (!sig || !sig.kind) return;
        if (sig.sender === "host") return;
        const payload = sig.payload || {};
        switch (sig.kind) {
          case "guest_joined": {
            setGuestJoined(true);
            setGuestState((prev) => ({
              ...(prev || {}),
              ...(payload.mode ? { mode: payload.mode } : {}),
              ...(payload.sceneLabel ? { sceneLabel: payload.sceneLabel } : {}),
            }));
            setInviteModalOpen(false);
            showToast("Homeowner joined the live video call!", "ok");
            void api
              .sendHostSignal(sessionId, "host_state", {
                camOn: camOnRef.current,
                micOn: micOnRef.current,
              })
              .catch(() => {});
            void peer.sendOffer({ resetPeer: true });
            break;
          }
          case "answer": {
            void peer.handleAnswer(payload);
            break;
          }
          case "ice": {
            void peer.handleIce(payload);
            break;
          }
          case "guest_state": {
            setGuestJoined(true);
            setGuestState((prev) => ({ ...(prev || {}), ...payload }));
            break;
          }
          case "guest_note": {
            const noteText = payload.text || payload.message || "";
            if (noteText) {
              setGuestNote({ text: noteText, at: Date.now() });
              showToast(`Homeowner note: "${noteText}"`, "info", 5500);
            }
            break;
          }
          case "photo_snapped": {
            const firstPhoto =
              (Array.isArray(payload.photos) && payload.photos[0]) ||
              payload.photo ||
              payload;
            const quickCheck = firstPhoto?.quickCheck || payload.quickCheck || null;
            const qOk = quickCheck?.ok;
            const qMsg = quickCheck?.message;
            if (typeof payload.photosUploaded === "number") {
              setSession((prev) =>
                prev
                  ? {
                      ...prev,
                      photosUploaded: payload.photosUploaded,
                      ...(typeof payload.remainingPhotos === "number"
                        ? { remainingPhotos: payload.remainingPhotos }
                        : {}),
                    }
                  : prev,
              );
            }
            if (qOk === false) {
              flashBanner(`⚠ Retake suggested: ${qMsg || "Blurry or glare detected"}`);
              showToast(`Photo uploaded — retake suggested: ${qMsg || "low sharpness"}`, "warn", 5500);
            } else {
              flashBanner("✓ Photo snapped by homeowner · Analyzing with AI…");
              showToast("Homeowner snapped a full-res photo! Updating checklist…", "ok");
            }
            // Notify embedded /onsite/ iframe immediately
            try {
              iframeRef.current?.contentWindow?.postMessage(
                {
                  type: "reonic:remote-photo-snapped",
                  visitId: activeVisitIdRef.current,
                  sessionId,
                  photo: firstPhoto,
                  photoId: firstPhoto?.photoId || firstPhoto?.id,
                  filename: firstPhoto?.filename,
                  quickCheck,
                  ...payload,
                },
                window.location.origin,
              );
            } catch {
              // ignore
            }
            void refreshLiveVisit(activeVisitIdRef.current);
            break;
          }
          case "hangup":
          case "session_ended": {
            peer.disconnectPeer();
            setGuestJoined(false);
            setWebrtcVideoReady(false);
            setRemoteStream(null);
            setFallbackFrame(null);
            setRtcState("closed");
            if (sig.kind === "session_ended") {
              setSession(null);
              showToast("Remote video session ended.", "info");
            } else {
              showToast("Homeowner ended the video call.", "info");
            }
            break;
          }
          default:
            break;
        }
      },
      onError: (err) => {
        if (err?.status === 401) setAuthModalOpen(true);
      },
    });
    sseUnsubRef.current = unsub;

    return () => {
      unsub();
      sseUnsubRef.current = null;
      peer.close();
      if (rtcPeerRef.current === peer) rtcPeerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Attach remoteStream to <video> element
  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    if (!remoteStream) {
      el.srcObject = null;
      setWebrtcVideoReady(false);
      return;
    }
    el.srcObject = remoteStream;
    el.muted = speakerMutedRef.current;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        // Autoplay with audio might require user click; fallback to muted play if needed
        el.muted = true;
        setSpeakerMuted(true);
        el.play().catch(() => {});
      });
    }
  }, [remoteStream]);

  // Sync speaker mute without resetting video srcObject
  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    el.muted = speakerMuted;
  }, [speakerMuted]);

  // Attach localStream to PiP <video>
  useEffect(() => {
    const el = localVideoRef.current;
    if (!el) return;
    el.srcObject = camOn ? localStream : null;
  }, [localStream, camOn]);

  // Call duration timer while homeowner is connected
  useEffect(() => {
    if (!guestJoined) return;
    const iv = setInterval(() => {
      setCallSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(iv);
  }, [guestJoined]);

  // Send prompt signal helper
  const sendShotPrompt = useCallback(
    async ({ text, targetItemId, targetPartId }) => {
      const curSession = sessionRef.current;
      if (!curSession?.sessionId) {
        showToast("Start a remote video session first to prompt the homeowner.", "warn");
        return;
      }
      const cleanText = String(text || "").trim();
      if (!cleanText) return;
      try {
        await api.sendHostSignal(curSession.sessionId, "prompt", {
          text: cleanText,
          ...(targetItemId ? { targetItemId } : {}),
          ...(targetPartId ? { targetPartId } : {}),
        });
        setActivePrompt({ text: cleanText, targetItemId, targetPartId });
        flashBanner(`Sent prompt to homeowner: ${cleanText}`);
      } catch (err) {
        showToast(err?.message || "Failed to send prompt.", "error");
      }
    },
    [api, flashBanner, showToast],
  );

  const clearShotPrompt = useCallback(async () => {
    const curSession = sessionRef.current;
    setActivePrompt(null);
    if (!curSession?.sessionId) return;
    try {
      await api.sendHostSignal(curSession.sessionId, "clear_prompt", {});
    } catch {
      // ignore
    }
  }, [api]);

  const sendCaptureRequest = useCallback(async () => {
    const curSession = sessionRef.current;
    if (!curSession?.sessionId) return;
    try {
      await api.sendHostSignal(curSession.sessionId, "capture_request", {
        prompt: activePrompt?.text || "",
        ...(activePrompt?.targetItemId ? { targetItemId: activePrompt.targetItemId } : {}),
        ...(activePrompt?.targetPartId ? { targetPartId: activePrompt.targetPartId } : {}),
      });
      flashBanner("Remote shutter triggered on homeowner's phone!");
    } catch (err) {
      showToast(err?.message || "Failed to trigger remote shutter.", "error");
    }
  }, [api, activePrompt, flashBanner, showToast]);

  // Embedded /onsite/ iframe postMessage bridge
  useEffect(() => {
    function onMessage(ev) {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data;
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

      if (msg.type === "reonic:onsite-snapshot") {
        const snap = msg.snapshot || msg;
        const summary = snap.visit?.summary || snap.summary || {};
        const pct =
          typeof snap.completionPct === "number"
            ? Math.round(snap.completionPct)
            : typeof summary.completionRate === "number"
              ? Math.round(summary.completionRate * 100)
              : undefined;
        const openRisks =
          typeof snap.openRisks === "number"
            ? snap.openRisks
            : typeof snap.counts?.highRisks === "number"
              ? snap.counts.highRisks
              : Array.isArray(snap.visit?.flags)
                ? snap.visit.flags.filter((f) => !f.resolved).length
                : undefined;
        const missingPhotos =
          snap.missingPhotos || snap.guidance?.missingPhotos || undefined;
        const blockerCount =
          snap.blockerCount ??
          snap.counts?.totalBlockers ??
          snap.guidance?.counts?.totalBlockers ??
          undefined;

        setIframeStats((prev) => ({
          ...(prev || {}),
          ...(pct !== undefined ? { completionPct: pct } : {}),
          ...(openRisks !== undefined ? { openRisks } : {}),
          ...(blockerCount !== undefined ? { blockerCount } : {}),
          ...(missingPhotos ? { missingPhotos } : {}),
        }));
      } else if (msg.type === "reonic:request-remote-photo") {
        const label =
          msg.label || msg.slotTitle || msg.title || msg.text || "Checklist Item";
        const targetItemId = msg.targetItemId || msg.itemId || undefined;
        const targetPartId = msg.targetPartId || msg.partId || undefined;
        void sendShotPrompt({
          text: label.toLowerCase().startsWith("please ")
            ? label
            : `Please photograph: ${label}`,
          targetItemId,
          targetPartId,
        });
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [sendShotPrompt]);

  // Create Remote Session (optionally sending SMS invite)
  const handleCreateSession = useCallback(
    async ({ toPhoneNumber } = {}) => {
      if (!activeVisitId) return;
      if (toPhoneNumber) setSmsBusy(true);
      else setSessionLoading(true);
      setSmsFeedback("");

      try {
        const res = await api.createRemoteSession(activeVisitId, {
          maxPhotos: 25,
          ttlHours: 4,
          guestLabel: visitMeta.customerName || "Homeowner",
          baseUrl: window.location.origin,
          ...(toPhoneNumber ? { toPhoneNumber: toPhoneNumber.trim() } : {}),
        });
        cleanupCallMedia();
        cacheSessionLink(activeVisitId, res);
        setSession(res);
        if (toPhoneNumber) {
          if (res?.sms?.sent) {
            setSmsFeedback(`SMS invite sent to ${toPhoneNumber.trim()}`);
            showToast(`SMS invite sent to ${toPhoneNumber.trim()}!`, "ok");
          } else {
            const msg = res?.sms?.error || res?.sms?.message || "Link created (SMS not configured — share QR or link)";
            setSmsFeedback(msg);
            showToast(msg, "info");
          }
        } else {
          showToast("Remote video session ready! Share the QR code or join link.", "ok");
        }
      } catch (err) {
        if (err?.status === 401) setAuthModalOpen(true);
        else showToast(err?.message || "Could not create remote session.", "error");
      } finally {
        setSessionLoading(false);
        setSmsBusy(false);
      }
    },
    [activeVisitId, api, visitMeta.customerName, cleanupCallMedia, showToast],
  );

  const handleRevokeSession = useCallback(async () => {
    if (!activeVisitId || !session?.sessionId) return;
    try {
      await api.sendHostSignal(session.sessionId, "hangup", { reason: "revoked" }).catch(() => {});
      await api.revokeRemoteSession(activeVisitId, session.sessionId);
      cleanupCallMedia();
      setSession(null);
      setInviteModalOpen(false);
      showToast("Remote invite link revoked.", "info");
    } catch (err) {
      showToast(err?.message || "Failed to revoke session.", "error");
    }
  }, [activeVisitId, session, api, cleanupCallMedia, showToast]);

  const handleHangup = useCallback(async () => {
    if (session?.sessionId) {
      await api.sendHostSignal(session.sessionId, "hangup", { reason: "host_ended" }).catch(() => {});
    }
    rtcPeerRef.current?.disconnectPeer();
    stopLocalMedia();
    setGuestJoined(false);
    setWebrtcVideoReady(false);
    setRemoteStream(null);
    setFallbackFrame(null);
    setRtcState("closed");
    setCallSeconds(0);
    showToast("Ended video call. You can keep the link or generate a new invite.", "info");
  }, [session, api, stopLocalMedia, showToast]);

  // Toggle Consultant Mic / Camera
  const toggleHostMic = useCallback(async () => {
    if (micOn) {
      const stream = localStreamRef.current;
      if (stream) {
        for (const tr of stream.getAudioTracks()) {
          tr.stop();
          stream.removeTrack(tr);
        }
      }
      setMicOn(false);
      micOnRef.current = false;
      await rtcPeerRef.current?.setLocalTrack("audio", null);
      if (localStreamRef.current && localStreamRef.current.getTracks().length === 0) {
        localStreamRef.current = null;
        setLocalStream(null);
      }
      if (sessionRef.current?.sessionId) {
        void api
          .sendHostSignal(sessionRef.current.sessionId, "host_state", {
            camOn: camOnRef.current,
            micOn: false,
          })
          .catch(() => {});
      }
      return;
    }
    try {
      const audioStream = await openHostMedia({ video: false, audio: true });
      const audioTrack = audioStream.getAudioTracks()[0];
      if (!audioTrack) throw new Error("No microphone track found.");
      const combined = localStreamRef.current || new MediaStream();
      combined.addTrack(audioTrack);
      localStreamRef.current = combined;
      setLocalStream(new MediaStream(combined.getTracks()));
      setMicOn(true);
      micOnRef.current = true;
      await rtcPeerRef.current?.setLocalTrack("audio", audioTrack);
      if (sessionRef.current?.sessionId) {
        void api
          .sendHostSignal(sessionRef.current.sessionId, "host_state", {
            camOn: camOnRef.current,
            micOn: true,
          })
          .catch(() => {});
      }
    } catch (err) {
      showToast(err?.message || "Microphone access denied.", "warn");
    }
  }, [micOn, api, showToast]);

  const toggleHostCam = useCallback(async () => {
    if (camOn) {
      const stream = localStreamRef.current;
      if (stream) {
        for (const tr of stream.getVideoTracks()) {
          tr.stop();
          stream.removeTrack(tr);
        }
      }
      setCamOn(false);
      camOnRef.current = false;
      await rtcPeerRef.current?.setLocalTrack("video", null);
      if (localStreamRef.current && localStreamRef.current.getTracks().length === 0) {
        localStreamRef.current = null;
        setLocalStream(null);
      }
      if (sessionRef.current?.sessionId) {
        void api
          .sendHostSignal(sessionRef.current.sessionId, "host_state", {
            camOn: false,
            micOn: micOnRef.current,
          })
          .catch(() => {});
      }
      return;
    }
    try {
      const videoStream = await openHostMedia({ video: true, audio: false });
      const videoTrack = videoStream.getVideoTracks()[0];
      if (!videoTrack) throw new Error("No camera track found.");
      const combined = localStreamRef.current || new MediaStream();
      combined.addTrack(videoTrack);
      localStreamRef.current = combined;
      setLocalStream(new MediaStream(combined.getTracks()));
      setCamOn(true);
      camOnRef.current = true;
      await rtcPeerRef.current?.setLocalTrack("video", videoTrack);
      if (sessionRef.current?.sessionId) {
        void api
          .sendHostSignal(sessionRef.current.sessionId, "host_state", {
            camOn: true,
            micOn: micOnRef.current,
          })
          .catch(() => {});
      }
    } catch (err) {
      showToast(err?.message || "Camera access denied.", "warn");
    }
  }, [camOn, api, showToast]);

  // Snap photo directly from live stream on Host
  const handleHostSnap = useCallback(async () => {
    if (!activeVisitId || snapBusy) return;
    setSnapBusy(true);
    try {
      let file;
      const fname = `remote_consultant_snap_${Date.now()}.jpg`;
      if (webrtcVideoReady && remoteVideoRef.current) {
        file = await captureVideoFrameAsFile(remoteVideoRef.current, fname, 1920, 0.9);
      } else if (fallbackFrame && relayImgRef.current) {
        file = await captureImageElementAsFile(relayImgRef.current, fname, 0.9);
      } else {
        throw new Error("No live video stream to capture yet.");
      }

      const uploadRes = await api.uploadPhotos(activeVisitId, [file]);
      const uploadedPhoto =
        (Array.isArray(uploadRes?.photos) && uploadRes.photos[0]) || null;
      const photoId =
        uploadedPhoto?.photoId ||
        uploadedPhoto?.id ||
        (Array.isArray(uploadRes?.photoIds) && uploadRes.photoIds[0]) ||
        undefined;
      const filename = uploadedPhoto?.filename || fname;
      const quickCheck = uploadedPhoto?.quickCheck || null;

      if (quickCheck?.ok === false) {
        const qMsg = quickCheck.message || "Blurry or glare detected";
        flashBanner(`⚠ Retake suggested: ${qMsg}`);
        showToast(`Captured frame — retake suggested: ${qMsg}`, "warn", 5500);
      } else {
        flashBanner("✓ Captured frame from video stream · Analyzing with AI…");
        showToast("Frame captured and sent to Reonic AI checklist!", "ok");
      }

      try {
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: "reonic:remote-photo-snapped",
            visitId: activeVisitId,
            ...(sessionRef.current?.sessionId
              ? { sessionId: sessionRef.current.sessionId }
              : {}),
            photo: uploadedPhoto || { photoId, filename, quickCheck },
            photoId,
            filename,
            quickCheck,
          },
          window.location.origin,
        );
      } catch {
        // ignore
      }
      void refreshLiveVisit(activeVisitId);
    } catch (err) {
      showToast(err?.message || "Failed to capture frame.", "error");
    } finally {
      setSnapBusy(false);
    }
  }, [activeVisitId, snapBusy, webrtcVideoReady, fallbackFrame, api, flashBanner, showToast, refreshLiveVisit]);

  // Live Call Speech Transcription toggle
  const toggleLiveTranscript = useCallback(async () => {
    if (!activeVisitId) return;
    if (transcriptOn) {
      const t = transcriberRef.current;
      transcriberRef.current = null;
      setTranscriptOn(false);
      setTranscriptInterim("");
      if (t) await t.stop();
      showToast("Live transcript paused & flushed to checklist.", "info");
      return;
    }
    if (!isSpeechRecognitionSupported()) {
      showToast("Live speech transcription requires Chrome/Edge. Use 'Record Call Clip' instead!", "warn");
      return;
    }
    const visitIdForSession = activeVisitId;
    const transcriber = createLiveCallTranscriber({
      lang: transcriptLang,
      getSpeaker: () => transcriptSpeakerRef.current,
      onInterim: (txt) => setTranscriptInterim(txt),
      onFlush: async (segments, isFinal) => {
        if (!segments || segments.length === 0) return;
        await api.appendSegments(visitIdForSession, segments, { final: isFinal });
        setTranscriptCount((c) => c + segments.length);
      },
      onError: (err) => {
        showToast(err?.message || "Transcription warning", "warn");
      },
    });
    transcriberRef.current = transcriber;
    setTranscriptOn(true);
    transcriber.start();
    showToast("Live call transcription active — streaming to checklist every 3s.", "ok");
  }, [activeVisitId, transcriptOn, transcriptLang, api, showToast]);

  useEffect(() => {
    transcriberRef.current?.setLang(transcriptLang);
  }, [transcriptLang]);

  // Mixed Call Clip Recording (Consultant Mic + Homeowner WebRTC Audio -> 24 kHz WAV)
  const toggleCallClipRecording = useCallback(async () => {
    if (!activeVisitId) return;
    if (clipRecording) {
      const rec = clipRecorderRef.current;
      clipRecorderRef.current = null;
      setClipRecording(false);
      if (!rec) return;
      setClipUploading(true);
      try {
        const { blob, durationSec } = await rec.stop();
        if (blob && blob.size > 44) {
          await api.uploadVoiceNote(activeVisitId, blob, `call_clip_${Date.now()}.wav`);
          showToast(`Saved ${durationSec}s call clip — transcribing into checklist!`, "ok");
          void refreshLiveVisit(activeVisitId);
        }
      } catch (err) {
        showToast(err?.message || "Failed to upload call clip.", "error");
      } finally {
        setClipUploading(false);
        setClipSeconds(0);
      }
      return;
    }

    try {
      const localAudioTrack = localStreamRef.current?.getAudioTracks()[0] || null;
      const remoteAudioTrack = remoteStream?.getAudioTracks()[0] || null;
      const rec = await startMixedCallRecorder({ localAudioTrack, remoteAudioTrack });
      clipRecorderRef.current = rec;
      setClipSeconds(0);
      setClipRecording(true);
      const sources =
        rec.hasLocal && rec.hasRemote
          ? "consultant + homeowner audio"
          : rec.hasRemote
            ? "homeowner call audio"
            : "consultant microphone";
      showToast(`Recording call clip (${sources})…`, "info");
    } catch (err) {
      showToast(err?.message || "Could not start call clip recorder.", "error");
    }
  }, [activeVisitId, clipRecording, remoteStream, api, refreshLiveVisit, showToast]);

  useEffect(() => {
    if (!clipRecording) return;
    const iv = setInterval(() => setClipSeconds((s) => s + 1), 1000);
    return () => clearInterval(iv);
  }, [clipRecording]);

  // Stop transcription & clip recording on visit switch or unmount
  useEffect(() => {
    return () => {
      if (transcriberRef.current) {
        void transcriberRef.current.stop();
        transcriberRef.current = null;
      }
      if (clipRecorderRef.current) {
        clipRecorderRef.current.cancel();
        clipRecorderRef.current = null;
      }
    };
  }, [activeVisitId]);

  useEffect(() => {
    return () => {
      cleanupCallMedia();
      stopLocalMedia();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, [cleanupCallMedia, stopLocalMedia]);

  // Copy Join Link
  const handleCopyLink = useCallback(async () => {
    if (!joinUrl) return;
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopiedLink(true);
      showToast("Join link copied to clipboard!", "ok");
      setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      showToast("Copy failed — select and copy the link manually.", "warn");
    }
  }, [joinUrl, showToast]);

  // Create New Visit handler
  const handleCreateVisitSubmit = useCallback(
    async (e) => {
      e.preventDefault();
      if (nvBusy) return;
      setNvBusy(true);
      setNvError("");
      try {
        const customerLabel = nvCustomer.trim() || "New Remote Inspection";
        const res = await api.createVisit({
          customerName: customerLabel,
          siteAddress: nvAddress.trim(),
          customerPhone: nvPhone.trim(),
          customerEmail: nvEmail.trim(),
          projectTags: nvTags,
          recordingConsent: nvConsent,
        });
        const newId = res?.visitId || res?.id;
        if (!newId) throw new Error("Server did not return a visitId.");

        // Create & cache the remote session FIRST before switching activeVisitId
        // so the activeVisitId effect picks up token/joinUrl/iceServers cleanly without wiping the QR code.
        let createdSession = null;
        try {
          createdSession = await api.createRemoteSession(newId, {
            maxPhotos: 25,
            ttlHours: 4,
            guestLabel: res?.metadata?.customerName || customerLabel || "Homeowner",
            baseUrl: window.location.origin,
          });
          cacheSessionLink(newId, createdSession);
          pendingSessionByVisitRef.current.set(newId, createdSession);
        } catch (sessErr) {
          showToast(
            sessErr?.message || "Visit created, but remote invite could not be generated yet.",
            "warn",
          );
        }

        setNewVisitOpen(false);
        setNvCustomer("");
        setNvAddress("");
        setNvPhone("");
        setNvEmail("");
        await loadVisits({ autoSelect: false });
        setActiveVisitId(newId);
        syncHostUrl(newId, userRef.current);
        if (createdSession) {
          showToast("Created new site visit & remote video call invite!", "ok");
        }
      } catch (err) {
        setNvError(err?.message || "Failed to create visit.");
      } finally {
        setNvBusy(false);
      }
    },
    [api, loadVisits, nvAddress, nvBusy, nvConsent, nvCustomer, nvEmail, nvPhone, nvTags, showToast],
  );

  // 2FA Auth handlers
  const handleStart2fa = async (e) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      const res = await api.start2fa({
        userId: authUserInput.trim() || "anna",
        phoneNumber: authPhone.trim() || undefined,
      });
      setAuthChallengeId(res?.challengeId || "");
      setAuthStep("verify");
    } catch (err) {
      setAuthError(err?.message || "Failed to start 2FA login.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerify2fa = async (e) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      const res = await api.verify2fa({
        challengeId: authChallengeId,
        code: authCode.trim(),
      });
      if (res?.sessionToken || res?.token) {
        setSessionToken(res.sessionToken || res.token);
      }
      const resolvedUser = res?.user?.id || authUserInput.trim() || "anna";
      setUser(resolvedUser);
      persistUserId(resolvedUser);
      setAuthModalOpen(false);
      setAuthStep("start");
      setAuthCode("");
      await loadVisits({ autoSelect: true });
      if (activeVisitIdRef.current) {
        void refreshLiveVisit(activeVisitIdRef.current);
      }
    } catch (err) {
      setAuthError(err?.message || "Verification failed.");
    } finally {
      setAuthBusy(false);
    }
  };

  // Determine video display mode
  const isWebrtcStreaming = webrtcVideoReady && rtcState === "connected";
  const hasFreshRelay = Boolean(fallbackFrame) && Date.now() - fallbackFrameAt < 18000;
  const isCallLive = guestJoined && (isWebrtcStreaming || hasFreshRelay || rtcState === "connected");
  const showRelayImage = !isWebrtcStreaming && Boolean(fallbackFrame) && guestJoined;

  const connectionBadge = useMemo(() => {
    if (!session) return { label: "No Active Session", tone: "muted" };
    if (isWebrtcStreaming) return { label: "LIVE · WebRTC HD", tone: "live" };
    if (showRelayImage) return { label: "LIVE · Relay Feed", tone: "relay" };
    if (guestJoined) return { label: "Connecting Video…", tone: "warn" };
    if (sseStatus === "reconnecting") return { label: "Reconnecting…", tone: "warn" };
    if (sseStatus === "connected") return { label: "Waiting for Homeowner", tone: "ready" };
    return { label: "Connecting Studio…", tone: "muted" };
  }, [session, isWebrtcStreaming, showRelayImage, guestJoined, sseStatus]);

  const onsiteIframeUrl = activeVisitId
    ? `${INITIAL_CONFIG.base}/onsite/?visit=${encodeURIComponent(activeVisitId)}&user=${encodeURIComponent(user)}&embed=1`
    : "";

  const dashboardHref = activeVisitId
    ? `/dashboard/?visit=${encodeURIComponent(activeVisitId)}&user=${encodeURIComponent(user)}`
    : `/dashboard/?user=${encodeURIComponent(user)}`;

  return (
    <div className="host-app">
      {/* Top Header Bar — Reonic Navy */}
      <header className="host-topbar">
        <div className="host-topbar-left">
          <a href="/dashboard/" className="brand-link" title="Back to Reonic Dashboard">
            <ReonicMark size={28} variant="light" />
            <div className="brand-copy">
              <span className="brand-name">Reonic</span>
              <span className="brand-tag">Remote Video Studio</span>
            </div>
          </a>

          <div className="topbar-divider" aria-hidden="true" />

          <div className="visit-picker-wrap">
            <select
              className="visit-select"
              aria-label="Select site visit"
              value={activeVisitId}
              disabled={visitsLoading}
              onChange={(e) => setActiveVisitId(e.target.value)}
            >
              {visits.length === 0 ? (
                <option value="">{visitsLoading ? "Loading visits…" : "No visits yet"}</option>
              ) : null}
              {visits.map((v) => {
                const id = v.visitId || v.id;
                const label = v.customerName || v.checklistName || `Visit ${String(id).slice(0, 8)}`;
                const pct = Math.round((v.summary?.completionRate ?? v.completionRate ?? 0) * 100);
                return (
                  <option key={id} value={id}>
                    {label} ({pct}%)
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              className="btn-top btn-top-primary"
              onClick={() => setNewVisitOpen(true)}
              title="Create new remote site visit"
            >
              <Icon n="plus" s={15} />
              <span>New Visit</span>
            </button>
          </div>
        </div>

        <div className="host-topbar-right">
          {activeVisitId ? (
            <div className="topbar-metrics">
              <span className="metric-pill metric-pct mono" title="Checklist completion">
                <Icon n="checkCircle" s={13} />
                {visitSummary.pct}% Complete
              </span>
              {visitSummary.risks > 0 ? (
                <span className="metric-pill metric-risk mono" title="Open site risks">
                  <Icon n="alert" s={13} />
                  {visitSummary.risks} {visitSummary.risks === 1 ? "Risk" : "Risks"}
                </span>
              ) : null}
            </div>
          ) : null}

          <span className={`conn-pill conn-${connectionBadge.tone}`}>
            <span className="conn-dot" />
            {connectionBadge.label}
          </span>

          <a
            href={dashboardHref}
            className="btn-top btn-top-ghost hide-sm"
            target="_blank"
            rel="noreferrer"
            title="Open full Planner Dashboard"
          >
            <Icon n="external" s={14} />
            <span>Dashboard</span>
          </a>

          <button
            type="button"
            className={`btn-top btn-top-ghost hide-mobile-tab ${panelOpen ? "is-active" : ""}`}
            onClick={() => setPanelOpen((p) => !p)}
            title={panelOpen ? "Collapse checklist panel" : "Show live checklist panel"}
          >
            <Icon n="panelRight" s={15} />
            <span className="hide-lg">{panelOpen ? "Checklist" : "Show Checklist"}</span>
          </button>
        </div>
      </header>

      {/* Mobile/Tablet View Switcher (< 1040px) */}
      <div className="mobile-view-tabs" role="tablist" aria-label="Workspace view">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "call"}
          className={`mobile-tab ${mobileTab === "call" ? "is-active" : ""}`}
          onClick={() => setMobileTab("call")}
        >
          <Icon n="video" s={15} />
          Video Studio
          {isCallLive ? <span className="mini-live-dot" /> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "checklist"}
          className={`mobile-tab ${mobileTab === "checklist" ? "is-active" : ""}`}
          onClick={() => setMobileTab("checklist")}
        >
          <Icon n="list" s={15} />
          Live Checklist ({visitSummary.pct}%)
        </button>
      </div>

      {/* Main Split-Screen Workspace */}
      <main className={`host-workspace ${panelOpen ? "panel-open" : "panel-collapsed"} mobile-tab-${mobileTab}`}>
        {/* LEFT COLUMN — Video Call Studio */}
        <section className="studio-col" aria-label="Live video call studio">
          {/* Dark Video Call Stage */}
          <div className="video-stage">
            {/* Hidden/Mounted WebRTC video element so loadeddata/audio fires immediately */}
            <video
              ref={remoteVideoRef}
              className={`stage-video ${isWebrtcStreaming ? "is-visible" : "is-hidden"}`}
              autoPlay
              playsInline
              onLoadedData={() => {
                if (remoteVideoRef.current?.videoWidth > 0) setWebrtcVideoReady(true);
              }}
              onPlaying={() => {
                if (remoteVideoRef.current?.videoWidth > 0) setWebrtcVideoReady(true);
              }}
              onResize={() => {
                if (remoteVideoRef.current?.videoWidth > 0) setWebrtcVideoReady(true);
              }}
            />

            {/* Firewall-Proof Relay Feed fallback image */}
            {showRelayImage ? (
              <img
                ref={relayImgRef}
                src={fallbackFrame}
                alt="Homeowner live camera relay"
                className="stage-relay-img"
              />
            ) : null}

            {/* Top Stage Overlay — Call Info & Active Prompt */}
            {isCallLive || guestJoined ? (
              <div className="stage-top-hud">
                <div className="stage-hud-left">
                  <span className={`stage-live-badge ${isWebrtcStreaming ? "is-hd" : "is-relay"}`}>
                    <span className="live-pulse-dot" />
                    {isWebrtcStreaming ? "LIVE · WebRTC HD" : showRelayImage ? "LIVE · Relay Feed" : "CONNECTING"}
                  </span>
                  <span className="stage-timer mono">{formatDuration(callSeconds)}</span>
                  {guestState?.sceneLabel ? (
                    <span className="stage-scene-pill">
                      <Icon n="camera" s={12} />
                      {guestState.sceneLabel}
                    </span>
                  ) : null}
                </div>

                <div className="stage-hud-right">
                  {session ? (
                    <span className="stage-quota-pill mono" title="Homeowner remote photos uploaded">
                      <Icon n="image" s={12} />
                      {session.photosUploaded ?? 0}/{session.maxPhotos ?? 25}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="stage-icon-btn"
                    onClick={() => setSpeakerMuted((m) => !m)}
                    title={speakerMuted ? "Unmute homeowner audio" : "Mute homeowner audio"}
                  >
                    <Icon n={speakerMuted ? "volumeOff" : "volume"} s={16} />
                  </button>
                </div>
              </div>
            ) : null}

            {/* Active Prompt Floating Banner */}
            {activePrompt ? (
              <div className="stage-prompt-banner">
                <div className="stage-prompt-copy">
                  <span className="stage-prompt-kicker">
                    <Icon n="target" s={13} />
                    ASKING HOMEOWNER
                  </span>
                  <span className="stage-prompt-text">{activePrompt.text}</span>
                </div>
                <div className="stage-prompt-actions">
                  {guestJoined ? (
                    <button
                      type="button"
                      className="btn-stage-sm btn-stage-blue"
                      onClick={sendCaptureRequest}
                      title="Trigger shutter on homeowner's phone"
                    >
                      <Icon n="aperture" s={13} />
                      Snap Now
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn-stage-sm"
                    onClick={clearShotPrompt}
                    title="Clear prompt"
                  >
                    <Icon n="x" s={13} />
                  </button>
                </div>
              </div>
            ) : null}

            {/* Flash feedback banner (photo snapped / prompt sent) */}
            {promptFlash ? (
              <div className="stage-flash-pill" role="status">
                <Icon n="spark" s={14} />
                <span>{promptFlash}</span>
              </div>
            ) : null}

            {/* Guest Note Bubble */}
            {guestNote ? (
              <div className="stage-note-bubble">
                <Icon n="message" s={14} />
                <div className="stage-note-body">
                  <strong>Homeowner Note</strong>
                  <span>{guestNote.text}</span>
                </div>
                <button
                  type="button"
                  className="stage-note-close"
                  onClick={() => setGuestNote(null)}
                  aria-label="Dismiss note"
                >
                  <Icon n="x" s={13} />
                </button>
              </div>
            ) : null}

            {/* Live Transcription Caption Ticker */}
            {transcriptOn ? (
              <div className="stage-caption-ticker" role="status" aria-live="polite">
                <span className="caption-badge">
                  <span className="rec-dot" />
                  LIVE CC · {transcriptSpeaker} ({transcriptLang.toUpperCase()})
                </span>
                <span className="caption-text">
                  {transcriptInterim || "Listening… speak naturally to extract site facts into the checklist."}
                </span>
                <span className="caption-count mono">{transcriptCount} sent</span>
              </div>
            ) : null}

            {/* Consultant Self-View PiP */}
            {camOn ? (
              <div className="stage-local-pip">
                <video ref={localVideoRef} autoPlay muted playsInline />
                <span className="pip-label">
                  You {!micOn ? "(Muted)" : ""}
                </span>
              </div>
            ) : null}

            {/* Lobby / Invite Overlay (shown when no homeowner is currently streaming) */}
            {!isCallLive && !showRelayImage ? (
              <div className="stage-lobby">
                {!activeVisitId ? (
                  <div className="lobby-card lobby-empty">
                    <div className="lobby-icon-ring">
                      <Icon n="video" s={28} />
                    </div>
                    <h2>Start a Remote Video Site Inspection</h2>
                    <p>
                      Select an existing site visit above or create a new one to invite a homeowner
                      into a live guided camera walkthrough — zero app install required.
                    </p>
                    <button
                      type="button"
                      className="btn-primary btn-lg"
                      onClick={() => setNewVisitOpen(true)}
                    >
                      <Icon n="plus" s={17} />
                      Create New Site Visit
                    </button>
                  </div>
                ) : !session ? (
                  <div className="lobby-card">
                    <div className="lobby-header">
                      <div className="lobby-icon-ring">
                        <Icon n="video" s={26} />
                      </div>
                      <div>
                        <div className="lobby-kicker">REMOTE VIDEO CALL STUDIO</div>
                        <h2>{activeVisitTitle}</h2>
                        {visitMeta.siteAddress ? (
                          <div className="lobby-addr">
                            <Icon n="pin" s={13} />
                            <span>{visitMeta.siteAddress}</span>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <p className="lobby-desc">
                      Generate a secure one-tap invite link &amp; QR code. The homeowner opens it in
                      their mobile browser, streams live video, and snaps AI-analyzed photos straight
                      into your Reonic checklist.
                    </p>

                    <div className="lobby-actions">
                      <button
                        type="button"
                        className="btn-primary btn-lg"
                        disabled={sessionLoading}
                        onClick={() => handleCreateSession()}
                      >
                        <Icon n="qr" s={17} />
                        {sessionLoading ? "Creating Session…" : "Start Video Call & Create Invite"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="lobby-card lobby-invite-ready">
                    <div className="lobby-invite-grid">
                      {/* Left: QR code */}
                      <div className="qr-panel">
                        {qrDataUrl ? (
                          <img src={qrDataUrl} alt="Scan to join remote inspection" className="qr-img" />
                        ) : (
                          <div className="qr-placeholder">
                            <Icon n="qr" s={48} />
                          </div>
                        )}
                        <span className="qr-caption">Scan with homeowner&apos;s phone</span>
                      </div>

                      {/* Right: Details, Copy, Open Guest, SMS */}
                      <div className="invite-details">
                        <div className="invite-status-row">
                          <span className="waiting-pill">
                            <span className="waiting-dot" />
                            {guestJoined ? "Connecting homeowner stream…" : "Waiting for homeowner to join"}
                          </span>
                          {session.expiresAt ? (
                            <span className="expiry-pill mono">
                              <Icon n="clock" s={12} />
                              {formatExpiry(session.expiresAt)}
                            </span>
                          ) : null}
                        </div>

                        <h3>Invite {visitMeta.customerName || "Homeowner"}</h3>

                        {joinUrl ? (
                          <>
                            <div className="join-url-box">
                              <input
                                type="text"
                                readOnly
                                value={joinUrl}
                                aria-label="Homeowner join URL"
                                onFocus={(e) => e.target.select()}
                              />
                              <button type="button" className="btn-copy" onClick={handleCopyLink}>
                                <Icon n={copiedLink ? "check" : "copy"} s={14} />
                                {copiedLink ? "Copied" : "Copy"}
                              </button>
                            </div>

                            <div className="invite-quick-row">
                              <a
                                href={joinUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="btn-emerald"
                              >
                                <Icon n="external" s={15} />
                                Open Guest View (or Demo Cam)
                              </a>
                              <button
                                type="button"
                                className="btn-ghost-dark"
                                onClick={handleRevokeSession}
                                title="Revoke link and end session"
                              >
                                <Icon n="trash" s={14} />
                                Revoke
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className="invite-quick-row">
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={sessionLoading}
                              onClick={() => handleCreateSession()}
                            >
                              <Icon n="qr" s={15} />
                              {sessionLoading ? "Generating…" : "Generate Fresh QR & Join Link"}
                            </button>
                            <button
                              type="button"
                              className="btn-ghost-dark"
                              onClick={handleRevokeSession}
                            >
                              <Icon n="trash" s={14} />
                              Revoke Old Session
                            </button>
                          </div>
                        )}

                        <form
                          className="sms-invite-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (!smsPhone.trim()) return;
                            void handleCreateSession({ toPhoneNumber: smsPhone });
                          }}
                        >
                          <label className="sms-label" htmlFor="host-sms-phone">
                            Or text the join link via SMS
                          </label>
                          <div className="sms-input-row">
                            <input
                              id="host-sms-phone"
                              type="tel"
                              placeholder="+49 170 1234567"
                              value={smsPhone}
                              onChange={(e) => setSmsPhone(e.target.value)}
                            />
                            <button
                              type="submit"
                              className="btn-blue-sm"
                              disabled={smsBusy || !smsPhone.trim()}
                            >
                              <Icon n="send" s={13} />
                              {smsBusy ? "Sending…" : "Send SMS"}
                            </button>
                          </div>
                          {smsFeedback ? <div className="sms-feedback">{smsFeedback}</div> : null}
                        </form>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          {/* Quick Shot Prompt Bar */}
          <div className="prompt-bar">
            <div className="prompt-chips-row" role="group" aria-label="Quick photo prompts">
              <span className="prompt-chips-label">
                <Icon n="camera" s={13} />
                Guide shot:
              </span>
              {shotChips.map((chip) => {
                const isSelected = activePrompt?.text === chip.text;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    className={`prompt-chip ${chip.isMissing ? "is-missing" : ""} ${isSelected ? "is-active" : ""}`}
                    disabled={!session}
                    title={chip.fullLabel || chip.text}
                    onClick={() =>
                      sendShotPrompt({
                        text: chip.text,
                        targetItemId: chip.targetItemId,
                        targetPartId: chip.targetPartId,
                      })
                    }
                  >
                    {chip.isMissing ? <span className="chip-dot" /> : null}
                    <span>{chip.label}</span>
                  </button>
                );
              })}
            </div>

            <form
              className="prompt-custom-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!customPrompt.trim()) return;
                void sendShotPrompt({ text: customPrompt.trim() });
                setCustomPrompt("");
              }}
            >
              <input
                type="text"
                className="prompt-input"
                placeholder="Ask homeowner to show a specific area (e.g., fuse box label or ceiling height)…"
                value={customPrompt}
                disabled={!session}
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
              <button
                type="submit"
                className="btn-prompt-send"
                disabled={!session || !customPrompt.trim()}
              >
                <Icon n="send" s={14} />
                <span>Send Prompt</span>
              </button>
              <button
                type="button"
                className="btn-remote-shutter"
                disabled={!session || !guestJoined}
                onClick={sendCaptureRequest}
                title="Trigger photo shutter on homeowner's phone"
              >
                <Icon n="aperture" s={15} />
                <span>Remote Snap</span>
              </button>
            </form>
          </div>

          {/* Call Control Dock */}
          <div className="call-dock" role="toolbar" aria-label="Call controls">
            <div className="dock-group">
              <button
                type="button"
                className={`dock-btn ${micOn ? "is-on" : ""}`}
                onClick={toggleHostMic}
                title={micOn ? "Mute your microphone" : "Turn on your microphone"}
              >
                <Icon n={micOn ? "mic" : "micOff"} s={18} />
                <span>{micOn ? "Mic On" : "Mic Off"}</span>
              </button>

              <button
                type="button"
                className={`dock-btn ${camOn ? "is-on" : ""}`}
                onClick={toggleHostCam}
                title={camOn ? "Turn off your camera" : "Share your camera with homeowner"}
              >
                <Icon n={camOn ? "video" : "videoOff"} s={18} />
                <span>{camOn ? "Cam On" : "Cam Off"}</span>
              </button>

              <button
                type="button"
                className="dock-btn dock-btn-snap"
                disabled={snapBusy || (!webrtcVideoReady && !showRelayImage)}
                onClick={handleHostSnap}
                title="Capture a photo directly from the live video stream"
              >
                <Icon n="camera" s={18} />
                <span>{snapBusy ? "Snapping…" : "Snap Frame"}</span>
              </button>
            </div>

            <div className="dock-group dock-group-ai">
              <div className="dock-transcript-combo">
                <button
                  type="button"
                  className={`dock-btn ${transcriptOn ? "is-live-rec" : ""}`}
                  disabled={!activeVisitId}
                  onClick={toggleLiveTranscript}
                  title="Stream live call speech into the Reonic checklist"
                >
                  <Icon n="wave" s={17} />
                  <span>{transcriptOn ? "Stop CC" : "Live Transcript"}</span>
                </button>
                {transcriptOn ? (
                  <div className="dock-subcontrols">
                    <button
                      type="button"
                      className="dock-mini-pill"
                      onClick={() =>
                        setTranscriptSpeaker((s) =>
                          s === "Consultant" ? "Homeowner" : "Consultant",
                        )
                      }
                      title="Switch active speaker label"
                    >
                      {transcriptSpeaker}
                    </button>
                    <button
                      type="button"
                      className="dock-mini-pill mono"
                      onClick={() => setTranscriptLang((l) => (l === "en" ? "de" : "en"))}
                      title="Switch transcription language"
                    >
                      {transcriptLang.toUpperCase()}
                    </button>
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                className={`dock-btn ${clipRecording ? "is-live-rec" : ""}`}
                disabled={!activeVisitId || clipUploading}
                onClick={toggleCallClipRecording}
                title="Record mixed consultant + homeowner call audio (24kHz WAV) into checklist"
              >
                <Icon n={clipRecording ? "square" : "circleDot"} s={17} />
                <span>
                  {clipUploading
                    ? "Uploading…"
                    : clipRecording
                      ? `Stop ${formatDuration(clipSeconds)}`
                      : "Record Clip"}
                </span>
              </button>
            </div>

            <div className="dock-group">
              <button
                type="button"
                className="dock-btn"
                disabled={!activeVisitId}
                onClick={() => {
                  if (!session) void handleCreateSession();
                  else setInviteModalOpen(true);
                }}
                title="Show QR code, join link, or SMS invite"
              >
                <Icon n="qr" s={17} />
                <span>Invite</span>
              </button>

              {guestJoined ? (
                <button
                  type="button"
                  className="dock-btn dock-btn-danger"
                  onClick={handleHangup}
                  title="End video call"
                >
                  <Icon n="phoneOff" s={17} />
                  <span>End Call</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* Captured Photos Filmstrip */}
          <div className={`filmstrip-wrap ${filmstripOpen ? "is-open" : "is-collapsed"}`}>
            <button
              type="button"
              className="filmstrip-toggle"
              onClick={() => setFilmstripOpen((o) => !o)}
            >
              <span className="filmstrip-title">
                <Icon n="image" s={14} />
                Captured Photos ({visitPhotos.length})
              </span>
              <Icon n={filmstripOpen ? "chevronDown" : "chevronRight"} s={15} />
            </button>

            {filmstripOpen ? (
              <div className="filmstrip-rail">
                {visitPhotos.length === 0 ? (
                  <div className="filmstrip-empty">
                    Photos snapped by the homeowner or captured from the stream appear here live.
                  </div>
                ) : (
                  visitPhotos.map((p) => {
                    const key = p.filename || p.id || p.photoId;
                    const thumbUrl = p.filename ? photoUrls[p.filename] : null;
                    const needsRetake =
                      p.status === "retake" ||
                      p.quickCheck?.ok === false ||
                      p.retake?.needed ||
                      p.qualityOk === false;
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`filmstrip-thumb ${needsRetake ? "is-retake" : ""}`}
                        onClick={() =>
                          setLightboxPhoto({
                            ...p,
                            blobUrl: thumbUrl,
                          })
                        }
                        title={p.filename || "Site photo"}
                      >
                        {thumbUrl ? (
                          <img src={thumbUrl} alt={p.filename || "Captured photo"} />
                        ) : (
                          <div className="thumb-placeholder">
                            <Icon n="image" s={18} />
                          </div>
                        )}
                        <span className={`thumb-status ${needsRetake ? "is-warn" : "is-ok"}`}>
                          {needsRetake ? "Retake" : "OK"}
                        </span>
                        <span className="thumb-name">{p.filename || "Photo"}</span>
                      </button>
                    );
                  })
                )}
              </div>
            ) : null}
          </div>
        </section>

        {/* RIGHT COLUMN — Embedded Live /onsite/ Webapp */}
        <aside
          className={`checklist-col ${panelOpen ? "" : "is-hidden-desktop"}`}
          aria-label="Embedded Reonic Live Site Visit Checklist"
        >
          <div className="checklist-header">
            <div className="checklist-header-title">
              <span className="live-emerald-dot" />
              <span>Live Checklist · Reonic On-Site</span>
            </div>
            <div className="checklist-header-actions">
              {onsiteIframeUrl ? (
                <a
                  href={onsiteIframeUrl.replace("&embed=1", "")}
                  target="_blank"
                  rel="noreferrer"
                  className="icon-link-sm"
                  title="Open checklist in new tab"
                >
                  <Icon n="external" s={14} />
                </a>
              ) : null}
            </div>
          </div>

          {onsiteIframeUrl ? (
            <iframe
              ref={iframeRef}
              key={`${activeVisitId}-${user}`}
              src={onsiteIframeUrl}
              title="Live Site Visit Checklist"
              className="onsite-iframe"
              allow="microphone; camera"
            />
          ) : (
            <div className="checklist-empty">
              <Icon n="list" s={28} />
              <p>Select or create a visit to load the live Reonic AI checklist.</p>
            </div>
          )}
        </aside>
      </main>

      {/* Invite / QR Modal (for opening mid-call) */}
      {inviteModalOpen && session ? (
        <div className="modal-backdrop" onClick={() => setInviteModalOpen(false)}>
          <div className="modal-card modal-invite" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Homeowner Video Call Invite</h3>
              <button
                type="button"
                className="modal-close"
                onClick={() => setInviteModalOpen(false)}
                aria-label="Close"
              >
                <Icon n="x" s={18} />
              </button>
            </div>
            <div className="modal-body">
              <div className="modal-qr-row">
                {qrDataUrl ? <img src={qrDataUrl} alt="Join QR Code" className="qr-img-sm" /> : null}
                <div className="modal-qr-info">
                  <p>
                    Share this link or scan the QR code on the homeowner&apos;s phone. No login or app
                    download needed.
                  </p>
                  {joinUrl ? (
                    <>
                      <div className="join-url-box join-url-box-light">
                        <input
                          type="text"
                          readOnly
                          value={joinUrl}
                          onFocus={(e) => e.target.select()}
                        />
                        <button type="button" className="btn-copy-light" onClick={handleCopyLink}>
                          <Icon n={copiedLink ? "check" : "copy"} s={14} />
                          {copiedLink ? "Copied" : "Copy"}
                        </button>
                      </div>
                      <div className="modal-invite-btns">
                        <a href={joinUrl} target="_blank" rel="noreferrer" className="btn-primary">
                          <Icon n="external" s={14} />
                          Open Guest View
                        </a>
                        <button
                          type="button"
                          className="btn-danger-outline"
                          onClick={handleRevokeSession}
                        >
                          <Icon n="trash" s={14} />
                          Revoke &amp; Reset
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="modal-invite-btns">
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={sessionLoading}
                        onClick={() => handleCreateSession()}
                      >
                        <Icon n="qr" s={14} />
                        {sessionLoading ? "Generating…" : "Generate Fresh Invite Link"}
                      </button>
                      <button
                        type="button"
                        className="btn-danger-outline"
                        onClick={handleRevokeSession}
                      >
                        <Icon n="trash" s={14} />
                        Revoke Session
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <form
                className="sms-modal-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!smsPhone.trim()) return;
                  void handleCreateSession({ toPhoneNumber: smsPhone });
                }}
              >
                <label htmlFor="modal-sms-phone">Send new invite link via SMS</label>
                <div className="sms-modal-row">
                  <input
                    id="modal-sms-phone"
                    type="tel"
                    placeholder="+49 170 1234567"
                    value={smsPhone}
                    onChange={(e) => setSmsPhone(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={smsBusy || !smsPhone.trim()}
                  >
                    <Icon n="send" s={14} />
                    {smsBusy ? "Sending…" : "Send SMS"}
                  </button>
                </div>
                {smsFeedback ? <div className="sms-feedback-light">{smsFeedback}</div> : null}
              </form>
            </div>
          </div>
        </div>
      ) : null}

      {/* New Visit Modal */}
      {newVisitOpen ? (
        <div className="modal-backdrop" onClick={() => setNewVisitOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>New Remote Video Site Visit</h3>
              <button
                type="button"
                className="modal-close"
                onClick={() => setNewVisitOpen(false)}
                aria-label="Close"
              >
                <Icon n="x" s={18} />
              </button>
            </div>
            <form className="modal-body form-stack" onSubmit={handleCreateVisitSubmit}>
              {nvError ? <div className="form-error">{nvError}</div> : null}
              <label className="field">
                <span>Customer Name *</span>
                <input
                  type="text"
                  required
                  placeholder="e.g. Familie Müller"
                  value={nvCustomer}
                  onChange={(e) => setNvCustomer(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Site Address</span>
                <input
                  type="text"
                  placeholder="e.g. Sonnenweg 14, 86150 Augsburg"
                  value={nvAddress}
                  onChange={(e) => setNvAddress(e.target.value)}
                />
              </label>
              <div className="field-row">
                <label className="field">
                  <span>Phone (for SMS invite)</span>
                  <input
                    type="tel"
                    placeholder="+49 170 1234567"
                    value={nvPhone}
                    onChange={(e) => setNvPhone(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span>Email</span>
                  <input
                    type="email"
                    placeholder="customer@example.com"
                    value={nvEmail}
                    onChange={(e) => setNvEmail(e.target.value)}
                  />
                </label>
              </div>
              <div className="field">
                <span>Project Scope</span>
                <div className="tag-picker">
                  {PROJECT_TAGS.map((tag) => {
                    const active = nvTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`tag-chip ${active ? "is-selected" : ""}`}
                        onClick={() =>
                          setNvTags((prev) =>
                            prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
                          )
                        }
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={nvConsent}
                  onChange={(e) => setNvConsent(e.target.checked)}
                />
                <span>Homeowner consented to remote photo &amp; interview capture</span>
              </label>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setNewVisitOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={nvBusy}>
                  <Icon n="video" s={15} />
                  {nvBusy ? "Creating…" : "Create Visit & Call Link"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Photo Lightbox Modal */}
      {lightboxPhoto ? (
        <div className="modal-backdrop" onClick={() => setLightboxPhoto(null)}>
          <div className="lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-header">
              <span>{lightboxPhoto.filename || "Site Photo"}</span>
              <button
                type="button"
                className="modal-close"
                onClick={() => setLightboxPhoto(null)}
                aria-label="Close"
              >
                <Icon n="x" s={18} />
              </button>
            </div>
            <div className="lightbox-body">
              {(lightboxPhoto.filename && photoUrls[lightboxPhoto.filename]) ||
              lightboxPhoto.blobUrl ? (
                <img
                  src={
                    (lightboxPhoto.filename && photoUrls[lightboxPhoto.filename]) ||
                    lightboxPhoto.blobUrl
                  }
                  alt={lightboxPhoto.filename || "Site photo"}
                />
              ) : (
                <div className="lightbox-empty">Image preview loading…</div>
              )}
            </div>
            {lightboxPhoto.retake?.message || lightboxPhoto.quickCheck?.message ? (
              <div className="lightbox-caption">
                {lightboxPhoto.retake?.message || lightboxPhoto.quickCheck?.message}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 2FA Sign-In Modal */}
      {authModalOpen ? (
        <div className="modal-backdrop">
          <div className="modal-card modal-sm">
            <div className="modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <ReonicMark size={22} variant="dark" />
                <h3>Sign In to Reonic Studio</h3>
              </div>
            </div>
            {authStep === "start" ? (
              <form className="modal-body form-stack" onSubmit={handleStart2fa}>
                {authError ? <div className="form-error">{authError}</div> : null}
                <label className="field">
                  <span>Consultant ID</span>
                  <input
                    type="text"
                    required
                    value={authUserInput}
                    onChange={(e) => setAuthUserInput(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span>Phone Number (optional)</span>
                  <input
                    type="tel"
                    placeholder="+49 …"
                    value={authPhone}
                    onChange={(e) => setAuthPhone(e.target.value)}
                  />
                </label>
                <button type="submit" className="btn-primary" disabled={authBusy}>
                  {authBusy ? "Sending code…" : "Send Verification Code"}
                </button>
              </form>
            ) : (
              <form className="modal-body form-stack" onSubmit={handleVerify2fa}>
                {authError ? <div className="form-error">{authError}</div> : null}
                <label className="field">
                  <span>6-Digit Verification Code</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    placeholder="123456"
                    value={authCode}
                    onChange={(e) => setAuthCode(e.target.value)}
                  />
                </label>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setAuthStep("start")}
                  >
                    Back
                  </button>
                  <button type="submit" className="btn-primary" disabled={authBusy}>
                    {authBusy ? "Verifying…" : "Verify & Continue"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}

      {/* Toast Notification */}
      {toast ? (
        <div className={`host-toast toast-${toast.tone}`} role="status" aria-live="polite">
          <Icon
            n={
              toast.tone === "ok"
                ? "checkCircle"
                : toast.tone === "error" || toast.tone === "warn"
                  ? "alert"
                  : "spark"
            }
            s={16}
          />
          <span>{toast.text}</span>
          <button
            type="button"
            className="toast-close"
            onClick={() => setToast(null)}
            aria-label="Dismiss"
          >
            <Icon n="x" s={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
