import React, { useState } from "react";
import { Icon } from "../icons.jsx";
import { cx, fmtTime, STATUS_META, valueToDisplay } from "../utils.js";

export function CitationsMatrixView({
  visit,
  audit,
  index,
  provStats,
  photoUrls,
  onSelectItemAndGo,
  onOpenLightbox,
  onJumpToTranscript,
  onRunResearch,
}) {
  const [query, setQuery] = useState("");
  const [onlyCited, setOnlyCited] = useState(true);
  const [sourceType, setSourceType] = useState("all");
  const [tavilyQuery, setTavilyQuery] = useState("VDE-AR-N 4100 old meter cabinet screw fuses PV heat pump Germany");
  const [tavilyState, setTavilyState] = useState({ loading: false, res: null });

  const items = Object.values(visit?.items || {}).filter((i) => i.itemType !== "Signature");

  const filtered = items.filter((it) => {
    const evs = it.evidence || [];
    if (onlyCited && evs.length === 0 && !it.userOverridden) return false;
    if (sourceType !== "all") {
      if (sourceType === "multi" && new Set(evs.map((e) => e.type)).size < 2) return false;
      if (sourceType === "overridden" && !it.userOverridden) return false;
      if (["photo", "transcript", "voice_note"].includes(sourceType) && !evs.some((e) => e.type === sourceType)) return false;
    }
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      const def = index.itemDefById.get(it.itemId);
      const hay = `${it.title} ${valueToDisplay(it, def)} ${evs.map((e) => e.quote || e.file || e.title || "").join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const allRegRefs = [
    ...new Map(
      (visit?.flags || [])
        .flatMap((f) => (f.evidence || []).filter((e) => e.type === "external_rule").map((e) => [e.url, { ...e, flagTitle: f.title }]))
    ).values(),
  ];

  const runLiveResearch = async (qOverride) => {
    const q = (qOverride ?? tavilyQuery).trim();
    if (!q) return;
    setTavilyQuery(q);
    setTavilyState({ loading: true, res: null });
    const res = await onRunResearch(q);
    setTavilyState({ loading: false, res });
  };

  return (
    <div className="workspace-full">
      <div style={{ maxWidth: 1220, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        {/* Provenance Header Metrics */}
        <div className="kpi-strip">
          <div className="kpi-card">
            <span className="kpi-label">Evidence Grounding Rate <Icon n="shieldCheck" s={14} /></span>
            <span className="kpi-value ok">{provStats.groundingRate}%</span>
            <span className="kpi-sub">{provStats.citedFilledCount} of {provStats.filledOrConflictCount} populated items cited</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Multi-Source Corroborated <Icon n="layers" s={14} /></span>
            <span className="kpi-value">{provStats.multiSourceCount}</span>
            <span className="kpi-sub">Cross-verified by Photo + Transcript</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Primary Proof Artifacts <Icon n="bookOpen" s={14} /></span>
            <span className="kpi-value">{provStats.totalPhotos + provStats.totalQuotesCited}</span>
            <span className="kpi-sub">{provStats.totalPhotos} site photos · {provStats.totalQuotesCited} verbatim quotes</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Human Verified vs AI Only <Icon n="user" s={14} /></span>
            <span className="kpi-value">{provStats.humanVerifiedCount} / {provStats.aiOnlyCount}</span>
            <span className="kpi-sub">Raw AI evidence kept immutable</span>
          </div>
        </div>

        {/* Interactive Citation Matrix Table */}
        <div className="filter-bar">
          <div className="search-box">
            <Icon n="search" s={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search across all answers, quotes, photos, and rules…" />
          </div>
          <div className="seg-pills">
            {[
              ["all", "All Sources"],
              ["multi", "Multi-Source (2+)"],
              ["photo", "Photo Proof"],
              ["transcript", "Transcript Quote"],
              ["voice_note", "Voice Note"],
              ["overridden", "Human Verified"],
            ].map(([k, lbl]) => (
              <button key={k} className={cx(sourceType === k && "active")} onClick={() => setSourceType(k)}>
                {lbl}
              </button>
            ))}
          </div>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, cursor: "pointer", padding: "0 4px" }}>
            <input type="checkbox" checked={onlyCited} onChange={(e) => setOnlyCited(e.target.checked)} />
            Cited / answered only
          </label>
        </div>

        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: "22%" }}>Checklist Field</th>
                <th style={{ width: "20%" }}>Recorded Answer</th>
                <th style={{ width: "38%" }}>Primary Proof &amp; Citations</th>
                <th style={{ width: "12%" }}>Provenance</th>
                <th style={{ width: "8%" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((it) => {
                const def = index.itemDefById.get(it.itemId);
                const loc = index.itemLocationById.get(it.itemId);
                const st = STATUS_META[it.status] || STATUS_META.missing;
                const rawFacts = index.itemToFacts.get(it.itemId) || [];
                const overrides = index.itemToOverrides.get(it.itemId) || [];

                return (
                  <tr key={it.itemId}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{it.title}</div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>{loc?.segmentName}</div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{valueToDisplay(it, def) || <span style={{ color: "var(--ink-muted)" }}>—</span>}</div>
                      <div style={{ display: "flex", gap: 5, marginTop: 5, flexWrap: "wrap" }}>
                        <span className={cx("badge", st.tone)}>{st.label}</span>
                        {it.status !== "missing" && (
                          <span className="badge mute tnum">{Math.round(it.confidence * 100)}%</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {(it.evidence || []).map((ev, ei) => {
                          if (ev.type === "photo") {
                            return (
                              <div key={ei} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <button className="cite-pill photo" onClick={() => onOpenLightbox(ev.file)}>
                                  {photoUrls[ev.file] ? <img src={photoUrls[ev.file]} alt="" className="cite-mini-thumb" /> : <Icon n="camera" s={11} />}
                                  <span className="mono">{ev.file}</span>
                                </button>
                                {ev.caption && <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>{ev.caption}</span>}
                              </div>
                            );
                          }
                          if (ev.type === "transcript") {
                            return (
                              <div key={ei} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                                <button className="cite-pill transcript" style={{ alignSelf: "flex-start" }} onClick={() => onJumpToTranscript(ev.segmentIndex)}>
                                  <Icon n="quote" s={11} />
                                  <span>#{ev.segmentIndex} · {fmtTime(ev.timeSeconds)} · {ev.speaker}</span>
                                </button>
                                <span style={{ fontSize: 12, color: "var(--ink-secondary)", fontStyle: "italic" }}>“{ev.quote}”</span>
                              </div>
                            );
                          }
                          if (ev.type === "voice_note") {
                            return (
                              <div key={ei} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                                <span className="cite-pill voice" style={{ alignSelf: "flex-start" }}>
                                  <Icon n="mic" s={11} /> {ev.file}
                                </span>
                                <span style={{ fontSize: 12, color: "var(--ink-secondary)", fontStyle: "italic" }}>“{ev.quote}”</span>
                              </div>
                            );
                          }
                          return null;
                        })}
                        {(it.evidence || []).length === 0 && <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>No primary citation</span>}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-start" }}>
                        {it.userOverridden ? (
                          <span className="badge ok"><Icon n="shieldCheck" s={11} /> Verified</span>
                        ) : (
                          <span className="badge ai"><Icon n="spark" s={11} /> AI</span>
                        )}
                        {(rawFacts.length > 1 || overrides.length > 0) && (
                          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                            {rawFacts.length} extraction{rawFacts.length === 1 ? "" : "s"}, {overrides.length} edit{overrides.length === 1 ? "" : "s"}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <button className="btn xs" onClick={() => onSelectItemAndGo(it.itemId)}>
                        Inspect
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Regulatory & External Standards Hub (Tavily) */}
        <div className="grid-2">
          <section className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>
                <Icon n="scale" s={16} /> Attached Regulatory Norms ({allRegRefs.length})
              </h3>
              <span className="badge mute">Auto-cited</span>
            </div>
            {allRegRefs.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--ink-muted)" }}>
                No regulatory norms attached to this visit's flags. Use the live Tavily lookup on the right to verify German electrical or building codes.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                {allRegRefs.map((r, i) => (
                  <div key={i} className="reg-card">
                    <div style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-muted)" }}>Cited by flag: {r.flagTitle}</div>
                    <a href={r.url} target="_blank" rel="noreferrer">
                      <Icon n="scale" s={13} /> {r.title} <Icon n="external" s={12} />
                    </a>
                    <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{r.snippet}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>
                <Icon n="globe" s={16} /> Live Regulatory Lookup (Tavily)
              </h3>
              <span className="badge info">POST /api/research</span>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="field-input"
                value={tavilyQuery}
                onChange={(e) => setTavilyQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && runLiveResearch()}
                placeholder="Search VDE-AR-N 4100, TRGS 519, § 14a EnWG, TA Lärm…"
              />
              <button className="btn primary" disabled={tavilyState.loading} onClick={() => runLiveResearch()}>
                {tavilyState.loading ? "Searching…" : "Lookup"}
              </button>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {[
                "VDE-AR-N 4100 old meter cabinet screw fuses PV heat pump",
                "TRGS 519 PV mounting asbestos corrugated roof Germany",
                "§ 14a EnWG Module 1 vs Module 2 heat pump grid fees",
                "TA Lärm heat pump outdoor unit setback distance neighbor",
              ].map((preset) => (
                <button key={preset} className="btn xs" onClick={() => runLiveResearch(preset)}>
                  {preset.split(" ").slice(0, 4).join(" ")}…
                </button>
              ))}
            </div>
            {tavilyState.res && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                {tavilyState.res.answer && (
                  <div className="decision-box">
                    <Icon n="spark" s={14} />
                    <div>{tavilyState.res.answer}</div>
                  </div>
                )}
                {(tavilyState.res.sources || []).map((s, i) => (
                  <div key={i} className="reg-card">
                    <a href={s.url} target="_blank" rel="noreferrer">
                      <Icon n="scale" s={13} /> {s.title} <Icon n="external" s={12} />
                    </a>
                    <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{s.snippet}</div>
                  </div>
                ))}
                {tavilyState.res.provider === "unconfigured" && (
                  <div style={{ fontSize: 12.5, color: "var(--warn-ink)", background: "var(--warn-soft)", padding: "8px 11px", borderRadius: 8 }}>
                    Live Tavily search returned <code>unconfigured</code> (set <code>TAVILY_API_KEY</code> on the server to enable live web citations).
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
