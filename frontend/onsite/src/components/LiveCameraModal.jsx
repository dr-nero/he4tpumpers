import React, { useEffect, useRef, useState } from "react";
import { Icon } from "../icons.jsx";
import {
  analyzeVideoFrameMetrics,
  captureVideoFrameAsFile,
  normalizeImageFile,
  startCameraStream,
} from "../cameraEngine.js";

function mapMetricsHint(metrics) {
  const hint = metrics?.hint;
  if (!hint) return { tone: "neutral", text: "Framing preview..." };
  return {
    tone: hint === "Looks sharp" ? "ok" : "warn",
    text: hint,
  };
}

export function LiveCameraModal({
  open,
  targetSlot,
  visitId,
  photoUrls = {},
  onCaptureFile,
  onDeletePhoto,
  onClose,
  lastCapture,
}) {
  const [facingMode, setFacingMode] = useState("environment");
  const [streamState, setStreamState] = useState("idle"); // idle | starting | active | fallback
  const [streamError, setStreamError] = useState("");
  const [hasTorch, setHasTorch] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [qualityHint, setQualityHint] = useState({ tone: "neutral", text: "Initializing lens..." });
  const [flashActive, setFlashActive] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [sessionCount, setSessionCount] = useState(0);
  const [dismissedCaptureId, setDismissedCaptureId] = useState(null);

  const videoRef = useRef(null);
  const cameraHandleRef = useRef(null);
  const fileInputRef = useRef(null);
  const galleryInputRef = useRef(null);
  const qualityTimerRef = useRef(null);

  function stopCamera() {
    if (qualityTimerRef.current) {
      clearInterval(qualityTimerRef.current);
      qualityTimerRef.current = null;
    }
    const handle = cameraHandleRef.current;
    cameraHandleRef.current = null;
    try {
      handle?.stop?.();
    } catch {
      // ignore cleanup errors
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setHasTorch(false);
  }

  useEffect(() => {
    if (!open) {
      stopCamera();
      setStreamState("idle");
      setSessionCount(0);
      setDismissedCaptureId(null);
      return;
    }

    let cancelled = false;
    setStreamState("starting");
    setStreamError("");

    (async () => {
      try {
        const handle = await startCameraStream(videoRef.current, { facingMode });
        if (cancelled) {
          handle?.stop?.();
          return;
        }
        cameraHandleRef.current = handle;
        setHasTorch(Boolean(handle?.hasTorch));
        setTorchOn(false);
        setStreamState("active");
        setQualityHint({ tone: "ok", text: "Looks sharp" });

        qualityTimerRef.current = setInterval(() => {
          if (!videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const metrics = analyzeVideoFrameMetrics(videoRef.current);
            setQualityHint(mapMetricsHint(metrics));
          } catch {
            // ignore transient frame read errors
          }
        }, 650);
      } catch (err) {
        if (cancelled) return;
        stopCamera();
        setStreamState("fallback");
        setStreamError(err?.message || "Camera access unavailable on this device.");
      }
    })();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, facingMode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  async function handleToggleTorch() {
    const h = cameraHandleRef.current;
    if (!h?.hasTorch || typeof h.setTorch !== "function") return;
    const next = !torchOn;
    const ok = await h.setTorch(next);
    if (ok) setTorchOn(next);
  }

  async function handleShutter() {
    if (!videoRef.current || capturing || streamState !== "active") return;
    setCapturing(true);
    setFlashActive(true);
    setTimeout(() => setFlashActive(false), 160);
    try {
      const prefix =
        (targetSlot?.slotTitle || targetSlot?.title || "site_photo")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_|_$/g, "")
          .slice(0, 32) || "site_photo";
      const captured = await captureVideoFrameAsFile(videoRef.current, prefix);
      const file = captured?.file || captured;
      if (captured?.previewUrl) {
        URL.revokeObjectURL(captured.previewUrl);
      }
      setSessionCount((c) => c + 1);
      setDismissedCaptureId(null);
      await onCaptureFile?.(file, targetSlot);
    } catch (err) {
      setStreamError(err?.message || "Capture failed — try again or upload a photo.");
    } finally {
      setCapturing(false);
    }
  }

  async function handleFilesChosen(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && (!f.type || f.type.startsWith("image/")));
    if (!files.length) return;
    setCapturing(true);
    setDismissedCaptureId(null);
    const prefix =
      (targetSlot?.slotTitle || targetSlot?.title || "site_photo")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 32) || "site_photo";
    try {
      for (const raw of files) {
        const normalized = await normalizeImageFile(raw, prefix);
        setSessionCount((c) => c + 1);
        await onCaptureFile?.(normalized || raw, targetSlot);
      }
    } finally {
      setCapturing(false);
    }
  }

  async function handleDeleteAndRetake() {
    if (!lastCapture) return;
    const capId = lastCapture.id || lastCapture.photoId || lastCapture.filename;
    setDismissedCaptureId(capId);
    if (lastCapture.photoId || lastCapture.filename) {
      await onDeletePhoto?.(lastCapture.photoId, lastCapture.filename);
    }
  }

  const activeFeedback =
    lastCapture &&
    (lastCapture.id || lastCapture.photoId || lastCapture.filename) !== dismissedCaptureId
      ? lastCapture
      : null;

  const feedbackThumb = activeFeedback
    ? activeFeedback.previewUrl || (activeFeedback.filename ? photoUrls[activeFeedback.filename] : null)
    : null;

  const isRetakeAdvised =
    activeFeedback &&
    (activeFeedback.status === "retake" ||
      activeFeedback.quickCheck?.ok === false ||
      activeFeedback.retake?.needed);

  const targetLabel = targetSlot ? targetSlot.slotTitle || targetSlot.title || "Target photo" : null;

  return (
    <div
      className="camera-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Live site camera"
      data-visit-id={visitId || ""}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        className="sr-only"
        onChange={(e) => {
          void handleFilesChosen(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        onChange={(e) => {
          void handleFilesChosen(e.target.files);
          e.target.value = "";
        }}
      />

      {/* Live Video Background */}
      <video
        ref={videoRef}
        playsInline
        autoPlay
        muted
        className="camera-video"
        style={{ display: streamState === "active" ? "block" : "none" }}
      />

      {flashActive && (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(255,255,255,0.68)",
            zIndex: 5,
            pointerEvents: "none",
          }}
        />
      )}

      {/* Top HUD — compact for 360–412px phone frame */}
      <div className="camera-hud-top">
        <button
          type="button"
          className="btn btn-sm"
          style={{
            background: "rgba(17, 19, 24, 0.72)",
            color: "#ffffff",
            borderColor: "rgba(255, 255, 255, 0.24)",
            flex: "none",
          }}
          aria-label="Close camera"
          onClick={() => onClose?.()}
        >
          <Icon n="x" s={15} /> Done
        </button>

        <div
          className="camera-hint-pill"
          title={targetSlot?.description || targetLabel || "Auto-triage photo"}
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            justifyContent: "center",
            overflow: "hidden",
          }}
        >
          <Icon n={targetLabel ? "camera" : "spark"} s={13} />
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {targetLabel ? targetLabel : "Auto-triage"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: "none" }}>
          {hasTorch && (
            <button
              type="button"
              className="icon-btn"
              style={{
                width: 34,
                height: 34,
                background: torchOn ? "var(--warn)" : "rgba(17, 19, 24, 0.72)",
                color: "#ffffff",
                borderColor: "rgba(255, 255, 255, 0.24)",
              }}
              aria-label={torchOn ? "Turn torch off" : "Turn torch on"}
              aria-pressed={torchOn}
              onClick={handleToggleTorch}
            >
              <Icon n="sun" s={16} />
            </button>
          )}
          {streamState === "active" && (
            <button
              type="button"
              className="icon-btn"
              style={{
                width: 34,
                height: 34,
                background: "rgba(17, 19, 24, 0.72)",
                color: "#ffffff",
                borderColor: "rgba(255, 255, 255, 0.24)",
              }}
              aria-label="Flip camera"
              onClick={() =>
                setFacingMode((m) => (m === "environment" ? "user" : "environment"))
              }
            >
              <Icon n="flip" s={16} />
            </button>
          )}
        </div>
      </div>

      {/* Center Stage (Quality Hint / Fallback Upload) */}
      <div
        style={{
          position: "relative",
          zIndex: 2,
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: streamState === "active" ? "flex-start" : "center",
          padding: "8px 14px",
          gap: 8,
          pointerEvents: streamState === "active" ? "none" : "auto",
          overflowY: streamState === "fallback" ? "auto" : "hidden",
        }}
      >
        {streamState === "active" && (
          <>
            <div className={`camera-hint-pill ${qualityHint.tone}`}>
              <Icon n={qualityHint.tone === "ok" ? "checkCircle" : "alert"} s={14} />
              <span>{qualityHint.text}</span>
            </div>
            {targetSlot?.description && (
              <div
                style={{
                  background: "rgba(17, 19, 24, 0.72)",
                  color: "#f1f5f9",
                  padding: "6px 10px",
                  borderRadius: "var(--r-sm)",
                  fontSize: 12,
                  lineHeight: 1.35,
                  width: "100%",
                  textAlign: "center",
                  backdropFilter: "blur(6px)",
                }}
              >
                {targetSlot.description}
              </div>
            )}
          </>
        )}

        {streamState === "starting" && (
          <div
            className="card"
            style={{
              width: "100%",
              maxWidth: 320,
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
              padding: 20,
            }}
          >
            <span className="spinner" />
            <strong style={{ fontSize: 14.5 }}>Opening device camera...</strong>
            <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
              Allow camera permission to snap site photos directly.
            </span>
          </div>
        )}

        {streamState === "fallback" && (
          <div
            className="card"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void handleFilesChosen(e.dataTransfer?.files);
            }}
            style={{
              width: "100%",
              padding: 18,
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
              border: dragOver ? "2px dashed var(--primary)" : "1px solid var(--line)",
              background: dragOver ? "var(--primary-soft)" : "var(--surface)",
            }}
          >
            <span
              style={{
                width: 46,
                height: 46,
                borderRadius: "50%",
                background: "var(--primary-soft)",
                color: "var(--primary-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon n="cameraOff" s={22} />
            </span>
            <h3 style={{ margin: 0, fontSize: 15.5 }}>Take Photo or Upload</h3>
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--ink-muted)" }}>
              {streamError || "Camera stream unavailable — use native camera or choose a file."}
            </p>
            {targetSlot?.description && (
              <div className="banner" style={{ width: "100%", textAlign: "left" }}>
                <span>
                  <strong>Target:</strong> {targetSlot.description}
                </span>
              </div>
            )}
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: "100%" }}
              disabled={capturing}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon n="upload" s={16} />
              {capturing ? "Processing photo..." : "Take Photo / Choose File"}
            </button>
            <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              Or drop JPEG / PNG / HEIC photos here
            </span>
          </div>
        )}
      </div>

      {/* Bottom HUD + Instant Server Quick-Check / Retake Banner */}
      <div className="camera-hud-bot">
        {activeFeedback && (
          <div
            role="status"
            aria-live="polite"
            style={{
              width: "100%",
              background: isRetakeAdvised
                ? "rgba(120, 53, 15, 0.95)"
                : activeFeedback.status === "error"
                  ? "rgba(136, 19, 55, 0.95)"
                  : "rgba(17, 19, 24, 0.92)",
              border: `1px solid ${
                isRetakeAdvised
                  ? "rgba(253, 230, 138, 0.75)"
                  : activeFeedback.status === "error"
                    ? "rgba(251, 113, 133, 0.75)"
                    : "rgba(255, 255, 255, 0.2)"
              }`,
              borderRadius: "var(--r-md)",
              padding: "9px 10px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
              color: "#ffffff",
              backdropFilter: "blur(8px)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
              {feedbackThumb && (
                <img
                  src={feedbackThumb}
                  alt={activeFeedback.filename || "Captured photo"}
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 8,
                    objectFit: "cover",
                    flex: "none",
                    border: "1px solid rgba(255,255,255,0.25)",
                  }}
                />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.3 }}>
                  {activeFeedback.status === "uploading" && "Uploading & checking sharpness..."}
                  {activeFeedback.status === "queued_offline" && "Queued offline — syncs on reconnect"}
                  {activeFeedback.status === "error" && (activeFeedback.message || "Upload failed")}
                  {!isRetakeAdvised &&
                    (activeFeedback.status === "ok" || activeFeedback.status === "analyzing") &&
                    "✓ Sharp — Gemini Vision triaging..."}
                  {isRetakeAdvised &&
                    `Retake advised: ${
                      activeFeedback.quickCheck?.message ||
                      activeFeedback.retake?.message ||
                      activeFeedback.message ||
                      "Check focus or lighting"
                    }`}
                </div>
                {activeFeedback.filename && (
                  <div
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      opacity: 0.78,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {activeFeedback.filename}
                  </div>
                )}
              </div>
              {!isRetakeAdvised && (
                <button
                  type="button"
                  className="icon-btn ghost"
                  style={{ width: 28, height: 28, color: "#ffffff" }}
                  aria-label="Dismiss status"
                  onClick={() =>
                    setDismissedCaptureId(
                      activeFeedback.id || activeFeedback.photoId || activeFeedback.filename,
                    )
                  }
                >
                  <Icon n="x" s={14} />
                </button>
              )}
            </div>

            {isRetakeAdvised && (
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{
                    flex: 1,
                    background: "#fef3c7",
                    color: "#92400e",
                    borderColor: "#fde68a",
                  }}
                  onClick={handleDeleteAndRetake}
                >
                  <Icon n="trash" s={13} /> Delete &amp; Retake
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{
                    background: "rgba(255,255,255,0.12)",
                    color: "#ffffff",
                    borderColor: "rgba(255,255,255,0.25)",
                  }}
                  onClick={() =>
                    setDismissedCaptureId(
                      activeFeedback.id || activeFeedback.photoId || activeFeedback.filename,
                    )
                  }
                >
                  Keep
                </button>
              </div>
            )}
          </div>
        )}

        <div
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <button
            type="button"
            className="btn btn-sm"
            style={{
              minWidth: 88,
              background: "rgba(17, 19, 24, 0.76)",
              color: "#ffffff",
              borderColor: "rgba(255, 255, 255, 0.24)",
            }}
            disabled={capturing}
            onClick={() => galleryInputRef.current?.click()}
          >
            <Icon n="upload" s={14} /> Upload
          </button>

          <button
            type="button"
            className="camera-shutter"
            aria-label="Capture photo"
            disabled={capturing}
            onClick={() => {
              if (streamState === "active") void handleShutter();
              else fileInputRef.current?.click();
            }}
          />

          <button
            type="button"
            className="btn btn-sm"
            style={{
              minWidth: 88,
              background: "rgba(17, 19, 24, 0.76)",
              color: "#ffffff",
              borderColor: "rgba(255, 255, 255, 0.24)",
            }}
            onClick={() => onClose?.()}
          >
            <span className="mono">{sessionCount}</span> Taken
          </button>
        </div>
      </div>
    </div>
  );
}
