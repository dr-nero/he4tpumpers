// Real browser audio capture, live RMS metering, Web Speech API live transcription,
// voice note recording, and 24 kHz 16-bit mono WAV encoding for Gradium STT.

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
  const dataByteLength = numSamples * 2; // 16-bit mono
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");

  // fmt sub-chunk
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true); // NumChannels = 1 (Mono)
  view.setUint32(24, sampleRate, true); // SampleRate
  view.setUint32(28, sampleRate * 2, true); // ByteRate = SampleRate * 1 * 2
  view.setUint16(32, 2, true); // BlockAlign = 1 * 2
  view.setUint16(34, 16, true); // BitsPerSample = 16

  // data sub-chunk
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

/**
 * Resamples an AudioBuffer to mono `targetSampleRate` (default 24 kHz) using OfflineAudioContext
 * with linear interpolation fallback, returning a valid 44-byte RIFF/WAVE 16-bit PCM Blob.
 */
export async function encodeAudioBufferToWav(audioBuffer, targetSampleRate = 24000) {
  let monoSamples;

  const OfflineCtx = getOfflineAudioContextCtor();
  const needsResample =
    audioBuffer.sampleRate !== targetSampleRate || audioBuffer.numberOfChannels > 1;

  if (OfflineCtx && needsResample && audioBuffer.duration > 0) {
    try {
      const targetFrames = Math.max(1, Math.ceil(audioBuffer.duration * targetSampleRate));
      const offline = new OfflineCtx(1, targetFrames, targetSampleRate);
      const src = offline.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(offline.destination);
      src.start(0);
      const rendered = await offline.startRendering();
      monoSamples = rendered.getChannelData(0);
    } catch {
      const mixed = mixToMonoFloat32(audioBuffer);
      monoSamples = resampleLinear(mixed, audioBuffer.sampleRate, targetSampleRate);
    }
  } else {
    const mixed = mixToMonoFloat32(audioBuffer);
    monoSamples = resampleLinear(mixed, audioBuffer.sampleRate, targetSampleRate);
  }

  return encodeMonoFloat32ToWavBlob(monoSamples, targetSampleRate);
}

/**
 * Decodes any browser MediaRecorder Blob (webm/mp4/ogg) via AudioContext.decodeAudioData
 * and encodes it to 24 kHz mono 16-bit WAV. Falls back to the original blob if decoding fails.
 */
export async function blobToWav(blob, targetSampleRate = 24000) {
  if (!blob) return blob;
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) return blob;

  let ctx = null;
  try {
    const arrayBuf = await blob.arrayBuffer();
    if (!arrayBuf || arrayBuf.byteLength === 0) return blob;
    ctx = new AudioCtx();
    const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));
    return await encodeAudioBufferToWav(audioBuffer, targetSampleRate);
  } catch {
    return blob;
  } finally {
    if (ctx && typeof ctx.close === "function") {
      ctx.close().catch(() => {});
    }
  }
}

function attachRmsMeter(stream, onLevel) {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx || !stream) {
    return () => {};
  }

  let ctx = null;
  let source = null;
  let analyser = null;
  let rafId = null;
  let stopped = false;
  let lastEmit = 0;

  try {
    ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.72;
    source.connect(analyser);

    const timeData = new Uint8Array(analyser.fftSize);

    const tick = (ts) => {
      if (stopped) return;
      rafId = requestAnimationFrame(tick);
      if (ts - lastEmit < 66) return; // ~15fps throttled
      lastEmit = ts;

      analyser.getByteTimeDomainData(timeData);
      let sumSq = 0;
      for (let i = 0; i < timeData.length; i += 1) {
        const norm = (timeData[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / timeData.length);
      const level = Math.min(1, Math.max(0, rms * 3.2));
      try {
        onLevel?.(level);
      } catch {
        // Ignore callback error
      }
    };

    rafId = requestAnimationFrame(tick);
  } catch {
    // Web Audio unavailable; fail silently for metering
  }

  return () => {
    stopped = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    try {
      source?.disconnect();
      analyser?.disconnect();
    } catch {
      // ignore
    }
    if (ctx && typeof ctx.close === "function") {
      ctx.close().catch(() => {});
    }
    try {
      onLevel?.(0);
    } catch {
      // ignore
    }
  };
}

/**
 * Opens the device microphone with echo/noise cancellation and streams throttled (~15fps) RMS levels (0..1).
 */
export async function startMicMeter({ onLevel, onError } = {}) {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    const err = new Error("Microphone access is not supported in this browser");
    onError?.(err);
    throw err;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
  } catch (err) {
    onError?.(err);
    throw err;
  }

  const stopMeter = attachRmsMeter(stream, onLevel);
  let stopped = false;

  return {
    stream,
    stop() {
      if (stopped) return;
      stopped = true;
      stopMeter();
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    },
  };
}

