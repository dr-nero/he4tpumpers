// Real browser camera viewfinder, live pre-shutter quality analysis,
// full-resolution frame capture, and JPEG image normalization.

const MAX_CAPTURE_SIDE = 2048;
const ANALYSIS_MAX_SIDE = 160;
const JPEG_QUALITY = 0.9;

let analysisCanvas = null;
let analysisCtx = null;

function getAnalysisCanvas(width, height) {
  if (!analysisCanvas && typeof document !== "undefined") {
    analysisCanvas = document.createElement("canvas");
    analysisCtx = analysisCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (!analysisCanvas || !analysisCtx) return null;
  if (analysisCanvas.width !== width || analysisCanvas.height !== height) {
    analysisCanvas.width = width;
    analysisCanvas.height = height;
  }
  return { canvas: analysisCanvas, ctx: analysisCtx };
}

function sanitizePrefix(prefix) {
  const cleaned = String(prefix || "photo")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return cleaned || "photo";
}

function uniqueFilename(prefix, ext = ".jpg") {
  const safe = sanitizePrefix(prefix);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 6);
  return `${safe}_${stamp}_${rand}${ext}`;
}

function scaleDimensions(width, height, maxSide) {
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width, height };
  const ratio = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

function canvasToBlob(canvas, type = "image/jpeg", quality = JPEG_QUALITY) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Failed to encode image blob"));
        },
        type,
        quality,
      );
      return;
    }
    try {
      const dataUrl = canvas.toDataURL(type, quality);
      const parts = dataUrl.split(",");
      const bin = atob(parts[1] || "");
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      resolve(new Blob([arr], { type }));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Starts the device camera stream (default rear "environment") and attaches it to `videoEl`.
 */
export async function startCameraStream(videoEl, { facingMode = "environment" } = {}) {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera access is not supported in this browser");
  }

  const constraintTiers = [
    {
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    },
    {
      video: { facingMode: { ideal: facingMode } },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ];

  let stream = null;
  let lastErr = null;
  for (const constraints of constraintTiers) {
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
      break;
    } catch (err) {
      lastErr = err;
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        throw err;
      }
    }
  }

  if (!stream) {
    throw lastErr || new Error("Unable to access camera");
  }

  const track = stream.getVideoTracks()[0] || null;
  const capabilities = typeof track?.getCapabilities === "function" ? track.getCapabilities() : null;
  const hasTorch = Boolean(capabilities && "torch" in capabilities && capabilities.torch);

  if (videoEl) {
    videoEl.playsInline = true;
    videoEl.muted = true;
    videoEl.setAttribute("playsinline", "true");
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch {
      // Wait for metadata if autoplay needed readiness
      await new Promise((resolve) => {
        const onReady = () => {
          videoEl.removeEventListener("loadedmetadata", onReady);
          resolve();
        };
        videoEl.addEventListener("loadedmetadata", onReady, { once: true });
        setTimeout(resolve, 600);
      });
      await videoEl.play().catch(() => {});
    }
  }

  let stopped = false;

  return {
    stream,
    track,
    facingMode,
    hasTorch,
    async setTorch(on) {
      if (!track || !hasTorch || typeof track.applyConstraints !== "function") {
        return false;
      }
      try {
        await track.applyConstraints({ advanced: [{ torch: Boolean(on) }] });
        return true;
      } catch {
        return false;
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      if (videoEl && videoEl.srcObject === stream) {
        videoEl.srcObject = null;
      }
    },
  };
}

/**
 * Samples a fast 160px frame from `videoEl` and computes brightness, near-white glare share,
 * Laplacian sharpness variance, and an instant framing hint before shutter press.
 */
