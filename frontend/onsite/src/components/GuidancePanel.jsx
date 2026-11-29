import React, { useMemo, useState } from "react";
import { Icon } from "../icons.jsx";

function isHakSlot(mp) {
  const hay = `${mp.title || ""} ${mp.slotTitle || ""} ${mp.description || ""}`;
  return /\bhak\b|service connection|hausanschluss/i.test(hay);
}

export function GuidancePanel({
  guidance,
  jobs,
  photoUrls = {},
  isEmbedded = false,
  onSnapForSlot,
  onRequestRemotePhoto,
  onDeletePhoto,
  onOpenLightbox,
  onOpenItem,
  onResolveFlag,
  onResearchNorm,
  onSendMagicLink,
  onRetryFailedJobs,
  onGoToHandoff,
}) {
  const [resolvingId, setResolvingId] = useState(null);
  const [resolveNote, setResolveNote] = useState("");
  const [busyFlagId, setBusyFlagId] = useState(null);
  const [researchByFlag, setResearchByFlag] = useState({});
  const [researchBusyId, setResearchBusyId] = useState(null);
  const [retryingJobs, setRetryingJobs] = useState(false);

  const counts = guidance?.counts || {
    retakes: 0,
    highRisks: 0,
    conflicts: 0,
    missingRequiredPhotos: 0,
    missingRequiredQuestions: 0,
    totalBlockers: 0,
  };

  const retakePhotos = guidance?.retakePhotos || [];
  const highRisks = guidance?.highRisks || [];
  const conflicts = guidance?.conflicts || [];
  const unsignedRoles = guidance?.unsignedRoles || [];
  const askNext = guidance?.askNext || [];

  const sortedMissingPhotos = useMemo(() => {
    const arr = [...(guidance?.missingPhotos || [])];
    arr.sort((a, b) => {
      const hakDiff = Number(isHakSlot(b)) - Number(isHakSlot(a));
      if (hakDiff !== 0) return hakDiff;
      const reqDiff = Number(Boolean(b.required)) - Number(Boolean(a.required));
      if (reqDiff !== 0) return reqDiff;
      return (a.priority ?? 99) - (b.priority ?? 99);
    });
    return arr;
  }, [guidance?.missingPhotos]);

  async function submitResolve(flagId) {
    setBusyFlagId(flagId);
    try {
      await onResolveFlag?.(flagId, resolveNote.trim());
      setResolvingId(null);
      setResolveNote("");
    } finally {
      setBusyFlagId(null);
    }
  }

  async function handleResearch(risk) {
    if (!onResearchNorm) return;
    setResearchBusyId(risk.flagId);
    try {
      const query = `${risk.title} ${risk.recommendedAction || risk.text || ""} German DIN VDE installation standard`.slice(
        0,
        260,
      );
      const res = await onResearchNorm(query, risk);
      setResearchByFlag((prev) => ({ ...prev, [risk.flagId]: res }));
    } catch (err) {
      setResearchByFlag((prev) => ({
        ...prev,
        [risk.flagId]: { error: err?.message || "Research request failed" },
      }));
    } finally {
      setResearchBusyId(null);
    }
  }

  async function handleRetryJobs() {
    setRetryingJobs(true);
    try {
      await onRetryFailedJobs?.();
    } finally {
      setRetryingJobs(false);
    }
  }

  const allClear =
    counts.totalBlockers === 0 &&
    retakePhotos.length === 0 &&
    highRisks.length === 0 &&
    conflicts.length === 0 &&
    sortedMissingPhotos.length === 0 &&
    askNext.length === 0 &&
    unsignedRoles.length === 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header & Summary Pills */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 17 }}>Before You Leave</h2>
            <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
              Live copilot guidance updated from photos, speech, and field notes.
            </div>
          </div>
          <span className={"badge " + (counts.totalBlockers > 0 ? "badge-bad" : "badge-ok")}>
            {counts.totalBlockers > 0
              ? `${counts.totalBlockers} open blocker${counts.totalBlockers === 1 ? "" : "s"}`
              : "All clear"}
          </span>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <span className={"badge " + (counts.retakes > 0 ? "badge-bad" : "badge-ok")}>
            <strong className="mono">{counts.retakes}</strong> Retakes
          </span>
          <span className={"badge " + (counts.highRisks > 0 ? "badge-bad" : "badge-ok")}>
            <strong className="mono">{counts.highRisks}</strong> Risks
          </span>
          <span className={"badge " + (counts.conflicts > 0 ? "badge-bad" : "badge-ok")}>
            <strong className="mono">{counts.conflicts}</strong> Conflicts
          </span>
          <span className={"badge " + (counts.missingRequiredPhotos > 0 ? "badge-warn" : "badge-ok")}>
            <strong className="mono">{counts.missingRequiredPhotos}</strong> Missing Photos
          </span>
          <span className={"badge " + (counts.missingRequiredQuestions > 0 ? "badge-warn" : "badge-ok")}>
            <strong className="mono">{counts.missingRequiredQuestions}</strong> Questions
          </span>
        </div>
      </div>

      {/* Failed Jobs Banner */}
      {(jobs?.failed || 0) > 0 && (
        <div
          className="banner bad"
          role="alert"
          style={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            <Icon n="alert" s={17} />
            <div>
              <strong>
                {jobs.failed} background AI job{jobs.failed === 1 ? "" : "s"} failed
              </strong>
              <div style={{ fontSize: 12 }}>
                {jobs.recentFailed?.[0]?.lastError ||
                  "One or more photo/transcript extraction jobs hit an error."}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={retryingJobs}
            onClick={handleRetryJobs}
          >
            <Icon n="refresh" s={14} />
            {retryingJobs ? "Retrying..." : "Retry Failed AI Jobs"}
          </button>
        </div>
      )}

      {allClear && (
        <div
          className="banner ok"
          style={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", padding: 16 }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Icon n="checkCircle" s={26} />
            <div>
              <strong style={{ fontSize: 15 }}>Site Visit Ready for Quote Handoff</strong>
              <div style={{ fontSize: 12.5 }}>
                No photo retakes, unresolved high-cost risks, conflicts, or missing required items remain.
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onGoToHandoff?.()}>
            Sign &amp; Hand Off <Icon n="chevronRight" s={15} />
          </button>
        </div>
      )}

      {/* 1. Retake Photos */}
      {retakePhotos.length > 0 && (
        <section className="guidance-group">
          <div className="guidance-group-title">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon n="camera" s={14} /> Retake Blurry / Unclear Photos
            </span>
            <span className="badge badge-bad mono">{retakePhotos.length}</span>
          </div>

          {retakePhotos.map((rp) => {
            const thumb = photoUrls[rp.filename];
            return (
              <article key={rp.photoId || rp.filename} className="guidance-card bad">
                <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={rp.filename}
                      onClick={() => onOpenLightbox?.({ id: rp.photoId, filename: rp.filename })}
                      style={{
                        width: 68,
                        height: 54,
                        objectFit: "cover",
                        borderRadius: "var(--r-xs)",
                        border: "1px solid var(--bad-border)",
                        cursor: "zoom-in",
                        flex: "none",
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 68,
                        height: 54,
                        borderRadius: "var(--r-xs)",
                        background: "var(--surface-muted)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flex: "none",
                      }}
                    >
                      <Icon n="camera" s={18} />
                    </div>
                  )}

                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                      <strong className="mono" style={{ fontSize: 12.5 }}>{rp.filename}</strong>
                      {(rp.reasons || []).map((reason) => (
                        <span key={reason} className="badge badge-bad">
                          {String(reason).replace(/_/g, " ")}
                        </span>
                      ))}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                      {rp.message || "Photo quality issue detected — retake in better lighting."}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={async () => {
                          if (rp.photoId) await onDeletePhoto?.(rp.photoId, rp.filename);
                          onSnapForSlot?.({
                            title: `Retake ${rp.filename}`,
                            slotTitle: `Retake: ${rp.filename}`,
                            description: rp.message,
                          });
                        }}
                      >
                        <Icon n="camera" s={14} /> Retake
                      </button>
                      {isEmbedded && onRequestRemotePhoto && (
                        <button
                          type="button"
                          className="btn btn-remote-snap btn-sm"
                          onClick={() =>
                            onRequestRemotePhoto({
                              itemId: rp.itemId || null,
                              partId: rp.partId || null,
                              label: `Retake: ${rp.filename || "photo"}${
                                rp.message ? ` (${rp.message})` : ""
                              }`,
                            })
                          }
                        >
                          <Icon n="camera" s={14} /> Ask Client to Snap
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onDeletePhoto?.(rp.photoId, rp.filename)}
                      >
                        <Icon n="trash" s={14} /> Delete
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* 2. High-Cost Risks & Overlooked Hazards */}
      {highRisks.length > 0 && (
        <section className="guidance-group">
          <div className="guidance-group-title">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon n="alert" s={14} /> High-Cost Risks &amp; Overlooked Hazards
            </span>
            <span className="badge badge-bad mono">{highRisks.length}</span>
          </div>

          {highRisks.map((risk) => {
            const extRules = (risk.evidence || []).filter((e) => e.type === "external_rule");
            const resData = researchByFlag[risk.flagId];
            const isResolving = resolvingId === risk.flagId;

            return (
              <article
                key={risk.flagId}
                className={"guidance-card " + (risk.level === "high" ? "high" : "warn")}
              >
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 7 }}>
                  <span className={"badge " + (risk.level === "high" ? "badge-bad" : "badge-warn")}>
                    {risk.level}
                  </span>
                  <strong style={{ fontSize: 13.5 }}>{risk.title}</strong>
                  {risk.costRange && <span className="cost-pill">{risk.costRange}</span>}
                </div>

                {risk.text && (
                  <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>{risk.text}</div>
                )}

                {risk.recommendedAction && (
                  <div className="card-subtle" style={{ padding: "7px 10px", fontSize: 12.5 }}>
                    <strong>Recommended action:</strong> {risk.recommendedAction}
                  </div>
                )}

                {extRules.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {extRules.map((rule, idx) => (
                      <a
                        key={rule.url || idx}
                        href={rule.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="pill"
                        style={{ color: "var(--primary-ink)" }}
                      >
                        <Icon n="fileText" s={12} />
                        <span>{rule.title || rule.url}</span>
                        <Icon n="external" s={11} />
                      </a>
                    ))}
                  </div>
                )}

                {resData && (
                  <div className="banner ai" style={{ flexDirection: "column", gap: 6 }}>
                    {resData.error ? (
                      <span>{resData.error}</span>
                    ) : (
                      <>
                        {resData.answer && <div style={{ fontSize: 12.5 }}>{resData.answer}</div>}
                        {(resData.results || []).length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {resData.results.slice(0, 3).map((r, i) => (
                              <a
                                key={r.url || i}
                                href={r.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="pill"
                                style={{ background: "#fff", color: "var(--primary-ink)" }}
                              >
                                <Icon n="fileText" s={11} />
                                <span>{r.title || r.url}</span>
                                <Icon n="external" s={11} />
                              </a>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {isResolving ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                    <input
                      type="text"
                      className="input"
                      style={{ minHeight: 34, fontSize: 12.5 }}
                      placeholder="Optional note (e.g. discussed cabinet upgrade cost with homeowner)"
                      value={resolveNote}
                      onChange={(e) => setResolveNote(e.target.value)}
                    />
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busyFlagId === risk.flagId}
                        onClick={() => submitResolve(risk.flagId)}
                      >
                        <Icon n="check" s={14} /> Confirm Resolve
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setResolvingId(null);
                          setResolveNote("");
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 7, marginTop: 2 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyFlagId === risk.flagId}
                      onClick={() => {
                        setResolvingId(risk.flagId);
                        setResolveNote("");
                      }}
                    >
                      <Icon n="check" s={14} /> Acknowledge / Resolve
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={researchBusyId === risk.flagId}
                      onClick={() => handleResearch(risk)}
                    >
                      <Icon n="fileText" s={14} />
                      {researchBusyId === risk.flagId ? "Researching..." : "Research norm"}
                    </button>
                    {risk.relatedItemIds?.[0] && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onOpenItem?.(risk.relatedItemIds[0])}
                      >
                        Inspect Item <Icon n="chevronRight" s={14} />
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}

      {/* 3. Photo vs. Speech Conflicts */}
      {conflicts.length > 0 && (
        <section className="guidance-group">
          <div className="guidance-group-title">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon n="sliders" s={14} /> Photo vs. Speech Conflicts
            </span>
            <span className="badge badge-bad mono">{conflicts.length}</span>
          </div>

          {conflicts.map((c) => (
            <article key={c.itemId} className="guidance-card conflict">
              <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                <span className="badge badge-bad">Conflict</span>
                <strong style={{ fontSize: 13.5 }}>{c.title}</strong>
              </div>
              {c.note && <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>{c.note}</div>}
              {c.displayValue && (
                <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                  Current value: <strong style={{ color: "var(--ink)" }}>{String(c.displayValue)}</strong>
                </div>
              )}
              <div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onOpenItem?.(c.itemId)}
                >
                  <Icon n="sliders" s={14} /> Resolve Conflict
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {/* 4. Missing Required Photos (HAK prioritized at top) */}
      {sortedMissingPhotos.length > 0 && (
        <section className="guidance-group">
          <div className="guidance-group-title">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon n="camera" s={14} /> Missing Required Photos
            </span>
            <span className="badge badge-warn mono">{sortedMissingPhotos.length}</span>
          </div>

          {sortedMissingPhotos.map((mp) => {
            const hak = isHakSlot(mp);
            return (
              <article
                key={`${mp.itemId}-${mp.partId}`}
                className={"guidance-card " + (hak ? "high" : "warn")}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                  {hak && <span className="badge badge-bad">Priority · HAK</span>}
                  {mp.required && !hak && <span className="badge badge-warn">Required</span>}
                  <strong style={{ fontSize: 13.5 }}>{mp.slotTitle || mp.title}</strong>
                </div>
                {(mp.blockName || mp.segmentName) && (
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    {[mp.blockName, mp.segmentName].filter(Boolean).join(" · ")}
                  </div>
                )}
                {mp.description && (
                  <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>{mp.description}</div>
                )}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 7, marginTop: 2 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onSnapForSlot?.(mp)}
                  >
                    <Icon n="camera" s={14} /> Snap Photo
                  </button>
                  {isEmbedded && onRequestRemotePhoto && (
                    <button
                      type="button"
                      className="btn btn-remote-snap btn-sm"
                      onClick={() =>
                        onRequestRemotePhoto({
                          itemId: mp.itemId || null,
                          partId: mp.partId || null,
                          label: mp.slotTitle || mp.title || "Site photo",
                        })
                      }
                    >
                      <Icon n="camera" s={14} /> Ask Client to Snap
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onSendMagicLink?.(mp)}
                  >
                    <Icon n="link" s={14} /> Send Magic Link
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* 5. Ask Homeowner Next */}
      {askNext.length > 0 && (
        <section className="guidance-group">
          <div className="guidance-group-title">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon n="quote" s={14} /> Ask Homeowner Next
            </span>
            <span className="badge badge-warn mono">{askNext.length}</span>
          </div>

          {askNext.map((q) => (
            <article key={q.itemId} className="guidance-card">
              <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                {q.required && <span className="badge badge-warn">Required</span>}
                <strong style={{ fontSize: 13.5 }}>{q.title}</strong>
              </div>
              {q.prompt && (
                <div style={{ fontSize: 13, fontStyle: "italic", color: "var(--navy-900)" }}>
                  &ldquo;{q.prompt}&rdquo;
                </div>
              )}
              {(q.blockName || q.segmentName) && (
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  {[q.blockName, q.segmentName].filter(Boolean).join(" · ")}
                </div>
              )}
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenItem?.(q.itemId)}
                >
                  <Icon n="sign" s={14} /> Answer Now
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {/* 6. Unsigned Signatures */}
      {unsignedRoles.length > 0 && (
        <section className="guidance-group">
          <div className="guidance-group-title">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon n="sign" s={14} /> Signatures Before Departure
            </span>
            <span className="badge badge-info mono">{unsignedRoles.length}</span>
          </div>
          <div className="guidance-card">
            <div style={{ fontSize: 13 }}>
              Pending signatures:{" "}
              <strong>
                {unsignedRoles
                  .map((r) => (r === "Customer" ? "Homeowner" : r === "User" ? "Consultant" : r))
                  .join(" & ")}
              </strong>
            </div>
            <div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => onGoToHandoff?.()}>
                <Icon n="sign" s={14} /> Go to Sign &amp; Handoff
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
