// WebRTC peer signaling controller, firewall-proof relay frame capture,
// camera/torch/flip utilities, and synthetic Demo Walkthrough Camera.

const DEFAULT_ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

export const DEMO_SCENES = [
  {
    id: "meter",
    file: "meter.jpg",
    label: "Meter Cabinet",
    shortLabel: "Meter",
    subtitle: "Main electrical distribution & meter cabinet (Zählerschrank)",
  },
  {
    id: "hak",
    file: "hak.jpg",
    label: "House Connection (HAK)",
    shortLabel: "HAK Box",
    subtitle: "Hausanschlusskasten & main service fuse",
  },
  {
    id: "boiler",
    file: "boiler.jpg",
    label: "Heating System",
    shortLabel: "Boiler",
    subtitle: "Existing heating unit, pipes & buffer clearance",
  },
  {
    id: "roof",
    file: "roof.jpg",
    label: "Roof & Tiles",
    shortLabel: "Roof",
    subtitle: "Roof orientation, shading & tile type for PV",
  },
];

export function normalizeIceServers(servers) {
  if (Array.isArray(servers) && servers.length > 0) return servers;
  return DEFAULT_ICE_SERVERS;
}

export function stopMediaStream(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

export function getVideoTrackTorchSupport(track) {
  if (!track || typeof track.getCapabilities !== "function") return false;
  try {
    const caps = track.getCapabilities();
    return Boolean(caps && caps.torch);
  } catch {
    return false;
  }
}

export async function setVideoTrackTorch(track, enabled) {
  if (!track || typeof track.applyConstraints !== "function") return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: Boolean(enabled) }] });
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens homeowner rear camera (1280x720 ideal) + mic.
 * Falls back gracefully to video-only if microphone permission is denied or unavailable.
 */
export async function openGuestCamera({ facingMode = "environment", includeAudio = true } = {}) {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera access is not supported in this browser.");
  }

  const videoConstraints = {
    facingMode: { ideal: facingMode },
    width: { ideal: 1280 },
    height: { ideal: 720 },
  };
  const audioConstraints = includeAudio
    ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    : false;

  let stream = null;
  let audioDenied = false;

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: audioConstraints,
    });
  } catch (err) {
    // If combined audio+video failed, retry video-only so the homeowner can still stream camera
    if (includeAudio) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        audioDenied = true;
      } catch {
        // Retry with minimal video constraint in case resolution/facingMode failed
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          audioDenied = true;
        } catch {
          throw err;
        }
      }
    } else {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } catch {
        throw err;
      }
    }
  }

  const videoTrack = stream.getVideoTracks()[0] || null;
  const audioTrack = stream.getAudioTracks()[0] || null;
  const torchSupported = getVideoTrackTorchSupport(videoTrack);

  return {
    stream,
    videoTrack,
    audioTrack,
    audioDenied,
    torchSupported,
    facingMode,
  };
}

/**
 * Opens consultant mic and/or self-view camera with graceful fallback.
 */
export async function openHostMedia({ video = false, audio = true } = {}) {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Media devices are not supported in this browser.");
  }
  const constraints = {
    video: video ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" } : false,
    audio: audio
      ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      : false,
  };
  return navigator.mediaDevices.getUserMedia(constraints);
}

/**
 * Captures a crisp full-resolution JPEG File directly from a live <video> element.
 */
export async function captureVideoFrameAsFile(
  videoEl,
  filename = `remote_snap_${Date.now()}.jpg`,
  maxEdge = 1920,
  quality = 0.9,
) {
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    throw new Error("Camera stream is not ready yet.");
  }
  const srcW = videoEl.videoWidth;
  const srcH = videoEl.videoHeight;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.drawImage(videoEl, 0, 0, dstW, dstH);

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Failed to encode JPEG photo."))),
      "image/jpeg",
      quality,
    );
  });

  return new File([blob], filename, { type: "image/jpeg" });
}

/**
 * Captures a JPEG File from an <img> element (e.g. consultant snapping from Relay Feed).
 */