function mapRecognitionLang(lang) {
  if (!lang) return "en-US";
  const lower = String(lang).toLowerCase();
  if (lower === "de" || lower.startsWith("de-")) return "de-DE";
  if (lower === "en" || lower.startsWith("en-")) return "en-US";
  return lang;
}

/**
 * Continuous Web Speech API transcription session with seamless auto-restart on silence.
 */
export function createLiveSpeechSession({
  lang = "en",
  getSpeaker,
  getElapsedSeconds,
  onInterim,
  onFinalSegment,
  onStatus,
  onError,
} = {}) {
  let active = false;
  let currentLang = mapRecognitionLang(lang);
  let recognition = null;
  let restartTimer = null;
  let fatalError = false;
  let quickStops = 0;
  let startedAt = 0;

  function clearRestartTimer() {
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function teardownRecognition() {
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

  function launchRecognition() {
    if (!active || fatalError) return;
    const SpeechRec =
      typeof window !== "undefined" &&
      (window.SpeechRecognition || window.webkitSpeechRecognition);

    if (!SpeechRec) {
      fatalError = true;
      active = false;
      onStatus?.("unsupported");
      onError?.(new Error("Web Speech API is not supported in this browser"));
      return;
    }

    teardownRecognition();
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = currentLang;
    recognition = rec;
    startedAt = Date.now();

    rec.onstart = () => {
      if (recognition !== rec || !active) return;
      onStatus?.("listening");
    };

    rec.onresult = (event) => {
      if (recognition !== rec || !active) return;
      quickStops = 0;

      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript || "";
        if (result.isFinal) {
          const text = transcript.trim();
          if (text) {
            const rawSec = typeof getElapsedSeconds === "function" ? Number(getElapsedSeconds()) : 0;
            const timeSeconds = Number.isFinite(rawSec) && rawSec >= 0 ? Number(rawSec.toFixed(1)) : 0;
            const speaker = (typeof getSpeaker === "function" ? getSpeaker() : "") || "Consultant";
            onFinalSegment?.({ timeSeconds, speaker, text });
          }
          onInterim?.("");
        } else {
          interim += transcript;
        }
      }

      if (interim.trim()) {
        onInterim?.(interim.trim());
      }
    };

    rec.onerror = (event) => {
      if (recognition !== rec) return;
      const code = event?.error || "unknown";
      // Normal silence / manual abort — let onend handle seamless restart
      if (code === "no-speech" || code === "aborted") {
        return;
      }
      if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture") {
        fatalError = true;
        active = false;
        clearRestartTimer();
        onInterim?.("");
        onStatus?.("error");
        onError?.(new Error(`Speech recognition failed: ${code}`));
        return;
      }
      onError?.(new Error(`Speech recognition warning: ${code}`));
    };

    rec.onend = () => {
      if (recognition !== rec) return;
      recognition = null;
      if (!active || fatalError) {
        onInterim?.("");
        onStatus?.("stopped");
        return;
      }

      const elapsed = Date.now() - startedAt;
      quickStops = elapsed < 1200 ? quickStops + 1 : 0;
      const delay = quickStops > 3 ? 1500 : quickStops > 1 ? 650 : 220;

      onStatus?.("restarting");
      clearRestartTimer();
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (active && !fatalError) {
          launchRecognition();
        }
      }, delay);
    };

    try {
      rec.start();
    } catch (err) {
      if (err?.name === "InvalidStateError") {
        // Already running; ignore
        return;
      }
      onError?.(err);
      clearRestartTimer();
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (active && !fatalError) launchRecognition();
      }, 600);
    }
  }

  return {
    start() {
      if (!isSpeechRecognitionSupported()) {
        onStatus?.("unsupported");
        onError?.(new Error("Web Speech API is not supported in this browser"));
        return false;
      }
      if (active) return true;
      active = true;
      fatalError = false;
      quickStops = 0;
      launchRecognition();
      return true;
    },

    stop() {
      active = false;
      fatalError = false;
      clearRestartTimer();
      teardownRecognition();
      onInterim?.("");
      onStatus?.("stopped");
    },

    setLang(nextLang) {
      const mapped = mapRecognitionLang(nextLang);
      if (mapped === currentLang) return;
      currentLang = mapped;
      if (active) {
        clearRestartTimer();
        teardownRecognition();
        launchRecognition();
      }
    },

    isActive() {
      return active;
    },
  };
}

