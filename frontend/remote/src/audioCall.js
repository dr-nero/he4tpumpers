// Call speech transcription (Web Speech API streaming every 3s)
// + dual-track mixed call clip recorder (consultant mic + homeowner WebRTC audio -> 24 kHz mono WAV).

export function isSpeechRecognitionSupported() {
  if (typeof window === "undefined") return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

function getAudioContextCtor() {
  if (typeof window === "undefined") return null;
  return window.AudioContext || window.webkitAudioContext || null;
}

function getOfflineAudioContextCtor() {
  if (typeof window === "undefined") return null;
  return window.OfflineAudioContext || window.webkitOfflineAudioContext || null;
}

function mixToMonoFloat32(audioBuffer) {
  const length = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;
  if (numChannels <= 1) {
    return new Float32Array(audioBuffer.getChannelData(0));
  }
  const mono = new Float32Array(length);
  const scale = 1 / numChannels;
  for (let ch = 0; ch < numChannels; ch += 1) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      mono[i] += data[i] * scale;
    }
  }
  return mono;
}

function resampleLinear(samples, srcRate, dstRate) {
  if (srcRate === dstRate || samples.length === 0) return samples;
  const ratio = srcRate / dstRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  const lastIdx = samples.length - 1;
  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = samples[Math.min(idx, lastIdx)];
    const s1 = samples[Math.min(idx + 1, lastIdx)];
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i += 1) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

function encodeMonoFloat32ToWavBlob(samples, sampleRate) {
  const numSamples = samples.length;
  const dataByteLength = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");

  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);

  writeAscii(view, 36, "data");
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export async function blobToWav24k(blob, targetSampleRate = 24000) {
  if (!blob) return blob;
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) return blob;

  let ctx = null;
  try {
    const arrayBuf = await blob.arrayBuffer();
    if (!arrayBuf || arrayBuf.byteLength === 0) return blob;
    ctx = new AudioCtx();
    const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));

    let monoSamples;
    const OfflineCtx = getOfflineAudioContextCtor();
    const needsResample =
      audioBuffer.sampleRate !== targetSampleRate || audioBuffer.numberOfChannels > 1;

    if (OfflineCtx && needsResample && audioBuffer.duration > 0) {
      try {
        const frames = Math.max(1, Math.ceil(audioBuffer.duration * targetSampleRate));
        const offline = new OfflineCtx(1, frames, targetSampleRate);
        const src = offline.createBufferSource();
        src.buffer = audioBuffer;
        src.connect(offline.destination);
        src.start(0);
        const rendered = await offline.startRendering();
        monoSamples = rendered.getChannelData(0);
      } catch {
        monoSamples = resampleLinear(
          mixToMonoFloat32(audioBuffer),
          audioBuffer.sampleRate,
          targetSampleRate,
        );
      }
    } else {
      monoSamples = resampleLinear(
        mixToMonoFloat32(audioBuffer),
        audioBuffer.sampleRate,
        targetSampleRate,
      );
    }

    return encodeMonoFloat32ToWavBlob(monoSamples, targetSampleRate);
  } catch {
    return blob;
  } finally {
    if (ctx && typeof ctx.close === "function") {
      ctx.close().catch(() => {});
    }
  }
}

/**
 * Records a mixed audio clip combining BOTH consultant mic AND homeowner remote WebRTC audio
 * via AudioContext.createMediaStreamDestination(), returning a 24 kHz mono WAV Blob.
 */
export async function startMixedCallRecorder({ localAudioTrack, remoteAudioTrack } = {}) {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) {
    throw new Error("Web Audio API is unavailable for call recording.");
  }

  let ownMicStream = null;
  let micTrack = localAudioTrack || null;

  // If neither local nor remote audio is present, request consultant mic automatically
  if (!micTrack && !remoteAudioTrack) {
    ownMicStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    micTrack = ownMicStream.getAudioTracks()[0] || null;
  }

  if (!micTrack && !remoteAudioTrack) {
    throw new Error("No audio track available to record.");
  }

  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    await ctx.resume().catch(() => {});
  }
  const dest = ctx.createMediaStreamDestination();
  const nodes = [];

  if (micTrack) {
    const localStream = new MediaStream([micTrack]);
    const localSrc = ctx.createMediaStreamSource(localStream);
    localSrc.connect(dest);
    nodes.push(localSrc);
  }
  if (remoteAudioTrack) {
    const remoteStream = new MediaStream([remoteAudioTrack]);
    const remoteSrc = ctx.createMediaStreamSource(remoteStream);
    remoteSrc.connect(dest);
    nodes.push(remoteSrc);
  }

  const mimeCandidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  const chosenMime =
    typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
      ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || ""
      : "";

  const recorder = new MediaRecorder(dest.stream, chosenMime ? { mimeType: chosenMime } : undefined);
  const chunks = [];
  const startedAt = Date.now();

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  recorder.start(250);

  function cleanup() {
    for (const node of nodes) {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    if (ownMicStream) {
      for (const tr of ownMicStream.getTracks()) {
        try {
          tr.stop();
        } catch {
          // ignore
        }
      }
    }
    ctx.close().catch(() => {});
  }

  return {
    hasLocal: Boolean(micTrack),
    hasRemote: Boolean(remoteAudioTrack),
    stop: () =>
      new Promise((resolve, reject) => {
        const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        recorder.onstop = async () => {
          cleanup();
          try {
            const rawBlob = new Blob(chunks, { type: chosenMime || "audio/webm" });
            const wavBlob = await blobToWav24k(rawBlob, 24000);
            resolve({ blob: wavBlob, durationSec });
          } catch (err) {
            reject(err);
          }
        };
        recorder.onerror = (ev) => {
          cleanup();
          reject(ev?.error || new Error("Recording failed."));
        };
        try {
          if (recorder.state !== "inactive") recorder.stop();
          else {
            cleanup();
            resolve({ blob: null, durationSec });
          }
        } catch (err) {
          cleanup();
          reject(err);
        }
      }),
    cancel: () => {
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        // ignore
      }
      cleanup();
    },
  };
}

