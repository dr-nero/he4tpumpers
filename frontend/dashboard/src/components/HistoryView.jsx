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

function estimateResolvedFlagBand(flag) {
  if (!flag || flag.category === "conflict" || flag.category === "photo_quality") {
    return { minEur: 0, maxEur: 0 };
  }
  const id = flag.id || "";
  const text = `${flag.title || ""} ${flag.text || ""} ${flag.recommendedAction || ""} ${flag.resolutionNote || ""}`;
  if (id.startsWith("flag-asbestos-") || /asbestos/i.test(text)) return { minEur: 5000, maxEur: 15000 };
  if (id.startsWith("flag-meter-cabinet-") || id.startsWith("flag-electrical-capacity-") || /meter cabinet|z[äa]hlerschrank/i.test(text)) {
    return { minEur: 2500, maxEur: 4500 };
  }
  if (id.startsWith("flag-oil-tank-") || /oil tank|oil boiler/i.test(text)) return { minEur: 1500, maxEur: 3500 };
  if (id.startsWith("flag-main-fuse-") || id.startsWith("flag-missing-hak-") || /3\s*[x×]\s*35\s*a|main fuse|hak/i.test(text)) {
    return { minEur: 1000, maxEur: 3000 };
  }
  if (id.startsWith("flag-no-tank-") || id.startsWith("flag-no-hot-water-tank-") || /hot water storage tank|no tank/i.test(text)) {
    return { minEur: 1500, maxEur: 3000 };
  }
  if (id.startsWith("flag-scaffolding-") || /scaffolding/i.test(text)) return { minEur: 1000, maxEur: 2500 };
  const rangeMatch = text.match(/€\s*([\d,]+)\s*[-–]\s*€?\s*([\d,]+)/);
  if (rangeMatch) {
    const minEur = Number(rangeMatch[1].replace(/,/g, ""));
    const maxEur = Number(rangeMatch[2].replace(/,/g, ""));
    if (Number.isFinite(minEur) && Number.isFinite(maxEur) && maxEur >= minEur) {
      return { minEur, maxEur };
    }
  }
  const singleMatch = text.match(/~?\s*€\s*([\d,]+)(?!\s*[-–])/);
  if (singleMatch) {
    const eur = Number(singleMatch[1].replace(/,/g, ""));
    if (Number.isFinite(eur) && eur > 0) return { minEur: eur, maxEur: eur };
  }
  if (flag.category === "missing_info") return { minEur: 0, maxEur: 0 };
  return { minEur: 500, maxEur: 2000 };
}

function fmtEurRange(band) {
  const minEur = Math.max(0, Math.round(Number(band?.minEur) || 0));
  const maxEur = Math.max(0, Math.round(Number(band?.maxEur) || 0));
  if (minEur === 0 && maxEur === 0) return "€0";
  const fmt = (n) => `€${n.toLocaleString("en-US")}`;
  return minEur === maxEur ? fmt(minEur) : `${fmt(minEur)}–${fmt(maxEur)}`;
}

