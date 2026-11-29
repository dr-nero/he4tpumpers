import React, { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons.jsx";
import { blobToWav, createVoiceNoteRecorder } from "../audioEngine.js";

function fmtSec(sec) {
  if (typeof sec !== "number" || Number.isNaN(sec)) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function fmtShortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function CapturePanel({
  visitId,
  meta,
  pendingPhotos = [],
  transcript,
  voiceNotes = [],
  messages = [],
  photoUrls = {},
  optimisticPhotos = [],
  isRecording = false,
  speechSupported = false,
  speechLang = "en-US",
  activeSpeaker = "Consultant",
  interimText = "",
  micLevel = 0,
  online = true,
  onToggleRecording,
  onChangeLang,
  onChangeSpeaker,
  onToggleConsent,
  onAppendManualSegment,
  onUploadVoiceNote,
  onPostQuickNote,
  onOpenCamera,
  onOpenLightbox,
  onDeletePhoto,
}) {
  const [manualText, setManualText] = useState("");
  const [sendingManual, setSendingManual] = useState(false);

  const [quickNote, setQuickNote] = useState("");
  const [sendingNote, setSendingNote] = useState(false);

  // Voice note recorder state (uses audioEngine's built-in onLevel + onTick + WAV transcode!)
  const [vnRecording, setVnRecording] = useState(false);
  const [vnElapsed, setVnElapsed] = useState(0);
  const [vnLevel, setVnLevel] = useState(0);
  const [vnUploading, setVnUploading] = useState(false);
  const [vnError, setVnError] = useState("");
  const vnRecorderRef = useRef(null);
  const transcriptEndRef = useRef(null);

  const consentGranted = Boolean(meta?.recordingConsent);
  const segments = transcript?.segments || [];

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [segments.length, interimText]);

  useEffect(() => {
    return () => {
      try {
        vnRecorderRef.current?.cancel?.();
      } catch {
        // ignore
      }
      vnRecorderRef.current = null;
      setVnRecording(false);
      setVnLevel(0);
      setVnElapsed(0);
    };
  }, [visitId]);

  const combinedPhotos = useMemo(() => {
    const byKey = new Map();
    for (const p of pendingPhotos) {
      byKey.set(p.filename || p.id, { ...p, _source: "server" });
    }
    for (const opt of optimisticPhotos) {
      const key = opt.filename || opt.id;
      if (!byKey.has(key)) byKey.set(key, { ...opt, _source: "optimistic" });
    }
    return Array.from(byKey.values()).sort(
      (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime(),
    );
  }, [pendingPhotos, optimisticPhotos]);

  async function handleStartVoiceNote() {
    setVnError("");
    if (!consentGranted) {
      await onToggleConsent?.(true);
    }
    try {
      const recorder = createVoiceNoteRecorder({
        onLevel: (lvl) => setVnLevel(Math.max(0, Math.min(1, Number(lvl) || 0))),
        onTick: (sec) => setVnElapsed(sec),
        onError: (err) => setVnError(err?.message || "Voice note recording error"),
      });
      vnRecorderRef.current = recorder;
      await recorder.start();
      setVnRecording(true);
      setVnElapsed(0);
    } catch (err) {
      vnRecorderRef.current = null;
      setVnRecording(false);
      setVnError(err?.message || "Could not access microphone for voice note.");
    }
  }

  async function handleStopAndSendVoiceNote() {
    const recorder = vnRecorderRef.current;
    if (!recorder) return;
    setVnUploading(true);
    setVnError("");
    try {
      const result = await recorder.stop();
      vnRecorderRef.current = null;
      setVnRecording(false);
      setVnLevel(0);
      setVnElapsed(0);
      if (!result) return;
      let wavBlob = result.wavBlob || result.blob;
      if (!result.wavBlob && result.blob) {
        wavBlob = await blobToWav(result.blob, 24000);
      }
      if (!wavBlob || wavBlob.size === 0) {
        setVnError("Recorded audio was empty.");
        return;
      }
      const ext = wavBlob.type?.includes("wav") ? "wav" : "webm";
      const file =
        wavBlob instanceof File
          ? wavBlob
          : new File([wavBlob], `voice_note_${Date.now()}.${ext}`, {
              type: wavBlob.type || "audio/wav",
            });
      await onUploadVoiceNote?.(file);
    } catch (err) {
      setVnRecording(false);
      setVnError(err?.message || "Could not upload voice note.");
    } finally {
      setVnUploading(false);
    }
  }

  function handleCancelVoiceNote() {
    try {
      vnRecorderRef.current?.cancel?.();
    } catch {
      // ignore
    }
    vnRecorderRef.current = null;
    setVnRecording(false);
    setVnLevel(0);
    setVnElapsed(0);
  }

  async function handleSubmitManualSegment(e) {
    e.preventDefault();
    const trimmed = manualText.trim();
    if (!trimmed || sendingManual) return;
    setSendingManual(true);
    try {
      await onAppendManualSegment?.(activeSpeaker, trimmed);
      setManualText("");
    } finally {
      setSendingManual(false);
    }
  }

  async function handleSubmitQuickNote(e) {
    e.preventDefault();
    const trimmed = quickNote.trim();
    if (!trimmed || sendingNote) return;
    setSendingNote(true);
    try {
      await onPostQuickNote?.(trimmed);
      setQuickNote("");
    } finally {
      setSendingNote(false);
    }
  }

  const isGerman = String(speechLang || "").toLowerCase().startsWith("de");
  const liveBars = Array.from({ length: 8 }, (_, idx) => {
    if (!isRecording) return 15;
    return Math.max(16, Math.min(100, Math.round(micLevel * 100 * (0.65 + (idx % 4) * 0.18))));
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Primary Camera Action */}
      <button
        type="button"
        className="btn btn-primary"
        style={{ width: "100%", minHeight: 44 }}
        onClick={() => onOpenCamera?.(null)}
      >
        <Icon n="camera" s={18} />
        <span>Open Live Camera</span>
      </button>

      {/* Live Conversation Mic & Transcript */}
      <section className={"mic-card" + (isRecording ? " recording" : "")}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7, fontWeight: 700, fontSize: 13.5 }}>
            <Icon n={isRecording ? "mic" : "wave"} s={16} />
            <span>Live Conversation</span>
            {isRecording && (
              <span className="badge badge-bad">
                <span className="live-dot recording" /> REC
              </span>
            )}
          </div>

          <div className="seg-tabs" role="group" aria-label="Speech language">
            <button
              type="button"
              className={!isGerman ? "active" : ""}
              onClick={() => onChangeLang?.("en-US")}
            >
              EN
            </button>
            <button
              type="button"
              className={isGerman ? "active" : ""}
              onClick={() => onChangeLang?.("de-DE")}
            >
              DE
            </button>
          </div>
        </div>

        {!consentGranted ? (
          <div className="banner warn" style={{ flexDirection: "column", gap: 8 }}>
            <div>
              <strong>Homeowner recording consent not recorded</strong>
              <div style={{ fontSize: 12 }}>
                Photos and quick text notes work now. Record consent to enable live audio transcription.
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onToggleConsent?.(true)}
            >
              <Icon n="checkCircle" s={14} /> Record homeowner consent &amp; enable mic
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                className={"btn btn-sm " + (isRecording ? "btn-danger" : "btn-primary")}
                disabled={!speechSupported}
                onClick={() => onToggleRecording?.()}
              >
                <Icon n={isRecording ? "square" : "mic"} s={14} />
                {isRecording ? "Pause Mic" : "Start Live Mic"}
              </button>

              <div
                className={"meter-bars" + (isRecording ? " recording" : "")}
                style={{ flex: 1 }}
                aria-label="Live microphone amplitude"
              >
                {liveBars.map((h, i) => (
                  <span key={i} style={{ height: `${h}%` }} />
                ))}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 12, color: "var(--ink-muted)", fontWeight: 600 }}>Speaker:</span>
              <div className="seg-tabs" role="group" aria-label="Active speaker">
                {["Consultant", "Homeowner"].map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    className={activeSpeaker === sp ? "active" : ""}
                    onClick={() => onChangeSpeaker?.(sp)}
                  >
                    {sp}
                  </button>
                ))}
              </div>
            </div>

            {!speechSupported && (
              <div className="banner" style={{ padding: "8px 10px", fontSize: 12 }}>
                <Icon n="alert" s={14} />
                <span>
                  Browser live speech-to-text unavailable — use Record Voice Note (server STT) or Quick Note below.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Transcript Stream */}
        <div className="transcript-box">
          {interimText && (
            <div className="transcript-interim">
              <span className="live-dot recording" />
              <span>
                <strong>{activeSpeaker}:</strong> {interimText}
              </span>
            </div>
          )}

          <div className="transcript-list" aria-live="polite">
            {segments.length === 0 ? (
              <div style={{ padding: 10, fontSize: 12.5, color: "var(--ink-muted)", fontStyle: "italic" }}>
                No transcript segments yet. Start live mic or add a spoken utterance below.
              </div>
            ) : (
              segments.map((seg, idx) => {
                const isHomeowner = /homeowner|customer|kunde/i.test(seg.speaker || "");
                return (
                  <div
                    key={`${seg.segmentIndex ?? idx}-${idx}`}
                    className={"transcript-seg" + (isHomeowner ? " homeowner" : "")}
                  >
                    <div className="transcript-seg-meta">
                      <span>{seg.speaker || "Speaker"}</span>
                      <span className="mono">{fmtSec(seg.timeSeconds)}</span>
                    </div>
                    <div>{seg.text}</div>
                  </div>
                );
              })
            )}
            <div ref={transcriptEndRef} />
          </div>
        </div>

        {/* Manual Utterance Input */}
        <form className="note-form" onSubmit={handleSubmitManualSegment}>
          <input
            type="text"
            className="input"
            style={{ minHeight: 34, fontSize: 12.5 }}
            placeholder={`Add ${activeSpeaker} quote to transcript...`}
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-sm"
            disabled={sendingManual || !manualText.trim()}
            aria-label="Send quote to transcript"
          >
            <Icon n="send" s={14} />
          </button>
        </form>
      </section>

      {/* Voice Note Recorder (WAV -> Gradium / Gemini STT) */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13.5 }}>
            <Icon n="volume" s={15} /> Voice Notes (WAV STT)
          </span>
          <span className="badge badge-mute mono">{voiceNotes.length}</span>
        </div>

        {!vnRecording ? (
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: "100%" }}
            disabled={vnUploading}
            onClick={handleStartVoiceNote}
          >
            <Icon n="mic" s={14} />
            {vnUploading ? "Encoding 24 kHz WAV & uploading..." : "Record Voice Note"}
          </button>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="voice-rec-bar">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span className="live-dot recording" />
                <span className="mono">{fmtSec(vnElapsed)}</span>
              </span>
              <div
                style={{
                  flex: 1,
                  height: 8,
                  background: "rgba(220,38,38,0.16)",
                  borderRadius: 99,
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${Math.max(8, Math.round(vnLevel * 100))}%`,
                    background: "var(--bad)",
                    transition: "width 0.08s linear",
                  }}
                />
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={handleCancelVoiceNote}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleStopAndSendVoiceNote}>
                <Icon n="send" s={13} /> Stop &amp; Send{!online ? " (Queue)" : ""}
              </button>
            </div>
          </div>
        )}

        {vnError && <div className="banner bad" style={{ padding: "8px 10px", fontSize: 12 }}>{vnError}</div>}

        {voiceNotes.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {voiceNotes.map((vn) => (
              <div key={vn.id || vn.filename} className="card-subtle" style={{ padding: "8px 10px" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 11,
                    color: "var(--ink-muted)",
                    marginBottom: 4,
                  }}
                >
                  <span className="mono">{vn.filename || "voice_note.wav"}</span>
                  <span>{fmtShortTime(vn.createdAt)}</span>
                </div>
                <div style={{ fontSize: 12.5 }}>
                  {vn.transcriptText || (
                    <span style={{ fontStyle: "italic", color: "var(--ink-muted)" }}>
                      Transcribing via Gradium / Gemini...
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Quick Field Note */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13.5 }}>
            <Icon n="note" s={15} /> Quick Field Note
          </span>
          <span className="badge badge-mute mono">{messages.length}</span>
        </div>

        <form onSubmit={handleSubmitQuickNote} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <textarea
            rows={2}
            className="textarea"
            style={{ minHeight: 58, fontSize: 12.5 }}
            placeholder="e.g. Narrowest basement door 74 cm × 188 cm, main fuse 3×35A"
            value={quickNote}
            onChange={(e) => setQuickNote(e.target.value)}
          />
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="submit"
              className="btn btn-sm"
              disabled={sendingNote || !quickNote.trim()}
            >
              <Icon n="send" s={13} />
              {sendingNote ? "Saving..." : online ? "Save Field Note" : "Queue Offline"}
            </button>
          </div>
        </form>

        {messages.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {messages.slice(0, 6).map((m, idx) => (
              <div key={m.id || idx} className="card-subtle" style={{ padding: "8px 10px" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 11,
                    color: "var(--ink-muted)",
                    marginBottom: 3,
                  }}
                >
                  <span className="badge badge-mute">{m.sourceType || "note"}</span>
                  <span>{m.sender || m.createdBy || ""}</span>
                  <span style={{ marginLeft: "auto" }}>{fmtShortTime(m.createdAt)}</span>
                </div>
                <div style={{ fontSize: 12.5 }}>{m.body}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Captured Photos Strip */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13.5 }}>
            <Icon n="camera" s={15} /> Captured Photos
          </span>
          <span className="badge badge-mute mono">{combinedPhotos.length}</span>
        </div>

        {combinedPhotos.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--ink-muted)", fontStyle: "italic" }}>
            No photos yet. Tap &ldquo;Open Live Camera&rdquo; above to snap site photos.
          </div>
        ) : (
          <div className="photo-strip">
            {combinedPhotos.map((p) => {
              const thumb = photoUrls[p.filename] || p.previewUrl || null;
              const needsRetake = Boolean(p.retake?.needed || p.quickCheck?.ok === false);
              const isQueued = p.status === "queued_offline";
              const isUploading = p.status === "uploading";
              const isAnalyzing = !p.analyzed && !needsRetake && !isQueued && !isUploading;

              let badgeClass = "badge-ok";
              let badgeLabel = "✓ Filed";
              if (isUploading) {
                badgeClass = "badge-info";
                badgeLabel = "Uploading...";
              } else if (isQueued) {
                badgeClass = "badge-warn";
                badgeLabel = "Queued";
              } else if (needsRetake) {
                badgeClass = "badge-bad";
                badgeLabel = "⚠ Retake";
              } else if (isAnalyzing) {
                badgeClass = "badge-info";
                badgeLabel = "Analyzing...";
              }

              return (
                <div
                  key={p.id || p.filename}
                  className={"photo-thumb-card" + (needsRetake ? " retake" : "")}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => onOpenLightbox?.(p)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenLightbox?.(p);
                      }
                    }}
                    style={{ position: "relative", cursor: "zoom-in" }}
                    aria-label={`Inspect photo ${p.filename}`}
                  >
                    {thumb ? (
                      <img src={thumb} alt={p.filename} />
                    ) : (
                      <div
                        style={{
                          aspectRatio: "4 / 3",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "var(--surface-muted)",
                          color: "var(--ink-muted)",
                        }}
                      >
                        <Icon n="camera" s={20} />
                      </div>
                    )}
                    <span
                      className={`badge ${badgeClass}`}
                      style={{ position: "absolute", top: 6, left: 6, backdropFilter: "blur(4px)" }}
                    >
                      {badgeLabel}
                    </span>
                  </div>

                  {needsRetake && (
                    <div className="quick-check-warn">
                      <Icon n="alert" s={12} />
                      <span>{p.retake?.message || p.quickCheck?.message || "Retake advised"}</span>
                    </div>
                  )}

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 4,
                      padding: "5px 7px",
                      fontSize: 11,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <span
                      style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      title={p.filename}
                    >
                      {p.analysis?.detectedCategory || p.filename}
                    </span>
                    <button
                      type="button"
                      className="icon-btn ghost"
                      style={{ width: 24, height: 24 }}
                      title="Delete photo"
                      aria-label={`Delete photo ${p.filename}`}
                      onClick={() => onDeletePhoto?.(p.id, p.filename)}
                    >
                      <Icon n="trash" s={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