function mapLang(lang) {
  const lower = String(lang || "en").toLowerCase();
  if (lower.startsWith("de")) return "de-DE";
  return "en-US";
}

/**
 * Continuous Web Speech API live call transcriber that batches final segments
 * and flushes them every 3 seconds (plus final flush on stop).
 */
export function createLiveCallTranscriber({
  lang = "en",
  getSpeaker,
  onInterim,
  onFlush,
  onStatus,
  onError,
} = {}) {
  let active = false;
  let currentLang = mapLang(lang);
  let recognition = null;
  let restartTimer = null;
  let flushTimer = null;
  let pendingSegments = [];
  let fatal = false;
  let startedAtMs = 0;

  async function flush(isFinal = false) {
    if (pendingSegments.length === 0 && !isFinal) return;
    const batch = pendingSegments.splice(0);
    if (batch.length === 0 && !isFinal) return;
    try {
      await onFlush?.(batch, isFinal);
    } catch (err) {
      const isClientError = err?.status >= 400 && err?.status < 500;
      // Drop malformed batches on 4xx client errors; only re-queue on transient errors
      if (!isClientError && active && batch.length > 0) {
        pendingSegments.unshift(...batch);
      }
      onError?.(err);
    }
  }

  function teardownRec() {
    if (!recognition) return;
    const rec = recognition;
    recognition = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    rec.onstart = null;
    try {
      rec.stop();
    } catch {
      try {
        rec.abort();
      } catch {
        // ignore
      }
    }
  }

  function launch() {
    if (!active || fatal) return;
    const SpeechRec =
      typeof window !== "undefined" &&
      (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SpeechRec) {
      fatal = true;
      active = false;
      onStatus?.("unsupported");
      onError?.(new Error("Live speech transcription is not supported in this browser."));
      return;
    }

    teardownRec();
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = currentLang;
    recognition = rec;

    rec.onstart = () => {
      if (active) onStatus?.("listening");
    };

    rec.onresult = (ev) => {
      if (!active) return;
      let interimText = "";
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        const transcript = String(res[0]?.transcript || "").trim();
        if (!transcript) continue;
        if (res.isFinal) {
          const speaker = typeof getSpeaker === "function" ? getSpeaker() : "Consultant";
          const timeSeconds = Math.max(
            0,
            Math.round(((Date.now() - (startedAtMs || Date.now())) / 1000) * 10) / 10,
          );
          pendingSegments.push({ timeSeconds, speaker, text: transcript });
        } else {
          interimText += (interimText ? " " : "") + transcript;
        }
      }
      onInterim?.(interimText);
    };

    rec.onerror = (ev) => {
      if (!active) return;
      const code = ev?.error || "";
      if (code === "not-allowed" || code === "service-not-allowed") {
        fatal = true;
        active = false;
        onStatus?.("error");
        onError?.(new Error("Microphone permission denied for live transcription."));
      } else if (code !== "no-speech" && code !== "aborted") {
        onStatus?.("restarting");
      }
    };

    rec.onend = () => {
      if (!active || fatal) return;
      if (restartTimer !== null) clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (active && !fatal) launch();
      }, 280);
    };

    try {
      rec.start();
    } catch (err) {
      onError?.(err);
    }
  }

  return {
    start() {
      if (active) return;
      fatal = false;
      active = true;
      startedAtMs = Date.now();
      launch();
      flushTimer = setInterval(() => {
        if (pendingSegments.length > 0) {
          void flush(false);
        }
      }, 3000);
    },
    async stop() {
      active = false;
      if (restartTimer !== null) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      if (flushTimer !== null) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
      teardownRec();
      onInterim?.("");
      onStatus?.("stopped");
      await flush(true);
    },
    setLang(nextLang) {
      const mapped = mapLang(nextLang);
      if (mapped === currentLang) return;
      currentLang = mapped;
      if (active) launch();
    },
  };
}
