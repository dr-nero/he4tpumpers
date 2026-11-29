import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { Icon, ReonicMark } from "./icons.jsx";
import { INITIAL_CONFIG, createApiClient } from "./api.js";
import { createInitialDemoDossiers, BECKER_FIXTURE_SEED } from "./demoData.js";
import {
  cx,
  buildCitationIndex,
  computeProvenanceStats,
  recomputeSummary,
  valueToDisplay,
} from "./utils.js";
import { ChecklistView } from "./components/ChecklistView.jsx";
import { InspectorPanel } from "./components/InspectorPanel.jsx";
import { FlagsView } from "./components/FlagsView.jsx";
import { CitationsMatrixView } from "./components/CitationsMatrixView.jsx";
import { HistoryView } from "./components/HistoryView.jsx";
import { PhotosView, PhotoLightbox } from "./components/PhotosView.jsx";
import { TranscriptView } from "./components/TranscriptView.jsx";
import { HandoffView } from "./components/HandoffView.jsx";
import { NewVisitModal } from "./components/NewVisitModal.jsx";

const TAG_CLASS = { PV: "pv", "Heat pump": "hp", Battery: "battery", Wallbox: "wallbox" };

function pickDefaultItemId(visit) {
  if (!visit?.items) return null;
  const all = Object.values(visit.items);
  const conflict = all.find((i) => i.status === "conflict");
  if (conflict) return conflict.itemId;
  const highFlagItem = (visit.flags || []).find((f) => f.level === "high" && !f.resolved)?.relatedItemIds?.[0];
  if (highFlagItem && visit.items[highFlagItem]) return highFlagItem;
  const multi = all.find((i) => (i.evidence?.length || 0) >= 2);
  if (multi) return multi.itemId;
  return all.find((i) => i.status === "filled")?.itemId || all[0]?.itemId || null;
}

