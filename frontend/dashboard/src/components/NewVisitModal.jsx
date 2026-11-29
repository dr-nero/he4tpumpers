import React, { useState } from "react";
import { Icon } from "../icons.jsx";

export function NewVisitModal({ open, onClose, onCreateLiveVisit, onSeedBeckerLive, backendAvailable }) {
  const [transcriptFile, setTranscriptFile] = useState(null);
  const [photoFiles, setPhotoFiles] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState("");

  if (!open) return null;

  const handleUploadSubmit = async () => {
    setErr("");
    setSubmitting(true);
    try {
      let transcriptJson = null;
      if (transcriptFile) {
        transcriptJson = JSON.parse(await transcriptFile.text());
      }
      await onCreateLiveVisit({ transcriptJson, photoFiles });
      onClose();
    } catch (e) {
      setErr(e.message || String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSeed = async () => {
    setErr("");
    setSubmitting(true);
    try {
      await onSeedBeckerLive();
      onClose();
    } catch (e) {
      setErr(e.message || String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="Import or create live site visit">
        <div className="modal-head">
          <div>
            <div style={{ fontWeight: 700, fontSize: 16 }}>Import Post-Interview Visit</div>
            <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>Create a real Postgres-backed visit and run the copilot pipeline</div>
          </div>
          <button className="icon-btn bordered" onClick={onClose} aria-label="Close"><Icon n="x" s={16} /></button>
        </div>

        <div className="modal-body">
          {!backendAvailable && (
            <div className="decision-box" style={{ background: "var(--warn-soft)", borderColor: "var(--warn-border)" }}>
              <Icon n="alert" s={15} />
              <div>Live API server not reachable right now. Start the Express backend (<code>npm run dev</code>) and open <code>/dashboard/</code> to persist visits in Postgres.</div>
            </div>
          )}

          {err && (
            <div className="decision-box" style={{ background: "var(--bad-soft)", borderColor: "var(--bad-border)", color: "var(--bad-ink)" }}>
              <Icon n="alert" s={15} />
              <div>{err}</div>
            </div>
          )}

          <div style={{ border: "1px solid var(--primary-border)", background: "var(--primary-soft)", borderRadius: 10, padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, color: "var(--primary-ink)", display: "flex", alignItems: "center", gap: 6 }}>
              <Icon n="spark" s={15} /> 1-Click Live Backend Demo (Becker Visit)
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
              Creates a real visit via <code>POST /api/visits</code>, uploads Reonic <code>transcript-1.json</code> + 9 site photos, runs background jobs, and opens the live audit view.
            </div>
            <button className="btn primary sm" style={{ alignSelf: "flex-start" }} disabled={submitting || !backendAvailable} onClick={handleSeed}>
              <Icon n="upload" s={13} /> {submitting ? "Creating & uploading…" : "Create Live Becker Visit"}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>Or upload your own site visit files</div>
            <div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)", marginBottom: 4 }}>
                Meeting Transcript JSON (Reonic format)
              </label>
              <input
                type="file"
                accept=".json,application/json"
                className="field-input"
                onChange={(e) => setTranscriptFile(e.target.files?.[0] || null)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)", marginBottom: 4 }}>
                Site Visit Photos (JPEG / PNG, up to 20 files)
              </label>
              <input
                type="file"
                accept="image/jpeg,image/png"
                multiple
                className="field-input"
                onChange={(e) => setPhotoFiles(Array.from(e.target.files || []))}
              />
              {photoFiles.length > 0 && (
                <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                  {photoFiles.length} photo{photoFiles.length === 1 ? "" : "s"} selected
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={submitting || !backendAvailable} onClick={handleUploadSubmit}>
            <Icon n="plus" s={14} /> {submitting ? "Uploading…" : "Create Live Visit"}
          </button>
        </div>
      </div>
    </div>
  );
}