export function analyzeVideoFrameMetrics(videoEl) {
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return { brightness: 0, nearWhiteShare: 0, sharpness: 0, hint: null };
  }

  const { width: w, height: h } = scaleDimensions(
    videoEl.videoWidth,
    videoEl.videoHeight,
    ANALYSIS_MAX_SIDE,
  );
  const surface = getAnalysisCanvas(w, h);
  if (!surface || w < 4 || h < 4) {
    return { brightness: 0, nearWhiteShare: 0, sharpness: 0, hint: null };
  }

  let pixels;
  try {
    surface.ctx.drawImage(videoEl, 0, 0, w, h);
    pixels = surface.ctx.getImageData(0, 0, w, h).data;
  } catch {
    return { brightness: 0, nearWhiteShare: 0, sharpness: 0, hint: null };
  }

  const total = w * h;
  const luma = new Float32Array(total);
  let sum = 0;
  let nearWhite = 0;

  for (let i = 0, p = 0; i < total; i += 1, p += 4) {
    const y = 0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2];
    luma[i] = y;
    sum += y;
    if (y >= 250) nearWhite += 1;
  }

  // 4-neighbour Laplacian variance (consistent with backend quickCheck.ts)
  let lapSum = 0;
  let lapSq = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y += 1) {
    const row = y * w;
    for (let x = 1; x < w - 1; x += 1) {
      const idx = row + x;
      const lap = luma[idx - 1] + luma[idx + 1] + luma[idx - w] + luma[idx + w] - 4 * luma[idx];
      lapSum += lap;
      lapSq += lap * lap;
      count += 1;
    }
  }

  const brightness = Number((sum / total).toFixed(1));
  const nearWhiteShare = Number((nearWhite / total).toFixed(4));
  const meanLap = count > 0 ? lapSum / count : 0;
  const sharpness = Number((count > 0 ? Math.max(0, lapSq / count - meanLap * meanLap) : 0).toFixed(1));

  let hint = "Looks sharp";
  if (brightness < 42) {
    hint = "Too dark — turn on light";
  } else if (brightness > 218 || nearWhiteShare > 0.25) {
    hint = "Strong glare — tilt slightly";
  } else if (sharpness < 90) {
    hint = "Hold steady to focus";
  }

  return { brightness, nearWhiteShare, sharpness, hint };
}

/**
 * Captures the current live `<video>` frame as a full-res (<= 2048px) JPEG File
 * along with an object URL preview and pre-shutter quality hint.
 */
export async function captureVideoFrameAsFile(videoEl, filenamePrefix = "site_photo") {
  if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) {
    throw new Error("Camera video is not ready to capture");
  }

  const metrics = analyzeVideoFrameMetrics(videoEl);
  const { width, height } = scaleDimensions(
    videoEl.videoWidth,
    videoEl.videoHeight,
    MAX_CAPTURE_SIDE,
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  ctx.drawImage(videoEl, 0, 0, width, height);
  const blob = await canvasToBlob(canvas, "image/jpeg", JPEG_QUALITY);
  const filename = uniqueFilename(filenamePrefix, ".jpg");
  const file = new File([blob], filename, { type: "image/jpeg", lastModified: Date.now() });
  const previewUrl = URL.createObjectURL(file);

  return {
    file,
    previewUrl,
    quickHint: metrics.hint,
  };
}

function loadFileViaImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        close: () => {},
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image file"));
    };
    img.src = url;
  });
}

async function decodeImageSource(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => {
          try {
            bitmap.close();
          } catch {
            // ignore
          }
        },
      };
    } catch {
      // Fallback to HTMLImageElement
    }
  }
  return loadFileViaImage(file);
}

/**
 * Normalizes any picked image file (including WebP/HEIC/oversized phone shots) into a clean
 * <= 2048px JPEG with a unique timestamped filename so backend JPEG/PNG magic-byte checks pass.
 */
export async function normalizeImageFile(file, prefix = "photo") {
  if (!file) throw new Error("No image file provided");

  const stem = prefix || (file.name ? file.name.replace(/\.[^.]+$/, "") : "photo");

  try {
    const decoded = await decodeImageSource(file);
    try {
      const { width, height } = scaleDimensions(decoded.width, decoded.height, MAX_CAPTURE_SIDE);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable");

      // Paint white matte before drawing so transparent PNG/WebP encodes cleanly to JPEG
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(decoded.source, 0, 0, width, height);

      const blob = await canvasToBlob(canvas, "image/jpeg", JPEG_QUALITY);
      const filename = uniqueFilename(stem, ".jpg");
      return new File([blob], filename, { type: "image/jpeg", lastModified: Date.now() });
    } finally {
      decoded.close();
    }
  } catch {
    // If already JPEG or PNG and canvas decode failed (e.g. non-browser test stub), preserve bytes with unique name
    const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
    const ext = mime === "image/png" ? ".png" : ".jpg";
    const filename = uniqueFilename(stem, ext);
    return new File([file], filename, { type: mime, lastModified: Date.now() });
  }
}
