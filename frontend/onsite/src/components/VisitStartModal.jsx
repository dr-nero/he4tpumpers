import React, { useEffect, useRef, useState } from "react";
import { Icon } from "../icons.jsx";
import { startCameraStream } from "../cameraEngine.js";
import { startMicMeter } from "../audioEngine.js";

const PROJECT_TAGS = [
  { label: "PV", icon: "sun" },
  { label: "Heat pump", icon: "fan" },
  { label: "Battery", icon: "battery" },
  { label: "Wallbox", icon: "plug" },
];

export function VisitStartModal({ open, onClose, onCreate, creating = false, canClose = true }) {
  const [customerName, setCustomerName] = useState("");
  const [siteAddress, setSiteAddress] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [projectTags, setProjectTags] = useState(["PV", "Heat pump"]);
  const [recordingConsent, setRecordingConsent] = useState(true);
  const [showHardwareCheck, setShowHardwareCheck] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");

  const [camStatus, setCamStatus] = useState("idle"); // idle | starting | ready | error
  const [camError, setCamError] = useState("");
  const [micStatus, setMicStatus] = useState("idle"); // idle | starting | ready | error
  const [micError, setMicError] = useState("");
  const [micLevel, setMicLevel] = useState(0);

  const videoRef = useRef(null);
  const camHandleRef = useRef(null);
  const micHandleRef = useRef(null);

  function stopCameraTest() {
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
  }

  function stopMicTest() {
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
  }

  useEffect(() => {
    if (!open) {
      stopCameraTest();
      stopMicTest();
      setErrorMsg("");
    }
    return () => {
      stopCameraTest();
      stopMicTest();
    };
  }, [open]);

  useEffect(() => {
    if (!open || !canClose) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, canClose, onClose]);

  if (!open) return null;

  function toggleTag(tag) {
    setProjectTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  }

  async function handleTestCamera() {
    if (camStatus === "ready" || camStatus === "starting") {
      stopCameraTest();
      return;
    }
    setCamStatus("starting");
    setCamError("");
    try {
      const handle = await startCameraStream(videoRef.current, { facingMode: "environment" });
      camHandleRef.current = handle;
      setCamStatus("ready");
    } catch (err) {
      stopCameraTest();
      setCamStatus("error");
      setCamError(err?.message || "No camera detected");
    }
  }

  async function handleTestMic() {
    if (micStatus === "ready" || micStatus === "starting") {
      stopMicTest();
      return;
    }
    setMicStatus("starting");
    setMicError("");
    try {
      const handle = await startMicMeter({
        onLevel: (lvl) => setMicLevel(Math.max(0, Math.min(1, Number(lvl) || 0))),
      });
      micHandleRef.current = handle;
      setMicStatus("ready");
    } catch (err) {
      stopMicTest();
      setMicStatus("error");
      setMicError(err?.message || "Mic permission denied");
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setErrorMsg("");
    stopCameraTest();
    stopMicTest();
    try {
      await onCreate({
        customerName: customerName.trim() || "New Site Visit",
        siteAddress: siteAddress.trim() || undefined,
        customerPhone: customerPhone.trim() || undefined,
        customerEmail: customerEmail.trim() || undefined,
        projectTags: projectTags.length ? projectTags : ["PV"],
        recordingConsent,
      });
      setCustomerName("");
      setSiteAddress("");
      setCustomerPhone("");
      setCustomerEmail("");
    } catch (err) {
      setErrorMsg(err?.message || "Failed to create live visit");
    }
  }

  const bars = Array.from({ length: 10 }, (_, idx) => {
    const pct = micStatus === "ready"
      ? Math.max(14, Math.min(100, Math.round(micLevel * 100 * (0.65 + (idx % 4) * 0.16))))
      : 14;
    return pct;
  });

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
      <div className="modal-panel" style={{ maxWidth: 620 }}>
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
            padding: "16px 18px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: "var(--primary-soft)",
                color: "var(--primary-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon n="camera" s={19} />
            </span>
            <div>
              <h2 id="visit-start-title" style={{ margin: 0, fontSize: 16.5 }}>
                Start Live On-Site Visit
              </h2>
              <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                Create a live visit in Postgres, check camera &amp; mic readiness, and record consent.
              </div>
            </div>
          </div>
          {canClose && (
            <button
              type="button"
              className="icon-btn ghost"
              aria-label="Close new visit modal"
              onClick={() => onClose?.()}
            >
              <Icon n="x" s={18} />
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
          <div
            style={{
              padding: "16px 18px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  Customer Name
                </span>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g. Familie Müller"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  autoFocus
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  Site Address
                </span>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g. Lindenstraße 14, 80335 München"
                  value={siteAddress}
                  onChange={(e) => setSiteAddress(e.target.value)}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  Customer Phone <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>(magic-link SMS)</span>
                </span>
                <input
                  type="tel"
                  className="input"
                  placeholder="+49 170 1234567"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  Customer Email <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>(optional)</span>
                </span>
                <input
                  type="email"
                  className="input"
                  placeholder="familie.mueller@example.de"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                />
              </label>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                Project Scope
              </span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="group" aria-label="Project scope">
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
                      <Icon n={selected ? "check" : icon} s={14} />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Hardware Readiness Check */}
            <div className="card-subtle" style={{ padding: 0, overflow: "hidden" }}>
              <button
                type="button"
                aria-expanded={showHardwareCheck}
                onClick={() => setShowHardwareCheck((v) => !v)}
                style={{
                  width: "100%",
                  border: "none",
                  background: "transparent",
                  padding: "11px 13px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  fontWeight: 600,
                  fontSize: 13,
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                  <Icon n="sliders" s={15} /> Hardware Readiness Check
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {camStatus === "ready" && <span className="badge badge-ok">Camera Ready</span>}
                  {micStatus === "ready" && <span className="badge badge-ok">Mic Ready</span>}
                  <Icon n={showHardwareCheck ? "chevronDown" : "chevronRight"} s={15} />
                </span>
              </button>

              {showHardwareCheck && (
                <div
                  style={{
                    padding: "0 13px 13px",
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: 10,
                  }}
                >
                  {/* Camera check */}
                  <div className="card" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <Icon n="camera" s={14} /> Camera
                      </span>
                      <button type="button" className="btn btn-sm" onClick={handleTestCamera}>
                        {camStatus === "ready" ? "Stop" : camStatus === "starting" ? "Starting..." : "Test Camera"}
                      </button>
                    </div>
                    <div
                      style={{
                        borderRadius: "var(--r-xs)",
                        overflow: "hidden",
                        background: camStatus === "ready" ? "#020617" : "var(--surface-subtle)",
                        border: "1px solid var(--line)",
                        minHeight: 96,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: camStatus === "ready" ? 0 : 10,
                        textAlign: "center",
                        fontSize: 12,
                        color: "var(--ink-muted)",
                      }}
                    >
                      <video
                        ref={videoRef}
                        playsInline
                        muted
                        autoPlay
                        style={{
                          width: "100%",
                          height: 112,
                          objectFit: "cover",
                          display: camStatus === "ready" ? "block" : "none",
                        }}
                      />
                      {camStatus === "idle" && <span>Tap &ldquo;Test Camera&rdquo; to preview lens</span>}
                      {camStatus === "starting" && <span>Requesting camera access...</span>}
                      {camStatus === "error" && (
                        <span style={{ color: "var(--warn-ink)" }}>
                          No camera detected — file upload works{camError ? ` (${camError})` : ""}
                        </span>
                      )}
                    </div>
                    {camStatus === "ready" && (
                      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ok-ink)", display: "flex", alignItems: "center", gap: 5 }}>
                        <Icon n="checkCircle" s={14} /> Camera Ready
                      </div>
                    )}
                  </div>

                  {/* Mic check */}
                  <div className="card" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <Icon n="mic" s={14} /> Microphone
                      </span>
                      <button type="button" className="btn btn-sm" onClick={handleTestMic}>
                        {micStatus === "ready" ? "Stop" : micStatus === "starting" ? "Starting..." : "Test Microphone"}
                      </button>
                    </div>
                    <div
                      style={{
                        borderRadius: "var(--r-xs)",
                        background: "var(--surface-subtle)",
                        border: "1px solid var(--line)",
                        minHeight: 96,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 10,
                        gap: 8,
                        textAlign: "center",
                        fontSize: 12,
                        color: "var(--ink-muted)",
                      }}
                    >
                      {micStatus === "ready" ? (
                        <>
                          <div className="meter-bars" style={{ width: "100%", height: 34 }} aria-label="Live microphone level">
                            {bars.map((h, i) => (
                              <span key={i} style={{ height: `${h}%` }} />
                            ))}
                          </div>
                          <span style={{ color: "var(--ok-ink)", fontWeight: 600 }}>
                            Mic active — speak to test input
                          </span>
                        </>
                      ) : micStatus === "error" ? (
                        <span style={{ color: "var(--warn-ink)" }}>
                          Mic unavailable — text notes &amp; photos work{micError ? ` (${micError})` : ""}
                        </span>
                      ) : (
                        <span>
                          {micStatus === "starting"
                            ? "Requesting microphone access..."
                            : 'Tap "Test Microphone" to verify live audio'}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Homeowner Recording Consent */}
            <label
              className={"banner" + (recordingConsent ? " ok" : "")}
              style={{ cursor: "pointer", alignItems: "flex-start" }}
            >
              <input
                type="checkbox"
                checked={recordingConsent}
                onChange={(e) => setRecordingConsent(e.target.checked)}
                style={{ width: 16, height: 16, marginTop: 2, accentColor: "var(--ok)" }}
              />
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <strong>
                  Homeowner consents to on-site photo and audio capture for installation planning
                </strong>
                <span style={{ fontSize: 12, opacity: 0.9 }}>
                  {recordingConsent
                    ? "Live audio transcription, voice notes, and photo capture enabled."
                    : "Photos & quick text notes only — you can record audio consent later during the visit."}
                </span>
              </div>
            </label>

            {errorMsg && <div className="banner bad">{errorMsg}</div>}
          </div>

          <div
            style={{
              padding: "12px 18px",
              borderTop: "1px solid var(--line)",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 10,
              background: "var(--surface-subtle)",
            }}
          >
            {canClose && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={creating}
                onClick={() => onClose?.()}
              >
                Cancel
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={creating}>
              <Icon n="chevronRight" s={16} />
              {creating ? "Creating Visit..." : "Start Live Visit"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
