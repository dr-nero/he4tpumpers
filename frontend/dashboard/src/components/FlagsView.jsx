import React, { useState } from "react";
import { Icon } from "../icons.jsx";
import { cx, fmtTime, CATEGORY_LABEL, estimateCostExposure } from "../utils.js";

export function FlagsView({
  visit,
  photoUrls,
  onResolveFlag,
  onReopenFlag,
  onSelectItemAndGo,
  onOpenLightbox,
  onJumpToTranscript,
  onOpenSmsFollowup,
  onRunResearch,
  busy,
}) {
  const [filter, setFilter] = useState("open"); // open | all | resolved | high
  const [noteById, setNoteById] = useState({});
  const [researchByFlag, setResearchByFlag] = useState({});

  const flags = visit?.flags || [];
  const openCount = flags.filter((f) => !f.resolved).length;
  const resolvedCount = flags.filter((f) => f.resolved).length;
  const highOpen = flags.filter((f) => f.level === "high" && !f.resolved).length;
  const exposure = estimateCostExposure(flags);

  const visible = flags.filter((f) => {
    if (filter === "open") return !f.resolved;
    if (filter === "resolved") return f.resolved;
    if (filter === "high") return f.level === "high";
    return true;
  });

  const handleTavily = async (fl) => {
    setResearchByFlag((p) => ({ ...p, [fl.id]: { loading: true } }));
    const res = await onRunResearch(`Germany PV heat pump installation regulation ${fl.title}`);
    setResearchByFlag((p) => ({ ...p, [fl.id]: { loading: false, res } }));
  };

  return (
    <div className="workspace-full">
      <div style={{ maxWidth: 1120, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <div className="kpi-strip">
          <div className="kpi-card">
            <span className="kpi-label">High Quote Blockers <Icon n="shieldAlert" s={14} /></span>
            <span className={cx("kpi-value", highOpen > 0 ? "bad" : "ok")}>{highOpen}</span>
            <span className="kpi-sub">{highOpen === 0 ? "Zero blockers — Ready for Quote" : "Must resolve before offer sign-off"}</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Cost Surprise Exposure <Icon n="alert" s={14} /></span>
            <span className={cx("kpi-value", exposure ? "warn" : "ok")}>{exposure || "€0"}</span>
            <span className="kpi-sub">Caught from photos + transcript rules</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Open / Resolved Flags <Icon n="flag" s={14} /></span>
            <span className="kpi-value">{openCount} / {resolvedCount}</span>
            <span className="kpi-sub">Deterministic rules + Tavily norms</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Regulatory Citations <Icon n="scale" s={14} /></span>
            <span className="kpi-value">
              {flags.reduce((a, f) => a + (f.evidence || []).filter((e) => e.type === "external_rule").length, 0)}
            </span>
            <span className="kpi-sub">VDE-AR-N 4100 · TRGS 519 · § 14a</span>
          </div>
        </div>

        <div className="filter-bar">
          <div className="seg-pills">
            {[
              ["open", `Open (${openCount})`],
              ["high", `High Severity (${flags.filter((f) => f.level === "high").length})`],
              ["resolved", `Resolved (${resolvedCount})`],
              ["all", `All (${flags.length})`],
            ].map(([k, label]) => (
              <button key={k} className={cx(filter === k && "active")} onClick={() => setFilter(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {visible.length === 0 ? (
          <div className="card empty-state">
            <Icon n="checkCircle" s={32} />
            <div style={{ fontWeight: 700, color: "var(--ink)" }}>No flags in this view</div>
            <div style={{ fontSize: 13 }}>All matching planner risks are resolved.</div>
          </div>
        ) : (
          <div className="flag-list">
            {visible.map((fl) => {
              const photoEvs = (fl.evidence || []).filter((e) => e.type === "photo");
              const quoteEvs = (fl.evidence || []).filter((e) => e.type === "transcript");
              const regEvs = (fl.evidence || []).filter((e) => e.type === "external_rule");
              const extraRes = researchByFlag[fl.id];

              return (
                <article key={fl.id} className={cx("flag-card", `level-${fl.level}`, fl.resolved && "resolved")}>
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                        <span className={cx("badge", fl.level === "high" ? "bad" : fl.level === "medium" ? "warn" : "mute")}>
                          {fl.level.toUpperCase()}
                        </span>
                        <span className="badge mute">{CATEGORY_LABEL[fl.category] || fl.category}</span>
                        {fl.resolved && <span className="badge ok"><Icon n="check" s={11} /> Resolved</span>}
                        <span className="mono" style={{ fontSize: 11, color: "var(--ink-muted)" }}>{fl.id}</span>
                      </div>
                      <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 700 }}>{fl.title}</h3>
                      <p style={{ margin: 0, fontSize: 13.5, color: "var(--ink-secondary)" }}>{fl.text}</p>
                      {fl.recommendedAction && (
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--primary-ink)" }}>
                          Recommended action: {fl.recommendedAction}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Linked Proof Strip */}
                  {(photoEvs.length > 0 || quoteEvs.length > 0 || (fl.relatedItemIds || []).length > 0) && (
                    <div className="cite-row" style={{ marginTop: 2 }}>
                      {photoEvs.map((ev, i) => (
                        <button key={`p-${i}`} className="cite-pill photo" onClick={() => onOpenLightbox(ev.file)}>
                          {photoUrls[ev.file] ? <img src={photoUrls[ev.file]} alt="" className="cite-mini-thumb" /> : <Icon n="camera" s={11} />}
                          <span className="mono">{ev.file}</span>
                        </button>
                      ))}
                      {quoteEvs.map((ev, i) => (
                        <button key={`q-${i}`} className="cite-pill transcript" onClick={() => onJumpToTranscript(ev.segmentIndex)}>
                          <Icon n="quote" s={11} />
                          <span>#{ev.segmentIndex} · {fmtTime(ev.timeSeconds)} · {ev.speaker}: “{ev.quote}”</span>
                        </button>
                      ))}
                      {(fl.relatedItemIds || []).map((iid) => (
                        <button key={iid} className="cite-pill history" onClick={() => onSelectItemAndGo(iid)}>
                          <Icon n="checklist" s={11} />
                          <span>Field: {visit.items[iid]?.title || iid}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Regulatory Citations */}
                  {regEvs.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {regEvs.map((r, i) => (
                        <div key={i} className="reg-card">
                          <a href={r.url} target="_blank" rel="noreferrer">
                            <Icon n="scale" s={13} /> {r.title} <Icon n="external" s={11} />
                          </a>
                          <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{r.snippet}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {extraRes?.res?.sources?.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {extraRes.res.sources.map((r, i) => (
                        <div key={i} className="reg-card">
                          <a href={r.url} target="_blank" rel="noreferrer">
                            <Icon n="globe" s={13} /> {r.title} <Icon n="external" s={11} />
                          </a>
                          <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{r.snippet}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Resolution Bar */}
                  {fl.resolved ? (
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "8px 12px", background: "var(--ok-soft)", borderRadius: 8, border: "1px solid var(--ok-border)" }}>
                      <div style={{ fontSize: 12.5, color: "var(--ok-ink)" }}>
                        <b>Resolution logged:</b> {fl.resolutionNote || "Marked resolved by planner."}
                      </div>
                      <button className="btn xs" disabled={busy} onClick={() => onReopenFlag(fl.id)}>
                        <Icon n="undo" s={12} /> Reopen
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, paddingTop: 6, borderTop: "1px solid var(--line)" }}>
                      <input
                        className="field-input"
                        style={{ flex: 1, minWidth: 220 }}
                        value={noteById[fl.id] || ""}
                        onChange={(e) => setNoteById((p) => ({ ...p, [fl.id]: e.target.value }))}
                        placeholder="Resolution note (e.g., Added €3,500 cabinet line item to offer)…"
                      />
                      <button
                        className="btn ok sm"
                        disabled={busy}
                        onClick={() => onResolveFlag(fl.id, (noteById[fl.id] || "").trim() || fl.recommendedAction || "Reviewed and confirmed in quote.")}
                      >
                        <Icon n="check" s={13} /> Resolve Flag
                      </button>
                      {fl.category === "missing_info" && (
                        <button className="btn primary sm" onClick={() => onOpenSmsFollowup(fl.title)}>
                          <Icon n="phone" s={13} /> Request via SMS
                        </button>
                      )}
                      <button className="btn sm" disabled={extraRes?.loading} onClick={() => handleTavily(fl)}>
                        <Icon n="scale" s={13} /> {extraRes?.loading ? "Searching…" : "Verify Norm"}
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