export function HistoryView({
  visit,
  audit,
  snapshots,
  roi,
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

  const hasLiveRoi = Boolean(roi);
  const demoResolvedFlags = (visit?.flags || []).filter((f) => f.resolved);
  const demoPreventedBand = demoResolvedFlags.reduce(
    (acc, f) => {
      const b = estimateResolvedFlagBand(f);
      return { minEur: acc.minEur + b.minEur, maxEur: acc.maxEur + b.maxEur };
    },
    { minEur: 0, maxEur: 0 },
  );

  const preventedBand = hasLiveRoi ? roi.surpriseCostPreventedEur : demoPreventedBand;
  const totalVisits = hasLiveRoi ? Number(roi.totalVisits) || 0 : 1;
  const completedVisits = hasLiveRoi
    ? Number(roi.completedVisits) || 0
    : visit?.processingStatus === "completed"
      ? 1
      : 0;
  const totalOverridesCount = hasLiveRoi ? Number(roi.totalOverridesCount) || 0 : overrides.length;
  const resolvedFlagsCount = hasLiveRoi ? Number(roi.resolvedFlagsCount) || 0 : demoResolvedFlags.length;

  const chConfigured = Boolean(roi?.configured);
  const visitRuns = roi?.visitRuns || {};
  const chTotalRuns = Number(visitRuns.totalRuns) || 0;
  const chAvgCompletionPct = Math.round((Number(visitRuns.avgCompletionRate) || 0) * 100);
  const chAvgLatencyMs = Math.round(Number(visitRuns.avgLatencyMs) || 0);
  const recentEvals = Array.isArray(roi?.recentEvals) ? roi.recentEvals : [];
  const latestEval = recentEvals[0] || null;

  const topOverriddenItems = hasLiveRoi
    ? (Array.isArray(roi.topOverriddenItems) ? roi.topOverriddenItems : []).slice(0, 5)
    : Object.values(
        overrides.reduce((acc, o) => {
          const key = o.itemId || o.itemTitle;
          if (!key) return acc;
          if (!acc[key]) {
            acc[key] = { itemId: o.itemId, title: o.itemTitle || o.itemId, overrideCount: 0 };
          }
          acc[key].overrideCount += 1;
          return acc;
        }, {}),
      )
        .sort((a, b) => b.overrideCount - a.overrideCount)
        .slice(0, 5);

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

        {/* Operational ROI & ClickHouse Telemetry */}
        <section className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 7, color: "var(--ink)" }}>
                <Icon n="shieldCheck" s={16} /> Operational ROI &amp; ClickHouse Telemetry
              </h3>
              <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                {hasLiveRoi
                  ? "Live portfolio surprise-cost prevention, planner overrides & analytics telemetry"
                  : "Offline demo dossier ROI preview — connect backend for live portfolio totals"}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {!hasLiveRoi && <span className="badge mute">Demo Dossier</span>}
              <span className={cx("badge", chConfigured ? "ok" : "info")}>
                {chConfigured ? "ClickHouse Connected" : "Postgres Live ROI · ClickHouse ready"}
              </span>
            </div>
          </div>

          <div className="kpi-strip">
            <div className="kpi-card">
              <span className="kpi-label">Surprise Cost Prevented</span>
              <span className="kpi-value ok mono">{fmtEurRange(preventedBand)}</span>
              <span className="kpi-sub">
                {hasLiveRoi ? "Change-order risk caught before quote" : "Resolved risk flags on current dossier"}
              </span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Portfolio Visits</span>
              <span className="kpi-value mono">{completedVisits} / {totalVisits}</span>
              <span className="kpi-sub">
                <span className="mono">{completedVisits}</span> completed · <span className="mono">{totalVisits}</span> total
              </span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Total Planner Overrides</span>
              <span className="kpi-value mono">{totalOverridesCount}</span>
              <span className="kpi-sub">Human-verified field corrections</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Resolved Risk Flags</span>
              <span className="kpi-value ok mono">{resolvedFlagsCount}</span>
              <span className="kpi-sub">Mitigated prior to offer handoff</span>
            </div>
          </div>

          {chConfigured && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "10px 12px",
                borderRadius: "var(--r-md)",
                border: "1px solid var(--line)",
                background: "var(--surface-subtle)",
                fontSize: 12.5,
                color: "var(--ink-secondary)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                <span className="badge navy">ClickHouse Cloud</span>
                <span>
                  Runs: <strong className="mono" style={{ color: "var(--ink)" }}>{chTotalRuns}</strong>
                </span>
                <span>
                  Avg completion: <strong className="mono" style={{ color: "var(--ink)" }}>{chAvgCompletionPct}%</strong>
                </span>
                <span>
                  Avg latency: <strong className="mono" style={{ color: "var(--ink)" }}>{chAvgLatencyMs > 0 ? `${chAvgLatencyMs.toLocaleString("en-US")} ms` : "—"}</strong>
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                {latestEval ? (
                  <>
                    <span className="badge ai">
                      Evals ({recentEvals.length})
                    </span>
                    <span className="mono" style={{ fontSize: 12, color: "var(--ink)" }}>
                      {Math.round((Number(latestEval.mean_overall_score) || 0) * 100)}% score ·{" "}
                      {Math.round((Number(latestEval.mean_high_flag_recall) || 0) * 100)}% high-flag recall
                    </span>
                    <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      ({latestEval.mode || "eval"} · {latestEval.visits_evaluated ?? 0} visits)
                    </span>
                  </>
                ) : (
                  <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    Eval runs: <span className="mono">0</span> recorded yet
                  </span>
                )}
              </div>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)", marginRight: 2 }}>
              Top Overridden Fields:
            </span>
            {topOverriddenItems.length === 0 ? (
              <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                No overrides logged yet — planner edits will surface the most frequently adjusted checklist fields here.
              </span>
            ) : (
              topOverriddenItems.map((item) => {
                const canInspect = Boolean(item.itemId && visit?.items?.[item.itemId]);
                const content = (
                  <>
                    <Icon n="pen" s={11} />
                    <span>{item.title}</span>
                    <strong className="mono" style={{ color: "var(--ink)" }}>{item.overrideCount}×</strong>
                  </>
                );
                return canInspect ? (
                  <button
                    key={item.itemId || item.title}
                    type="button"
                    className="cite-pill history"
                    onClick={() => onSelectItemAndGo(item.itemId)}
                    title={`Inspect "${item.title}" in Checklist`}
                  >
                    {content}
                  </button>
                ) : (
                  <span key={item.itemId || item.title} className="cite-pill history">
                    {content}
                  </span>
                );
              })
            )}
          </div>
        </section>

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
