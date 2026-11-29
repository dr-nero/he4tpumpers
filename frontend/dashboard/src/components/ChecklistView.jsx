import React, { useState, useMemo } from "react";
import { Icon } from "../icons.jsx";
import {
  cx,
  fmtTime,
  STATUS_META,
  valueToDisplay,
  imageFilesOf,
  estimateCostExposure,
} from "../utils.js";

const FILLABLE = new Set(["Radio", "Checkbox", "Image", "Freetext", "Signature"]);

export function ChecklistView({
  visit,
  audit,
  index,
  provStats,
  photoUrls,
  selectedItemId,
  onSelectItem,
  onOpenLightbox,
  onJumpToTranscript,
  onSwitchView,
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // all | attention | conflict | missing | ai | verified
  const [sourceFilter, setSourceFilter] = useState("all"); // all | photo | transcript | voice_note | overridden
  const [blockFilter, setBlockFilter] = useState("all");
  const [collapsed, setCollapsed] = useState({});

  const blocks = audit?.checklist?.blocks || [];
  const costExposure = useMemo(() => estimateCostExposure(visit?.flags), [visit?.flags]);
  const openHighFlags = (visit?.flags || []).filter((f) => f.level === "high" && !f.resolved);

  const toggleSeg = (key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const matchesItem = (def) => {
    const it = visit?.items?.[def.id];
    if (!it) return false;
    const flags = index.itemToFlags.get(def.id) || [];
    const hasOpenFlag = flags.some((f) => !f.resolved);

    if (statusFilter === "attention" && !(it.status === "conflict" || (it.status === "missing" && def.required) || hasOpenFlag)) return false;
    if (statusFilter === "conflict" && it.status !== "conflict") return false;
    if (statusFilter === "missing" && it.status !== "missing") return false;
    if (statusFilter === "ai" && !(it.status === "filled" && !it.userOverridden)) return false;
    if (statusFilter === "verified" && !it.userOverridden) return false;

    if (sourceFilter === "photo" && !(it.evidence || []).some((e) => e.type === "photo")) return false;
    if (sourceFilter === "transcript" && !(it.evidence || []).some((e) => e.type === "transcript")) return false;
    if (sourceFilter === "voice_note" && !(it.evidence || []).some((e) => e.type === "voice_note")) return false;
    if (sourceFilter === "overridden" && !it.userOverridden) return false;

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const disp = valueToDisplay(it, def).toLowerCase();
      const quotes = (it.evidence || []).map((e) => (e.quote || e.file || e.title || "").toLowerCase()).join(" ");
      const hay = `${def.title} ${disp} ${it.note || ""} ${quotes}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  return (
    <div className="master-pane">
      {/* Quote-Readiness & Cost-Surprise Protection Banner */}
      <div className={cx("risk-banner", visit.summary.readyForQuote && "ready")}>
        <div className="risk-banner-left">
          <div className="risk-icon-box">
            <Icon n={visit.summary.readyForQuote ? "shieldCheck" : "shieldAlert"} s={19} />
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14, color: visit.summary.readyForQuote ? "var(--ok-ink)" : "var(--bad-ink)" }}>
              {visit.summary.readyForQuote
                ? "Ready for Quote — Zero open high-impact blockers"
                : `Blocked from Quoting — ${openHighFlags.length} high-impact risk${openHighFlags.length === 1 ? "" : "s"} require planner resolution`}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 1 }}>
              {visit.summary.readyForQuote
                ? `${provStats.groundingRate}% of filled items backed by primary photo/transcript proof · ${provStats.humanVerifiedCount} planner-verified overrides.`
                : `${costExposure ? `Estimated surprise cost exposure caught: ${costExposure}. ` : ""}${openHighFlags.map((f) => f.title).join(" · ")}`}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flex: "none" }}>
          {!visit.summary.readyForQuote ? (
            <button className="btn bad sm" onClick={() => onSwitchView("flags")}>
              <Icon n="flag" s={13} /> Resolve Blockers
            </button>
          ) : (
            <button className="btn ok sm" onClick={() => onSwitchView("handoff")}>
              <Icon n="send" s={13} /> Proceed to Offer
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards (Clickable quick filters) */}
      <div className="kpi-strip">
        <button className={cx("kpi-card clickable", statusFilter === "all" && "active")} onClick={() => setStatusFilter("all")}>
          <span className="kpi-label">Checklist Completion <Icon n="checklist" s={14} /></span>
          <span className="kpi-value">{Math.round((visit.summary.completionRate || 0) * 100)}%</span>
          <span className="kpi-sub tnum">
            {visit.summary.filledCount} filled · {visit.summary.missingCount} open
          </span>
        </button>

        <button className={cx("kpi-card clickable", statusFilter === "conflict" && "active")} onClick={() => setStatusFilter(statusFilter === "conflict" ? "all" : "conflict")}>
          <span className="kpi-label">Conflicts &amp; Flags <Icon n="gitCompare" s={14} /></span>
          <span className={cx("kpi-value", (visit.summary.conflictCount > 0 || visit.summary.highFlagsCount > 0) ? "bad" : "ok")}>
            {visit.summary.conflictCount} / {visit.flags.filter((f) => !f.resolved).length}
          </span>
          <span className="kpi-sub">
            {visit.summary.conflictCount} conflict{visit.summary.conflictCount === 1 ? "" : "s"} · {visit.summary.highFlagsCount} high
          </span>
        </button>

        <button className="kpi-card clickable" onClick={() => onSwitchView("citations")}>
          <span className="kpi-label">Citation Grounding <Icon n="shieldCheck" s={14} /></span>
          <span className="kpi-value ok">{provStats.groundingRate}%</span>
          <span className="kpi-sub">
            {provStats.totalPhotos} photos · {provStats.totalQuotesCited} quotes · {provStats.regCitationsCount} norms
          </span>
        </button>

        <button className="kpi-card clickable" onClick={() => onSwitchView("history")}>
          <span className="kpi-label">Audit &amp; Overrides <Icon n="history" s={14} /></span>
          <span className="kpi-value">{provStats.overridesCount + provStats.rawFactsCount}</span>
          <span className="kpi-sub">
            {provStats.overridesCount} override{provStats.overridesCount === 1 ? "" : "s"} · {provStats.rawFactsCount} raw facts
          </span>
        </button>
      </div>

      {/* Filter Toolbar */}
      <div className="filter-bar">
        <div className="search-box">
          <Icon n="search" s={14} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search fields, answers, quotes, photo filenames…"
          />
        </div>
        <div className="seg-pills" role="group" aria-label="Status filter">
          {[
            ["all", "All"],
            ["attention", "Needs Review"],
            ["conflict", "Conflicts"],
            ["missing", "Missing"],
            ["verified", "Verified"],
          ].map(([k, label]) => (
            <button key={k} className={cx(statusFilter === k && "active")} onClick={() => setStatusFilter(k)}>
              {label}
            </button>
          ))}
        </div>
        <select className="filter-select" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} aria-label="Filter by source">
          <option value="all">Any source</option>
          <option value="photo">Cited by photo</option>
          <option value="transcript">Cited by transcript</option>
          <option value="voice_note">Cited by voice note</option>
          <option value="overridden">Human overridden</option>
        </select>
        <select className="filter-select" value={blockFilter} onChange={(e) => setBlockFilter(e.target.value)} aria-label="Filter by block">
          <option value="all">All Reonic blocks</option>
          {blocks.map((b, bi) => (
            <option key={bi} value={String(bi)}>{b.name}{b.segments[0]?.name && b.name.includes("Grid") ? ` · ${b.segments[0].name}` : ""}</option>
          ))}
        </select>
      </div>

      {/* Checklist Block -> Segment -> Item Tree */}
      {blocks.map((blk, bi) => {
        if (blockFilter !== "all" && blockFilter !== String(bi)) return null;
        const visibleSegments = blk.segments
          .map((seg, si) => {
            const fillable = seg.items.filter((it) => FILLABLE.has(it.type) && matchesItem(it));
            return { seg, si, items: fillable };
          })
          .filter((x) => x.items.length > 0);

        if (visibleSegments.length === 0) return null;

        const blockLabel = blk.name.includes("Grid") && blk.segments[0]?.name
          ? `${blk.name} · ${blk.segments[0].name}`
          : blk.name;

        return (
          <div key={bi} className="block-group">
            <div className="block-header">
              <span className="block-swatch" style={{ background: blk.backgroundColor || "var(--primary)" }} />
              <h3 className="block-title">{blockLabel}</h3>
            </div>

            {visibleSegments.map(({ seg, si, items }) => {
              const segKey = `${bi}-${si}`;
              const isOpen = !collapsed[segKey];
              const filledInSeg = items.filter((d) => visit.items[d.id]?.status === "filled").length;
              const openFlagsInSeg = items.reduce(
                (acc, d) => acc + (index.itemToFlags.get(d.id) || []).filter((f) => !f.resolved).length,
                0,
              );

              return (
                <section key={segKey} className="seg-card">
                  <button className={cx("seg-head", isOpen && "open")} onClick={() => toggleSeg(segKey)}>
                    <Icon n={isOpen ? "chevronDown" : "chevronRight"} s={15} />
                    <span className="seg-title">{seg.name}</span>
                    {openFlagsInSeg > 0 && (
                      <span className="badge bad">
                        <Icon n="alert" s={11} /> {openFlagsInSeg} flag{openFlagsInSeg === 1 ? "" : "s"}
                      </span>
                    )}
                    <span className="badge mute tnum">{filledInSeg}/{items.length}</span>
                  </button>

                  {isOpen && (
                    <ul className="item-list">
                      {items.map((def) => {
                        const it = visit.items[def.id];
                        const st = STATUS_META[it.status] || STATUS_META.missing;
                        const disp = valueToDisplay(it, def);
                        const files = imageFilesOf(it);
                        const flags = index.itemToFlags.get(def.id) || [];
                        const revisions = (index.itemToFacts.get(def.id)?.length || 0) + (index.itemToOverrides.get(def.id)?.length || 0);
                        const isSelected = selectedItemId === def.id;

                        return (
                          <li
                            key={def.id}
                            className={cx("item-row", `status-${it.status}`, def.required && "req", isSelected && "selected")}
                            onClick={() => onSelectItem(def.id)}
                          >
                            <div className="item-top">
                              <div className="item-title">
                                {def.title}
                                {def.required && <span className="item-req-star">*</span>}
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flex: "none" }}>
                                {it.userOverridden ? (
                                  <span className="badge ok"><Icon n="shieldCheck" s={11} /> Verified</span>
                                ) : it.status === "filled" ? (
                                  <span className="badge ai tnum"><Icon n="spark" s={11} /> {Math.round(it.confidence * 100)}%</span>
                                ) : null}
                                <span className={cx("badge", st.tone)}>{st.label}</span>
                              </div>
                            </div>

                            {it.itemType !== "Image" && (
                              <div className="item-answer-line">
                                <span className={cx("item-answer-val", !disp && "empty")}>
                                  {disp || (it.itemType === "Signature" ? "Pending consultant/homeowner signature" : "Not answered yet")}
                                </span>
                              </div>
                            )}

                            {files.length > 0 && (
                              <div className="item-photo-strip">
                                {files.map((fn) =>
                                  photoUrls[fn] ? (
                                    <img
                                      key={fn}
                                      src={photoUrls[fn]}
                                      alt={fn}
                                      className="item-thumb"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenLightbox(fn);
                                      }}
                                    />
                                  ) : (
                                    <span key={fn} className="badge mute mono">{fn}</span>
                                  ),
                                )}
                              </div>
                            )}

                            {/* Inline Clickable Citation Pills */}
                            {((it.evidence && it.evidence.length > 0) || revisions > 1) && (
                              <div className="cite-row">
                                {(it.evidence || []).slice(0, 4).map((ev, ei) => {
                                  if (ev.type === "photo") {
                                    return (
                                      <button
                                        key={ei}
                                        type="button"
                                        className="cite-pill photo"
                                        title={`Inspect photo proof: ${ev.file}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSelectItem(def.id);
                                          onOpenLightbox(ev.file);
                                        }}
                                      >
                                        {photoUrls[ev.file] ? (
                                          <img src={photoUrls[ev.file]} alt="" className="cite-mini-thumb" />
                                        ) : (
                                          <Icon n="camera" s={11} />
                                        )}
                                        <span className="mono">{ev.file}</span>
                                      </button>
                                    );
                                  }
                                  if (ev.type === "transcript") {
                                    return (
                                      <button
                                        key={ei}
                                        type="button"
                                        className="cite-pill transcript"
                                        title={`Jump to segment #${ev.segmentIndex}: "${ev.quote}"`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSelectItem(def.id);
                                          onJumpToTranscript(ev.segmentIndex);
                                        }}
                                      >
                                        <Icon n="quote" s={11} />
                                        <span>#{ev.segmentIndex} · {fmtTime(ev.timeSeconds)} · {ev.speaker}</span>
                                      </button>
                                    );
                                  }
                                  if (ev.type === "voice_note") {
                                    return (
                                      <span key={ei} className="cite-pill voice">
                                        <Icon n="mic" s={11} />
                                        <span>Voice note {ev.timeSeconds != null ? fmtTime(ev.timeSeconds) : ""}</span>
                                      </span>
                                    );
                                  }
                                  if (ev.type === "external_rule") {
                                    return (
                                      <span key={ei} className="cite-pill reg">
                                        <Icon n="scale" s={11} />
                                        <span>{ev.title}</span>
                                      </span>
                                    );
                                  }
                                  return null;
                                })}
                                {revisions > 1 && (
                                  <span className="cite-pill history" title="Multiple extractions or overrides recorded">
                                    <Icon n="history" s={11} />
                                    <span>{revisions} history events</span>
                                  </span>
                                )}
                              </div>
                            )}

                            {/* Inline Attached Flags */}
                            {flags.map((fl) => (
                              <div key={fl.id} className={cx("item-inline-flag", fl.level, fl.resolved && "resolved")}>
                                <Icon n={fl.resolved ? "checkCircle" : "alert"} s={14} style={{ marginTop: 1 }} />
                                <div style={{ flex: 1 }}>
                                  <b>{fl.title}</b>
                                  {fl.resolved && fl.resolutionNote ? ` — Resolved: ${fl.resolutionNote}` : ""}
                                </div>
                              </div>
                            ))}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
