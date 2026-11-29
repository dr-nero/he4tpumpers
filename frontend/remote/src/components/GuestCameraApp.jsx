import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INITIAL_CONFIG, createGuestApi } from "../api.js";
import { Icon, ReonicMark } from "../icons.jsx";
import {
  DEMO_SCENES,
  capturePreviewDataUrl,
  captureVideoFrameAsFile,
  createDemoWalkthroughCamera,
  createGuestRtcPeer,
  openGuestCamera,
  setVideoTrackTorch,
  stopMediaStream,
} from "../rtcEngine.js";

export function GuestCameraApp() {
  const token = INITIAL_CONFIG.token;
  const api = useMemo(() => (token ? createGuestApi(token) : null), [token]);

  // Phases: loading | error | prejoin | live | ended
  const [phase, setPhase] = useState(token ? "loading" : "error");
  const [errorInfo, setErrorInfo] = useState(
    token
      ? null
      : {
          title: "Invalid Inspection Link",
          message: "This remote inspection link is missing a valid session token.",
        },
  );
  const [info, setInfo] = useState(null);

  // Camera & Demo Cam state
  const [cameraMode, setCameraMode] = useState("real"); // real | demo
  const [facingMode, setFacingMode] = useState("environment");
  const [demoSceneIndex, setDemoSceneIndex] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [micAvailable, setMicAvailable] = useState(true);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [permError, setPermError] = useState("");

  // Signaling, WebRTC & Relay state
  const [sseStatus, setSseStatus] = useState("idle");
  const [rtcState, setRtcState] = useState("new");
  const [remoteStream, setRemoteStream] = useState(null);
  const [hostCamSignal, setHostCamSignal] = useState(null); // null | boolean (from host_state)
  const [remoteTrackHasVideo, setRemoteTrackHasVideo] = useState(false);
  const hostCamOn = hostCamSignal === false ? false : remoteTrackHasVideo;
  const [activePrompt, setActivePrompt] = useState(null); // { text, targetItemId, targetPartId }

  // Capture & Upload feedback
  const [shutterFlash, setShutterFlash] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [lastSnapResult, setLastSnapResult] = useState(null); // { ok, message, thumbUrl, filename }
  const [photosUploaded, setPhotosUploaded] = useState(0);
  const [maxPhotos, setMaxPhotos] = useState(25);

  // Guest Quick Note popover
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteSending, setNoteSending] = useState(false);

  // Toast
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const lastSnapThumbRef = useRef(null);
  const mountedRef = useRef(true);

  // Refs
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const fileInputRef = useRef(null);
  const localStreamRef = useRef(null);
  const demoCamRef = useRef(null);
  const rtcPeerRef = useRef(null);
  const sseUnsubRef = useRef(null);
  const relayTimerRef = useRef(null);
  const relayInFlightRef = useRef(false);
  const snapCounterRef = useRef(0);
  const rtcStateRef = useRef(rtcState);
  rtcStateRef.current = rtcState;
  const cameraModeRef = useRef(cameraMode);
  cameraModeRef.current = cameraMode;
  const facingModeRef = useRef(facingMode);
  facingModeRef.current = facingMode;
  const activePromptRef = useRef(activePrompt);
  activePromptRef.current = activePrompt;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const uploadingRef = useRef(uploading);
  uploadingRef.current = uploading;

  const showToast = useCallback((text, tone = "info", durationMs = 3600) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ text, tone, id: Date.now() });
    toastTimerRef.current = setTimeout(() => setToast(null), durationMs);
  }, []);

  // Load session info on mount
  const fetchSessionInfo = useCallback(async () => {
    if (!api) return;
    try {
      const data = await api.getInfo();
      setInfo(data);
      setPhotosUploaded(data?.photosUploaded ?? 0);
      setMaxPhotos(data?.maxPhotos ?? 25);
      if (data?.activePrompt) {
        setActivePrompt({
          text: data.activePrompt,
          targetItemId: data.activeTargetItemId,
          targetPartId: data.activeTargetPartId,
        });
      }
      if (data?.status === "revoked" || data?.status === "expired" || data?.status === "ended") {
        setErrorInfo({
          title:
            data.status === "revoked"
              ? "Inspection Link Revoked"
              : data.status === "expired"
                ? "Inspection Link Expired"
                : "Inspection Session Ended",
          message: `Please ask ${data.consultantName || "your Reonic consultant"} to send you a fresh video call link.`,
          consultantName: data.consultantName,
        });
        setPhase("error");
      } else {
        setPhase((prev) => (prev === "loading" ? "prejoin" : prev));
      }
    } catch (err) {
      const status = err?.status;
      let title = "Link Unavailable";
      let message = err?.message || "This remote inspection link is no longer valid.";
      if (status === 410) {
        title = "Inspection Link Expired";
        message = "This secure video call link has expired or been closed by your consultant.";
      } else if (status === 404) {
        title = "Inspection Link Not Found";
        message = "Please check the link from your consultant or ask them for a new invite.";
      }
      setErrorInfo({ title, message });
      setPhase("error");
    }
  }, [api]);

  useEffect(() => {
    void fetchSessionInfo();
  }, [fetchSessionInfo]);

  const revokeLastSnapThumb = useCallback(() => {
    if (lastSnapThumbRef.current) {
      try {
        URL.revokeObjectURL(lastSnapThumbRef.current);
      } catch {
        // ignore
      }
      lastSnapThumbRef.current = null;
    }
  }, []);

  const dismissLastSnapResult = useCallback(() => {
    revokeLastSnapThumb();
    setLastSnapResult(null);
  }, [revokeLastSnapThumb]);

  // Stop all media, WebRTC, relay, SSE cleanly
  const teardownCall = useCallback(() => {
    if (relayTimerRef.current !== null) {
      clearInterval(relayTimerRef.current);
      relayTimerRef.current = null;
    }
    if (sseUnsubRef.current) {
      sseUnsubRef.current();
      sseUnsubRef.current = null;
    }
    if (rtcPeerRef.current) {
      rtcPeerRef.current.close();
      rtcPeerRef.current = null;
    }
    if (demoCamRef.current) {
      demoCamRef.current.stop();
      demoCamRef.current = null;
    }
    stopMediaStream(localStreamRef.current);
    localStreamRef.current = null;
    setRemoteStream(null);
    setHostCamSignal(null);
    setRemoteTrackHasVideo(false);
    setRtcState("new");
    setSseStatus("idle");
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      teardownCall();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      revokeLastSnapThumb();
    };
  }, [teardownCall, revokeLastSnapThumb]);

  // Upload a captured photo File to /public/remote/:token/photos
  const uploadCapturedFile = useCallback(
    async (file, { captionOverride } = {}) => {
      if (!api || !file || uploadingRef.current) return;
      setUploading(true);
      uploadingRef.current = true;
      setShutterFlash(true);
      try {
        navigator.vibrate?.(35);
      } catch {
        // ignore
      }
      setTimeout(() => setShutterFlash(false), 200);

      const previewThumb = URL.createObjectURL(file);
      const curPrompt = activePromptRef.current;
      const caption =
        captionOverride ||
        curPrompt?.text ||
        (cameraModeRef.current === "demo"
          ? DEMO_SCENES[demoCamRef.current?.getSceneIndex() ?? 0]?.label
          : undefined);

      try {
        const res = await api.uploadPhoto(file, {
          filename: file.name,
          caption,
          targetItemId: curPrompt?.targetItemId,
          targetPartId: curPrompt?.targetPartId,
        });

        const uploadedPhoto = res?.photos?.[0] || {};
        const quickCheck = uploadedPhoto.quickCheck || { ok: true };
        if (typeof res?.photosUploaded === "number") {
          setPhotosUploaded(res.photosUploaded);
        } else {
          setPhotosUploaded((n) => n + 1);
        }
        if (typeof res?.maxPhotos === "number") {
          setMaxPhotos(res.maxPhotos);
        }

        if (!mountedRef.current) {
          URL.revokeObjectURL(previewThumb);
          return;
        }

        revokeLastSnapThumb();
        lastSnapThumbRef.current = previewThumb;
        setLastSnapResult({
          ok: quickCheck.ok !== false,
          message:
            quickCheck.ok === false
              ? quickCheck.message || "Photo looks blurry or has glare — please retake."
              : "Sharp photo accepted & sent to consultant!",
          thumbUrl: previewThumb,
          filename: uploadedPhoto.filename || file.name,
          at: Date.now(),
        });
      } catch (err) {
        URL.revokeObjectURL(previewThumb);
        if (mountedRef.current) {
          showToast(err?.message || "Photo upload failed — please try again.", "error", 4500);
        }
      } finally {
        if (mountedRef.current) {
          setUploading(false);
        }
        uploadingRef.current = false;
      }
    },
    [api, showToast, revokeLastSnapThumb],
  );

  // Shutter Snap Action (handles BOTH Real Camera & Clean HUD-free Demo Walkthrough Cam)
  const handleShutterSnap = useCallback(async () => {
    if (uploadingRef.current) return;
    if (photosUploaded >= maxPhotos) {
      showToast(`Photo limit reached (${maxPhotos}/${maxPhotos}).`, "warn");
      return;
    }
    snapCounterRef.current += 1;
    const snapNum = snapCounterRef.current;

    try {
      if (cameraModeRef.current === "demo" && demoCamRef.current) {
        const cleanFile = await demoCamRef.current.captureCleanPhotoFile(snapNum);
        await uploadCapturedFile(cleanFile);
      } else if (localVideoRef.current) {
        const file = await captureVideoFrameAsFile(
          localVideoRef.current,
          `remote_snap_${snapNum}.jpg`,
          1920,
          0.9,
        );
        await uploadCapturedFile(file);
      } else {
        throw new Error("Camera is not ready yet.");
      }
    } catch (err) {
      showToast(err?.message || "Could not capture photo.", "error");
    }
  }, [photosUploaded, maxPhotos, uploadCapturedFile, showToast]);

  // Keep a ref to latest handleShutterSnap for SSE capture_request
  const shutterSnapRef = useRef(handleShutterSnap);
  shutterSnapRef.current = handleShutterSnap;

  // Start firewall-proof fallback relay frame loop (runs automatically whenever WebRTC !== connected)
  const ensureRelayLoop = useCallback(() => {
    if (relayTimerRef.current !== null) return;
    relayTimerRef.current = setInterval(() => {
      if (phaseRef.current !== "live") return;
      if (rtcStateRef.current === "connected") return;
      if (relayInFlightRef.current || !api) return;

      let frame = null;
      if (cameraModeRef.current === "demo" && demoCamRef.current) {
        frame = demoCamRef.current.getPreviewDataUrl();
      } else if (localVideoRef.current) {
        frame = capturePreviewDataUrl(localVideoRef.current, 480, 0.62);
      }
      if (!frame || !frame.dataUrl) return;

      relayInFlightRef.current = true;
      api
        .postFrame({
          dataUrl: frame.dataUrl,
          width: frame.width,
          height: frame.height,
          facingMode: cameraModeRef.current === "demo" ? "demo" : facingModeRef.current,
        })
        .catch(() => {})
        .finally(() => {
          relayInFlightRef.current = false;
        });
    }, 450);
  }, [api]);

  // Connect SSE + WebRTC after camera or demo stream is ready
  const startSignalingAndRtc = useCallback(
    async ({ stream, mode, sceneLabel }) => {
      if (!api) return;
      const videoTrack = stream?.getVideoTracks()[0] || null;
      const audioTrack = stream?.getAudioTracks()[0] || null;

      const peer = createGuestRtcPeer({
        iceServers: info?.iceServers,
        sendSignal: (kind, payload) => api.sendGuestSignal(kind, payload),
        onRemoteStream: (rStream) => {
          setRemoteStream(rStream);
        },
        onRemoteTrackState: ({ hasVideo }) => {
          setRemoteTrackHasVideo(Boolean(hasVideo));
        },
        onConnectionState: (st) => {
          setRtcState(st);
          if (st === "closed" || st === "failed") {
            setRemoteTrackHasVideo(false);
          }
        },
        onError: () => {
          // Relay fallback seamlessly keeps video flowing
        },
      });
      await peer.setLocalTracks({ video: videoTrack, audio: audioTrack });
      rtcPeerRef.current = peer;

      let sentInitialJoin = false;

      const announceJoin = () => {
        void api
          .sendGuestSignal("guest_joined", {
            mode: cameraModeRef.current,
            facingMode: cameraModeRef.current === "demo" ? "demo" : facingModeRef.current,
            ...(sceneLabel ? { sceneLabel } : {}),
            hasAudio: Boolean(localStreamRef.current?.getAudioTracks()[0]),
          })
          .catch(() => {});
      };

      const unsub = api.subscribeGuestEvents({
        initialAfter: "latest",
        onStatus: (st) => {
          setSseStatus(st);
          if (st === "connected") {
            if (!sentInitialJoin || rtcStateRef.current !== "connected") {
              sentInitialJoin = true;
              announceJoin();
            }
          }
        },
        onSession: (data) => {
          if (!data || typeof data !== "object") return;
          if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
            peer.setIceServers(data.iceServers);
          }
          if (typeof data.photosUploaded === "number") setPhotosUploaded(data.photosUploaded);
          if (typeof data.maxPhotos === "number") setMaxPhotos(data.maxPhotos);
          if (data.status === "revoked" || data.status === "expired") {
            teardownCall();
            setErrorInfo({
              title: "Session Closed",
              message: "Your consultant closed this inspection link.",
            });
            setPhase("error");
            return;
          }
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
        onSignal: (sig) => {
          if (!sig || !sig.kind) return;
          const payload = sig.payload || {};
          switch (sig.kind) {
            case "host_ready": {
              if (typeof payload.camOn === "boolean") {
                setHostCamSignal(payload.camOn);
              }
              announceJoin();
              break;
            }
            case "host_state": {
              if (typeof payload.camOn === "boolean") {
                setHostCamSignal(payload.camOn);
              }
              break;
            }
            case "offer": {
              void peer.handleOffer(payload);
              break;
            }
            case "ice": {
              void peer.handleIce(payload);
              break;
            }
            case "prompt": {
              const text = payload.text || payload.prompt || "";
              if (text) {
                setActivePrompt({
                  text,
                  targetItemId: payload.targetItemId,
                  targetPartId: payload.targetPartId,
                });
                try {
                  navigator.vibrate?.([30, 40, 30]);
                } catch {
                  // ignore
                }
              }
              break;
            }
            case "clear_prompt": {
              setActivePrompt(null);
              break;
            }
            case "capture_request": {
              if (payload.prompt) {
                setActivePrompt({
                  text: payload.prompt,
                  targetItemId: payload.targetItemId,
                  targetPartId: payload.targetPartId,
                });
              }
              showToast("Consultant triggered a photo snapshot!", "info");
              setTimeout(() => {
                void shutterSnapRef.current?.();
              }, 260);
              break;
            }
            case "hangup": {
              teardownCall();
              setPhase("ended");
              break;
            }
            case "session_ended": {
              teardownCall();
              setErrorInfo({
                title: "Session Closed",
                message: "Your consultant closed this remote inspection link.",
              });
              setPhase("error");
              break;
            }
            default:
              break;
          }
        },
        onError: (err) => {
          if (err?.status === 404 || err?.status === 410) {
            teardownCall();
            setErrorInfo({
              title: "Inspection Link Ended",
              message: "This remote video link is no longer active.",
            });
            setPhase("error");
          }
        },
      });
      sseUnsubRef.current = unsub;
      ensureRelayLoop();
    },
    [api, info?.iceServers, ensureRelayLoop, teardownCall, showToast],
  );

  // Join with Real Camera
  const handleJoinRealCamera = useCallback(async () => {
    if (joinBusy) return;
    setJoinBusy(true);
    setPermError("");
    try {
      const cam = await openGuestCamera({ facingMode: "environment", includeAudio: true });
      localStreamRef.current = cam.stream;
      setCameraMode("real");
      cameraModeRef.current = "real";
      setFacingMode(cam.facingMode);
      facingModeRef.current = cam.facingMode;
      setTorchSupported(cam.torchSupported);
      setTorchOn(false);
      setMicAvailable(Boolean(cam.audioTrack));
      setMicMuted(!cam.audioTrack);

      setPhase("live");
      phaseRef.current = "live";

      if (cam.audioDenied) {
        showToast("Joined with camera only (microphone was not granted).", "warn", 4500);
      }

      await startSignalingAndRtc({ stream: cam.stream, mode: "real" });
    } catch (err) {
      const denied = err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError";
      setPermError(
        denied
          ? "Camera access was blocked. Allow camera permission in your browser settings, or try Demo Walkthrough Cam / Upload Photo below."
          : err?.message || "Unable to open camera on this device. Try Demo Walkthrough Cam or Upload Photo below.",
      );
    } finally {
      setJoinBusy(false);
    }
  }, [joinBusy, startSignalingAndRtc, showToast]);

  // Join with Demo Walkthrough Camera
  const handleJoinDemoCamera = useCallback(async () => {
    if (joinBusy) return;
    setJoinBusy(true);
    setPermError("");
    try {
      const demo = createDemoWalkthroughCamera({
        base: INITIAL_CONFIG.base,
        initialSceneIndex: 0,
      });
      demoCamRef.current = demo;
      localStreamRef.current = demo.stream;
      setCameraMode("demo");
      cameraModeRef.current = "demo";
      setDemoSceneIndex(0);
      setTorchSupported(false);
      setTorchOn(false);
      setMicAvailable(false);
      setMicMuted(true);

      setPhase("live");
      phaseRef.current = "live";

      const scene = demo.getScene();
      await startSignalingAndRtc({
        stream: demo.stream,
        mode: "demo",
        sceneLabel: `Demo Cam · ${scene.label}`,
      });
      showToast("Demo Walkthrough Cam live! Switch scenes below & snap photos.", "ok", 4200);
    } catch (err) {
      setPermError(err?.message || "Could not start Demo Walkthrough Cam.");
    } finally {
      setJoinBusy(false);
    }
  }, [joinBusy, startSignalingAndRtc, showToast]);

  // Attach local stream whenever live video element mounts or camera switches
  useEffect(() => {
    if (phase !== "live") return;
    const el = localVideoRef.current;
    if (!el || !localStreamRef.current) return;
    el.srcObject = localStreamRef.current;
    el.play().catch(() => {});
  }, [phase, cameraMode, facingMode]);

  // Attach remote consultant video/audio stream
  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    if (!remoteStream) {
      el.srcObject = null;
      return;
    }
    el.srcObject = remoteStream;
    el.play().catch(() => {});
  }, [remoteStream]);

  // Switch camera facingMode (environment <-> user) seamlessly via replaceTrack
  const handleFlipCamera = useCallback(async () => {
    if (cameraModeRef.current !== "real") return;
    const nextFacing = facingModeRef.current === "environment" ? "user" : "environment";
    try {
      const cam = await openGuestCamera({ facingMode: nextFacing, includeAudio: false });
      const newVideoTrack = cam.videoTrack;
      if (!newVideoTrack) throw new Error("Could not switch camera.");

      const existing = localStreamRef.current;
      const oldVideoTracks = existing ? existing.getVideoTracks() : [];
      const existingAudioTracks = existing ? existing.getAudioTracks() : [];

      const nextStream = new MediaStream([newVideoTrack, ...existingAudioTracks]);
      localStreamRef.current = nextStream;

      // Replace video track in live WebRTC connection without dropping call
      await rtcPeerRef.current?.setLocalTracks({ video: newVideoTrack });

      for (const oldTr of oldVideoTracks) {
        try {
          oldTr.stop();
        } catch {
          // ignore
        }
      }

      setFacingMode(nextFacing);
      facingModeRef.current = nextFacing;
      setTorchSupported(cam.torchSupported);
      setTorchOn(false);

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = nextStream;
        localVideoRef.current.play().catch(() => {});
      }

      void api
        ?.sendGuestSignal("guest_state", {
          mode: "real",
          facingMode: nextFacing,
          sceneLabel: nextFacing === "user" ? "Front Camera" : "Rear Camera",
        })
        .catch(() => {});
    } catch (err) {
      showToast(err?.message || "Could not flip camera on this device.", "warn");
    }
  }, [api, showToast]);

  // Toggle between Real Camera <-> Demo Walkthrough Cam mid-call
  const handleSwitchModeMidCall = useCallback(async () => {
    if (cameraModeRef.current === "real") {
      // Switch to Demo Walkthrough Cam
      const demo = createDemoWalkthroughCamera({
        base: INITIAL_CONFIG.base,
        initialSceneIndex: demoSceneIndex,
      });
      const newVideoTrack = demo.stream?.getVideoTracks()[0] || null;
      const existingAudioTracks = localStreamRef.current?.getAudioTracks() || [];
      const oldVideoTracks = localStreamRef.current?.getVideoTracks() || [];

      demoCamRef.current = demo;
      const nextStream = new MediaStream(
        [newVideoTrack, ...existingAudioTracks].filter(Boolean),
      );
      localStreamRef.current = nextStream;
      await rtcPeerRef.current?.setLocalTracks({ video: newVideoTrack });
      for (const tr of oldVideoTracks) {
        try {
          tr.stop();
        } catch {
          // ignore
        }
      }
      setCameraMode("demo");
      cameraModeRef.current = "demo";
      setTorchSupported(false);
      setTorchOn(false);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = nextStream;
        localVideoRef.current.play().catch(() => {});
      }
      const scene = demo.getScene();
      void api
        ?.sendGuestSignal("guest_state", {
          mode: "demo",
          sceneLabel: `Demo Cam · ${scene.label}`,
        })
        .catch(() => {});
    } else {
      // Switch back to Real Camera
      try {
        const cam = await openGuestCamera({ facingMode: "environment", includeAudio: false });
        const newVideoTrack = cam.videoTrack;
        if (!newVideoTrack) throw new Error("Real camera unavailable.");
        const existingAudioTracks = localStreamRef.current?.getAudioTracks() || [];

        if (demoCamRef.current) {
          demoCamRef.current.stop();
          demoCamRef.current = null;
        }
        const nextStream = new MediaStream([newVideoTrack, ...existingAudioTracks]);
        localStreamRef.current = nextStream;
        await rtcPeerRef.current?.setLocalTracks({ video: newVideoTrack });

        setCameraMode("real");
        cameraModeRef.current = "real";
        setFacingMode("environment");
        facingModeRef.current = "environment";
        setTorchSupported(cam.torchSupported);
        setTorchOn(false);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = nextStream;
          localVideoRef.current.play().catch(() => {});
        }
        void api
          ?.sendGuestSignal("guest_state", { mode: "real", sceneLabel: "Rear Camera" })
          .catch(() => {});
      } catch (err) {
        showToast(err?.message || "Real camera unavailable — staying in Demo Cam.", "warn");
      }
    }
  }, [api, demoSceneIndex, showToast]);

  // Select Demo Scene
  const handleSelectDemoScene = useCallback(
    (idx) => {
      setDemoSceneIndex(idx);
      if (demoCamRef.current) {
        demoCamRef.current.setSceneIndex(idx);
        const scene = DEMO_SCENES[idx];
        if (scene) {
          void api
            ?.sendGuestSignal("guest_state", {
              mode: "demo",
              sceneLabel: `Demo Cam · ${scene.label}`,
            })
            .catch(() => {});
        }
      }
    },
    [api],
  );

  // Toggle Mic Mute
  const handleToggleMic = useCallback(() => {
    const audioTrack = localStreamRef.current?.getAudioTracks()[0];
    if (!audioTrack) {
      showToast("Microphone is not active in this mode.", "info");
      return;
    }
    const nextMuted = !micMuted;
    audioTrack.enabled = !nextMuted;
    setMicMuted(nextMuted);
  }, [micMuted, showToast]);

  // Toggle Torch / Flashlight
  const handleToggleTorch = useCallback(async () => {
    const videoTrack = localStreamRef.current?.getVideoTracks()[0];
    if (!videoTrack || !torchSupported) return;
    const next = !torchOn;
    const ok = await setVideoTrackTorch(videoTrack, next);
    if (ok) setTorchOn(next);
  }, [torchSupported, torchOn]);

  // File Picker Photo Upload Fallback
  const handleFileInputChange = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      await uploadCapturedFile(file);
    },
    [uploadCapturedFile],
  );

  // Send Quick Note to Consultant
  const handleSendNote = useCallback(
    async (e) => {
      e.preventDefault();
      if (!api || !noteText.trim() || noteSending) return;
      setNoteSending(true);
      try {
        await api.sendGuestSignal("guest_note", { text: noteText.trim() });
        setNoteText("");
        setNoteOpen(false);
        showToast("Note sent to your consultant!", "ok");
      } catch (err) {
        showToast(err?.message || "Failed to send note.", "error");
      } finally {
        setNoteSending(false);
      }
    },
    [api, noteText, noteSending, showToast],
  );

  // Leave Call
  const handleLeaveCall = useCallback(async () => {
    if (api) {
      await api.sendGuestSignal("hangup", { reason: "guest_left" }).catch(() => {});
    }
    teardownCall();
    setPhase("ended");
  }, [api, teardownCall]);

  // =========================================================================
  // RENDER PHASES
  // =========================================================================

  if (phase === "loading") {
    return (
      <div className="guest-shell guest-center">
        <div className="guest-card">
          <div className="guest-brand-row">
            <ReonicMark size={30} variant="dark" />
            <span className="guest-brand-title">Reonic</span>
          </div>
          <div className="spinner-ring" aria-label="Loading" />
          <p className="guest-muted">Connecting to your live inspection session…</p>
        </div>
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="guest-shell guest-center">
        <div className="guest-card guest-error-card">
          <div className="guest-brand-row">
            <ReonicMark size={30} variant="dark" />
            <span className="guest-brand-title">Reonic</span>
          </div>
          <div className="error-icon-circle">
            <Icon n="alert" s={28} />
          </div>
          <h1>{errorInfo?.title || "Link Unavailable"}</h1>
          <p className="guest-muted">
            {errorInfo?.message || "This remote inspection link is no longer active."}
          </p>
          <button
            type="button"
            className="btn-secondary guest-full-btn"
            onClick={() => {
              setPhase("loading");
              void fetchSessionInfo();
            }}
          >
            <Icon n="refresh" s={15} />
            Check Link Again
          </button>
        </div>
      </div>
    );
  }

  if (phase === "ended") {
    return (
      <div className="guest-shell guest-center">
        <div className="guest-card guest-ended-card">
          <div className="guest-brand-row">
            <ReonicMark size={30} variant="dark" />
            <span className="guest-brand-title">Reonic</span>
          </div>
          <div className="ok-icon-circle">
            <Icon n="checkCircle" s={30} />
          </div>
          <h1>Thank You for Joining!</h1>
          <p className="guest-muted">
            Your live video walkthrough with{" "}
            <strong>{info?.consultantName || "your Reonic consultant"}</strong> has ended.
          </p>
          <div className="ended-stat-box">
            <span className="mono">{photosUploaded}</span>
            <span>{photosUploaded === 1 ? "site photo shared" : "site photos shared"}</span>
          </div>
          <button
            type="button"
            className="btn-primary guest-full-btn"
            onClick={() => {
              setPhase("prejoin");
              void fetchSessionInfo();
            }}
          >
            <Icon n="video" s={16} />
            Rejoin Video Call
          </button>
        </div>
      </div>
    );
  }

  if (phase === "prejoin") {
    const tags = Array.isArray(info?.projectTags) ? info.projectTags : [];
    return (
      <div className="guest-shell guest-prejoin">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png"
          capture="environment"
          className="sr-only"
          onChange={handleFileInputChange}
        />

        <div className="prejoin-card">
          <div className="prejoin-top">
            <div className="guest-brand-row">
              <ReonicMark size={32} variant="dark" />
              <div>
                <div className="guest-brand-title">Reonic</div>
                <div className="guest-brand-sub">Live Video Site Inspection</div>
              </div>
            </div>
            <span className="secure-pill">
              <Icon n="lock" s={12} />
              Secure Link
            </span>
          </div>

          <div className="prejoin-hero">
            <h1>Ready for your quick home walkthrough?</h1>
            <p>
              <strong>{info?.consultantName || "Your Reonic consultant"}</strong> will guide you
              live using your rear camera to capture everything needed for your quote — no app
              install required.
            </p>
          </div>

          <div className="prejoin-meta">
            {info?.customerName ? (
              <div className="prejoin-meta-row">
                <Icon n="user" s={15} />
                <span>{info.customerName}</span>
              </div>
            ) : null}
            {info?.siteAddress ? (
              <div className="prejoin-meta-row">
                <Icon n="pin" s={15} />
                <span>{info.siteAddress}</span>
              </div>
            ) : null}
            <div className="prejoin-meta-row">
              <Icon n="camera" s={15} />
              <span>
                Up to {maxPhotos} guided site photos ({photosUploaded} uploaded so far)
              </span>
            </div>
            {tags.length > 0 ? (
              <div className="prejoin-tags">
                {tags.map((t) => (
                  <span key={t} className="prejoin-tag">
                    {t}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          {permError ? (
            <div className="perm-error-box" role="alert">
              <Icon n="alert" s={16} />
              <span>{permError}</span>
            </div>
          ) : null}

          <div className="prejoin-actions">
            <button
              type="button"
              className="btn-join-primary"
              disabled={joinBusy}
              onClick={handleJoinRealCamera}
            >
              <Icon n="video" s={20} />
              <span>{joinBusy ? "Opening Camera…" : "Join Live Video Call"}</span>
            </button>

            <button
              type="button"
              className="btn-join-demo"
              disabled={joinBusy}
              onClick={handleJoinDemoCamera}
            >
              <Icon n="spark" s={17} />
              <span>Use Demo Walkthrough Cam</span>
            </button>

            <button
              type="button"
              className="btn-join-upload"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon n="upload" s={15} />
              <span>{uploading ? "Uploading photo…" : "Or upload a photo without video"}</span>
            </button>
          </div>

          {lastSnapResult ? (
            <div className={`prejoin-upload-toast ${lastSnapResult.ok ? "is-ok" : "is-warn"}`}>
              <Icon n={lastSnapResult.ok ? "checkCircle" : "alert"} s={15} />
              <span>{lastSnapResult.message}</span>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // =========================================================================
  // PHASE === "live" — Fullscreen 100dvh Mobile Camera Viewfinder
  // =========================================================================
  const isHdLive = rtcState === "connected";
  const connectionText =
    sseStatus === "reconnecting"
      ? "Reconnecting…"
      : isHdLive
        ? "HD Video"
        : "Relay Mode";

  return (
    <div className="guest-live-root">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png"
        capture="environment"
        className="sr-only"
        onChange={handleFileInputChange}
      />

      {/* Fullscreen Live Camera / Demo Canvas Stream */}
      <video
        ref={localVideoRef}
        className={`guest-viewfinder-video ${cameraMode === "real" && facingMode === "user" ? "is-mirrored" : ""}`}
        autoPlay
        muted
        playsInline
      />

      {/* Subtle Viewfinder Framing Corners (real camera mode) */}
      {cameraMode === "real" ? (
        <div className="vf-guides" aria-hidden="true">
          <span className="vf-c vf-tl" />
          <span className="vf-c vf-tr" />
          <span className="vf-c vf-bl" />
          <span className="vf-c vf-br" />
        </div>
      ) : null}

      {/* Shutter Flash Effect */}
      {shutterFlash ? <div className="shutter-flash" aria-hidden="true" /> : null}

      {/* Top Overlay Header */}
      <header className="guest-live-top">
        <div className="guest-top-left">
          <ReonicMark size={24} variant="light" />
          <span className={`guest-conn-badge ${isHdLive ? "is-hd" : "is-relay"}`}>
            <span className="live-pulse-dot" />
            LIVE · {connectionText}
          </span>
        </div>

        <div className="guest-top-right">
          <span className="guest-quota-chip mono">
            <Icon n="camera" s={12} />
            {photosUploaded}/{maxPhotos}
          </span>
          <button
            type="button"
            className="guest-mode-pill"
            onClick={handleSwitchModeMidCall}
            title={cameraMode === "demo" ? "Switch to real camera" : "Switch to Demo Walkthrough Cam"}
          >
            <Icon n={cameraMode === "demo" ? "camera" : "spark"} s={13} />
            <span>{cameraMode === "demo" ? "Real Cam" : "Demo Cam"}</span>
          </button>
        </div>
      </header>

      {/* Consultant Active Prompt Card */}
      {activePrompt ? (
        <div className="guest-prompt-card" role="status" aria-live="assertive">
          <div className="guest-prompt-icon">
            <Icon n="target" s={18} />
          </div>
          <div className="guest-prompt-body">
            <div className="guest-prompt-kicker">
              {info?.consultantName || "Consultant"} asks:
            </div>
            <div className="guest-prompt-text">{activePrompt.text}</div>
          </div>
          <button
            type="button"
            className="guest-prompt-dismiss"
            onClick={() => setActivePrompt(null)}
            aria-label="Dismiss prompt"
          >
            <Icon n="x" s={15} />
          </button>
        </div>
      ) : null}

      {/* Consultant Remote Audio/Video PiP (always mounted to play consultant voice!) */}
      <div className={`guest-host-pip ${hostCamOn ? "has-video" : "audio-only"}`}>
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          onLoadedData={() => {
            const vt = remoteStream?.getVideoTracks?.()[0];
            if (
              remoteVideoRef.current?.videoWidth > 0 &&
              vt &&
              vt.readyState === "live" &&
              !vt.muted
            ) {
              setRemoteTrackHasVideo(true);
            }
          }}
        />
        {hostCamOn ? (
          <span className="pip-label">{info?.consultantName || "Consultant"}</span>
        ) : null}
      </div>

      {/* Bottom Controls Container */}
      <div className="guest-live-bottom">
        {/* Upload / Quick-Check Result Pill */}
        {lastSnapResult ? (
          <div className={`guest-snap-pill ${lastSnapResult.ok ? "is-ok" : "is-warn"}`}>
            {lastSnapResult.thumbUrl ? (
              <img src={lastSnapResult.thumbUrl} alt="Captured" className="snap-pill-thumb" />
            ) : null}
            <div className="snap-pill-copy">
              <strong>{lastSnapResult.ok ? "Photo Sent" : "Retake Suggested"}</strong>
              <span>{lastSnapResult.message}</span>
            </div>
            <button
              type="button"
              className="snap-pill-close"
              onClick={dismissLastSnapResult}
              aria-label="Dismiss"
            >
              <Icon n="x" s={14} />
            </button>
          </div>
        ) : null}

        {/* Demo Walkthrough Scene Switcher */}
        {cameraMode === "demo" ? (
          <div className="demo-scene-strip" role="group" aria-label="Demo Walkthrough Scenes">
            {DEMO_SCENES.map((scene, idx) => (
              <button
                key={scene.id}
                type="button"
                className={`demo-scene-btn ${demoSceneIndex === idx ? "is-active" : ""}`}
                onClick={() => handleSelectDemoScene(idx)}
              >
                {scene.shortLabel}
              </button>
            ))}
          </div>
        ) : null}

        {/* Main Thumb-Reachable Action Bar */}
        <div className="guest-control-bar">
          <div className="guest-side-controls">
            <button
              type="button"
              className={`guest-round-btn ${micMuted ? "is-muted" : ""}`}
              onClick={handleToggleMic}
              disabled={!micAvailable}
              aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
              title={micMuted ? "Unmute mic" : "Mute mic"}
            >
              <Icon n={micMuted ? "micOff" : "mic"} s={20} />
            </button>

            {cameraMode === "real" && torchSupported ? (
              <button
                type="button"
                className={`guest-round-btn ${torchOn ? "is-lit" : ""}`}
                onClick={handleToggleTorch}
                aria-label={torchOn ? "Turn off flashlight" : "Turn on flashlight"}
                title="Flashlight"
              >
                <Icon n={torchOn ? "flashlight" : "flashlightOff"} s={20} />
              </button>
            ) : cameraMode === "real" ? (
              <button
                type="button"
                className="guest-round-btn"
                onClick={handleFlipCamera}
                aria-label="Flip camera"
                title="Switch front/rear camera"
              >
                <Icon n="flip" s={20} />
              </button>
            ) : (
              <button
                type="button"
                className="guest-round-btn"
                onClick={() => fileInputRef.current?.click()}
                aria-label="Upload photo from phone"
                title="Upload photo from gallery"
              >
                <Icon n="upload" s={20} />
              </button>
            )}
          </div>

          {/* Center Large Tactile Shutter Button */}
          <button
            type="button"
            className={`guest-shutter-btn ${uploading ? "is-uploading" : ""}`}
            disabled={uploading}
            onClick={handleShutterSnap}
            aria-label="Snap high-resolution site photo"
          >
            <span className="shutter-inner">
              {uploading ? <span className="shutter-spinner" /> : <Icon n="camera" s={26} />}
            </span>
          </button>

          <div className="guest-side-controls">
            {cameraMode === "real" && torchSupported ? (
              <button
                type="button"
                className="guest-round-btn"
                onClick={handleFlipCamera}
                aria-label="Flip camera"
                title="Switch front/rear camera"
              >
                <Icon n="flip" s={20} />
              </button>
            ) : (
              <button
                type="button"
                className={`guest-round-btn ${noteOpen ? "is-lit" : ""}`}
                onClick={() => setNoteOpen((o) => !o)}
                aria-label="Send quick note to consultant"
                title="Send quick note"
              >
                <Icon n="message" s={20} />
              </button>
            )}

            <button
              type="button"
              className="guest-round-btn guest-btn-end"
              onClick={handleLeaveCall}
              aria-label="Leave video call"
              title="Leave call"
            >
              <Icon n="phoneOff" s={20} />
            </button>
          </div>
        </div>

        {/* Secondary Tiny Footer Row (Gallery upload & Note when torch took the slot) */}
        <div className="guest-sub-bar">
          <button
            type="button"
            className="guest-sub-link"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon n="upload" s={13} />
            Upload Photo
          </button>
          <span className="guest-sub-dot">·</span>
          <button
            type="button"
            className="guest-sub-link"
            onClick={() => setNoteOpen((o) => !o)}
          >
            <Icon n="message" s={13} />
            Quick Note
          </button>
        </div>
      </div>

      {/* Quick Note Bottom Sheet */}
      {noteOpen ? (
        <div className="guest-note-backdrop" onClick={() => setNoteOpen(false)}>
          <form
            className="guest-note-sheet"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSendNote}
          >
            <div className="guest-note-head">
              <strong>Send a quick note to {info?.consultantName || "your consultant"}</strong>
              <button
                type="button"
                className="guest-note-close"
                onClick={() => setNoteOpen(false)}
                aria-label="Close"
              >
                <Icon n="x" s={16} />
              </button>
            </div>
            <div className="guest-note-row">
              <input
                type="text"
                autoFocus
                placeholder="e.g. Main fuse is 63A, basement ceiling is 2.15m…"
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
              />
              <button
                type="submit"
                className="btn-primary"
                disabled={noteSending || !noteText.trim()}
              >
                <Icon n="send" s={15} />
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Guest Toast */}
      {toast ? (
        <div className={`guest-toast toast-${toast.tone}`} role="status">
          <span>{toast.text}</span>
        </div>
      ) : null}
    </div>
  );
}
