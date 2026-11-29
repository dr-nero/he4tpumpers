import React, { useState } from "react";
import { Icon } from "../icons.jsx";
import { cx, HAZARD_META, QUALITY_ISSUE_LABEL } from "../utils.js";

export function PhotosView({
  visit,
  index,
  photoUrls,
  onOpenLightbox,
  onSelectItemAndGo,
  onUploadPhotos,
  isLive,
  busy,
}) {
  const [filter, setFilter] = useState("all"); // all | hazards | quality | unassigned
  const photos = Object.values(visit?.photos || {});

  const hazardCount = photos.filter((p) => (p.hazardsDetected?.length || 0) > 0).length;
  const qualityBadCount = photos.filter((p) => !p.qualityOk).length;
  const unassignedCount = photos.filter((p) => !p.assignedItemId).length;

  const visible = photos.filter((p) => {
    if (filter === "hazards") return (p.hazardsDetected?.length || 0) > 0;
    if (filter === "quality") return !p.qualityOk;
    if (filter === "unassigned") return !p.assignedItemId;
    return true;
  });

  const handleFileChange = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length) await onUploadPhotos(files);
  };

  return (
    <div className="workspace-full">
      <div style={{ maxWidth: 1240, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <div className="filter-bar">
          <div className="seg-pills">
            {[
              ["all", `All Photos (${photos.length})`],
              ["hazards", `Hazards Detected (${hazardCount})`],
              ["quality", `Quality Defects (${qualityBadCount})`],
              ["unassigned", `Unassigned (${unassignedCount})`],
            ].map(([k, lbl]) => (
              <button key={k} className={cx(filter === k && "active")} onClick={() => setFilter(k)}>
                {lbl}
              </button>
            ))}
          </div>
          {isLive && (
            <label className="btn primary sm" style={{ marginLeft: "auto", cursor: "pointer" }}>
              <Icon n="upload" s={14} /> {busy ? "Uploading…" : "Upload Follow-up Photos"}
              <input type="file" accept="image/jpeg,image/png" multiple hidden onChange={handleFileChange} disabled={busy} />
            </label>
          )}
        </div>

        {visible.length === 0 ? (
          <div className="card empty-state">
            <Icon n="camera" s={32} />
            <div style={{ fontWeight: 700, color: "var(--ink)" }}>No photos match this filter</div>
            <div style={{ fontSize: 13 }}>Upload site visit photos or switch filters above.</div>
          </div>
        ) : (
          <div className="photo-grid">
            {visible.map((p) => {
              const url = photoUrls[p.file];
              const citedItemIds = index.photoToItems.get(p.file) || [];
              const citedFlags = index.photoToFlags.get(p.file) || [];
              const hasHazard = (p.hazardsDetected?.length || 0) > 0;
              const slotTitle = p.assignedItemId ? visit.items?.[p.assignedItemId]?.title : null;

              return (
                <article key={p.file} className={cx("photo-card", hasHazard && "has-hazard")}>
                  <div className="photo-card-media" onClick={() => onOpenLightbox(p.file)}>
                    {url ? (
                      <img src={url} alt={p.file} />
                    ) : (
                      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#94a3b8" }}>
                        <Icon n="image" s={32} />
                      </div>
                    )}
                    <div className="photo-card-badges">
                      <span className={cx("badge", p.qualityOk ? "ok" : "warn")}>
                        {p.qualityOk ? "Quality OK" : p.qualityIssues.join(", ")}
                      </span>
                      <span className="proof-zoom-badge tnum">{Math.round((p.confidence || 0) * 100)}%</span>
                    </div>
                  </div>

                  <div className="photo-card-body">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <span className="mono" style={{ fontSize: 12, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {p.file}
                      </span>
                      <span className="badge mute">{p.detectedCategory}</span>
                    </div>

                    <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                      Slot: <b>{slotTitle || "Unassigned"}</b>
                    </div>

                    {p.observations?.[0] && (
                      <div style={{ fontSize: 12, color: "var(--ink-muted)", lineHeight: 1.4 }}>{p.observations[0]}</div>
                    )}

                    {hasHazard && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                        {p.hazardsDetected.map((h) => (
                          <span key={h} className="badge bad">
                            <Icon n="alert" s={11} /> {HAZARD_META[h]?.label || h}
                            {HAZARD_META[h]?.cost ? ` · ${HAZARD_META[h].cost}` : ""}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Reverse Citations */}
                    <div style={{ marginTop: "auto", paddingTop: 8, borderTop: "1px solid var(--line)", display: "flex", flexWrap: "wrap", gap: 5 }}>
                      {citedItemIds.slice(0, 3).map((iid) => (
                        <button key={iid} className="cite-pill history" onClick={() => onSelectItemAndGo(iid)}>
                          <Icon n="link" s={10} />
                          <span>{visit.items?.[iid]?.title || iid}</span>
                        </button>
                      ))}
                      {citedFlags.length > 0 && (
                        <span className="badge bad">{citedFlags.length} flag{citedFlags.length === 1 ? "" : "s"}</span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function PhotoLightbox({ filename, visit, index, photoUrls, onClose, onSelectItemAndGo }) {
  const [zoomed, setZoomed] = useState(false);
  if (!filename) return null;
  const p = visit?.photos?.[filename];
  const url = photoUrls[filename];
  const citedItems = index.photoToItems.get(filename) || [];
  const citedFlags = index.photoToFlags.get(filename) || [];

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lightbox-shell" role="dialog" aria-modal="true" aria-label={`Inspect photo ${filename}`}>
        <div className="lightbox-stage" onClick={() => setZoomed((z) => !z)}>
          {url ? (
            <img src={url} alt={filename} className={cx(zoomed && "zoomed")} />
          ) : (
            <div style={{ color: "#94a3b8" }}>Image preview unavailable</div>
          )}
          <div style={{ position: "absolute", bottom: 14, left: 14, display: "flex", gap: 8 }}>
            <button
              className="btn sm"
              style={{ background: "rgba(15,23,42,.8)", color: "#fff", borderColor: "rgba(255,255,255,.2)" }}
              onClick={(e) => {
                e.stopPropagation();
                setZoomed((z) => !z);
              }}
            >
              <Icon n="zoomIn" s={13} /> {zoomed ? "Fit to screen" : "Zoom 165%"}
            </button>
          </div>
        </div>

        <div className="lightbox-side">
          <div className="modal-head">
            <div style={{ minWidth: 0 }}>
              <div className="mono" style={{ fontWeight: 700, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis" }}>
                {filename}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>{p?.detectedCategory || "Site photo"}</div>
            </div>
            <button className="icon-btn bordered" aria-label="Close" onClick={onClose}>
              <Icon n="x" s={16} />
            </button>
          </div>

          <div className="modal-body" style={{ flex: 1 }}>
            {p && (
              <>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <span className={cx("badge", p.qualityOk ? "ok" : "warn")}>
                    {p.qualityOk ? "Quality Check Passed" : `Issues: ${p.qualityIssues.map((q) => QUALITY_ISSUE_LABEL[q] || q).join(", ")}`}
                  </span>
                  <span className="badge mute tnum">Vision confidence {Math.round(p.confidence * 100)}%</span>
                </div>

                <div>
                  <div className="insp-section-title">Assigned Checklist Slot</div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {p.assignedItemId ? visit.items?.[p.assignedItemId]?.title || p.assignedItemId : "Unassigned"}
                  </div>
                </div>

                {p.hazardsDetected?.length > 0 && (
                  <div>
                    <div className="insp-section-title">Detected Hazards &amp; Cost Impact</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {p.hazardsDetected.map((h) => (
                        <div key={h} style={{ padding: "8px 10px", borderRadius: 8, background: "var(--bad-soft)", border: "1px solid var(--bad-border)", fontSize: 12.5 }}>
                          <div style={{ fontWeight: 700, color: "var(--bad-ink)" }}>{HAZARD_META[h]?.label || h}</div>
                          {HAZARD_META[h] && (
                            <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 2 }}>
                              Est. impact: <b>{HAZARD_META[h].cost}</b>{HAZARD_META[h].reg ? ` · Norm: ${HAZARD_META[h].reg}` : ""}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {p.observations?.length > 0 && (
                  <div>
                    <div className="insp-section-title">AI Visual Observations</div>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: "var(--ink-secondary)", display: "flex", flexDirection: "column", gap: 4 }}>
                      {p.observations.map((ob, i) => <li key={i}>{ob}</li>)}
                    </ul>
                  </div>
                )}
              </>
            )}

            <div>
              <div className="insp-section-title">Reverse Citations — Checklist Fields Using This Proof ({citedItems.length})</div>
              {citedItems.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>Not cited by any checklist field yet.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {citedItems.map((iid) => (
                    <button
                      key={iid}
                      className="opt-btn"
                      onClick={() => {
                        onClose();
                        onSelectItemAndGo(iid);
                      }}
                    >
                      <Icon n="checklist" s={14} />
                      <span style={{ flex: 1 }}>{visit.items?.[iid]?.title || iid}</span>
                      <Icon n="arrowRight" s={13} />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {citedFlags.length > 0 && (
              <div>
                <div className="insp-section-title">Flags Grounded in This Photo ({citedFlags.length})</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {citedFlags.map((fl) => (
                    <div key={fl.id} style={{ padding: "8px 10px", borderRadius: 8, background: "var(--surface-subtle)", border: "1px solid var(--line)", fontSize: 12 }}>
                      <span className={cx("badge", fl.level === "high" ? "bad" : "warn")} style={{ marginRight: 6 }}>{fl.level.toUpperCase()}</span>
                      <b>{fl.title}</b>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
