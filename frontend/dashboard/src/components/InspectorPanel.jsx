import React, { useState, useEffect } from "react";
import { Icon } from "../icons.jsx";
import {
  cx,
  fmtTime,
  fmtDateTime,
  STATUS_META,
  HAZARD_META,
  QUALITY_ISSUE_LABEL,
  valueToDisplay,
  imageFilesOf,
} from "../utils.js";

export function InspectorPanel({
  itemId,
  visit,
  audit,
  index,
  photoUrls,
  onSaveOverride,
  onResolveFlag,
  onReopenFlag,
  onOpenLightbox,
  onJumpToTranscript,
  onRunResearch,
  busy,
}) {
  const [tab, setTab] = useState("proof");
  const [expandedCtx, setExpandedCtx] = useState({});
  const [draftVal, setDraftVal] = useState(null);
  const [note, setNote] = useState("");
  const [resolveIds, setResolveIds] = useState([]);
  const [researchState, setResearchState] = useState({ loading: false, result: null });

  const item = itemId ? visit?.items?.[itemId] : null;
  const def = itemId ? index.itemDefById.get(itemId) : null;
  const loc = itemId ? index.itemLocationById.get(itemId) : null;
  const relatedFlags = itemId ? index.itemToFlags.get(itemId) || [] : [];
  const rawFacts = itemId ? index.itemToFacts.get(itemId) || [] : [];
  const itemOverrides = itemId ? index.itemToOverrides.get(itemId) || [] : [];

  useEffect(() => {
    if (!item) return;
    setDraftVal(item.value);
    setNote(item.userOverridden ? item.note || "" : "");
    setResolveIds(relatedFlags.filter((f) => !f.resolved).map((f) => f.id));
    setExpandedCtx({});
    setResearchState({ loading: false, result: null });
  }, [itemId, item?.value, item?.status, item?.userOverridden]);

  if (!item || !def) {
    return (
      <aside className="inspector-pane">
        <div className="empty-state" style={{ marginTop: 60 }}>
          <Icon n="shieldCheck" s={34} />
          <div style={{ fontWeight: 600, color: "var(--ink)" }}>Select any checklist field</div>
          <div style={{ fontSize: 12.5, maxWidth: 280 }}>
            Inspect exact photo proofs, verbatim interview quotes with surrounding context, regulatory citations, and full change history.
          </div>
        </div>
      </aside>
    );
  }

  const st = STATUS_META[item.status] || STATUS_META.missing;
  const photoEvs = (item.evidence || []).filter((e) => e.type === "photo");
  const transcriptEvs = (item.evidence || []).filter((e) => e.type === "transcript");
  const voiceEvs = (item.evidence || []).filter((e) => e.type === "voice_note");
  const regEvs = [
    ...(item.evidence || []).filter((e) => e.type === "external_rule"),
    ...relatedFlags.flatMap((f) => (f.evidence || []).filter((e) => e.type === "external_rule")),
  ];
  const uniqueRegEvs = [...new Map(regEvs.map((r) => [r.url, r])).values()];

  const sourceTypes = new Set((item.evidence || []).map((e) => e.type));
  const confPct = Math.round((item.confidence || 0) * 100);
  const openFlags = relatedFlags.filter((f) => !f.resolved);

  // Detect conflicting photo vs transcript options for 1-click conflict resolution
  const conflictPhotoFact = rawFacts.find((f) => f.source === "photo");
  const conflictSpokenFact = rawFacts.find((f) => f.source !== "photo" && JSON.stringify(f.value) !== JSON.stringify(item.value));
  const spokenNoteMatch = /conversation says "([^"]+)"/i.exec(item.note || "");
  const conflictSpokenLabel = conflictSpokenFact?.displayValue || spokenNoteMatch?.[1] || null;
  const conflictSpokenValue = (() => {
    if (conflictSpokenFact) return conflictSpokenFact.value;
    if (!conflictSpokenLabel || !def.parts?.length) return null;
    if (def.type === "Radio") {
      return def.parts.find((p) => p.label.toLowerCase() === conflictSpokenLabel.toLowerCase())?.id || null;
    }
    if (def.type === "Checkbox") {
      const labels = conflictSpokenLabel.split(",").map((s) => s.trim().toLowerCase());
      const ids = def.parts.filter((p) => labels.includes(p.label.toLowerCase())).map((p) => p.id);
      return ids.length ? ids : null;
    }
    return null;
  })();

  const allSegments = audit?.transcript?.segments || [];

  const handleSave = async (overrideValue, overrideNote, overrideResolveIds) => {
    await onSaveOverride(item.itemId, {
      value: overrideValue !== undefined ? overrideValue : draftVal,
      note: (overrideNote !== undefined ? overrideNote : note).trim() || undefined,
      resolveFlagIds: overrideResolveIds !== undefined ? overrideResolveIds : resolveIds,
    });
  };

  const handleResearch = async () => {
    setResearchState({ loading: true, result: null });
    const q = `Germany PV heat pump installation regulation ${item.title} ${valueToDisplay(item, def) || ""}`.trim();
    const res = await onRunResearch(q);
    setResearchState({ loading: false, result: res });
  };

  const togglePartCheckbox = (partId) => {
    const cur = Array.isArray(draftVal) ? draftVal : [];
    setDraftVal(cur.includes(partId) ? cur.filter((x) => x !== partId) : [...cur, partId]);
  };

  const toggleResolveId = (fid) => {
    setResolveIds((prev) => (prev.includes(fid) ? prev.filter((x) => x !== fid) : [...prev, fid]));
  };

  const hasDraftChange = JSON.stringify(draftVal) !== JSON.stringify(item.value) || Boolean(note.trim());

  return (
    <aside className="inspector-pane" aria-label="Evidence and history inspector">
      <div className="insp-header">
        <div className="insp-crumb">
          <span className="block-swatch" style={{ background: loc?.blockColor || "var(--primary)", width: 8, height: 8 }} />
          <span>{loc?.blockName || "Checklist"}</span>
          <Icon n="chevronRight" s={12} />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{loc?.segmentName}</span>
        </div>
        <h2 className="insp-title">
          {item.title}
          {def.required && <span className="item-req-star" title="Required field">*</span>}
        </h2>
        <div className="insp-trust-bar">
          <span className={cx("badge", st.tone)}>{st.label}</span>
          {item.userOverridden ? (
            <span className="badge ok">
              <Icon n="shieldCheck" s={12} /> Human Verified
            </span>
          ) : item.status !== "missing" && item.itemType !== "Signature" ? (
            <span className="badge ai">
              <Icon n="spark" s={12} /> AI Extracted
            </span>
          ) : null}
          {item.status !== "missing" && item.itemType !== "Signature" && (
            <span className="conf-meter tnum" title="Model / deterministic confidence">
              <span className="conf-track">
                <span className={cx("conf-fill", confPct >= 85 ? "ok" : confPct < 70 && "warn")} style={{ width: `${confPct}%` }} />
              </span>
              {confPct}%
            </span>
          )}
          {sourceTypes.size >= 2 && item.status !== "conflict" && (
            <span className="badge ok">
              <Icon n="layers" s={12} /> {sourceTypes.size} sources agree
            </span>
          )}
        </div>
      </div>

      <div className="insp-tabs" role="tablist">
        <button className={cx("insp-tab", tab === "proof" && "active")} role="tab" aria-selected={tab === "proof"} onClick={() => setTab("proof")}>
          <Icon n="shieldCheck" s={14} /> Proof &amp; Citations
          <span className="badge mute" style={{ padding: "0 6px", fontSize: 11 }}>{(item.evidence?.length || 0) + uniqueRegEvs.length}</span>
        </button>
        <button className={cx("insp-tab", tab === "history" && "active")} role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")}>
          <Icon n="history" s={14} /> History
          <span className="badge mute" style={{ padding: "0 6px", fontSize: 11 }}>{rawFacts.length + itemOverrides.length}</span>
        </button>
        <button className={cx("insp-tab", tab === "flags" && "active")} role="tab" aria-selected={tab === "flags"} onClick={() => setTab("flags")}>
          <Icon n="flag" s={14} /> Flags
          {relatedFlags.length > 0 && (
            <span className={cx("badge", openFlags.length ? "bad" : "ok")} style={{ padding: "0 6px", fontSize: 11 }}>
              {relatedFlags.length}
            </span>
          )}
        </button>
      </div>

      <div className="insp-body">
        {tab === "proof" && (
          <>
            {/* Side-by-side Conflict Resolver */}
            {item.status === "conflict" && (
              <div className="conflict-box">
                <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 700, fontSize: 13, color: "var(--bad-ink)" }}>
                  <Icon n="gitCompare" s={15} /> Cross-Source Conflict Detected
                </div>
                <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>{item.note}</div>
                <div className="conflict-grid">
                  <div className="conflict-side photo-side">
                    <span className="badge info" style={{ alignSelf: "flex-start" }}>
                      <Icon n="camera" s={11} /> Photo Proof
                    </span>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{valueToDisplay(item, def) || "Photo value"}</div>
                    {photoEvs[0] && (
                      <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{photoEvs[0].caption || photoEvs[0].file}</div>
                    )}
                    <button
                      className="btn primary sm"
                      style={{ marginTop: "auto" }}
                      disabled={busy}
                      onClick={() =>
                        handleSave(
                          item.value,
                          `Confirmed photo proof (${valueToDisplay(item, def)}) over spoken guess.`,
                          openFlags.filter((f) => f.category === "conflict").map((f) => f.id),
                        )
                      }
                    >
                      <Icon n="check" s={13} /> Accept Photo
                    </button>
                  </div>
                  <div className="conflict-side quote-side">
                    <span className="badge" style={{ alignSelf: "flex-start", background: "var(--src-quote-bg)", color: "var(--src-quote-ink)", borderColor: "var(--src-quote-border)" }}>
                      <Icon n="quote" s={11} /> Transcript Quote
                    </span>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{conflictSpokenLabel || "Spoken answer"}</div>
                    {transcriptEvs[0] && (
                      <div style={{ fontSize: 11.5, color: "var(--ink-muted)", fontStyle: "italic" }}>
                        “{transcriptEvs[0].quote.slice(0, 88)}{transcriptEvs[0].quote.length > 88 ? "…" : ""}”
                      </div>
                    )}
                    {conflictSpokenValue !== null && (
                      <button
                        className="btn sm"
                        style={{ marginTop: "auto" }}
                        disabled={busy}
                        onClick={() =>
                          handleSave(
                            conflictSpokenValue,
                            `Accepted spoken statement (${conflictSpokenLabel}) after planner review.`,
                            openFlags.filter((f) => f.category === "conflict").map((f) => f.id),
                          )
                        }
                      >
                        <Icon n="check" s={13} /> Accept Spoken
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Decision Transparency Banner */}
            {item.note && item.status !== "conflict" && (
              <div className="decision-box">
                <Icon n={item.userOverridden ? "shieldCheck" : "spark"} s={15} className={item.userOverridden ? "" : ""} />
                <div>
                  <div style={{ fontWeight: 600, color: "var(--ink)", marginBottom: 2 }}>
                    {item.userOverridden ? "Planner Verification Note" : "Copilot Rationale"}
                  </div>
                  <div>{item.note}</div>
                </div>
              </div>
            )}

            {/* Primary Evidence: Photos */}
            {photoEvs.length > 0 && (
              <div>
                <h3 className="insp-section-title">
                  <span>Visual Proof ({photoEvs.length})</span>
                  <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>Click image to inspect</span>
                </h3>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {photoEvs.map((ev, i) => {
                    const pa = visit.photos?.[ev.file];
                    const url = photoUrls[ev.file];
                    return (
                      <div key={i} className="proof-card">
                        {url && (
                          <div className="proof-photo-wrap" onClick={() => onOpenLightbox(ev.file)}>
                            <img src={url} alt={ev.caption || ev.file} />
                            <div className="proof-photo-overlay">
                              {pa && !pa.qualityOk && <span className="badge warn">Quality Issue</span>}
                              <span className="proof-zoom-badge">
                                <Icon n="zoomIn" s={12} /> Inspect
                              </span>
                            </div>
                          </div>
                        )}
                        <div className="proof-body">
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>{ev.file}</span>
                            {pa && (
                              <span className={cx("badge", pa.qualityOk ? "ok" : "warn")}>
                                {pa.qualityOk ? "Quality OK" : pa.qualityIssues.map((q) => QUALITY_ISSUE_LABEL[q] || q).join(", ")}
                              </span>
                            )}
                          </div>
                          {ev.caption && <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>{ev.caption}</div>}
                          {pa?.observations?.length > 0 && (
                            <ul style={{ margin: "2px 0 0", paddingLeft: 16, fontSize: 12, color: "var(--ink-muted)" }}>
                              {pa.observations.map((ob, oi) => <li key={oi}>{ob}</li>)}
                            </ul>
                          )}
                          {pa?.hazardsDetected?.length > 0 && (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 2 }}>
                              {pa.hazardsDetected.map((h) => (
                                <span key={h} className="badge bad">
                                  <Icon n="alert" s={11} /> {HAZARD_META[h]?.label || h}
                                  {HAZARD_META[h]?.cost ? ` · ${HAZARD_META[h].cost}` : ""}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Primary Evidence: Transcript Quotes + Expandable Surrounding Context */}
            {transcriptEvs.length > 0 && (
              <div>
                <h3 className="insp-section-title">
                  <span>Interview Transcript Citations ({transcriptEvs.length})</span>
                </h3>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {transcriptEvs.map((ev, i) => {
                    const isOpen = Boolean(expandedCtx[i]);
                    const start = Math.max(0, ev.segmentIndex - 2);
                    const end = Math.min(allSegments.length - 1, ev.segmentIndex + 2);
                    const ctxSlice = allSegments.length ? allSegments.slice(start, end + 1) : [];
                    return (
                      <div key={i} className="quote-card">
                        <div className="quote-meta">
                          <span style={{ fontWeight: 700, color: "var(--src-quote-ink)" }}>
                            <Icon n="quote" s={12} /> {ev.speaker}
                          </span>
                          <span className="mono">#{ev.segmentIndex} · {fmtTime(ev.timeSeconds)}</span>
                        </div>
                        <div className="quote-text">“{ev.quote}”</div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                          {ctxSlice.length > 1 && (
                            <button
                              className="btn xs"
                              onClick={() => setExpandedCtx((prev) => ({ ...prev, [i]: !prev[i] }))}
                            >
                              <Icon n="eye" s={12} /> {isOpen ? "Hide context" : "Surrounding ±2 turns"}
                            </button>
                          )}
                          <button className="btn xs ghost" onClick={() => onJumpToTranscript(ev.segmentIndex)}>
                            Jump to transcript <Icon n="arrowRight" s={12} />
                          </button>
                        </div>
                        {isOpen && ctxSlice.length > 0 && (
                          <div className="context-drawer">
                            {ctxSlice.map((seg) => (
                              <div key={seg.segmentIndex} className={cx("ctx-line", seg.segmentIndex === ev.segmentIndex && "hit")}>
                                <span className="mono" style={{ fontSize: 11, color: "var(--ink-muted)", marginRight: 6 }}>
                                  #{seg.segmentIndex} {fmtTime(seg.timeSeconds)}
                                </span>
                                <b>{seg.speaker}:</b> {seg.text}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Primary Evidence: Voice Notes */}
            {voiceEvs.length > 0 && (
              <div>
                <h3 className="insp-section-title"><span>Consultant Voice Notes ({voiceEvs.length})</span></h3>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {voiceEvs.map((ev, i) => (
                    <div key={i} className="quote-card voice">
                      <div className="quote-meta">
                        <span style={{ fontWeight: 700, color: "var(--src-voice-ink)" }}>
                          <Icon n="mic" s={12} /> {ev.file}
                        </span>
                        {ev.timeSeconds != null && <span className="mono">{fmtTime(ev.timeSeconds)}</span>}
                      </div>
                      <div className="quote-text">“{ev.quote}”</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Regulatory & External Citations (Tavily) */}
            <div>
              <h3 className="insp-section-title">
                <span>Regulatory &amp; Standards Citations ({uniqueRegEvs.length})</span>
                <button className="btn xs" disabled={researchState.loading} onClick={handleResearch}>
                  <Icon n="scale" s={12} /> {researchState.loading ? "Checking…" : "Verify with Tavily"}
                </button>
              </h3>
              {uniqueRegEvs.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {uniqueRegEvs.map((r, i) => (
                    <div key={i} className="reg-card">
                      <a href={r.url} target="_blank" rel="noreferrer">
                        <Icon n="scale" s={13} /> {r.title} <Icon n="external" s={12} />
                      </a>
                      <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{r.snippet}</div>
                    </div>
                  ))}
                </div>
              ) : !researchState.result ? (
                <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                  No external standard attached yet. Click “Verify with Tavily” to pull live German PV/HP regulations (VDE-AR-N 4100, TRGS 519, § 14a EnWG).
                </div>
              ) : null}

              {researchState.result && (
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                  {researchState.result.answer && (
                    <div className="decision-box">
                      <Icon n="globe" s={14} />
                      <div>{researchState.result.answer}</div>
                    </div>
                  )}
                  {(researchState.result.sources || []).map((s, i) => (
                    <div key={i} className="reg-card">
                      <a href={s.url} target="_blank" rel="noreferrer">
                        <Icon n="scale" s={13} /> {s.title} <Icon n="external" s={12} />
                      </a>
                      <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{s.snippet}</div>
                    </div>
                  ))}
                  {researchState.result.provider === "unconfigured" && (
                    <div style={{ fontSize: 12, color: "var(--warn-ink)" }}>
                      Tavily API key not configured on server — set <code>TAVILY_API_KEY</code> in <code>.env</code> for live web lookups.
                    </div>
                  )}
                </div>
              )}
            </div>

            {photoEvs.length === 0 && transcriptEvs.length === 0 && voiceEvs.length === 0 && (
              <div className="decision-box" style={{ background: "var(--warn-soft)", borderColor: "var(--warn-border)" }}>
                <Icon n="alert" s={15} />
                <div>
                  <div style={{ fontWeight: 600, color: "var(--warn-ink)" }}>No primary evidence extracted (anti-hallucination safeguard)</div>
                  <div style={{ color: "var(--ink-secondary)" }}>
                    The copilot never invents values without a photo or transcript citation. Enter a verified planner answer below or request missing info from the homeowner.
                  </div>
                </div>
              </div>
            )}

            {/* Inline Planner Verification / Override Editor */}
            <div>
              <h3 className="insp-section-title">
                <span>Planner Verification &amp; Override</span>
                <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>Raw AI evidence is always preserved</span>
              </h3>

              {item.itemType === "Signature" ? (
                <div className="editor-card">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                    <Icon n="lock" s={15} /> Human signature required ({def.signingPersonType || "User"})
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                    By design, Reonic Site Visit Copilot never signs on behalf of a consultant or homeowner. Collect the signature on-site or during final quote approval.
                  </div>
                </div>
              ) : (
                <div className="editor-card">
                  {item.itemType === "Radio" && (
                    <div className="opt-list" role="radiogroup" aria-label={item.title}>
                      {def.parts.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={cx("opt-btn", draftVal === p.id && "selected")}
                          onClick={() => setDraftVal(p.id)}
                        >
                          <span className="opt-radio" />
                          <span>{p.label}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {item.itemType === "Checkbox" && (
                    <div className="opt-list">
                      {def.parts.map((p) => {
                        const on = Array.isArray(draftVal) && draftVal.includes(p.id);
                        return (
                          <button key={p.id} type="button" className={cx("opt-btn", on && "selected")} onClick={() => togglePartCheckbox(p.id)}>
                            <span className="opt-cbx">{on && <Icon n="check" s={11} />}</span>
                            <span>{p.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {item.itemType === "Freetext" && (
                    <textarea
                      className="field-textarea"
                      rows={3}
                      value={typeof draftVal === "string" ? draftVal : ""}
                      onChange={(e) => setDraftVal(e.target.value)}
                      placeholder="Enter verified value…"
                    />
                  )}

                  {item.itemType === "Image" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {def.parts.map((p) => {
                        const assigned = (draftVal && typeof draftVal === "object" && !Array.isArray(draftVal) ? draftVal[p.id] : []) || [];
                        return (
                          <div key={p.id} style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: 9 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                              {p.label} ({assigned.length})
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                              {assigned.map((fn) => (
                                <div key={fn} style={{ position: "relative" }}>
                                  {photoUrls[fn] ? (
                                    <img
                                      src={photoUrls[fn]}
                                      alt={fn}
                                      className="item-thumb"
                                      onClick={() => onOpenLightbox(fn)}
                                    />
                                  ) : (
                                    <span className="badge mute mono">{fn}</span>
                                  )}
                                  <button
                                    type="button"
                                    title="Remove from slot"
                                    onClick={() => {
                                      const next = { ...(draftVal || {}), [p.id]: assigned.filter((x) => x !== fn) };
                                      setDraftVal(next);
                                    }}
                                    style={{
                                      position: "absolute", top: -5, right: -5, width: 18, height: 18, borderRadius: 99,
                                      border: "1px solid var(--line)", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", padding: 0,
                                    }}
                                  >
                                    <Icon n="x" s={10} />
                                  </button>
                                </div>
                              ))}
                              <select
                                className="filter-select"
                                value=""
                                onChange={(e) => {
                                  const fn = e.target.value;
                                  if (!fn || assigned.includes(fn)) return;
                                  const next = { ...(draftVal || {}), [p.id]: [...assigned, fn] };
                                  setDraftVal(next);
                                }}
                              >
                                <option value="">+ Assign visit photo…</option>
                                {Object.keys(visit.photos || {}).map((fn) => (
                                  <option key={fn} value={fn}>{fn}</option>
                                ))}
                              </select>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div>
                    <label style={{ display: "block", fontSize: 11.5, fontWeight: 600, color: "var(--ink-muted)", marginBottom: 4 }}>
                      Audit / Verification Note (logged in history)
                    </label>
                    <input
                      className="field-input"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Why did you confirm or adjust this answer?"
                    />
                  </div>

                  {openFlags.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-muted)" }}>Also resolve linked flags:</div>
                      {openFlags.map((fl) => (
                        <label key={fl.id} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={resolveIds.includes(fl.id)}
                            onChange={() => toggleResolveId(fl.id)}
                          />
                          <span>{fl.title}</span>
                        </label>
                      ))}
                    </div>
                  )}

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button className="btn primary" style={{ flex: 1 }} disabled={busy} onClick={() => handleSave()}>
                      <Icon n="shieldCheck" s={14} />
                      {hasDraftChange ? "Save Override & Log History" : "Confirm AI Answer"}
                    </button>
                    {item.itemType !== "Image" && (
                      <button
                        className="btn sm"
                        disabled={busy}
                        title="Clear answer"
                        onClick={() => handleSave(item.itemType === "Checkbox" ? [] : null, note || "Cleared by planner")}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {tab === "history" && (
          <>
            <div className="decision-box">
              <Icon n="history" s={15} />
              <div>
                <div style={{ fontWeight: 600, color: "var(--ink)" }}>Immutable Provenance Ledger</div>
                <div>Every AI extraction and append-only human override for this field is preserved below. Overrides always win without erasing original evidence.</div>
              </div>
            </div>

            {itemOverrides.length > 0 && (
              <div>
                <h3 className="insp-section-title"><span>Human Overrides &amp; Revisions ({itemOverrides.length})</span></h3>
                <div className="timeline">
                  {[...itemOverrides].reverse().map((o) => (
                    <div key={o.id} className="tl-item actor-human">
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11.5 }}>
                        <span style={{ fontWeight: 700, color: "var(--ok-ink)" }}>{o.createdBy} (Planner)</span>
                        <span className="mono" style={{ color: "var(--ink-muted)" }}>{fmtDateTime(o.createdAt)}</span>
                      </div>
                      <div className="diff-row">
                        {o.previousDisplayValue && <span className="diff-old">{o.previousDisplayValue}</span>}
                        {o.previousDisplayValue && <Icon n="arrowRight" s={12} />}
                        <span className="diff-new">{o.displayValue}</span>
                      </div>
                      {o.note && <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>“{o.note}”</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="insp-section-title"><span>Raw Extracted AI Facts ({rawFacts.length})</span></h3>
              {rawFacts.length > 0 ? (
                <div className="timeline">
                  {rawFacts.map((f) => (
                    <div key={f.id} className="tl-item actor-ai">
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11.5 }}>
                        <span style={{ fontWeight: 700, color: "var(--ai-ink)" }}>
                          {f.source === "photo" ? "Gemini Vision" : f.source === "voice_note" ? "Gradium Voice" : "Gemini Transcript"}
                        </span>
                        <span className="mono" style={{ color: "var(--ink-muted)" }}>{fmtDateTime(f.createdAt)}</span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{f.displayValue}</span>
                        <span className="badge mute tnum">{Math.round(f.confidence * 100)}%</span>
                      </div>
                      {(f.evidence || []).map((ev, idx) => (
                        <div key={idx} style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                          {ev.type === "transcript"
                            ? `#${ev.segmentIndex} (${fmtTime(ev.timeSeconds)}) ${ev.speaker}: “${ev.quote}”`
                            : ev.type === "photo"
                              ? `Photo: ${ev.file}${ev.caption ? ` — ${ev.caption}` : ""}`
                              : ev.quote || ev.title}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  {item.evidence?.length
                    ? "Derived directly from assigned slot photos / current evidence."
                    : "No AI facts recorded for this item yet."}
                </div>
              )}
            </div>
          </>
        )}

        {tab === "flags" && (
          <>
            {relatedFlags.length === 0 ? (
              <div className="empty-state">
                <Icon n="checkCircle" s={28} />
                <div style={{ fontWeight: 600, color: "var(--ink)" }}>No risk flags on this item</div>
                <div style={{ fontSize: 12 }}>All rule checks passed cleanly.</div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {relatedFlags.map((fl) => (
                  <div key={fl.id} className={cx("flag-card", `level-${fl.level}`, fl.resolved && "resolved")}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className={cx("badge", fl.level === "high" ? "bad" : fl.level === "medium" ? "warn" : "mute")}>
                        {fl.level.toUpperCase()}
                      </span>
                      <span className="badge mute">{fl.category.replace("_", " ")}</span>
                      {fl.resolved && <span className="badge ok"><Icon n="check" s={11} /> Resolved</span>}
                    </div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{fl.title}</div>
                    <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>{fl.text}</div>
                    {fl.recommendedAction && (
                      <div style={{ fontSize: 12, color: "var(--primary-ink)", fontWeight: 500 }}>
                        → {fl.recommendedAction}
                      </div>
                    )}
                    {fl.resolutionNote && (
                      <div style={{ fontSize: 12, color: "var(--ok-ink)", background: "var(--ok-soft)", padding: "6px 9px", borderRadius: 6 }}>
                        <b>Resolution:</b> {fl.resolutionNote}
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 8 }}>
                      {fl.resolved ? (
                        <button className="btn xs" disabled={busy} onClick={() => onReopenFlag(fl.id)}>
                          <Icon n="undo" s={12} /> Reopen Flag
                        </button>
                      ) : (
                        <button
                          className="btn ok xs"
                          disabled={busy}
                          onClick={() => onResolveFlag(fl.id, fl.recommendedAction || "Reviewed & accounted for in quote.")}
                        >
                          <Icon n="check" s={12} /> Mark Resolved
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
