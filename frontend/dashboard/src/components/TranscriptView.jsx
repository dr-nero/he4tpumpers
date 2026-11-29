import React, { useState, useEffect, useRef } from "react";
import { Icon } from "../icons.jsx";
import { cx, fmtTime, valueToDisplay } from "../utils.js";

export function TranscriptView({
  visit,
  audit,
  index,
  focusSegment,
  onClearFocus,
  onSelectItemAndGo,
}) {
  const [search, setSearch] = useState("");
  const [citedOnly, setCitedOnly] = useState(false);
  const [speakerFilter, setSpeakerFilter] = useState("all");
  const segRefs = useRef({});

  const segments = audit?.transcript?.segments || [];
  const speakers = [...new Set(segments.map((s) => s.speaker))];
  const citedCount = segments.filter(
    (s) => (index.segmentToItems.get(s.segmentIndex)?.length || 0) > 0 || (index.segmentToFlags.get(s.segmentIndex)?.length || 0) > 0,
  ).length;

  useEffect(() => {
    if (focusSegment === null || focusSegment === undefined) return;
    setCitedOnly(false);
    setSpeakerFilter("all");
    setSearch("");
    const timer = setTimeout(() => {
      const el = segRefs.current[focusSegment];
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    return () => clearTimeout(timer);
  }, [focusSegment]);

  const visible = segments.filter((s) => {
    const items = index.segmentToItems.get(s.segmentIndex) || [];
    const flags = index.segmentToFlags.get(s.segmentIndex) || [];
    if (citedOnly && items.length === 0 && flags.length === 0) return false;
    if (speakerFilter !== "all" && s.speaker !== speakerFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!s.text.toLowerCase().includes(q) && !s.speaker.toLowerCase().includes(q) && !`#${s.segmentIndex}`.includes(q)) return false;
    }
    return true;
  });

  return (
    <div className="workspace-full">
      <div style={{ maxWidth: 1020, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="filter-bar">
          <div className="search-box">
            <Icon n="search" s={14} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search verbatim interview transcript (e.g. beaver tails, 14a, 28 degrees, meter)…"
            />
          </div>
          <div className="seg-pills">
            <button className={cx(!citedOnly && "active")} onClick={() => setCitedOnly(false)}>
              Full Transcript ({segments.length})
            </button>
            <button className={cx(citedOnly && "active")} onClick={() => setCitedOnly(true)}>
              Cited Proof Only ({citedCount})
            </button>
          </div>
          <select className="filter-select" value={speakerFilter} onChange={(e) => setSpeakerFilter(e.target.value)}>
            <option value="all">All speakers</option>
            {speakers.map((sp) => <option key={sp} value={sp}>{sp}</option>)}
          </select>
          {focusSegment != null && (
            <button className="btn xs" onClick={onClearFocus}>
              Clear jump (#{focusSegment})
            </button>
          )}
        </div>

        {segments.length === 0 ? (
          <div className="card empty-state">
            <Icon n="quote" s={32} />
            <div style={{ fontWeight: 700, color: "var(--ink)" }}>No transcript uploaded for this visit</div>
            <div style={{ fontSize: 13 }}>Upload a Reonic transcript JSON to enable verbatim quote citations and full-text search.</div>
          </div>
        ) : (
          <div className="transcript-list">
            {visible.map((seg) => {
              const itemIds = index.segmentToItems.get(seg.segmentIndex) || [];
              const flags = index.segmentToFlags.get(seg.segmentIndex) || [];
              const isCited = itemIds.length > 0 || flags.length > 0;
              const isHit = focusSegment === seg.segmentIndex;
              const isConsultant = /consultant|speaker 1/i.test(seg.speaker);

              return (
                <div
                  key={seg.segmentIndex}
                  ref={(el) => {
                    if (el) segRefs.current[seg.segmentIndex] = el;
                  }}
                  className={cx("tseg", isCited && "cited", isHit && "highlight")}
                >
                  <div className="tseg-time">
                    <span style={{ fontWeight: 700, color: "var(--ink)" }}>{fmtTime(seg.timeSeconds)}</span>
                    <span>#{seg.segmentIndex}</span>
                  </div>
                  <div>
                    <div className={cx("tseg-speaker", isConsultant && "consultant")}>
                      <span>{seg.speaker}</span>
                      {isCited && <span className="badge info" style={{ padding: "0 6px", fontSize: 10.5 }}>Cited Source</span>}
                    </div>
                    <div style={{ fontSize: 13.5, lineHeight: 1.55, color: "var(--ink)" }}>{seg.text}</div>

                    {isCited && (
                      <div className="cite-row">
                        {itemIds.map((iid) => {
                          const it = visit.items?.[iid];
                          const def = index.itemDefById.get(iid);
                          const val = valueToDisplay(it, def);
                          return (
                            <button key={iid} className="cite-pill transcript" onClick={() => onSelectItemAndGo(iid)}>
                              <Icon n="arrowRight" s={11} />
                              <span>
                                <b>{it?.title || iid}</b>
                                {val ? `: ${val}` : ""}
                              </span>
                            </button>
                          );
                        })}
                        {flags.map((fl) => (
                          <span key={fl.id} className={cx("badge", fl.level === "high" ? "bad" : "warn")}>
                            <Icon n="flag" s={10} /> {fl.title}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
