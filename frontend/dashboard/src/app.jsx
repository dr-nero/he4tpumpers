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
  const [roi, setRoi] = useState(null);

  const [activeId, setActiveId] = useState(INITIAL_CONFIG.visitId || "demo-becker");
  const [liveDossier, setLiveDossier] = useState(null);
  const [livePhotoUrls, setLivePhotoUrls] = useState({});
  const [loadingLive, setLoadingLive] = useState(false);

  const [view, setView] = useState("checklist"); // checklist | flags | citations | history | photos | transcript | handoff
  const [selectedItemId, setSelectedItemId] = useState(null);
  const [blockFilter, setBlockFilter] = useState("all");
  const [openPopover, setOpenPopover] = useState(null); // "visits" | "consultant" | null
  const [showAllLive, setShowAllLive] = useState(false);
  const [lightboxFile, setLightboxFile] = useState(null);
  const [focusSegment, setFocusSegment] = useState(null);
  const [smsPrefill, setSmsPrefill] = useState("");
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const topbarRef = useRef(null);

  useEffect(() => {
    setBlockFilter("all");
    setOpenPopover(null);
  }, [activeId]);

  useEffect(() => {
    if (!openPopover) return;
    const onDown = (e) => {
      if (topbarRef.current && !topbarRef.current.contains(e.target)) {
        setOpenPopover(null);
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpenPopover(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openPopover]);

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

  // Fetch live portfolio ROI & ClickHouse telemetry
  const refreshAnalyticsRoi = useCallback(async () => {
    if (!INITIAL_CONFIG.enabled) return;
    const data = await api.getAnalyticsRoi().catch(() => null);
    if (data) setRoi(data);
  }, [api]);

  // Fetch live visits list & ROI telemetry on mount & user change
  const refreshLiveList = useCallback(async () => {
    if (!INITIAL_CONFIG.enabled) return;
    try {
      const [res, roiRes] = await Promise.all([
        api.listVisits(),
        api.getAnalyticsRoi().catch(() => null),
      ]);
      setBackendAvailable(true);
      setLiveList(res.visits || []);
      setRoi(roiRes);
    } catch {
      setBackendAvailable(false);
      setRoi(null);
    }
  }, [api]);

  useEffect(() => {
    refreshLiveList();
  }, [refreshLiveList, user]);

  useEffect(() => {
    if (backendAvailable && view === "history") {
      refreshAnalyticsRoi();
    }
  }, [backendAvailable, view, refreshAnalyticsRoi]);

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
        const av = aResp.visit || {};
        const built = {
          id: visitId,
          isDemo: false,
          meta: {
            customer: av.customerName || vResp.checklistName || "Live Site Visit",
            address: av.siteAddress || `Live Visit · ${visitId.slice(0, 8)}`,
            phone: av.customerPhone || "+49 170 1234567",
            consultant: av.createdBy,
            planner: userRef.current,
            visitDate: new Date(av.createdAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }),
            tags: Array.isArray(av.projectTags) && av.projectTags.length ? av.projectTags : ["PV", "Heat pump"],
            plannerNote: av.plannerNote || "",
            status: av.status || "capturing",
            recordingConsent: Boolean(av.recordingConsent),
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
        res = await api.sendStandaloneSms({ toPhoneNumber, missingSummary, visitId: activeId });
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

  const handleCreateUploadLink = async ({ requestedInfo, toPhoneNumber, maxFiles = 5, ttlHours = 48 } = {}) => {
    setBusy(true);
    try {
      const cleanInfo = (requestedInfo || "").trim();
      const cleanPhone = (toPhoneNumber || "").trim();

      if (!isDemoActive) {
        const payload = {
          maxFiles,
          ttlHours,
          ...(cleanInfo ? { requestedInfo: cleanInfo } : {}),
          ...(cleanPhone ? { toPhoneNumber: cleanPhone } : {}),
        };
        const res = await api.createUploadLink(activeId, payload);
        if (res?.sms) {
          showToast(
            res.sms.sent
              ? "Magic upload link created & Vonage SMS sent!"
              : "Magic upload link created & Vonage SMS dry-run logged",
          );
        } else {
          showToast("Secure homeowner magic upload link generated!");
        }
        return res;
      }

      // Demo dossier preview — mirrors POST /api/visits/:id/upload-links response shape
      const now = new Date();
      const expiresAt = new Date(now.getTime() + ttlHours * 3600_000).toISOString();
      const demoToken = `demo-${activeId.replace(/[^a-z0-9]/gi, "").slice(0, 12)}-${now.getTime().toString(36)}`;
      const origin =
        INITIAL_CONFIG.base ||
        (typeof window !== "undefined" && window.location.origin && window.location.origin !== "null"
          ? window.location.origin
          : "http://localhost:3000");
      const uploadUrl = `${origin.replace(/\/+$/, "")}/public/upload/${demoToken}`;
      const effectiveInfo = cleanInfo || "Missing site visit photo";
      const sms = cleanPhone
        ? {
            sent: false,
            provider: "vonage-preview",
            previewText: `Hi! Quick follow-up from your energy site visit: could you please send a photo/detail for: ${effectiveInfo}? Upload securely here: ${uploadUrl}`,
          }
        : undefined;

      const demoRes = {
        isDemoPreview: true,
        tokenId: `demo-tok-${now.getTime()}`,
        token: demoToken,
        uploadUrl,
        requestedInfo: effectiveInfo,
        maxFiles,
        expiresAt,
        ...(sms ? { sms } : {}),
      };

      updateDemoDossier(activeId, (d) => {
        d.audit.timeline.unshift({
          id: `ev-ul-${Date.now()}`,
          at: now.toISOString(),
          kind: "sms_sent",
          actor: user,
          actorKind: "human",
          title: cleanPhone
            ? `Minted magic upload link & queued SMS to ${cleanPhone}`
            : "Minted homeowner magic upload link (demo preview)",
          detail: `${effectiveInfo} · ${uploadUrl}`,
        });
        return d;
      });
      showToast(
        cleanPhone
          ? "Demo preview: magic upload link & SMS logged to audit history"
          : "Demo preview: magic upload link logged to audit history",
      );
      return demoRes;
    } catch (e) {
      showToast(`Could not create upload link: ${e.message}`, "error");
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
  const blocks = audit?.checklist?.blocks || [];

  const findBlockIndexForTag = (tag) => {
    const t = tag.toLowerCase();
    const matchers = {
      pv: ["pv", "solar", "roof"],
      "heat pump": ["heat", "hp", "heating"],
      battery: ["battery", "storage", "grid", "electrical"],
      wallbox: ["wallbox", "ev", "charging", "grid", "electrical"],
    };
    const keys = matchers[t] || [t];
    const idx = blocks.findIndex((b) => {
      const hay = `${b.name} ${(b.segments || []).map((s) => s.name).join(" ")}`.toLowerCase();
      return keys.some((k) => hay.includes(k));
    });
    return idx >= 0 ? String(idx) : "all";
  };

  const handleTagClick = (tag) => {
    const targetIdx = findBlockIndexForTag(tag);
    setView("checklist");
    setBlockFilter((prev) => (prev === targetIdx && targetIdx !== "all" ? "all" : targetIdx));
  };

  const handleAddressCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeId);
      showToast(`Copied visit ID ${activeId.slice(0, 8)}…`);
    } catch {
      showToast(`Visit ID: ${activeId}`);
    }
  };

  const visibleLiveList = showAllLive ? liveList : liveList.slice(0, 3);
  const onsiteHref = !isDemoActive
    ? `/onsite/?visit=${encodeURIComponent(activeId)}&user=${encodeURIComponent(user)}`
    : `/onsite/?user=${encodeURIComponent(user)}`;
  const consultantName = activeDossier?.meta?.consultant || "";
  const consultantIdGuess = consultantName.toLowerCase().includes("ben")
    ? "ben"
    : consultantName.toLowerCase().includes("anna")
      ? "anna"
      : consultantName.toLowerCase().includes("admin")
        ? "admin"
        : null;

  return (
    <div className="app-shell">
      {/* Left Reonic Midnight Navy Workspace Rail */}
      <aside className="sidebar">
        <a className="sb-brand" href="/" title="Back to Reonic Pitch Overview">
          <ReonicMark size={28} />
          <div>
            <div className="sb-brand-name">Reonic</div>
            <div className="sb-brand-sub">Post-Interview Copilot</div>
          </div>
        </a>

        <div className="sb-scroll">
          <div>
            <div className="sb-section-head">
              <span>Workspace</span>
            </div>
            <nav className="sb-nav" aria-label="Dashboard sections">
              <button className={cx("sb-nav-btn", view === "checklist" && "active")} onClick={() => setView("checklist")}>
                <Icon n="checklist" s={15} />
                <span>Checklist</span>
                {visit && <span className="sb-pill">{Math.round(visit.summary.completionRate * 100)}%</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "flags" && "active")} onClick={() => setView("flags")}>
                <Icon n="flag" s={15} />
                <span>Risk Flags</span>
                {openFlagsCount > 0 && <span className={cx("sb-pill", openHighCount > 0 && "bad")}>{openFlagsCount}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "citations" && "active")} onClick={() => setView("citations")}>
                <Icon n="shieldCheck" s={15} />
                <span>Proof &amp; Citations</span>
                {visit && <span className="sb-pill">{provStats.groundingRate}%</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "history" && "active")} onClick={() => setView("history")}>
                <Icon n="history" s={15} />
                <span>Audit &amp; History</span>
                {audit && <span className="sb-pill">{audit.timeline.length}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "photos" && "active")} onClick={() => setView("photos")}>
                <Icon n="camera" s={15} />
                <span>Photo Evidence</span>
                {visit && <span className="sb-pill">{Object.keys(visit.photos || {}).length}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "transcript" && "active")} onClick={() => setView("transcript")}>
                <Icon n="quote" s={15} />
                <span>Transcript</span>
                {audit?.transcript && <span className="sb-pill">{provStats.totalQuotesCited}</span>}
              </button>
              <button className={cx("sb-nav-btn", view === "handoff" && "active")} onClick={() => setView("handoff")}>
                <Icon n="send" s={15} />
                <span>Follow-Up &amp; Export</span>
              </button>
            </nav>
          </div>

          {/* Showcase Post-Interview Dossiers */}
          <div>
            <div className="sb-section-head">
              <span>Dossiers</span>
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
                  <div className="sb-visit-meta tnum">
                    <span>{Math.round(d.visit.summary.completionRate * 100)}%</span>
                    <span>·</span>
                    <span>{d.visit.summary.highFlagsCount} high</span>
                    {d.visit.summary.conflictCount > 0 && (
                      <>
                        <span>·</span>
                        <span>{d.visit.summary.conflictCount} conflict</span>
                      </>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Live Postgres Visits (Compact by default) */}
          <div>
            <div className="sb-section-head">
              <span>Live Visits ({liveList.length})</span>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {backendAvailable && (
                  <button
                    style={{ border: 0, background: "none", color: "#93b4f8", padding: 0, fontSize: 11 }}
                    onClick={refreshLiveList}
                    title="Refresh live visits"
                  >
                    <Icon n="refresh" s={12} />
                  </button>
                )}
                <button
                  style={{ border: 0, background: "none", color: "#93b4f8", padding: 0, fontSize: 11 }}
                  onClick={() => setNewModalOpen(true)}
                  title="Import or seed a new live visit"
                >
                  <Icon n="plus" s={13} />
                </button>
              </div>
            </div>
            <div className="sb-visits">
              {visibleLiveList.map((lv) => (
                <button
                  key={lv.visitId}
                  className={cx("sb-visit-btn", activeId === lv.visitId && "active")}
                  onClick={() => setActiveId(lv.visitId)}
                >
                  <div className="sb-visit-top">
                    <span className="sb-visit-name">{lv.customerName || lv.checklistName}</span>
                    <span className={cx("sb-dot", lv.summary.readyForQuote ? "ok" : "bad")} />
                  </div>
                  <div className="sb-visit-meta tnum">
                    <span>{Math.round(lv.summary.completionRate * 100)}%</span>
                    <span>·</span>
                    <span>{lv.photoCount} photos</span>
                  </div>
                </button>
              ))}
              {liveList.length > 3 && (
                <button className="sb-more-btn" onClick={() => setShowAllLive((v) => !v)}>
                  {showAllLive ? "Show fewer" : `Show all ${liveList.length} live visits ▾`}
                </button>
              )}
              {liveList.length === 0 && (
                <button className="sb-new-btn" onClick={() => setNewModalOpen(true)}>
                  <Icon n="plus" s={13} /> Import / New Live Visit
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="sb-footer">
          <a className="sb-link" href={onsiteHref}>
            <Icon n="mic" s={14} /> {isDemoActive ? "Live On-Site Interview" : "Continue Live On-Site"}
          </a>
          <a className="sb-link" href="/app/">
            <Icon n="smartphone" s={14} /> Demo Field Prototype
          </a>
          <a className="sb-link" href="/">
            <Icon n="layers" s={14} /> Launchpad Overview
          </a>
        </div>
      </aside>

      {/* Right Main Column */}
      <div className="main-col">
        <header className="topbar" ref={topbarRef}>
          <div className="tb-left">
            <div className="tb-title-group">
              <div className="tb-breadcrumb">
                <div className="tb-pop-anchor">
                  <button
                    type="button"
                    className={cx("tb-crumb-link", openPopover === "visits" && "open")}
                    onClick={() => setOpenPopover((p) => (p === "visits" ? null : "visits"))}
                    title="Switch between Showcase Dossiers & Live Postgres Visits"
                  >
                    <span>Site Visits</span>
                    <Icon n="chevronDown" s={11} />
                  </button>
                  {openPopover === "visits" && (
                    <div className="tb-popover" role="menu">
                      <div className="tb-pop-head">
                        <span>Switch Site Visit</span>
                        <button
                          type="button"
                          className="tb-pop-action"
                          onClick={() => {
                            setOpenPopover(null);
                            setNewModalOpen(true);
                          }}
                        >
                          + Import / New
                        </button>
                      </div>
                      <div className="tb-pop-label">Showcase Dossiers</div>
                      {demoDossiers.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          className={cx("tb-pop-item", activeId === d.id && "active")}
                          onClick={() => {
                            setActiveId(d.id);
                            setOpenPopover(null);
                          }}
                        >
                          <span className={cx("sb-dot", d.visit.summary.readyForQuote ? "ok" : "bad")} />
                          <span className="tb-pop-main">
                            <strong>{d.meta.customer}</strong>
                            <small>{d.meta.address}</small>
                          </span>
                          <span className="tb-pop-pct tnum">{Math.round(d.visit.summary.completionRate * 100)}%</span>
                        </button>
                      ))}
                      {liveList.length > 0 && (
                        <>
                          <div className="tb-pop-label">Live Postgres Visits ({liveList.length})</div>
                          <div className="tb-pop-scroll">
                            {liveList.map((lv) => (
                              <button
                                key={lv.visitId}
                                type="button"
                                className={cx("tb-pop-item", activeId === lv.visitId && "active")}
                                onClick={() => {
                                  setActiveId(lv.visitId);
                                  setOpenPopover(null);
                                }}
                              >
                                <span className={cx("sb-dot", lv.summary.readyForQuote ? "ok" : "bad")} />
                                <span className="tb-pop-main">
                                  <strong>{lv.customerName || lv.checklistName}</strong>
                                  <small>{lv.photoCount} photos · {lv.visitId.slice(0, 8)}</small>
                                </span>
                                <span className="tb-pop-pct tnum">{Math.round(lv.summary.completionRate * 100)}%</span>
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                      <div className="tb-pop-foot">
                        <a href="/" className="tb-pop-foot-link">← Launchpad</a>
                        <a href={onsiteHref} className="tb-pop-foot-link">Live On-Site →</a>
                        <a href="/app/" className="tb-pop-foot-link">Demo Prototype →</a>
                      </div>
                    </div>
                  )}
                </div>

                <Icon n="chevronRight" s={11} />
                <a
                  className="tb-crumb-link"
                  href={isDemoActive ? "/app/" : onsiteHref}
                  title={isDemoActive ? "Open Demo Field Prototype" : "Resume this visit in Live On-Site Interview"}
                >
                  {isDemoActive ? "Showcase Dossier" : "Live Postgres Visit · On-Site"}
                </a>

                {activeDossier?.meta?.visitDate && (
                  <>
                    <span className="tb-sep">·</span>
                    <button
                      type="button"
                      className="tb-crumb-link"
                      onClick={() => {
                        setOpenPopover(null);
                        setView("history");
                      }}
                      title="Open chronological Audit & History timeline for this visit"
                    >
                      {activeDossier.meta.visitDate}
                    </button>
                  </>
                )}

                {consultantName && (
                  <>
                    <span className="tb-sep">·</span>
                    <div className="tb-pop-anchor">
                      <button
                        type="button"
                        className={cx("tb-crumb-link", openPopover === "consultant" && "open")}
                        onClick={() => setOpenPopover((p) => (p === "consultant" ? null : "consultant"))}
                        title="View consultant & field capture details"
                      >
                        <span>Consultant: {consultantName}</span>
                        <Icon n="chevronDown" s={11} />
                      </button>
                      {openPopover === "consultant" && (
                        <div className="tb-popover narrow" role="dialog" aria-label="Consultant details">
                          <div className="tb-pop-head">
                            <span>Field Consultant</span>
                            <span className="badge info" style={{ fontSize: 10.5 }}>Stage 1 Capture</span>
                          </div>
                          <div className="tb-cons-card">
                            <div className="tb-cons-name">{consultantName}</div>
                            <div className="tb-cons-meta">
                              {activeDossier?.meta?.visitDate || "Recent visit"} · {Object.keys(visit?.photos || {}).length} photos · {audit?.transcript?.segments?.length || 0} transcript turns
                            </div>
                          </div>
                          <div className="tb-pop-actions-col">
                            <button
                              type="button"
                              className="tb-pop-item"
                              onClick={() => {
                                setView("transcript");
                                setOpenPopover(null);
                              }}
                            >
                              <Icon n="quote" s={14} />
                              <span>Open Interview Transcript</span>
                            </button>
                            <button
                              type="button"
                              className="tb-pop-item"
                              onClick={() => {
                                setView("photos");
                                setOpenPopover(null);
                              }}
                            >
                              <Icon n="camera" s={14} />
                              <span>Inspect Captured Photos</span>
                            </button>
                            <button
                              type="button"
                              className="tb-pop-item"
                              onClick={() => {
                                setView("history");
                                setOpenPopover(null);
                              }}
                            >
                              <Icon n="history" s={14} />
                              <span>View Audit &amp; Edit History</span>
                            </button>
                            {consultantIdGuess && consultantIdGuess !== user && (
                              <button
                                type="button"
                                className="tb-pop-item"
                                onClick={() => {
                                  setUser(consultantIdGuess);
                                  localStorage.setItem("reonic_dash_user", consultantIdGuess);
                                  setOpenPopover(null);
                                  showToast(`Switched active user to ${consultantName}`);
                                }}
                              >
                                <Icon n="user" s={14} />
                                <span>Act as {consultantName}</span>
                              </button>
                            )}
                            <a href={onsiteHref} className="tb-pop-item">
                              <Icon n="mic" s={14} />
                              <span>{isDemoActive ? "Open Live On-Site Interview →" : "Continue Visit On-Site →"}</span>
                            </a>
                            <a href={isDemoActive ? "/app/" : "/app/?mode=live"} className="tb-pop-item">
                              <Icon n="smartphone" s={14} />
                              <span>Open Demo Field Prototype →</span>
                            </a>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="tb-title-row">
                <button
                  type="button"
                  className="tb-title-btn"
                  onClick={() => {
                    if (view === "checklist" && blockFilter === "all") {
                      setOpenPopover((p) => (p === "visits" ? null : "visits"));
                    } else {
                      setView("checklist");
                      setBlockFilter("all");
                    }
                  }}
                  title="Jump to full checklist or switch visit"
                >
                  <h1 className="tb-title">{activeDossier?.meta?.customer || visit?.checklistName || "Loading visit…"}</h1>
                </button>

                {(activeDossier?.meta?.tags || []).map((t) => {
                  const targetIdx = findBlockIndexForTag(t);
                  const isActiveTag = view === "checklist" && blockFilter !== "all" && blockFilter === targetIdx;
                  return (
                    <button
                      key={t}
                      type="button"
                      className={cx("tag-chip clickable", TAG_CLASS[t], isActiveTag && "active")}
                      onClick={() => handleTagClick(t)}
                      title={isActiveTag ? `Clear ${t} filter` : `Filter checklist to ${t}`}
                    >
                      {t}
                    </button>
                  );
                })}

                {activeDossier?.meta?.address && (
                  isDemoActive ? (
                    <a
                      className="tb-address-link"
                      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(activeDossier.meta.address)}`}
                      target="_blank"
                      rel="noreferrer"
                      title="Open property location in Google Maps"
                    >
                      <Icon n="pin" s={12} /> {activeDossier.meta.address}
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="tb-address-link"
                      onClick={handleAddressCopy}
                      title="Click to copy full visit UUID"
                    >
                      <Icon n="pin" s={12} /> {activeDossier.meta.address}
                    </button>
                  )
                )}
              </div>
            </div>
          </div>

          <div className="tb-right">
            {visit && (
              <button
                type="button"
                className={cx(
                  "readiness-pill clickable",
                  visit.processingStatus === "processing"
                    ? "processing"
                    : visit.summary.readyForQuote
                      ? "ready"
                      : "blocked",
                )}
                onClick={() => setView(visit.summary.readyForQuote ? "handoff" : "flags")}
                title={visit.summary.readyForQuote ? "Open Quote Handoff & Export" : "Review open high-impact blockers"}
              >
                <Icon n={visit.summary.readyForQuote ? "shieldCheck" : "shieldAlert"} s={13} />
                {visit.processingStatus === "processing"
                  ? "Processing…"
                  : visit.summary.readyForQuote
                    ? "Ready for Quote"
                    : `${visit.summary.highFlagsCount} High Blocker${visit.summary.highFlagsCount === 1 ? "" : "s"}`}
              </button>
            )}

            <div className="user-select-wrap" title="Active planner identity (2FA Bearer session or x-user-id)">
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

            {!isDemoActive && (
              <a className="btn sm" href={onsiteHref} title="Continue capturing this visit in Live On-Site Interview">
                <Icon n="mic" s={13} /> On-Site
              </a>
            )}

            <button className="btn primary sm" onClick={() => setView("handoff")}>
              <Icon n="download" s={13} /> Export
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
              blockFilter={blockFilter}
              onBlockFilterChange={setBlockFilter}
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
            roi={roi}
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
            onCreateUploadLink={handleCreateUploadLink}
            onExportMarkdown={api.exportMarkdown}
            onSelectItemAndGo={selectItemAndGo}
            busy={busy}
            user={user}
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
