import React, { useState } from "react";
import { Icon } from "../icons.jsx";
import { cx, fmtDateTime, fmtTime } from "../utils.js";

const KIND_LABEL = {
  visit_created: "Visit Created",
  photo_uploaded: "Photo Upload",
  job_completed: "Pipeline / Research",
  job_failed: "Job Failed",
  fact_extracted: "AI Extraction",
  item_overridden: "Human Override",
  flag_resolved: "Flag Resolution",
  sms_sent: "Homeowner SMS",
};

export function HistoryView({
  visit,
  audit,
  snapshots,
  onSelectItemAndGo,
  onOpenLightbox,
  onJumpToTranscript,
}) {
  const [filter, setFilter] = useState("all"); // all | human | ai | overrides | facts
  const [search, setSearch] = useState("");

  const timeline = audit?.timeline || [];
  const overrides = audit?.overrides || [];
  const facts = audit?.facts || [];
  const jobs = audit?.jobs || [];

  const filteredTimeline = timeline.filter((ev) => {
    if (filter === "human" && ev.actorKind !== "human") return false;
    if (filter === "ai" && ev.actorKind !== "ai" && ev.actorKind !== "system") return false;
    if (filter === "overrides" && ev.kind !== "item_overridden" && ev.kind !== "flag_resolved") return false;
    if (filter === "facts" && ev.kind !== "fact_extracted") return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${ev.title} ${ev.detail || ""} ${ev.actor} ${ev.beforeDisplay || ""} ${ev.afterDisplay || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <div className="workspace-full">
      <div style={{ maxWidth: 1220, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        <div className="kpi-strip">
          <div className="kpi-card">
            <span className="kpi-label">Audit Timeline Events <Icon n="history" s={14} /></span>
            <span className="kpi-value">{timeline.length}</span>
            <span className="kpi-sub">Chronological visit &amp; planner trail</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Append-Only Overrides <Icon n="pen" s={14} /></span>
            <span className="kpi-value ok">{overrides.length}</span>
            <span className="kpi-sub">Every revision kept with before → after diff</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Immutable Raw AI Facts <Icon n="spark" s={14} /></span>
            <span className="kpi-value">{facts.length}</span>
            <span className="kpi-sub">Original vision &amp; transcript candidates</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Version Snapshots <Icon n="layers" s={14} /></span>
            <span className="kpi-value">{snapshots.length}</span>
            <span className="kpi-sub">ClickHouse &amp; checklist checkpoints</span>
          </div>
        </div>

        <div className="grid-2" style={{ gridTemplateColumns: "minmax(0, 1.45fr) minmax(0, 1fr)", alignItems: "start" }}>
          {/* Left: Unified Chronological Audit Trail */}
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="filter-bar">
              <div className="search-box">
                <Icon n="search" s={14} />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter audit log by actor, field, or note…" />
              </div>
              <div className="seg-pills">
                {[
                  ["all", "All"],
                  ["overrides", "Overrides & Flags"],
                  ["facts", "AI Extractions"],
                  ["human", "Human Only"],
                ].map(([k, lbl]) => (
                  <button key={k} className={cx(filter === k && "active")} onClick={() => setFilter(k)}>
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {filteredTimeline.length === 0 ? (
              <div className="card empty-state">
                <Icon n="history" s={28} />
                <div style={{ fontWeight: 600, color: "var(--ink)" }}>No matching audit events</div>
              </div>
            ) : (
              <div className="timeline">
                {filteredTimeline.map((ev) => (
                  <div key={ev.id} className={cx("tl-item", `actor-${ev.actorKind}`)}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                        <span className={cx("badge", ev.actorKind === "human" ? "ok" : ev.actorKind === "ai" ? "ai" : "mute")}>
                          {ev.actor}
                        </span>
                        <span className="badge mute">{KIND_LABEL[ev.kind] || ev.kind}</span>
                      </div>
                      <span className="mono" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{fmtDateTime(ev.at)}</span>
                    </div>

                    <div style={{ fontWeight: 700, fontSize: 13.5, color: "var(--ink)" }}>{ev.title}</div>
                    {ev.detail && <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>{ev.detail}</div>}

                    {(ev.beforeDisplay || ev.afterDisplay) && (
                      <div className="diff-row">
                        {ev.beforeDisplay && <span className="diff-old">{ev.beforeDisplay}</span>}
                        {ev.beforeDisplay && ev.afterDisplay && <Icon n="arrowRight" s={12} />}
                        {ev.afterDisplay && <span className="diff-new">{ev.afterDisplay}</span>}
                      </div>
                    )}

                    {(ev.itemId || ev.photoFilename || (ev.evidence && ev.evidence.length > 0)) && (
                      <div className="cite-row" style={{ marginTop: 4 }}>
                        {ev.itemId && (
                          <button className="cite-pill history" onClick={() => onSelectItemAndGo(ev.itemId)}>
                            <Icon n="checklist" s={11} />
                            <span>Inspect field</span>
                          </button>
                        )}
                        {ev.photoFilename && (
                          <button className="cite-pill photo" onClick={() => onOpenLightbox(ev.photoFilename)}>
                            <Icon n="camera" s={11} />
                            <span className="mono">{ev.photoFilename}</span>
                          </button>
                        )}
                        {(ev.evidence || [])
                          .filter((x) => x.type === "transcript")
                          .slice(0, 1)
                          .map((q, qi) => (
                            <button key={qi} className="cite-pill transcript" onClick={() => onJumpToTranscript(q.segmentIndex)}>
                              <Icon n="quote" s={11} />
                              <span>#{q.segmentIndex} · {fmtTime(q.timeSeconds)}</span>
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right: Version Snapshots + Append-Only Override Ledger + Pipeline Runs */}
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <section className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 11 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>
                  <Icon n="layers" s={15} /> Version Snapshots
                </h3>
                <span className="badge mute">ClickHouse / State</span>
              </div>
              {snapshots.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  No saved snapshots yet. Apply an override or complete pipeline processing to capture a checkpoint.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {snapshots.map((sn, i) => {
                    const pct = Math.round((sn.completion_rate || 0) * 100);
                    return (
                      <div key={sn.snapshot_id || i} style={{ border: "1px solid var(--line)", borderRadius: 9, padding: "10px 12px", background: i === 0 ? "#f8fbff" : "#fff" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <span className={cx("badge", i === 0 ? "info" : "mute")}>
                            {i === 0 ? "Latest" : `v${snapshots.length - i}`} · {sn.trigger}
                          </span>
                          <span className="mono" style={{ fontSize: 11, color: "var(--ink-muted)" }}>{fmtDateTime(sn.recorded_at)}</span>
                        </div>
                        {sn.label && <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 5 }}>{sn.label}</div>}
                        <div style={{ display: "flex", gap: 10, marginTop: 6, fontSize: 12, color: "var(--ink-secondary)" }} className="tnum">
                          <span>Completion: <b>{pct}%</b></span>
                          <span>High flags: <b style={{ color: sn.high_flags_count > 0 ? "var(--bad-ink)" : "var(--ok-ink)" }}>{sn.high_flags_count}</b></span>
                          <span>{sn.ready_for_quote ? "Ready ✓" : "Blocked"}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Immutable Raw AI Facts Table */}
            <section className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>
                  <Icon n="spark" s={15} /> Immutable AI Extractions ({facts.length})
                </h3>
                <span className="badge ai">Never mutated</span>
              </div>
              {facts.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>No raw fact rows recorded yet.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 7, maxHeight: 340, overflowY: "auto" }}>
                  {facts.map((f) => (
                    <div key={f.id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "8px 10px", fontSize: 12.5 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                        <button
                          style={{ border: 0, background: "none", padding: 0, fontWeight: 600, color: "var(--primary-ink)", textAlign: "left" }}
                          onClick={() => onSelectItemAndGo(f.itemId)}
                        >
                          {f.itemTitle}
                        </button>
                        <span className="badge mute tnum">{Math.round(f.confidence * 100)}%</span>
                      </div>
                      <div style={{ marginTop: 3 }}>
                        Value: <b>{f.displayValue}</b> · <span style={{ color: "var(--ink-muted)" }}>{f.source}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Pipeline Metadata & Jobs */}
            <section className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
              <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700 }}>Pipeline Provenance</h3>
              <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", display: "flex", flexDirection: "column", gap: 4 }}>
                <div>Pipeline version: <code className="mono">{visit.metadata.pipelineVersion}</code></div>
                <div>Models used: <code className="mono">{(visit.metadata.modelsUsed || []).join(", ") || "—"}</code></div>
                <div>Services: <code className="mono">{(visit.metadata.partnerServicesUsed || []).join(", ") || "—"}</code></div>
                <div>Transcript version: <code className="mono">v{audit?.visit?.transcriptVersion ?? 0}</code> · Jobs: <code className="mono">{jobs.length}</code></div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
