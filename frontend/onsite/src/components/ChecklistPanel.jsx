import React, { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons.jsx";
import {
  blobToWav,
  createLiveSpeechSession,
  createVoiceNoteRecorder,
  isSpeechRecognitionSupported,
} from "../audioEngine.js";

const FILLABLE = new Set(["Radio", "Checkbox", "Image", "Freetext", "Signature"]);

function isPartFilled(item, partId, itemHidden) {
  if (!item || itemHidden) return false;
  if (item.itemType === "Radio") return item.value === partId;
  if (item.itemType === "Checkbox") return Array.isArray(item.value) && item.value.includes(partId);
  if (item.itemType === "Image") {
    if (!item.value || typeof item.value !== "object" || Array.isArray(item.value)) return false;
    return (item.value[partId]?.length ?? 0) > 0;
  }
  return false;
}

/**
 * Evaluates block/segment/item conditionalAction rules identically to src/visits/checklist.ts.
 */
function computeHiddenItemIds(checklist, itemsById) {
  const hidden = new Set();
  for (const block of checklist?.blocks || []) {
    for (const seg of block.segments || []) {
      for (const it of seg.items || []) {
        if (!FILLABLE.has(it.type)) continue;
        const conditions = [block.conditionalAction, seg.conditionalAction, it.conditionalAction].filter(Boolean);
        if (conditions.length === 0) continue;
        let visible = true;
        for (const ca of conditions) {
          if (ca?.condition?.type !== "partFilled") continue;
          const refHidden = hidden.has(ca.condition.itemId);
          const filled = isPartFilled(itemsById?.[ca.condition.itemId], ca.condition.partId, refHidden);
          const holds = filled === ca.condition.filled;
          if (ca.action === "show" && !holds) {
            visible = false;
            break;
          }
          if (ca.action === "hide" && holds) {
            visible = false;
            break;
          }
        }
        if (!visible) hidden.add(it.id);
      }
    }
  }
  return hidden;
}

function fmtSec(sec) {
  if (typeof sec !== "number" || Number.isNaN(sec)) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatDisplayValue(result, itemDef) {
  if (!result) return "";
  if (result.displayValue !== undefined && result.displayValue !== null) {
    if (Array.isArray(result.displayValue)) return result.displayValue.join(", ");
    if (typeof result.displayValue === "string" && result.displayValue) return result.displayValue;
  }
  const v = result.value;
  if (v === null || v === undefined || v === "") return "";
  const parts = itemDef?.parts || [];
  const labelFor = (id) => parts.find((p) => p.id === id)?.label || id;
  if (itemDef?.type === "Radio" && typeof v === "string") return labelFor(v);
  if (itemDef?.type === "Checkbox" && Array.isArray(v)) return v.map(labelFor).join(", ");
  if (itemDef?.type === "Image" && typeof v === "object" && !Array.isArray(v)) {
    const count = Object.values(v).flat().length;
    return count ? `${count} photo${count === 1 ? "" : "s"}` : "";
  }
  return String(v);
}

function dotTone(status) {
  if (status === "filled") return "ok";
  if (status === "conflict") return "bad";
  if (status === "needs_human") return "warn";
  return "missing";
}

const STATUS_LABEL = {
  filled: "Filled",
  conflict: "Conflict",
  needs_human: "Signature",
  missing: "Missing",
};

export function ChecklistPanel({
  checklist,
  visit,
  pendingPhotos = [],
  signatures = [],
  photoUrls = {},
  selectedItemId,
  speechLang = "en-US",
  api,
  onSelectItem,
  onSaveItem,
  onResolveFlag,
  onSnapForSlot,
  onOpenLightbox,
  onGoToHandoff,
}) {
  const [filter, setFilter] = useState("all"); // all | attention | conflict | missing | photos
  const [search, setSearch] = useState("");
  const [collapsedBlocks, setCollapsedBlocks] = useState({});

  // Drawer editor state
  const [draftValue, setDraftValue] = useState(null);
  const [draftNote, setDraftNote] = useState("");
  const [resolveRelatedConflicts, setResolveRelatedConflicts] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [assignSlotId, setAssignSlotId] = useState(null);

  // Dictation inside Freetext drawer
  const [dictating, setDictating] = useState(false);
  const [dictationStatus, setDictationStatus] = useState("");
  const speechRef = useRef(null);
  const recorderRef = useRef(null);

  const itemsById = visit?.items || {};
  const flags = visit?.flags || [];

  const hiddenItemIds = useMemo(
    () => computeHiddenItemIds(checklist, itemsById),
    [checklist, itemsById],
  );

  const signaturesByItemId = useMemo(() => {
    const map = new Map();
    for (const sig of signatures || []) {
      if (sig?.itemId) map.set(sig.itemId, sig);
    }
    return map;
  }, [signatures]);

  const flagsByItemId = useMemo(() => {
    const map = new Map();
    for (const f of flags) {
      for (const id of f.relatedItemIds || []) {
        const arr = map.get(id) || [];
        arr.push(f);
        map.set(id, arr);
      }
    }
    return map;
  }, [flags]);

  const itemDefIndex = useMemo(() => {
    const map = new Map();
    for (const block of checklist?.blocks || []) {
      for (const seg of block.segments || []) {
        for (const it of seg.items || []) {
          if (!FILLABLE.has(it.type)) continue;
          map.set(it.id, { ...it, blockName: block.name, segmentName: seg.name });
        }
      }
    }
    return map;
  }, [checklist]);

  const stats = useMemo(() => {
    let total = 0;
    let filled = 0;
    let conflicts = 0;
    let missing = 0;
    let attention = 0;
    let photos = 0;
    for (const [id, def] of itemDefIndex.entries()) {
      if (hiddenItemIds.has(id)) continue;
      total += 1;
      const res = itemsById[id];
      const sig = signaturesByItemId.get(id);
      const status = def.type === "Signature" && sig ? "filled" : res?.status || "missing";
      const openFlags = (flagsByItemId.get(id) || []).filter((f) => !f.resolved);
      if (status === "filled") filled += 1;
      if (status === "conflict") conflicts += 1;
      if (status === "missing") missing += 1;
      if (def.type === "Image") photos += 1;
      if (status === "conflict" || openFlags.length > 0 || (def.required && status !== "filled")) {
        attention += 1;
      }
    }
    return { total, filled, conflicts, missing, attention, photos };
  }, [itemDefIndex, hiddenItemIds, itemsById, signaturesByItemId, flagsByItemId]);

  const filteredBlocks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = [];
    for (const block of checklist?.blocks || []) {
      const segs = [];
      let blockTotal = 0;
      let blockFilled = 0;
      for (const seg of block.segments || []) {
        const segItems = [];
        for (const it of seg.items || []) {
          if (!FILLABLE.has(it.type)) continue;
          if (hiddenItemIds.has(it.id)) continue;
          const res = itemsById[it.id];
          const sig = signaturesByItemId.get(it.id);
          const status = it.type === "Signature" && sig ? "filled" : res?.status || "missing";
          const openFlags = (flagsByItemId.get(it.id) || []).filter((f) => !f.resolved);
          blockTotal += 1;
          if (status === "filled") blockFilled += 1;

          if (filter === "conflict" && status !== "conflict") continue;
          if (filter === "missing" && status !== "missing") continue;
          if (filter === "photos" && it.type !== "Image") continue;
          if (
            filter === "attention" &&
            !(status === "conflict" || openFlags.length > 0 || (it.required && status !== "filled"))
          ) {
            continue;
          }

          if (q) {
            const hay = `${it.title || ""} ${it.description || ""} ${block.name || ""} ${seg.name || ""} ${formatDisplayValue(res, it)} ${(it.parts || []).map((p) => p.label).join(" ")}`.toLowerCase();
            if (!hay.includes(q)) continue;
          }
          segItems.push({ def: it, res, sig, status, openFlags });
        }
        if (segItems.length > 0) segs.push({ segment: seg, items: segItems });
      }
      if (segs.length > 0) out.push({ block, segments: segs, blockTotal, blockFilled });
    }
    return out;
  }, [checklist, hiddenItemIds, itemsById, signaturesByItemId, flagsByItemId, filter, search]);

  const selectedDef = selectedItemId ? itemDefIndex.get(selectedItemId) : null;
  const selectedRes = selectedItemId ? itemsById[selectedItemId] : null;
  const selectedSig = selectedItemId ? signaturesByItemId.get(selectedItemId) : null;
  const selectedFlags = selectedItemId ? flagsByItemId.get(selectedItemId) || [] : [];
  const openSelectedFlags = selectedFlags.filter((f) => !f.resolved);
  const openConflictFlagIds = openSelectedFlags
    .filter((f) => f.category === "conflict")
    .map((f) => f.id);

  function stopDictation() {
    try {
      speechRef.current?.stop?.();
    } catch {
      // ignore
    }
    speechRef.current = null;
    try {
      recorderRef.current?.cancel?.();
    } catch {
      // ignore
    }
    recorderRef.current = null;
    setDictating(false);
    setDictationStatus("");
  }

  useEffect(() => {
    stopDictation();
    setAssignSlotId(null);
    setSaveError("");
    if (!selectedDef) {
      setDraftValue(null);
      setDraftNote("");
      return;
    }
    const curVal = selectedRes?.value;
    if (selectedDef.type === "Checkbox") {
      setDraftValue(Array.isArray(curVal) ? [...curVal] : []);
    } else if (selectedDef.type === "Image") {
      const cloned = {};
      if (curVal && typeof curVal === "object" && !Array.isArray(curVal)) {
        for (const [k, arr] of Object.entries(curVal)) {
          cloned[k] = Array.isArray(arr) ? [...arr] : [];
        }
      }
      setDraftValue(cloned);
    } else if (selectedDef.type === "Freetext") {
      setDraftValue(typeof curVal === "string" ? curVal : "");
    } else {
      setDraftValue(curVal ?? null);
    }
    setDraftNote(selectedRes?.note || "");
    setResolveRelatedConflicts(true);
  }, [selectedItemId, selectedDef, selectedRes]);

  useEffect(() => () => stopDictation(), []);

  useEffect(() => {
    if (!selectedItemId) return;
    const onKey = (e) => {
      if (e.key === "Escape") onSelectItem?.(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedItemId, onSelectItem]);

  async function handleSaveOverride(valueOverride) {
    if (!selectedDef || selectedDef.type === "Signature") return;
    setSaving(true);
    setSaveError("");
    try {
      let finalValue = valueOverride !== undefined ? valueOverride : draftValue;
      if (selectedDef.type === "Freetext") {
        const trimmed = String(finalValue || "").trim();
        finalValue = trimmed ? trimmed : null;
      }
      const payload = {
        value: finalValue,
        ...(draftNote.trim() ? { note: draftNote.trim() } : {}),
        ...(resolveRelatedConflicts && openConflictFlagIds.length > 0
          ? { resolveFlagIds: openConflictFlagIds }
          : {}),
      };
      await onSaveItem?.(selectedDef.id, payload);
    } catch (err) {
      setSaveError(err?.message || "Could not save item override");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleDictation() {
    if (dictating) {
      if (recorderRef.current) {
        const rec = recorderRef.current;
        recorderRef.current = null;
        setDictationStatus("Transcribing dictated answer...");
        try {
          const result = await rec.stop();
          const wavBlob = result?.wavBlob || (result?.blob ? await blobToWav(result.blob, 24000) : null);
          if (wavBlob && wavBlob.size > 0) {
            const filename = `dictation_${Date.now()}.wav`;
            const res = await api?.transcribeAudio?.(wavBlob, filename, speechLang);
            const text = (res?.text || res?.transcript || res?.transcriptText || "").trim();
            if (text) {
              setDraftValue((prev) => (prev ? `${prev} ${text}` : text));
            }
          }
        } catch (err) {
          setSaveError(err?.message || "Dictation transcription failed");
        } finally {
          setDictating(false);
          setDictationStatus("");
        }
        return;
      }
      stopDictation();
      return;
    }

    setSaveError("");
    if (isSpeechRecognitionSupported()) {
      const session = createLiveSpeechSession({
        lang: speechLang,
        onFinalSegment: (seg) => {
          const clean = String(seg?.text || "").trim();
          if (!clean) return;
          setDraftValue((prev) => (prev ? `${prev} ${clean}` : clean));
        },
        onInterim: (text) => {
          setDictationStatus(text ? `Listening: "${text}"` : "Listening...");
        },
        onError: (err) => {
          setSaveError(err?.message || "Speech recognition error");
          stopDictation();
        },
      });
      speechRef.current = session;
      const ok = session.start();
      if (ok) {
        setDictating(true);
        setDictationStatus("Listening — speak your answer...");
        return;
      }
      stopDictation();
    }

    // Fallback: record voice clip and transcribe via Gradium STT
    try {
      const rec = createVoiceNoteRecorder({
        onError: (err) => setSaveError(err?.message || "Microphone error"),
      });
      recorderRef.current = rec;
      await rec.start();
      setDictating(true);
      setDictationStatus("Recording answer — tap Stop Dictating to transcribe");
    } catch (err) {
      setSaveError(err?.message || "Microphone unavailable for dictation");
      stopDictation();
    }
  }

  function handleAssignPhotoToSlot(partId, filename) {
    setDraftValue((prev) => {
      const base = prev && typeof prev === "object" && !Array.isArray(prev) ? { ...prev } : {};
      const existing = Array.isArray(base[partId]) ? [...base[partId]] : [];
      if (!existing.includes(filename)) existing.push(filename);
      base[partId] = existing;
      return base;
    });
    setAssignSlotId(null);
  }

  function handleRemovePhotoFromSlot(partId, filename) {
    setDraftValue((prev) => {
      const base = prev && typeof prev === "object" && !Array.isArray(prev) ? { ...prev } : {};
      base[partId] = (base[partId] || []).filter((f) => f !== filename);
      if (base[partId].length === 0) delete base[partId];
      return base;
    });
  }

  const photoEvidence = (selectedRes?.evidence || []).filter((e) => e.type === "photo");
  const transcriptEvidence = (selectedRes?.evidence || []).filter((e) => e.type === "transcript");
  const voiceEvidence = (selectedRes?.evidence || []).filter((e) => e.type === "voice_note");
  const regEvidence = (selectedRes?.evidence || []).filter((e) => e.type === "external_rule");

  const pct = stats.total > 0 ? Math.round((stats.filled / stats.total) * 100) : 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Progress & Filter Toolbar */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <strong style={{ fontSize: 15 }}>{checklist?.name || "Site Visit Checklist"}</strong>
          <span className="mono" style={{ fontSize: 12.5, color: "var(--ink-secondary)", fontWeight: 600 }}>
            {stats.filled}/{stats.total} filled ({pct}%)
          </span>
        </div>

        <div className="progress-bar">
          <span className="progress-bar-fill" style={{ width: `${pct}%` }} />
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <div className="tabs" role="tablist" aria-label="Filter checklist items" style={{ borderBottom: "none" }}>
            {[
              { id: "all", label: `All (${stats.total})` },
              { id: "attention", label: `Needs Attention (${stats.attention})` },
              { id: "conflict", label: `Conflicts (${stats.conflicts})` },
              { id: "missing", label: `Missing (${stats.missing})` },
              { id: "photos", label: `Photos (${stats.photos})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={filter === tab.id}
                className={"tab-btn" + (filter === tab.id ? " active" : "")}
                style={{ padding: "6px 10px" }}
                onClick={() => setFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div style={{ position: "relative", minWidth: 190, flex: "1 1 190px", maxWidth: 260 }}>
            <span
              style={{
                position: "absolute",
                left: 10,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--ink-muted)",
                pointerEvents: "none",
              }}
            >
              <Icon n="search" s={14} />
            </span>
            <input
              type="search"
              className="input"
              style={{ minHeight: 34, paddingLeft: 30, fontSize: 12.5 }}
              placeholder="Search items, values..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Blocks & Segments */}
      {filteredBlocks.length === 0 ? (
        <div
          className="card"
          style={{
            padding: 28,
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
            color: "var(--ink-muted)",
          }}
        >
          <Icon n="list" s={24} />
          <div>No checklist items match this filter.</div>
          {(filter !== "all" || search) && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setFilter("all");
                setSearch("");
              }}
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : (
        filteredBlocks.map(({ block, segments, blockTotal, blockFilled }, bIdx) => {
          const key = block.name || `block-${bIdx}`;
          const collapsed = Boolean(collapsedBlocks[key]);
          return (
            <section key={key} className="block-section">
              <button
                type="button"
                className="block-head"
                aria-expanded={!collapsed}
                onClick={() => setCollapsedBlocks((prev) => ({ ...prev, [key]: !prev[key] }))}
                style={{
                  width: "100%",
                  border: "none",
                  background: "transparent",
                  textAlign: "left",
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 3,
                      background: block.backgroundColor || "var(--primary)",
                      flex: "none",
                    }}
                  />
                  <h3>{block.name || "Checklist Section"}</h3>
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span className="badge badge-mute mono">
                    {blockFilled}/{blockTotal}
                  </span>
                  <Icon n={collapsed ? "chevronRight" : "chevronDown"} s={16} />
                </span>
              </button>

              {!collapsed &&
                segments.map(({ segment, items }, sIdx) => (
                  <div key={segment.name || `seg-${sIdx}`} className="seg-card">
                    {segment.name && (
                      <div className="seg-head">
                        <span>{segment.name}</span>
                        <span className="mono" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                          {items.filter((x) => x.status === "filled").length}/{items.length}
                        </span>
                      </div>
                    )}

                    <div>
                      {items.map(({ def, res, sig, status, openFlags }) => {
                        const display =
                          def.type === "Signature" && sig
                            ? `Signed by ${sig.signerName || sig.signedBy || "Signer"}`
                            : formatDisplayValue(res, def);
                        const isSelected = selectedItemId === def.id;

                        return (
                          <div
                            key={def.id}
                            role="button"
                            tabIndex={0}
                            className={
                              "item-row" +
                              (isSelected ? " active" : "") +
                              (status === "conflict" ? " conflict" : "")
                            }
                            onClick={() => onSelectItem?.(def.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onSelectItem?.(def.id);
                              }
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "flex-start", gap: 10, flex: 1, minWidth: 0 }}>
                              <span className={`status-dot ${dotTone(status)}`} />
                              <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                                <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                                  <span style={{ fontWeight: 600, fontSize: 13.5 }}>
                                    {def.title}
                                    {def.required && (
                                      <span style={{ color: "var(--bad)", marginLeft: 3 }} title="Required">
                                        *
                                      </span>
                                    )}
                                  </span>
                                  <span className="badge badge-mute">{def.type}</span>
                                  {res?.userOverridden && (
                                    <span className="badge badge-ok">Verified</span>
                                  )}
                                  {openFlags.length > 0 && (
                                    <span className="badge badge-bad">
                                      {openFlags.length} flag{openFlags.length === 1 ? "" : "s"}
                                    </span>
                                  )}
                                </div>

                                <div className={"item-val" + (display ? "" : " empty")}>
                                  {display || "Not answered yet"}
                                </div>

                                {openFlags[0] && (
                                  <div className={"flag-inline" + (openFlags[0].level === "high" ? " high" : "")}>
                                    <Icon n="alert" s={13} />
                                    <span>{openFlags[0].title}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            <Icon n="chevronRight" s={16} />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
            </section>
          );
        })
      )}

      {/* Item Detail & Override Drawer */}
      {selectedDef && (
        <div
          className="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="item-drawer-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) onSelectItem?.(null);
          }}
        >
          <div className="drawer-panel">
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: 10,
                padding: "14px 16px",
                borderBottom: "1px solid var(--line)",
              }}
            >
              <div>
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)", fontWeight: 600 }}>
                  {[selectedDef.blockName, selectedDef.segmentName].filter(Boolean).join(" · ")}
                </div>
                <h3 id="item-drawer-title" style={{ margin: "2px 0 0", fontSize: 16 }}>
                  {selectedDef.title}
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn ghost"
                aria-label="Close item drawer"
                onClick={() => onSelectItem?.(null)}
              >
                <Icon n="x" s={18} />
              </button>
            </div>

            <div
              style={{
                flex: 1,
                overflowY: "auto",
                padding: "14px 16px 24px",
                display: "flex",
                flexDirection: "column",
                gap: 14,
              }}
            >
              {/* Status & Provenance Badges */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <span
                  className={
                    "badge " +
                    (selectedRes?.status === "filled" || (selectedDef.type === "Signature" && selectedSig)
                      ? "badge-ok"
                      : selectedRes?.status === "conflict"
                        ? "badge-bad"
                        : selectedRes?.status === "needs_human"
                          ? "badge-info"
                          : "badge-warn")
                  }
                >
                  {selectedDef.type === "Signature" && selectedSig
                    ? "Signed"
                    : STATUS_LABEL[selectedRes?.status || "missing"] || "Missing"}
                </span>
                {selectedRes?.userOverridden ? (
                  <span className="badge badge-ok">
                    <Icon n="checkCircle" s={12} /> Human verified
                  </span>
                ) : typeof selectedRes?.confidence === "number" && selectedRes.confidence > 0 ? (
                  <span className="badge badge-mute mono">
                    AI {Math.round(selectedRes.confidence * 100)}%
                  </span>
                ) : null}
                {selectedDef.required && <span className="badge badge-warn">Required</span>}
              </div>

              {selectedDef.description && (
                <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>{selectedDef.description}</div>
              )}

              {/* Conflict Side-by-Side Card */}
              {selectedRes?.status === "conflict" && (
                <div className="guidance-card conflict">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13, color: "var(--bad-ink)" }}>
                    <Icon n="sliders" s={15} /> Photo vs. Speech Conflict — Confirm Answer
                  </div>
                  {selectedRes.note && <div style={{ fontSize: 12.5 }}>{selectedRes.note}</div>}
                  <div className="conflict-grid">
                    <div className="conflict-side photo">
                      <strong style={{ fontSize: 11.5, color: "#1d4ed8", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <Icon n="camera" s={12} /> Photo Evidence
                      </strong>
                      {photoEvidence.length > 0 ? (
                        photoEvidence.map((ev, idx) => (
                          <div key={idx} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            {photoUrls[ev.file] && (
                              <img
                                src={photoUrls[ev.file]}
                                alt={ev.file}
                                onClick={() => onOpenLightbox?.({ filename: ev.file })}
                                style={{
                                  width: "100%",
                                  maxHeight: 96,
                                  objectFit: "cover",
                                  borderRadius: 6,
                                  cursor: "zoom-in",
                                }}
                              />
                            )}
                            <span>{ev.caption || ev.file}</span>
                          </div>
                        ))
                      ) : (
                        <span style={{ color: "var(--ink-muted)", fontStyle: "italic" }}>No photo cited</span>
                      )}
                    </div>

                    <div className="conflict-side transcript">
                      <strong style={{ fontSize: 11.5, color: "#5b21b6", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <Icon n="quote" s={12} /> Transcript / Voice
                      </strong>
                      {transcriptEvidence.length + voiceEvidence.length > 0 ? (
                        [...transcriptEvidence, ...voiceEvidence].map((ev, idx) => (
                          <div key={idx} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                            <span>&ldquo;{ev.quote}&rdquo;</span>
                            <span className="mono" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                              {ev.type === "transcript"
                                ? `${fmtSec(ev.timeSeconds)} · ${ev.speaker}`
                                : ev.file}
                            </span>
                          </div>
                        ))
                      ) : (
                        <span style={{ color: "var(--ink-muted)", fontStyle: "italic" }}>No speech cited</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Open Item Flags */}
              {openSelectedFlags.map((fl) => (
                <div
                  key={fl.id}
                  className={"banner " + (fl.level === "high" ? "bad" : "warn")}
                  style={{ alignItems: "center", justifyContent: "space-between", gap: 8 }}
                >
                  <div>
                    <strong>{fl.title}</strong>
                    <div style={{ fontSize: 12 }}>{fl.text}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onResolveFlag?.(fl.id, "Resolved in checklist item")}
                  >
                    Resolve
                  </button>
                </div>
              ))}

              {/* Radio Editor */}
              {selectedDef.type === "Radio" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-secondary)" }}>
                      Select One Option
                    </span>
                    {draftValue !== null && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setDraftValue(null)}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {(selectedDef.parts || []).map((part) => {
                    const checked = draftValue === part.id;
                    return (
                      <label
                        key={part.id}
                        className="card-subtle"
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 10,
                          cursor: "pointer",
                          borderColor: checked ? "var(--primary)" : "var(--line)",
                          background: checked ? "var(--primary-soft)" : "var(--surface)",
                        }}
                      >
                        <input
                          type="radio"
                          name={`radio-${selectedDef.id}`}
                          checked={checked}
                          onChange={() => setDraftValue(part.id)}
                          style={{ marginTop: 3, accentColor: "var(--primary)" }}
                        />
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{part.label}</div>
                          {part.description && (
                            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>{part.description}</div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* Checkbox Editor */}
              {selectedDef.type === "Checkbox" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-secondary)" }}>
                      Select All That Apply
                    </span>
                    {Array.isArray(draftValue) && draftValue.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setDraftValue([])}
                      >
                        Clear All
                      </button>
                    )}
                  </div>
                  {(selectedDef.parts || []).map((part) => {
                    const arr = Array.isArray(draftValue) ? draftValue : [];
                    const checked = arr.includes(part.id);
                    return (
                      <label
                        key={part.id}
                        className="card-subtle"
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 10,
                          cursor: "pointer",
                          borderColor: checked ? "var(--primary)" : "var(--line)",
                          background: checked ? "var(--primary-soft)" : "var(--surface)",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setDraftValue(
                              checked ? arr.filter((x) => x !== part.id) : [...arr, part.id],
                            )
                          }
                          style={{ marginTop: 3, accentColor: "var(--primary)" }}
                        />
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{part.label}</div>
                          {part.description && (
                            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>{part.description}</div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* Freetext Editor + Dictation */}
              {selectedDef.type === "Freetext" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <label
                      htmlFor="freetext-editor"
                      style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-secondary)" }}
                    >
                      Answer
                    </label>
                    <button
                      type="button"
                      className={"btn btn-sm " + (dictating ? "btn-danger" : "")}
                      onClick={handleToggleDictation}
                    >
                      <Icon n={dictating ? "square" : "mic"} s={14} />
                      {dictating ? "Stop Dictating" : "Dictate Answer"}
                    </button>
                  </div>
                  {dictationStatus && (
                    <div className="banner" style={{ padding: "7px 10px", fontSize: 12 }}>
                      <span className="live-dot recording" />
                      <span>{dictationStatus}</span>
                    </div>
                  )}
                  <textarea
                    id="freetext-editor"
                    rows={4}
                    className="textarea"
                    placeholder="Type or dictate measurement, model number, or field observation..."
                    value={typeof draftValue === "string" ? draftValue : ""}
                    onChange={(e) => setDraftValue(e.target.value)}
                  />
                </div>
              )}

              {/* Image Slots Editor */}
              {selectedDef.type === "Image" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-secondary)" }}>
                    Photo Slots
                  </span>
                  {(selectedDef.parts || []).map((part) => {
                    const slotMap =
                      draftValue && typeof draftValue === "object" && !Array.isArray(draftValue)
                        ? draftValue
                        : {};
                    const files = slotMap[part.id] || [];
                    const pickerOpen = assignSlotId === part.id;

                    return (
                      <div key={part.id} className="card-subtle" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                          <div>
                            <strong style={{ fontSize: 13 }}>
                              {part.label}
                              {part.required && <span style={{ color: "var(--bad)" }}> *</span>}
                            </strong>
                            {part.description && (
                              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>{part.description}</div>
                            )}
                          </div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() =>
                                onSnapForSlot?.({
                                  itemId: selectedDef.id,
                                  partId: part.id,
                                  title: selectedDef.title,
                                  slotTitle: `${selectedDef.title}: ${part.label}`,
                                  description: part.description,
                                })
                              }
                            >
                              <Icon n="camera" s={13} /> Snap Photo
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setAssignSlotId(pickerOpen ? null : part.id)}
                            >
                              <Icon n="upload" s={13} /> Assign Photo
                            </button>
                          </div>
                        </div>

                        {files.length > 0 ? (
                          <div className="photo-strip">
                            {files.map((fn) => (
                              <div key={fn} className="photo-thumb-card">
                                {photoUrls[fn] ? (
                                  <img
                                    src={photoUrls[fn]}
                                    alt={fn}
                                    onClick={() => onOpenLightbox?.({ filename: fn })}
                                  />
                                ) : (
                                  <div
                                    style={{
                                      padding: 12,
                                      fontSize: 11,
                                      wordBreak: "break-all",
                                      cursor: "pointer",
                                    }}
                                    onClick={() => onOpenLightbox?.({ filename: fn })}
                                  >
                                    {fn}
                                  </div>
                                )}
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    padding: "4px 6px",
                                    fontSize: 10.5,
                                  }}
                                >
                                  <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                    {fn}
                                  </span>
                                  <button
                                    type="button"
                                    className="icon-btn ghost"
                                    style={{ width: 22, height: 22 }}
                                    aria-label={`Remove ${fn} from slot`}
                                    onClick={() => handleRemovePhotoFromSlot(part.id, fn)}
                                  >
                                    <Icon n="x" s={12} />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div style={{ fontSize: 12, color: "var(--ink-muted)", fontStyle: "italic" }}>
                            No photo assigned to this slot yet.
                          </div>
                        )}

                        {pickerOpen && (
                          <div className="card" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, fontWeight: 600 }}>
                              <span>Assign from Visit Photos:</span>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => setAssignSlotId(null)}
                              >
                                Close
                              </button>
                            </div>
                            {pendingPhotos.length === 0 ? (
                              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                                No photos uploaded to this visit yet.
                              </div>
                            ) : (
                              <div className="photo-strip">
                                {pendingPhotos.map((p) => (
                                  <button
                                    key={p.id || p.filename}
                                    type="button"
                                    className="photo-thumb-card"
                                    style={{ padding: 0, textAlign: "left" }}
                                    onClick={() => handleAssignPhotoToSlot(part.id, p.filename)}
                                  >
                                    {photoUrls[p.filename] ? (
                                      <img src={photoUrls[p.filename]} alt={p.filename} />
                                    ) : (
                                      <div style={{ padding: 16, textAlign: "center" }}>
                                        <Icon n="camera" s={16} />
                                      </div>
                                    )}
                                    <span
                                      className="mono"
                                      style={{
                                        padding: "4px 6px",
                                        fontSize: 10.5,
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                      }}
                                    >
                                      {p.filename}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Signature View */}
              {selectedDef.type === "Signature" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {selectedSig ? (
                    <div className="sig-card">
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                        <Icon n="checkCircle" s={15} />
                        <strong>{selectedSig.signerName || selectedSig.signedBy || "Signer"}</strong>
                        {selectedSig.signedAt && (
                          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                            · {new Date(selectedSig.signedAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                      {selectedSig.signatureData && (
                        <img
                          src={selectedSig.signatureData}
                          alt="Recorded signature"
                          className="sig-preview"
                        />
                      )}
                    </div>
                  ) : (
                    <div className="banner">
                      <Icon n="sign" s={16} />
                      <div>
                        <strong>
                          {selectedDef.signingPersonType === "Customer"
                            ? "Homeowner signature required"
                            : "Consultant signature required"}
                        </strong>
                        <div style={{ fontSize: 12 }}>
                          Collect consultant and homeowner signatures in Sign &amp; Handoff.
                        </div>
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      onSelectItem?.(null);
                      onGoToHandoff?.();
                    }}
                  >
                    <Icon n="sign" s={15} /> Go to Sign &amp; Handoff
                  </button>
                </div>
              )}

              {/* Override Note & Save Button */}
              {selectedDef.type !== "Signature" && (
                <div className="card-subtle" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                      Override Note <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>(optional)</span>
                    </span>
                    <input
                      type="text"
                      className="input"
                      style={{ minHeight: 34, fontSize: 12.5 }}
                      placeholder="e.g. Verified directly at meter panel"
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                    />
                  </label>

                  {openConflictFlagIds.length > 0 && (
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={resolveRelatedConflicts}
                        onChange={(e) => setResolveRelatedConflicts(e.target.checked)}
                      />
                      <span>
                        Resolve {openConflictFlagIds.length} conflict flag
                        {openConflictFlagIds.length === 1 ? "" : "s"} on save
                      </span>
                    </label>
                  )}

                  {saveError && <div className="banner bad">{saveError}</div>}

                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={saving}
                    onClick={() => handleSaveOverride()}
                  >
                    <Icon n="check" s={15} />
                    {saving ? "Saving..." : "Save Verified Answer"}
                  </button>
                </div>
              )}

              {/* Evidence List */}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-muted)" }}>
                  Evidence &amp; Provenance ({(selectedRes?.evidence || []).length})
                </div>

                {(selectedRes?.evidence || []).length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--ink-muted)", fontStyle: "italic" }}>
                    No evidence citations recorded yet.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {photoEvidence.map((ev, idx) => (
                      <div
                        key={`p-${idx}`}
                        role="button"
                        tabIndex={0}
                        className="card-subtle"
                        style={{ display: "flex", alignItems: "center", gap: 10, cursor: "zoom-in" }}
                        onClick={() => onOpenLightbox?.({ filename: ev.file })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onOpenLightbox?.({ filename: ev.file });
                          }
                        }}
                      >
                        {photoUrls[ev.file] ? (
                          <img
                            src={photoUrls[ev.file]}
                            alt={ev.file}
                            style={{ width: 52, height: 42, objectFit: "cover", borderRadius: 6, flex: "none" }}
                          />
                        ) : (
                          <span className="evidence-chip photo">
                            <Icon n="camera" s={12} /> Photo
                          </span>
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div className="mono" style={{ fontSize: 12, fontWeight: 600 }}>{ev.file}</div>
                          {ev.caption && <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{ev.caption}</div>}
                        </div>
                      </div>
                    ))}

                    {transcriptEvidence.map((ev, idx) => (
                      <div key={`t-${idx}`} className="transcript-seg homeowner">
                        <div className="transcript-seg-meta">
                          <span>{ev.speaker}</span>
                          <span className="mono">{fmtSec(ev.timeSeconds)}</span>
                        </div>
                        <div>&ldquo;{ev.quote}&rdquo;</div>
                      </div>
                    ))}

                    {voiceEvidence.map((ev, idx) => (
                      <div key={`v-${idx}`} className="card-subtle">
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                          <span className="evidence-chip voice_note">
                            Voice Note · {ev.file}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5 }}>&ldquo;{ev.quote}&rdquo;</div>
                      </div>
                    ))}

                    {regEvidence.map((ev, idx) => (
                      <a
                        key={`r-${idx}`}
                        href={ev.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="banner ai"
                        style={{ textDecoration: "none", justifyContent: "space-between", alignItems: "center" }}
                      >
                        <div>
                          <strong>{ev.title}</strong>
                          {ev.snippet && <div style={{ fontSize: 12 }}>{ev.snippet}</div>}
                        </div>
                        <Icon n="external" s={14} />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