function pickSupportedAudioMime() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // continue
    }
  }
  return "";
}

/**
 * MediaRecorder voice note recorder with live RMS level metering, duration ticks,
 * and automatic 24 kHz mono WAV transcoding on stop.
 */
export function createVoiceNoteRecorder({ onLevel, onTick, onError } = {}) {
  let recording = false;
  let stream = null;
  let recorder = null;
  let stopMeter = null;
  let tickTimer = null;
  let chunks = [];
  let startedAt = 0;
  let selectedMime = "";
  let stopPromise = null;
  let resolveStop = null;
  let rejectStop = null;
  let cancelled = false;

  function cleanupResources() {
    recording = false;
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (stopMeter) {
      stopMeter();
      stopMeter = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      stream = null;
    }
    recorder = null;
  }

  return {
    async start() {
      if (recording) return;
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      ) {
        const err = new Error("Audio recording is not supported in this browser");
        onError?.(err);
        throw err;
      }

      cancelled = false;
      chunks = [];
      selectedMime = pickSupportedAudioMime();

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
      } catch (err) {
        onError?.(err);
        throw err;
      }

      try {
        const options = selectedMime ? { mimeType: selectedMime } : undefined;
        recorder = options ? new MediaRecorder(stream, options) : new MediaRecorder(stream);
      } catch (err) {
        cleanupResources();
        onError?.(err);
        throw err;
      }

      stopMeter = attachRmsMeter(stream, onLevel);
      startedAt = Date.now();
      recording = true;

      stopPromise = new Promise((res, rej) => {
        resolveStop = res;
        rejectStop = rej;
      });

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };

      recorder.onerror = (ev) => {
        const err = ev?.error || new Error("Voice note recording error");
        cleanupResources();
        onError?.(err);
        rejectStop?.(err);
      };

      recorder.onstop = async () => {
        const durationSeconds = Math.max(0.1, Number(((Date.now() - startedAt) / 1000).toFixed(1)));
        const mimeType = recorder?.mimeType || selectedMime || chunks[0]?.type || "audio/webm";
        const recordedChunks = chunks.slice();
        chunks = [];
        cleanupResources();

        if (cancelled) {
          resolveStop?.(null);
          return;
        }

        const blob = new Blob(recordedChunks, { type: mimeType });
        const wavBlob = await blobToWav(blob, 24000);
        resolveStop?.({
          blob,
          wavBlob,
          durationSeconds,
          mimeType,
        });
      };

      onTick?.(0);
      tickTimer = setInterval(() => {
        if (!recording) return;
        const sec = (Date.now() - startedAt) / 1000;
        onTick?.(Number(sec.toFixed(1)));
      }, 200);

      recorder.start(250);
    },

    async stop() {
      if (!recording || !recorder) {
        return {
          blob: new Blob([], { type: "audio/webm" }),
          wavBlob: new Blob([], { type: "audio/wav" }),
          durationSeconds: 0,
          mimeType: "audio/webm",
        };
      }
      const pending = stopPromise;
      try {
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      } catch (err) {
        cleanupResources();
        onError?.(err);
        throw err;
      }
      return pending;
    },

    cancel() {
      cancelled = true;
      chunks = [];
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          cleanupResources();
        }
      } else {
        cleanupResources();
      }
    },

    isRecording() {
      return recording;
    },
  };
}