export async function captureImageElementAsFile(
  imgEl,
  filename = `remote_relay_snap_${Date.now()}.jpg`,
  quality = 0.9,
) {
  if (!imgEl || !imgEl.naturalWidth || !imgEl.naturalHeight) {
    throw new Error("Live preview frame is not ready yet.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = imgEl.naturalWidth;
  canvas.height = imgEl.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.drawImage(imgEl, 0, 0);

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Failed to encode frame."))),
      "image/jpeg",
      quality,
    );
  });

  return new File([blob], filename, { type: "image/jpeg" });
}

/**
 * Captures a compressed preview JPEG data URL (<= 480px wide, < 90KB) for HTTP fallback relay.
 */
export function capturePreviewDataUrl(sourceEl, maxWidth = 480, quality = 0.62) {
  if (!sourceEl) return null;
  const isVideo = sourceEl.tagName === "VIDEO";
  const srcW = isVideo ? sourceEl.videoWidth : sourceEl.width;
  const srcH = isVideo ? sourceEl.videoHeight : sourceEl.height;
  if (!srcW || !srcH) return null;
  if (isVideo && sourceEl.readyState < 2) return null;

  const scale = Math.min(1, maxWidth / srcW);
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(sourceEl, 0, 0, dstW, dstH);

  let dataUrl = canvas.toDataURL("image/jpeg", quality);
  // Ensure payload stays well under 90KB for snappy HTTP relay
  if (dataUrl.length > 118000) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.48);
  }
  return { dataUrl, width: dstW, height: dstH };
}

/**
 * Synthetic Demo Walkthrough Camera for testing or demoing without a second device/webcam.
 * Renders real Reonic site-visit assets onto an animated 960x720 canvas with subtle handheld
 * pan/breathing motion + live viewfinder HUD, exporting a real MediaStream via captureStream(15).
 * When snapping a photo, `captureCleanPhotoFile()` returns the clean full-resolution scene image
 * WITHOUT the viewfinder HUD so Gemini Vision extracts accurate site measurements!
 */