function App() {
  const [user, setUser] = useState(INITIAL_CONFIG.user || "anna");
  const userRef = useRef(user);
  userRef.current = user;
  const api = useMemo(() => createApiClient(() => userRef.current), []);

  const [demoDossiers, setDemoDossiers] = useState(() => createInitialDemoDossiers());
  const [liveList, setLiveList] = useState([]);
  const [backendAvailable, setBackendAvailable] = useState(false);

  const [activeId, setActiveId] = useState(INITIAL_CONFIG.visitId || "demo-becker");
  const [liveDossier, setLiveDossier] = useState(null);
  const [livePhotoUrls, setLivePhotoUrls] = useState({});
  const [loadingLive, setLoadingLive] = useState(false);

  const [view, setView] = useState("checklist"); // checklist | flags | citations | history | photos | transcript | handoff
  const [selectedItemId, setSelectedItemId] = useState(null);
  const [lightboxFile, setLightboxFile] = useState(null);
  const [focusSegment, setFocusSegment] = useState(null);
  const [smsPrefill, setSmsPrefill] = useState("");
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((text, tone = "ok") => {
    setToast({ text, tone, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3600);
    return () => clearTimeout(t);
  }, [toast]);

  const isDemoActive = demoDossiers.some((d) => d.id === activeId);
  const activeDossier = isDemoActive
    ? demoDossiers.find((d) => d.id === activeId)
    : liveDossier?.id === activeId
      ? liveDossier
      : null;

  const visit = activeDossier?.visit || null;
  const audit = activeDossier?.audit || null;
  const snapshots = activeDossier?.snapshots || [];
  const photoUrls = isDemoActive ? activeDossier?.photoUrls || {} : livePhotoUrls;

  // Fetch live visits list on mount & user change
  const refreshLiveList = useCallback(async () => {
    if (!INITIAL_CONFIG.enabled) return;
    try {
      const res = await api.listVisits();
      setBackendAvailable(true);
      setLiveList(res.visits || []);
    } catch {
      setBackendAvailable(false);
    }
  }, [api]);

  useEffect(() => {
    refreshLiveList();
  }, [refreshLiveList, user]);

  // Load a live visit (GET /api/visits/:id + /audit + /snapshots)
  const loadLiveVisit = useCallback(
    async (visitId, silent = false) => {
      if (!silent) setLoadingLive(true);
      try {
        const [vResp, aResp, sResp] = await Promise.all([
          api.getVisit(visitId),
          api.getAudit(visitId),
          api.getSnapshots(visitId).catch(() => ({ configured: false, snapshots: [] })),
        ]);
        const built = {
          id: visitId,
          isDemo: false,
          meta: {
            customer: vResp.checklistName || "Live Site Visit",
            address: `Live Visit · ${visitId.slice(0, 8)}`,
            phone: "+49 170 1234567",
            consultant: aResp.visit.createdBy,
            planner: userRef.current,
            visitDate: new Date(aResp.visit.createdAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }),
            tags: ["PV", "Heat pump"],
          },
          visit: vResp,
          audit: aResp,
          snapshots: sResp.snapshots || [],
        };
        setLiveDossier(built);
        setBackendAvailable(true);
      } catch (e) {
        if (!silent) showToast(`Could not load visit: ${e.message}`, "error");
      } finally {
        if (!silent) setLoadingLive(false);
      }
    },
    [api, showToast],
  );

  useEffect(() => {
    if (!isDemoActive && activeId) {
      loadLiveVisit(activeId);
    }
  }, [activeId, isDemoActive, loadLiveVisit]);

  // Poll live visit while processing
  useEffect(() => {
    if (isDemoActive || !liveDossier || liveDossier.id !== activeId) return;
    const st = liveDossier.visit.processingStatus;
    if (st !== "queued" && st !== "processing") return;
    const timer = setTimeout(() => {
      loadLiveVisit(activeId, true);
      refreshLiveList();
    }, 2000);
    return () => clearTimeout(timer);
  }, [isDemoActive, liveDossier, activeId, loadLiveVisit, refreshLiveList]);

  // Load authenticated image blobs for live visits
  useEffect(() => {
    if (isDemoActive || !visit?.photos) return;
    const files = Object.keys(visit.photos);
    let cancelled = false;
    (async () => {
      const next = {};
      for (const fn of files) {
        const key = `${visit.visitId}::${fn}`;
        if (livePhotoUrls[fn] && livePhotoUrls.__visitId === visit.visitId) {
          next[fn] = livePhotoUrls[fn];
          continue;
        }
        const url = await api.fetchPhotoBlobUrl(visit.visitId, fn).catch(() => null);
        if (url) next[fn] = url;
        void key;
      }
      if (!cancelled) setLivePhotoUrls({ ...next, __visitId: visit.visitId });
    })();
    return () => {
      cancelled = true;
    };
  }, [isDemoActive, visit?.visitId, Object.keys(visit?.photos || {}).join(",")]);

  // Pick a compelling default item when switching visits
  useEffect(() => {
    if (!visit) return;
    if (!selectedItemId || !visit.items?.[selectedItemId]) {
      setSelectedItemId(pickDefaultItemId(visit));
    }
  }, [activeId, visit?.visitId]);

  const index = useMemo(() => buildCitationIndex(visit, audit), [visit, audit]);
  const provStats = useMemo(() => computeProvenanceStats(visit, audit), [visit, audit]);

  // ---- Mutations (work identically in Demo and Live Postgres modes) ----

  const updateDemoDossier = useCallback((id, updater) => {
    setDemoDossiers((prev) => prev.map((d) => (d.id === id ? updater(structuredClone(d)) : d)));
  }, []);

  const handleSaveOverride = async (itemId, { value, note, resolveFlagIds = [] }) => {
    if (!visit) return;
    setBusy(true);
    try {
      if (isDemoActive) {
        updateDemoDossier(activeId, (d) => {
          const it = d.visit.items[itemId];
          const def = index.itemDefById.get(itemId);
          const prevDisplay = valueToDisplay(it, def) || "—";
          const isEmpty =
            value === null ||
            value === "" ||
            (Array.isArray(value) && value.length === 0) ||
            (typeof value === "object" && !Array.isArray(value) && Object.values(value).flat().length === 0);

          it.value = value;
          it.status = isEmpty ? "missing" : "filled";
          it.confidence = 1;
          it.userOverridden = true;
          if (note) it.note = note;
          if (def?.type === "Radio" && typeof value === "string") {
            it.displayValue = def.parts.find((p) => p.id === value)?.label ?? value;
          } else if (def?.type === "Checkbox" && Array.isArray(value)) {
            it.displayValue = value.map((v) => def.parts.find((p) => p.id === v)?.label ?? v);
          } else {
            delete it.displayValue;
          }
          const nextDisplay = valueToDisplay(it, def) || "Cleared";
          const now = new Date().toISOString();

          // Resolve requested flags + settle any conflict flag on this item
          for (const fl of d.visit.flags) {
            if (resolveFlagIds.includes(fl.id) || (fl.category === "conflict" && fl.relatedItemIds.includes(itemId))) {
              if (!fl.resolved) {
                fl.resolved = true;
                fl.resolutionNote = note || `Confirmed ${nextDisplay} by ${user}.`;
                d.audit.flagResolutions.push({ flagId: fl.id, note: fl.resolutionNote, createdBy: user, createdAt: now });
                d.audit.timeline.unshift({
                  id: `ev-fr-${Date.now()}-${fl.id}`,
                  at: now,
                  kind: "flag_resolved",
                  actor: user,
                  actorKind: "human",
                  title: `Resolved flag "${fl.title}"`,
                  detail: fl.resolutionNote,
                  flagId: fl.id,
                });
              }
            }
          }

          d.visit.summary = recomputeSummary(d.visit);
          d.audit.overrides.push({
            id: Date.now(),
            itemId,
            itemTitle: it.title,
            itemType: it.itemType,
            value,
            displayValue: nextDisplay,
            previousValue: null,
            previousDisplayValue: prevDisplay,
            note: note || null,
            createdBy: user,
            createdAt: now,
          });
          d.audit.timeline.unshift({
            id: `ev-ov-${Date.now()}`,
            at: now,
            kind: "item_overridden",
            actor: user,
            actorKind: "human",
            title: `Verified / updated "${it.title}"`,
            detail: note || "Confirmed by planner — raw AI evidence preserved.",
            itemId,
            beforeDisplay: prevDisplay,
            afterDisplay: nextDisplay,
          });
          d.snapshots.unshift({
            snapshot_id: `snap-${Date.now()}`,
            trigger: "override_applied",
            recorded_at: now,
            completion_rate: d.visit.summary.completionRate,
            high_flags_count: d.visit.summary.highFlagsCount,
            ready_for_quote: d.visit.summary.readyForQuote ? 1 : 0,
            label: `${user} updated "${it.title}" → ${nextDisplay}`,
          });
          return d;
        });
        showToast("Override saved & logged to audit history");
      } else {
        await api.patchItem(activeId, itemId, { value, ...(note ? { note } : {}), ...(resolveFlagIds.length ? { resolveFlagIds } : {}) });
        await Promise.all([loadLiveVisit(activeId, true), refreshLiveList()]);
        showToast("Override persisted to Postgres & audit history updated");
      }
    } catch (e) {
      showToast(`Failed to save override: ${e.message}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleResolveFlag = async (flagId, note) => {
    if (!visit) return;
    setBusy(true);
    try {
      if (isDemoActive) {
        updateDemoDossier(activeId, (d) => {
          const fl = d.visit.flags.find((f) => f.id === flagId);
          if (!fl) return d;
          const now = new Date().toISOString();
          fl.resolved = true;
          fl.resolutionNote = note || "Resolved by planner.";
          d.visit.summary = recomputeSummary(d.visit);
          d.audit.flagResolutions.push({ flagId, note: fl.resolutionNote, createdBy: user, createdAt: now });
          d.audit.timeline.unshift({
            id: `ev-fl-${Date.now()}`,
            at: now,
            kind: "flag_resolved",
            actor: user,
            actorKind: "human",
            title: `Resolved ${fl.level.toUpperCase()} flag "${fl.title}"`,
            detail: fl.resolutionNote,
            flagId,
          });
          d.snapshots.unshift({
            snapshot_id: `snap-${Date.now()}`,
            trigger: "override_applied",
            recorded_at: now,
            completion_rate: d.visit.summary.completionRate,
            high_flags_count: d.visit.summary.highFlagsCount,
            ready_for_quote: d.visit.summary.readyForQuote ? 1 : 0,
            label: `${user} resolved "${fl.title}"`,
          });
          return d;
        });
        showToast("Flag resolved — Readiness updated");
      } else {
        await api.resolveFlag(activeId, flagId, note);
        await Promise.all([loadLiveVisit(activeId, true), refreshLiveList()]);
        showToast("Flag resolved in Postgres");
      }
    } catch (e) {
      showToast(`Could not resolve flag: ${e.message}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleReopenFlag = async (flagId) => {
    if (!visit) return;
    setBusy(true);
    try {
      if (isDemoActive) {
        updateDemoDossier(activeId, (d) => {
          const fl = d.visit.flags.find((f) => f.id === flagId);
          if (!fl) return d;
          const now = new Date().toISOString();
          fl.resolved = false;
          delete fl.resolutionNote;
          d.visit.summary = recomputeSummary(d.visit);
          d.audit.timeline.unshift({
            id: `ev-flr-${Date.now()}`,
            at: now,
            kind: "flag_resolved",
            actor: user,
            actorKind: "human",
            title: `Reopened flag "${fl.title}"`,
            flagId,
          });
          return d;
        });
        showToast("Flag reopened");
      } else {
        await api.reopenFlag(activeId, flagId);
        await Promise.all([loadLiveVisit(activeId, true), refreshLiveList()]);
        showToast("Flag reopened in Postgres");
      }
    } catch (e) {
      showToast(`Could not reopen flag: ${e.message}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleRunResearch = async (query) => {
    if (!backendAvailable) {
      return {
        provider: "unconfigured",
        query,
        sources: [],
        cached: false,
      };
    }
    try {
      return await api.research(query);
    } catch (e) {
      showToast(`Research error: ${e.message}`, "error");
      return { provider: "unconfigured", query, sources: [], cached: false };
    }
  };

  const handleSendSms = async ({ toPhoneNumber, missingSummary }) => {
    setBusy(true);
    try {
      let res;
      if (!isDemoActive && backendAvailable) {
        res = await api.requestMissingInfo(activeId, { toPhoneNumber, missingSummary });
      } else if (backendAvailable) {
        // Use general Vonage dry-run/live integration endpoint even from demo dossier
        const raw = await fetch(`${INITIAL_CONFIG.base}/api/integrations/vonage/missing-info`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-user-id": user },
          body: JSON.stringify({ toPhoneNumber, missingSummary, visitId: activeId }),
        });
        res = await raw.json();
      } else {
        res = {
          provider: "vonage-preview",
          sent: false,
          previewText: `Quick follow-up for ${toPhoneNumber}: ${missingSummary}`,
        };
      }

      if (isDemoActive) {
        updateDemoDossier(activeId, (d) => {
          d.audit.timeline.unshift({
            id: `ev-sms-${Date.now()}`,
            at: new Date().toISOString(),
            kind: "sms_sent",
            actor: user,
            actorKind: "human",
            title: `Sent homeowner SMS follow-up to ${toPhoneNumber}`,
            detail: missingSummary,
          });
          return d;
        });
      }
      showToast(res.sent ? "Vonage SMS sent to homeowner!" : "Vonage SMS dry-run preview logged");
      return res;
    } catch (e) {
      showToast(`SMS failed: ${e.message}`, "error");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleUploadPhotos = async (files) => {
    if (isDemoActive) return;
    setBusy(true);
    try {
      await api.postPhotos(activeId, files);
      showToast(`${files.length} photo(s) uploaded — triage queued`);
      await Promise.all([loadLiveVisit(activeId, true), refreshLiveList()]);
    } catch (e) {
      showToast(`Upload failed: ${e.message}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLiveVisit = async ({ transcriptJson, photoFiles }) => {
    const { visitId } = await api.createVisit({});
    if (transcriptJson) await api.postTranscript(visitId, transcriptJson);
    if (photoFiles?.length) await api.postPhotos(visitId, photoFiles);
    await refreshLiveList();
    setActiveId(visitId);
    setView("checklist");
    showToast("Live visit created & pipeline queued!");
  };

  const handleSeedBeckerLive = async () => {
    const { visitId } = await api.createVisit({});
    await api.postTranscript(visitId, BECKER_FIXTURE_SEED.transcript);
    const files = [];
    for (const fname of BECKER_FIXTURE_SEED.photoFiles) {
      const r = await fetch(`img/${fname}`);
      if (!r.ok) continue;
      files.push(new File([await r.blob()], fname, { type: "image/jpeg" }));
    }
    if (files.length) await api.postPhotos(visitId, files);
    await refreshLiveList();
    setActiveId(visitId);
    setView("checklist");
    showToast("Becker live visit seeded into Postgres — processing started!");
  };

  // Cross-view navigation helpers
  const jumpToTranscript = (segmentIndex) => {
    setFocusSegment(segmentIndex);
    setView("transcript");
  };

  const selectItemAndGo = (itemId) => {
    setSelectedItemId(itemId);
    setView("checklist");
  };

  const openSmsFollowup = (missingSummary) => {
    setSmsPrefill(missingSummary || "");
    setView("handoff");
  };

  const openFlagsCount = (visit?.flags || []).filter((f) => !f.resolved).length;
  const openHighCount = visit?.summary?.highFlagsCount || 0;

  return (
    <div className="app-shell">
      {/* Left Reonic Midnight Navy Workspace Rail */}
      <aside className="sidebar">
        <div className="sb-brand">
          <ReonicMark size={30} />
          <div>
            <div className="sb-brand-name">Reonic</div>
            <div className="sb-brand-sub">Post-Interview Copilot</div>
          </div>
        </div>

        <div className="sb-scroll">
          <div>
            <div className="sb-section-head">
              <span>Workspace</span>
            </div>
            <nav className="sb-nav" aria-label="Dashboard sections">
              <button className={cx("sb-nav-btn", view === "checklist" && "active")} onClick={() => setView("checklist")}>
                <Icon n="checklist" s={16} />
                <span>Checklist &amp; Evidence</span>
                {visit && <span className="sb-pill">{Math.round(visit.summary.completionRate * 100)}%</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "flags" && "active")} onClick={() => setView("flags")}>
                <Icon n="flag" s={16} />
                <span>Risk Flags &amp; Conflicts</span>
                {openFlagsCount > 0 && <span className={cx("sb-pill", openHighCount > 0 && "bad")}>{openFlagsCount}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "citations" && "active")} onClick={() => setView("citations")}>
                <Icon n="shieldCheck" s={16} />
                <span>Proof &amp; Citations</span>
                {visit && <span className="sb-pill ok">{provStats.groundingRate}%</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "history" && "active")} onClick={() => setView("history")}>
                <Icon n="history" s={16} />
                <span>Audit &amp; History</span>
                {audit && <span className="sb-pill">{audit.timeline.length}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "photos" && "active")} onClick={() => setView("photos")}>
                <Icon n="camera" s={16} />
                <span>Photo Evidence</span>
                {visit && <span className="sb-pill">{Object.keys(visit.photos || {}).length}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "transcript" && "active")} onClick={() => setView("transcript")}>
                <Icon n="quote" s={16} />
                <span>Transcript Explorer</span>
                {audit?.transcript && <span className="sb-pill">{provStats.totalQuotesCited}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "handoff" && "active")} onClick={() => setView("handoff")}>
                <Icon n="send" s={16} />
                <span>Follow-Up &amp; Export</span>
              </button>
            </nav>
          </div>

          {/* Live Postgres Visits */}
          <div>
            <div className="sb-section-head">
              <span>Live Visits ({liveList.length})</span>
              {backendAvailable && (
                <button
                  style={{ border: 0, background: "none", color: "#93b4f8", padding: 0, fontSize: 11 }}
                  onClick={refreshLiveList}
                  title="Refresh live visits"
                >
                  <Icon n="refresh" s={12} />
                </button>
              )}
            </div>
            <div className="sb-visits">
              <button className="sb-new-btn" onClick={() => setNewModalOpen(true)}>
                <Icon n="plus" s={14} /> Import / New Live Visit
              </button>
              {liveList.map((lv) => (
                <button
                  key={lv.visitId}
                  className={cx("sb-visit-btn", activeId === lv.visitId && "active")}
                  onClick={() => setActiveId(lv.visitId)}
                >
                  <div className="sb-visit-top">
                    <span className="sb-visit-name">{lv.checklistName}</span>
                    <span className={cx("sb-dot", lv.summary.readyForQuote ? "ok" : "bad")} />
                  </div>
                  <div className="sb-visit-meta tnum">
                    <span>{Math.round(lv.summary.completionRate * 100)}%</span>
                    <span>·</span>
                    <span>{lv.photoCount} photos</span>
                    <span>·</span>
                    <span>{lv.overrideCount} edits</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Showcase Post-Interview Dossiers */}
          <div>
            <div className="sb-section-head">
              <span>Post-Interview Dossiers</span>
            </div>
            <div className="sb-visits">
              {demoDossiers.map((d) => (
                <button
                  key={d.id}
                  className={cx("sb-visit-btn", activeId === d.id && "active")}
                  onClick={() => setActiveId(d.id)}
                >
                  <div className="sb-visit-top">
                    <span className="sb-visit-name">{d.meta.customer}</span>
                    <span className={cx("sb-dot", d.visit.summary.readyForQuote ? "ok" : "bad")} />
                  </div>
                  <div className="sb-visit-sub">{d.meta.address}</div>
                  <div className="sb-visit-meta tnum">
                    <span>{Math.round(d.visit.summary.completionRate * 100)}%</span>
                    <span>·</span>
                    <span>{d.visit.summary.highFlagsCount} high</span>
                    <span>·</span>
                    <span>{d.visit.summary.conflictCount} conflict</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="sb-footer">
          <a className="sb-link" href="/">
            <Icon n="layers" s={14} /> ← Pitch Overview (/)
          </a>
          <a className="sb-link" href="/app/">
            <Icon n="smartphone" s={14} /> On-Site App + Demo Controls
          </a>
          <a className="sb-link" href="/app/?mode=live">
            <Icon n="globe" s={14} /> On-Site App · Live API
          </a>
          <a className="sb-link" href="/dev.html" target="_blank" rel="noreferrer">
            <Icon n="fileText" s={14} /> Raw API Inspector
          </a>
        </div>
      </aside>

      {/* Right Main Column */}
      <div className="main-col">
        <header className="topbar">
          <div className="tb-left">
            <div className="tb-title-group">
              <div className="tb-breadcrumb">
                <span>Site Visits</span>
                <Icon n="chevronRight" s={12} />
                <span>{isDemoActive ? "Showcase Dossier" : "Live Postgres Visit"}</span>
                {activeDossier?.meta?.visitDate && (
                  <>
                    <span>·</span>
                    <span>{activeDossier.meta.visitDate}</span>
                  </>
                )}
                {activeDossier?.meta?.consultant && (
                  <>
                    <span>·</span>
                    <span>Consultant: {activeDossier.meta.consultant}</span>
                  </>
                )}
              </div>
              <div className="tb-title-row">
                <h1 className="tb-title">{activeDossier?.meta?.customer || visit?.checklistName || "Loading visit…"}</h1>
                {(activeDossier?.meta?.tags || []).map((t) => (
                  <span key={t} className={cx("tag-chip", TAG_CLASS[t])}>{t}</span>
                ))}
                {activeDossier?.meta?.address && (
                  <span style={{ fontSize: 12.5, color: "var(--ink-muted)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <Icon n="pin" s={13} /> {activeDossier.meta.address}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="tb-right">
            {visit && (
              <span
                className={cx(
                  "readiness-pill",
                  visit.processingStatus === "processing"
                    ? "processing"
                    : visit.summary.readyForQuote
                      ? "ready"
                      : "blocked",
                )}
              >
                <Icon n={visit.summary.readyForQuote ? "shieldCheck" : "shieldAlert"} s={14} />
                {visit.processingStatus === "processing"
                  ? "Pipeline Processing…"
                  : visit.summary.readyForQuote
                    ? "Ready for Quote"
                    : `Not Ready · ${visit.summary.highFlagsCount} High`}
              </span>
            )}

            <div className="user-select-wrap" title="Active planner identity sent in x-user-id">
              <Icon n="user" s={13} />
              <select
                value={user}
                onChange={(e) => {
                  setUser(e.target.value);
                  localStorage.setItem("reonic_dash_user", e.target.value);
                }}
              >
                <option value="anna">Anna (Planner)</option>
                <option value="ben">Ben (Consultant)</option>
                <option value="admin">Admin</option>
              </select>
            </div>

            <button className="btn primary sm" onClick={() => setView("handoff")}>
              <Icon n="download" s={13} /> Handoff / Export
            </button>
          </div>
        </header>

        {/* Active View Content */}
        {loadingLive || !visit || !audit ? (
          <div className="workspace-full">
            <div className="empty-state" style={{ marginTop: 80 }}>
              <Icon n="refresh" s={28} />
              <div style={{ fontWeight: 600 }}>Loading visit dossier &amp; provenance ledger…</div>
            </div>
          </div>
        ) : view === "checklist" ? (
          <div className="workspace-split">
            <ChecklistView
              visit={visit}
              audit={audit}
              index={index}
              provStats={provStats}
              photoUrls={photoUrls}
              selectedItemId={selectedItemId}
              onSelectItem={setSelectedItemId}
              onOpenLightbox={setLightboxFile}
              onJumpToTranscript={jumpToTranscript}
              onSwitchView={setView}
            />
            <InspectorPanel
              itemId={selectedItemId}
              visit={visit}
              audit={audit}
              index={index}
              photoUrls={photoUrls}
              onSaveOverride={handleSaveOverride}
              onResolveFlag={handleResolveFlag}
              onReopenFlag={handleReopenFlag}
              onOpenLightbox={setLightboxFile}
              onJumpToTranscript={jumpToTranscript}
              onRunResearch={handleRunResearch}
              busy={busy}
            />
          </div>
        ) : view === "flags" ? (
          <FlagsView
            visit={visit}
            photoUrls={photoUrls}
            onResolveFlag={handleResolveFlag}
            onReopenFlag={handleReopenFlag}
            onSelectItemAndGo={selectItemAndGo}
            onOpenLightbox={setLightboxFile}
            onJumpToTranscript={jumpToTranscript}
            onOpenSmsFollowup={openSmsFollowup}
            onRunResearch={handleRunResearch}
            busy={busy}
          />
        ) : view === "citations" ? (
          <CitationsMatrixView
            visit={visit}
            audit={audit}
            index={index}
            provStats={provStats}
            photoUrls={photoUrls}
            onSelectItemAndGo={selectItemAndGo}
            onOpenLightbox={setLightboxFile}
            onJumpToTranscript={jumpToTranscript}
            onRunResearch={handleRunResearch}
          />
        ) : view === "history" ? (
          <HistoryView
            visit={visit}
            audit={audit}
            snapshots={snapshots}
            onSelectItemAndGo={selectItemAndGo}
            onOpenLightbox={setLightboxFile}
            onJumpToTranscript={jumpToTranscript}
          />
        ) : view === "photos" ? (
          <PhotosView
            visit={visit}
            index={index}
            photoUrls={photoUrls}
            onOpenLightbox={setLightboxFile}
            onSelectItemAndGo={selectItemAndGo}
            onUploadPhotos={handleUploadPhotos}
            isLive={!isDemoActive}
            busy={busy}
          />
        ) : view === "transcript" ? (
          <TranscriptView
            visit={visit}
            audit={audit}
            index={index}
            focusSegment={focusSegment}
            onClearFocus={() => setFocusSegment(null)}
            onSelectItemAndGo={selectItemAndGo}
          />
        ) : (
          <HandoffView
            dossier={activeDossier}
            visit={visit}
            audit={audit}
            index={index}
            provStats={provStats}
            prefillMissing={smsPrefill}
            onSendSms={handleSendSms}
            onSelectItemAndGo={selectItemAndGo}
            busy={busy}
          />
        )}
      </div>

      {/* Full-Resolution Photo Evidence Lightbox */}
      <PhotoLightbox
        filename={lightboxFile}
        visit={visit}
        index={index}
        photoUrls={photoUrls}
        onClose={() => setLightboxFile(null)}
        onSelectItemAndGo={selectItemAndGo}
      />

      {/* Import / Create Live Visit Modal */}
      <NewVisitModal
        open={newModalOpen}
        onClose={() => setNewModalOpen(false)}
        onCreateLiveVisit={handleCreateLiveVisit}
        onSeedBeckerLive={handleSeedBeckerLive}
        backendAvailable={backendAvailable}
      />

      {/* Status Toast */}
      {toast && (
        <div className={cx("toast", toast.tone === "error" && "error")} role="status">
          <Icon n={toast.tone === "error" ? "alert" : "checkCircle"} s={16} />
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
