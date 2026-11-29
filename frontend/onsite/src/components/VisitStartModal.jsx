import React, { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../icons.jsx";
import { startCameraStream } from "../cameraEngine.js";
import { startMicMeter } from "../audioEngine.js";

const PROJECT_TAGS = [
  { label: "PV", icon: "sun" },
  { label: "Heat pump", icon: "fan" },
  { label: "Battery", icon: "battery" },
  { label: "Wallbox", icon: "plug" },
];

export function VisitStartModal({
  open = true,
  asScreen = true,
  onClose,
  onCreate,
  creating = false,
  canClose = true,
}) {
  const [customerName, setCustomerName] = useState("");
  const [siteAddress, setSiteAddress] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [projectTags, setProjectTags] = useState(["PV", "Heat pump"]);
  const [recordingConsent, setRecordingConsent] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");

  const [camStatus, setCamStatus] = useState("idle"); // idle | starting | ready | error
  const [camError, setCamError] = useState("");
  const [micStatus, setMicStatus] = useState("idle"); // idle | starting | ready | error
  const [micError, setMicError] = useState("");
  const [micLevel, setMicLevel] = useState(0);

  const videoRef = useRef(null);
  const camHandleRef = useRef(null);
  const micHandleRef = useRef(null);
  const mountedRef = useRef(true);

  const stopCameraTest = useCallback(() => {
    const h = camHandleRef.current;
    camHandleRef.current = null;
    try {
      h?.stop?.();
    } catch {
      // ignore cleanup errors
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCamStatus("idle");
    setCamError("");
  }, []);

  const stopMicTest = useCallback(() => {
    const h = micHandleRef.current;
    micHandleRef.current = null;
    try {
      h?.stop?.();
    } catch {
      // ignore cleanup errors
    }
    setMicStatus("idle");
    setMicError("");
    setMicLevel(0);
  }, []);

  const runCameraTest = useCallback(async () => {
    stopCameraTest();
    setCamStatus("starting");
    setCamError("");
    try {
      const handle = await startCameraStream(videoRef.current, { facingMode: "environment" });
      if (!mountedRef.current) {
        handle?.stop?.();
        return;
      }
      camHandleRef.current = handle;
      setCamStatus("ready");
    } catch (err) {
      if (!mountedRef.current) return;
      stopCameraTest();
      setCamStatus("error");
      setCamError(err?.message || "Camera unavailable");
    }
  }, [stopCameraTest]);

  const runMicTest = useCallback(async () => {
    stopMicTest();
    setMicStatus("starting");
    setMicError("");
    try {
      const handle = await startMicMeter({
        onLevel: (lvl) => {
          if (mountedRef.current) {
            setMicLevel(Math.max(0, Math.min(1, Number(lvl) || 0)));
          }
        },
      });
      if (!mountedRef.current) {
        handle?.stop?.();
        return;
      }
      micHandleRef.current = handle;
      setMicStatus("ready");
    } catch (err) {
      if (!mountedRef.current) return;
      stopMicTest();
      setMicStatus("error");
      setMicError(err?.message || "Microphone access denied");
    }
  }, [stopMicTest]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopCameraTest();
      stopMicTest();
    };
  }, [stopCameraTest, stopMicTest]);

  // Auto-run non-blocking real hardware readiness checks when screen/modal opens
  useEffect(() => {
    if (!open) {
      stopCameraTest();
      stopMicTest();
      setErrorMsg("");
      return;
    }

    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      void runCameraTest();
      void runMicTest();
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(t);
      stopCameraTest();
      stopMicTest();
    };
  }, [open, runCameraTest, runMicTest, stopCameraTest, stopMicTest]);

  useEffect(() => {
    if (!open || !canClose || asScreen) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, canClose, asScreen, onClose]);

  if (!open) return null;

  function toggleTag(tag) {
    setProjectTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  }

  async function handleToggleCameraTest() {
    if (camStatus === "ready" || camStatus === "starting") {
      stopCameraTest();
      return;
    }
    await runCameraTest();
  }

  async function handleToggleMicTest() {
    if (micStatus === "ready" || micStatus === "starting") {
      stopMicTest();
      return;
    }
    await runMicTest();
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setErrorMsg("");
    const hwStatus = {
      camReady: camStatus === "ready",
      micReady: micStatus === "ready",
    };
    stopCameraTest();
    stopMicTest();
    try {
      await onCreate(
        {
          customerName: customerName.trim() || "New Site Visit",
          siteAddress: siteAddress.trim() || undefined,
          customerPhone: customerPhone.trim() || undefined,
          projectTags: projectTags.length ? projectTags : ["PV"],
          recordingConsent,
        },
        hwStatus,
      );
      setCustomerName("");
      setSiteAddress("");
      setCustomerPhone("");
    } catch (err) {
      setErrorMsg(err?.message || "Failed to create live visit");
    }
  }

  const bars = Array.from({ length: 12 }, (_, idx) => {
    if (micStatus !== "ready") return 16;
    const wave = 0.55 + ((idx * 7) % 5) * 0.14;
    return Math.max(16, Math.min(100, Math.round(micLevel * 100 * wave)));
  });

  const formBody = (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Customer & Site Card */}
      <section className="perm-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            <Icon n="home" s={16} /> Customer &amp; Site
          </span>
          <span className="badge badge-info">Live Postgres</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
              Customer name
            </span>
            <input
              type="text"
              className="input"
              placeholder="e.g. Familie Müller"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
              Site address
            </span>
            <input
              type="text"
              className="input"
              placeholder="e.g. Lindenstraße 14, München"
              value={siteAddress}
              onChange={(e) => setSiteAddress(e.target.value)}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
              Customer phone{" "}
              <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>(magic-link SMS)</span>
            </span>
            <input
              type="tel"
              className="input"
              placeholder="+49 170 1234567"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
            />
          </label>

          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
              Project scope
            </span>
            <div
              style={{ display: "flex", flexWrap: "wrap", gap: 6 }}
              role="group"
              aria-label="Project scope"
            >
              {PROJECT_TAGS.map(({ label, icon }) => {
                const selected = projectTags.includes(label);
                return (
                  <button
                    key={label}
                    type="button"
                    className={"tag-chip" + (selected ? " active" : "")}
                    aria-pressed={selected}
                    onClick={() => toggleTag(label)}
                  >
                    <Icon n={selected ? "check" : icon} s={13} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Real Camera Check Card */}
      <section className="perm-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            <Icon n={camStatus === "error" ? "cameraOff" : "camera"} s={16} /> Camera
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {camStatus === "ready" && (
              <span className="badge badge-ok">
                <Icon n="check" s={12} /> Works
              </span>
            )}
            {camStatus === "starting" && <span className="badge badge-mute">Checking…</span>}
            {camStatus === "error" && <span className="badge badge-warn">Photo picker</span>}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ minHeight: 28, padding: "0 8px" }}
              onClick={() => void handleToggleCameraTest()}
            >
              {camStatus === "ready" ? "Stop" : camStatus === "starting" ? "Cancel" : "Test"}
            </button>
          </div>
        </div>

        <div
          className="cam-preview-box"
          style={{
            padding: camStatus === "ready" ? 0 : 12,
            background: camStatus === "ready" ? "#111318" : "var(--surface-subtle)",
          }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            style={{
              display: camStatus === "ready" ? "block" : "none",
            }}
          />
          {camStatus === "idle" && <span>Tap Test to preview the rear camera.</span>}
          {camStatus === "starting" && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span className="spinner" /> Opening rear camera…
            </span>
          )}
          {camStatus === "error" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <strong style={{ color: "var(--warn-ink)", fontSize: 12.5 }}>
                Use device photo picker
              </strong>
              <span style={{ fontSize: 11.5 }}>
                Live camera stream unavailable ({camError || "no camera"}). Uploading photos works
                normally.
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Real Microphone Check Card */}
      <section className="perm-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            <Icon n={micStatus === "error" ? "micOff" : "mic"} s={16} /> Microphone
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {micStatus === "ready" && (
              <span className="badge badge-ok">
                <Icon n="check" s={12} /> Works
              </span>
            )}
            {micStatus === "starting" && <span className="badge badge-mute">Checking…</span>}
            {micStatus === "error" && <span className="badge badge-warn">No access</span>}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ minHeight: 28, padding: "0 8px" }}
              onClick={() => void handleToggleMicTest()}
            >
              {micStatus === "ready" ? "Stop" : micStatus === "starting" ? "Cancel" : "Test"}
            </button>
          </div>
        </div>

        <div
          className="meter-bars"
          style={{ width: "100%", height: 34 }}
          aria-label="Live microphone level"
        >
          {bars.map((h, i) => (
            <span
              key={i}
              style={{
                height: `${h}%`,
                background: micStatus === "ready" ? "var(--primary)" : "var(--line-strong)",
              }}
            />
          ))}
        </div>

        <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 7 }}>
          {micStatus === "ready" && "Mic live — speak to verify input level."}
          {micStatus === "starting" && "Requesting microphone access…"}
          {micStatus === "idle" && "Tap Test to verify live audio capture."}
          {micStatus === "error" && (
            <span style={{ color: "var(--warn-ink)" }}>
              No microphone access{micError ? ` (${micError})` : ""}. You can continue with photos
              and quick notes.
            </span>
          )}
        </div>
      </section>

      {/* Homeowner Consent Card */}
      <section className="perm-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 7,
            fontWeight: 700,
            fontSize: 14,
            marginBottom: 8,
          }}
        >
          <Icon n="user" s={16} /> Homeowner consent
        </div>
        <label
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 10,
            cursor: "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={recordingConsent}
            onChange={(e) => setRecordingConsent(e.target.checked)}
            style={{
              width: 20,
              height: 20,
              marginTop: 1,
              flex: "none",
              accentColor: "var(--primary)",
              cursor: "pointer",
            }}
          />
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink)" }}>
              The homeowner agreed to recording photos and audio
            </span>
            <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              {recordingConsent
                ? "Live transcription, voice notes, and photo capture will be enabled."
                : "Photos & quick text notes only — you can enable audio later on site."}
            </span>
          </div>
        </label>
      </section>

      {errorMsg && (
        <div className="banner bad" role="alert">
          <Icon n="alert" s={15} />
          <span>{errorMsg}</span>
        </div>
      )}
    </div>
  );

  // Full smartphone screen mode (default)
  if (asScreen) {
    return (
      <form className="screen" onSubmit={handleSubmit}>
        <header className="phone-hdr">
          {canClose ? (
            <button
              type="button"
              className="icon-btn ghost"
              aria-label="Back to visits"
              disabled={creating}
              onClick={() => {
                stopCameraTest();
                stopMicTest();
                onClose?.();
              }}
            >
              <Icon n="chevronLeft" s={20} />
            </button>
          ) : (
            <span style={{ width: 34, flex: "none" }} />
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.2 }}>New site visit</div>
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              Check camera, mic &amp; homeowner consent
            </div>
          </div>
        </header>

        <div className="phone-scroll">{formBody}</div>

        <div className="phone-footer">
          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: "100%", minHeight: 44 }}
            disabled={creating}
          >
            <Icon n={recordingConsent ? "mic" : "camera"} s={17} />
            {creating ? "Starting visit…" : "Start capturing"}
          </button>
        </div>
      </form>
    );
  }

  // Fallback modal presentation when asScreen={false}
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="visit-start-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && canClose) onClose?.();
      }}
    >
      <div className="modal-panel" style={{ maxWidth: 460 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "14px 16px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <h2 id="visit-start-title" style={{ margin: 0, fontSize: 16 }}>
            New site visit
          </h2>
          {canClose && (
            <button
              type="button"
              className="icon-btn ghost"
              aria-label="Close"
              onClick={() => onClose?.()}
            >
              <Icon n="x" s={18} />
            </button>
          )}
        </div>
        <form
          onSubmit={handleSubmit}
          style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}
        >
          <div style={{ padding: "14px 16px", overflowY: "auto", flex: 1 }}>{formBody}</div>
          <div className="phone-footer">
            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: "100%", minHeight: 44 }}
              disabled={creating}
            >
              <Icon n={recordingConsent ? "mic" : "camera"} s={17} />
              {creating ? "Starting visit…" : "Start capturing"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