export function createDemoWalkthroughCamera({ base = "", initialSceneIndex = 0 } = {}) {
  const WIDTH = 960;
  const HEIGHT = 720;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");

  let sceneIndex = Math.max(0, Math.min(DEMO_SCENES.length - 1, initialSceneIndex));
  let stopped = false;
  let timerId = null;
  const startedAt = performance.now();

  // Preload all 4 demo scene images
  const images = DEMO_SCENES.map((scene) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const entry = { scene, img, loaded: false, failed: false, url: `${base}/remote/demo/${scene.file}` };
    img.onload = () => {
      entry.loaded = true;
    };
    img.onerror = () => {
      entry.failed = true;
    };
    img.src = entry.url;
    return entry;
  });

  function drawFallbackScene(scene, t) {
    const grad = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
    grad.addColorStop(0, "#0f172a");
    grad.addColorStop(1, "#1e3a8a");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    // Subtle blueprint grid
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    const offset = Math.sin(t * 0.5) * 8;
    for (let x = 0; x < WIDTH; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x + offset, 0);
      ctx.lineTo(x + offset, HEIGHT);
      ctx.stroke();
    }
    for (let y = 0; y < HEIGHT; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y + offset * 0.6);
      ctx.lineTo(WIDTH, y + offset * 0.6);
      ctx.stroke();
    }

    ctx.fillStyle = "#ffffff";
    ctx.font = "700 34px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(scene.label, WIDTH / 2, HEIGHT / 2 - 12);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "500 18px Inter, system-ui, sans-serif";
    ctx.fillText(scene.subtitle, WIDTH / 2, HEIGHT / 2 + 24);
    ctx.textAlign = "left";
  }

  function renderFrame() {
    if (stopped || !ctx) return;
    const now = performance.now();
    const t = (now - startedAt) / 1000;
    const entry = images[sceneIndex] || images[0];

    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    if (entry.loaded && entry.img.naturalWidth > 0) {
      // Subtle handheld breathing zoom & smooth pan
      const iw = entry.img.naturalWidth;
      const ih = entry.img.naturalHeight;
      const zoom = 1.07 + Math.sin(t * 0.65) * 0.02;
      const baseScale = Math.max(WIDTH / iw, HEIGHT / ih) * zoom;
      const drawW = iw * baseScale;
      const drawH = ih * baseScale;
      const maxPanX = Math.max(0, (drawW - WIDTH) * 0.42);
      const maxPanY = Math.max(0, (drawH - HEIGHT) * 0.42);
      const panX = Math.sin(t * 0.52) * maxPanX;
      const panY = Math.cos(t * 0.41) * maxPanY;

      const x = (WIDTH - drawW) / 2 + panX;
      const y = (HEIGHT - drawH) / 2 + panY;
      ctx.drawImage(entry.img, x, y, drawW, drawH);
    } else {
      drawFallbackScene(entry.scene, t);
    }

    // Subtle viewfinder corner guides
    ctx.strokeStyle = "rgba(255, 255, 255, 0.52)";
    ctx.lineWidth = 2.5;
    const m = 28;
    const arm = 26;
    const corners = [
      [m, m, 1, 1],
      [WIDTH - m, m, -1, 1],
      [m, HEIGHT - m, 1, -1],
      [WIDTH - m, HEIGHT - m, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * arm, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * arm);
      ctx.stroke();
    }

    // Center focus reticle
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(WIDTH / 2, HEIGHT / 2, 26, 0, Math.PI * 2);
    ctx.stroke();

    // Top-left DEMO CAM HUD badge
    ctx.fillStyle = "rgba(11, 17, 32, 0.72)";
    ctx.beginPath();
    ctx.roundRect?.(24, 22, 290, 38, 10);
    if (!ctx.roundRect) ctx.rect(24, 22, 290, 38);
    ctx.fill();

    // Blinking emerald dot
    const dotAlpha = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 4));
    ctx.fillStyle = `rgba(16, 185, 129, ${dotAlpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(42, 41, 5.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 13px 'JetBrains Mono', monospace";
    ctx.fillText(`DEMO CAM · ${entry.scene.label.toUpperCase()}`, 56, 46);

    // Bottom-right live timestamp
    const stamp = new Date().toTimeString().slice(0, 8);
    ctx.fillStyle = "rgba(11, 17, 32, 0.66)";
    ctx.beginPath();
    ctx.roundRect?.(WIDTH - 134, HEIGHT - 54, 110, 30, 8);
    if (!ctx.roundRect) ctx.rect(WIDTH - 134, HEIGHT - 54, 110, 30);
    ctx.fill();
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "500 13px 'JetBrains Mono', monospace";
    ctx.fillText(stamp, WIDTH - 118, HEIGHT - 34);
  }

  // Paint immediately so captureStream has an initial frame
  renderFrame();
  timerId = setInterval(renderFrame, 66); // ~15 fps

  const stream = typeof canvas.captureStream === "function" ? canvas.captureStream(15) : null;

  return {
    stream,
    canvas,
    getSceneIndex: () => sceneIndex,
    getScene: () => DEMO_SCENES[sceneIndex],
    setSceneIndex: (nextIdx) => {
      sceneIndex = Math.max(0, Math.min(DEMO_SCENES.length - 1, Number(nextIdx) || 0));
      renderFrame();
    },
    getPreviewDataUrl: () => capturePreviewDataUrl(canvas, 480, 0.62),
    /**
     * Returns the clean full-resolution photo WITHOUT the HUD overlay
     * so Gemini Vision analyzes the authentic site photo!
     */
    captureCleanPhotoFile: async (snapNumber = 1) => {
      const entry = images[sceneIndex] || images[0];
      const filename = `remote_demo_${entry.scene.id}_${snapNumber}.jpg`;

      // Try fetching original asset directly for untouched full quality
      try {
        const res = await fetch(entry.url);
        if (res.ok) {
          const blob = await res.blob();
          if (blob.size > 1000) {
            return new File([blob], filename, { type: "image/jpeg" });
          }
        }
      } catch {
        // Fall through to offscreen image render
      }

      if (entry.loaded && entry.img.naturalWidth > 0) {
        const off = document.createElement("canvas");
        off.width = entry.img.naturalWidth;
        off.height = entry.img.naturalHeight;
        const offCtx = off.getContext("2d");
        offCtx.drawImage(entry.img, 0, 0);
        const blob = await new Promise((resolve, reject) => {
          off.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("Failed to encode demo scene."))),
            "image/jpeg",
            0.92,
          );
        });
        return new File([blob], filename, { type: "image/jpeg" });
      }

      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Failed to encode canvas."))),
          "image/jpeg",
          0.9,
        );
      });
      return new File([blob], filename, { type: "image/jpeg" });
    },
    stop: () => {
      stopped = true;
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
      stopMediaStream(stream);
    },
  };
}

function extractSdpSessionId(sdp) {
  if (typeof sdp !== "string") return "";
  const match = sdp.match(/^o=\S+\s+(\S+)\s+/m);
  return match ? match[1] : "";
}

/**
 * Host WebRTC Controller (Consultant side).
 * Always negotiates receiving homeowner video & audio (recvonly when consultant cam/mic off,
 * sendrecv when enabled). Recreates connection cleanly on `guest_joined`.
 */
export function createHostRtcPeer({
  iceServers,
  sendSignal,
  onRemoteStream,
  onConnectionState,
  onError,
} = {}) {
  let pc = null;
  let currentIceServers = normalizeIceServers(iceServers);
  let remoteStream = new MediaStream();
  let pendingIce = [];
  let closed = false;
  let localTracks = { video: null, audio: null };
  let videoTransceiver = null;
  let audioTransceiver = null;
  let makingOffer = false;
  let peerGen = 0;

  function emitState(st) {
    try {
      onConnectionState?.(st);
    } catch {
      // ignore
    }
  }

  function closePeerOnly() {
    peerGen += 1;
    for (const tr of remoteStream.getTracks()) {
      tr.onmute = null;
      tr.onunmute = null;
      tr.onended = null;
    }
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
      pc = null;
    }
    videoTransceiver = null;
    audioTransceiver = null;
    pendingIce = [];
    remoteStream = new MediaStream();
  }

  function ensurePeer() {
    if (pc && pc.connectionState !== "closed") return pc;
    remoteStream = new MediaStream();
    pendingIce = [];
    pc = new RTCPeerConnection({ iceServers: normalizeIceServers(currentIceServers) });

    // Always allocate video & audio transceivers so SDP negotiates receiving homeowner media
    if (localTracks.video && localTracks.video.readyState === "live") {
      videoTransceiver = pc.addTransceiver(localTracks.video, {
        direction: "sendrecv",
      });
    } else {
      localTracks.video = null;
      videoTransceiver = pc.addTransceiver("video", { direction: "recvonly" });
    }

    if (localTracks.audio && localTracks.audio.readyState === "live") {
      audioTransceiver = pc.addTransceiver(localTracks.audio, {
        direction: "sendrecv",
      });
    } else {
      localTracks.audio = null;
      audioTransceiver = pc.addTransceiver("audio", { direction: "recvonly" });
    }

    const thisPc = pc;

    pc.onicecandidate = (ev) => {
      if (closed || pc !== thisPc || !ev.candidate) return;
      void sendSignal?.("ice", { candidate: ev.candidate.toJSON() }).catch(() => {});
    };

    pc.ontrack = (ev) => {
      if (closed || pc !== thisPc) return;
      const incoming = ev.streams?.[0] ? ev.streams[0].getTracks() : ev.track ? [ev.track] : [];
      for (const tr of incoming) {
        if (!tr || remoteStream.getTracks().some((t) => t.id === tr.id)) continue;
        remoteStream.addTrack(tr);
        const handleTrackChange = () => {
          if (closed || pc !== thisPc) return;
          if (tr.readyState === "ended") {
            try {
              remoteStream.removeTrack(tr);
            } catch {
              // ignore
            }
          }
          onRemoteStream?.(new MediaStream(remoteStream.getTracks()));
        };
        tr.onunmute = handleTrackChange;
        tr.onended = handleTrackChange;
      }
      // Clone container ref so React state/effects detect new tracks
      onRemoteStream?.(new MediaStream(remoteStream.getTracks()));
    };

    const handleStateChange = () => {
      if (closed || pc !== thisPc) return;
      const state = pc.connectionState || pc.iceConnectionState || "new";
      emitState(state);
    };

    pc.onconnectionstatechange = handleStateChange;
    pc.oniceconnectionstatechange = () => {
      if (closed || pc !== thisPc) return;
      // Fallback for browsers where iceConnectionState transitions earlier
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        if (pc.connectionState !== "connected") emitState("connected");
      } else if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "disconnected") {
        emitState(pc.iceConnectionState);
      }
    };

    return pc;
  }

  async function sendOffer({ resetPeer = false } = {}) {
    if (closed || makingOffer) return;
    makingOffer = true;
    try {
      if (resetPeer) {
        closePeerOnly();
      }
      const myGen = peerGen;
      const peer = ensurePeer();
      emitState("connecting");
      const offer = await peer.createOffer();
      if (closed || myGen !== peerGen || pc !== peer) return;
      await peer.setLocalDescription(offer);
      if (closed || myGen !== peerGen || pc !== peer) return;
      await sendSignal?.("offer", {
        type: peer.localDescription.type,
        sdp: peer.localDescription.sdp,
      });
    } catch (err) {
      if (!closed) onError?.(err);
    } finally {
      makingOffer = false;
    }
  }

  async function handleAnswer(payload) {
    if (closed || !pc || !payload?.sdp) return;
    const myGen = peerGen;
    const peer = pc;
    try {
      if (peer.signalingState !== "have-local-offer") return;
      await peer.setRemoteDescription(
        new RTCSessionDescription({ type: payload.type || "answer", sdp: payload.sdp }),
      );
      if (closed || myGen !== peerGen || pc !== peer) return;
      const queued = pendingIce.splice(0);
      for (const cand of queued) {
        if (closed || myGen !== peerGen || pc !== peer) break;
        await peer.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
    } catch (err) {
      if (!closed && myGen === peerGen) onError?.(err);
    }
  }

  async function handleIce(payload) {
    if (closed || !payload?.candidate) return;
    if (!pc || !pc.remoteDescription) {
      pendingIce.push(payload.candidate);
      return;
    }
    try {
      await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
    } catch {
      // Ignore stale/unparseable ICE candidate
    }
  }

  async function setLocalTrack(kind, track, { renegotiate = true } = {}) {
    localTracks[kind] = track || null;
    if (!pc || pc.connectionState === "closed") return;
    const transceiver = kind === "video" ? videoTransceiver : audioTransceiver;
    if (!transceiver) return;
    try {
      const prevDir = transceiver.direction;
      const nextDir = track ? "sendrecv" : "recvonly";
      transceiver.direction = nextDir;
      await transceiver.sender.replaceTrack(track || null);
      if (renegotiate && prevDir !== nextDir && pc.signalingState === "stable" && pc.remoteDescription) {
        await sendOffer({ resetPeer: false });
      }
    } catch (err) {
      onError?.(err);
    }
  }

  function setIceServers(servers) {
    if (Array.isArray(servers) && servers.length > 0) {
      currentIceServers = servers;
    }
  }

  function disconnectPeer() {
    makingOffer = false;
    closePeerOnly();
    emitState("closed");
  }

  return {
    sendOffer,
    handleAnswer,
    handleIce,
    setLocalTrack,
    setIceServers,
    disconnectPeer,
    getConnectionState: () => pc?.connectionState || "new",
    getRemoteStream: () => remoteStream,
    close: () => {
      closed = true;
      makingOffer = false;
      closePeerOnly();
      emitState("closed");
    },
  };
}

/**
 * Guest WebRTC Controller (Homeowner Mobile Phone side).
 * Responds to Host offers, attaches local camera+mic (or Demo Walkthrough Cam) tracks,
 * trickles ICE candidates, and supports seamless mid-call camera switching via replaceTrack.
 */
export function createGuestRtcPeer({
  iceServers,
  sendSignal,
  onRemoteStream,
  onRemoteTrackState,
  onConnectionState,
  onError,
} = {}) {
  let pc = null;
  let currentIceServers = normalizeIceServers(iceServers);
  let remoteStream = new MediaStream();
  let pendingIce = [];
  let closed = false;
  let localTracks = { video: null, audio: null };
  let offerGeneration = 0;
  let offerChain = Promise.resolve();

  function emitState(st) {
    try {
      onConnectionState?.(st);
    } catch {
      // ignore
    }
  }

  function emitRemoteTrackState() {
    if (closed) return;
    try {
      const tracks = remoteStream.getTracks();
      const hasVideo = tracks.some(
        (t) => t.kind === "video" && t.readyState === "live" && !t.muted,
      );
      const hasAudio = tracks.some(
        (t) => t.kind === "audio" && t.readyState === "live" && !t.muted,
      );
      onRemoteTrackState?.({ hasVideo, hasAudio });
    } catch {
      // ignore
    }
  }

  function closePeerOnly() {
    for (const tr of remoteStream.getTracks()) {
      tr.onmute = null;
      tr.onunmute = null;
      tr.onended = null;
    }
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
      pc = null;
    }
    pendingIce = [];
    remoteStream = new MediaStream();
    emitRemoteTrackState();
  }

  function ensurePeer() {
    if (pc && pc.connectionState !== "closed" && pc.connectionState !== "failed") {
      return pc;
    }
    closePeerOnly();
    pc = new RTCPeerConnection({ iceServers: normalizeIceServers(currentIceServers) });
    const thisPc = pc;

    pc.onicecandidate = (ev) => {
      if (closed || pc !== thisPc || !ev.candidate) return;
      void sendSignal?.("ice", { candidate: ev.candidate.toJSON() }).catch(() => {});
    };

    pc.ontrack = (ev) => {
      if (closed || pc !== thisPc) return;
      const incoming = ev.streams?.[0] ? ev.streams[0].getTracks() : ev.track ? [ev.track] : [];
      for (const tr of incoming) {
        if (!tr || remoteStream.getTracks().some((t) => t.id === tr.id)) continue;
        remoteStream.addTrack(tr);
        const handleTrackChange = () => {
          if (closed || pc !== thisPc) return;
          if (tr.readyState === "ended") {
            try {
              remoteStream.removeTrack(tr);
            } catch {
              // ignore
            }
          }
          onRemoteStream?.(new MediaStream(remoteStream.getTracks()));
          emitRemoteTrackState();
        };
        tr.onmute = handleTrackChange;
        tr.onunmute = handleTrackChange;
        tr.onended = handleTrackChange;
      }
      onRemoteStream?.(new MediaStream(remoteStream.getTracks()));
      emitRemoteTrackState();
    };

    pc.onconnectionstatechange = () => {
      if (closed || pc !== thisPc) return;
      emitState(pc.connectionState || "new");
    };

    pc.oniceconnectionstatechange = () => {
      if (closed || pc !== thisPc) return;
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        if (pc.connectionState !== "connected") emitState("connected");
      } else if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "disconnected") {
        emitState(pc.iceConnectionState);
      }
    };

    return pc;
  }

  async function bindLocalTracksToTransceivers(peer) {
    const transceivers = peer.getTransceivers();
    let attachedVideo = false;
    let attachedAudio = false;

    for (const t of transceivers) {
      const kind = t.receiver?.track?.kind;
      if (kind === "video" && localTracks.video) {
        await t.sender.replaceTrack(localTracks.video);
        t.direction = "sendrecv";
        attachedVideo = true;
      } else if (kind === "audio" && localTracks.audio) {
        await t.sender.replaceTrack(localTracks.audio);
        t.direction = "sendrecv";
        attachedAudio = true;
      }
    }

    if (!attachedVideo && localTracks.video) {
      peer.addTrack(localTracks.video);
    }
    if (!attachedAudio && localTracks.audio) {
      peer.addTrack(localTracks.audio);
    }
  }

  function handleOffer(payload) {
    if (closed || !payload?.sdp) return Promise.resolve();
    const myGen = ++offerGeneration;

    const run = async () => {
      if (closed || myGen !== offerGeneration) return;
      try {
        const offerDesc = new RTCSessionDescription({
          type: payload.type || "offer",
          sdp: payload.sdp,
        });

        const prevSessId = pc?.remoteDescription?.sdp
          ? extractSdpSessionId(pc.remoteDescription.sdp)
          : "";
        const nextSessId = extractSdpSessionId(payload.sdp);
        const samePeerSession =
          Boolean(pc && pc.remoteDescription) &&
          Boolean(prevSessId && nextSessId && prevSessId === nextSessId) &&
          pc.signalingState === "stable" &&
          pc.connectionState !== "closed" &&
          pc.connectionState !== "failed" &&
          pc.connectionState !== "disconnected";

        // Recreate peer cleanly whenever a new Host PC sends an offer (e.g. Host refreshed page)
        // or the existing peer is not in a healthy stable state.
        if (pc && (pc.remoteDescription || pc.signalingState !== "stable") && !samePeerSession) {
          closePeerOnly();
        }

        let peer = ensurePeer();
        emitState("connecting");

        try {
          await peer.setRemoteDescription(offerDesc);
        } catch (srdErr) {
          if (closed || myGen !== offerGeneration) return;
          if (samePeerSession) {
            // Fallback: tear down and recreate peer cleanly if in-place renegotiation failed
            closePeerOnly();
            peer = ensurePeer();
            await peer.setRemoteDescription(offerDesc);
          } else {
            throw srdErr;
          }
        }
        if (closed || myGen !== offerGeneration || pc !== peer) return;

        await bindLocalTracksToTransceivers(peer);
        if (closed || myGen !== offerGeneration || pc !== peer) return;

        const answer = await peer.createAnswer();
        if (closed || myGen !== offerGeneration || pc !== peer) return;

        await peer.setLocalDescription(answer);
        if (closed || myGen !== offerGeneration || pc !== peer) return;

        await sendSignal?.("answer", {
          type: peer.localDescription.type,
          sdp: peer.localDescription.sdp,
        });
        if (closed || myGen !== offerGeneration || pc !== peer) return;

        const queued = pendingIce.splice(0);
        for (const cand of queued) {
          if (closed || myGen !== offerGeneration || pc !== peer) break;
          await peer.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
      } catch (err) {
        if (!closed && myGen === offerGeneration) {
          onError?.(err);
        }
      }
    };

    offerChain = offerChain.then(run, run);
    return offerChain;
  }

  async function handleIce(payload) {
    if (closed || !payload?.candidate) return;
    if (!pc || !pc.remoteDescription) {
      pendingIce.push(payload.candidate);
      return;
    }
    try {
      await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
    } catch {
      // ignore
    }
  }

  async function setLocalTracks({ video, audio }) {
    if (video !== undefined) localTracks.video = video;
    if (audio !== undefined) localTracks.audio = audio;

    if (!pc || pc.connectionState === "closed") return;
    for (const sender of pc.getSenders()) {
      const senderKind = sender.track?.kind;
      if (video !== undefined && senderKind === "video") {
        await sender.replaceTrack(video).catch(() => {});
      }
      if (audio !== undefined && senderKind === "audio") {
        await sender.replaceTrack(audio).catch(() => {});
      }
    }
    // Also check transceivers whose sender.track might currently be null
    for (const t of pc.getTransceivers()) {
      const kind = t.receiver?.track?.kind;
      if (video !== undefined && kind === "video" && !t.sender.track && video) {
        await t.sender.replaceTrack(video).catch(() => {});
      }
      if (audio !== undefined && kind === "audio" && !t.sender.track && audio) {
        await t.sender.replaceTrack(audio).catch(() => {});
      }
    }
  }

  function setIceServers(servers) {
    if (Array.isArray(servers) && servers.length > 0) {
      currentIceServers = servers;
    }
  }

  return {
    handleOffer,
    handleIce,
    setLocalTracks,
    setIceServers,
    getConnectionState: () => pc?.connectionState || "new",
    close: () => {
      closed = true;
      offerGeneration += 1;
      closePeerOnly();
      emitState("closed");
    },
  };
}
