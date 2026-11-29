import React, { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons.jsx";
import { INITIAL_CONFIG, getSessionToken } from "../api.js";

function SignaturePadCard({
  roleLabel,
  signerRole,
  defaultName,
  items,
  existingSignature,
  saving,
  onSave,
  onDelete,
}) {
  const [signerName, setSignerName] = useState(defaultName || "");
  const [editing, setEditing] = useState(!existingSignature);
  const [hasStroke, setHasStroke] = useState(false);

  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef(null);

  useEffect(() => {
    if (!signerName && defaultName) setSignerName(defaultName);
  }, [defaultName, signerName]);

  useEffect(() => {
    setEditing(!existingSignature);
  }, [existingSignature?.signedAt, Boolean(existingSignature)]);

  useEffect(() => {
    if (!editing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const initCanvas = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(240, Math.round(rect.width || 330));
      const h = Math.max(120, Math.round(rect.height || 148));
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.scale(ratio, ratio);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = "#111318";
      }
      setHasStroke(false);
    };
    const raf = requestAnimationFrame(initCanvas);
    return () => cancelAnimationFrame(raf);
  }, [editing]);

  function getPoint(e) {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function handlePointerDown(e) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture?.(e.pointerId);
    drawingRef.current = true;
    const pt = getPoint(e);
    lastPtRef.current = pt;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1.3, 0, Math.PI * 2);
      ctx.fillStyle = "#111318";
      ctx.fill();
    }
    setHasStroke(true);
  }

  function handlePointerMove(e) {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || !lastPtRef.current) return;
    const pt = getPoint(e);
    ctx.beginPath();
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPtRef.current = pt;
  }

  function handlePointerUp(e) {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPtRef.current = null;
    canvasRef.current?.releasePointerCapture?.(e.pointerId);
  }

  function handleClear() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  }

  async function handleSaveSignature() {
    const canvas = canvasRef.current;
    if (!canvas || !hasStroke) return;
    const dataUrl = canvas.toDataURL("image/png");
    const targetIds =
      items.length > 0 ? items.map((i) => i.id) : [`${signerRole.toLowerCase()}_signature`];
    await onSave(
      targetIds.map((itemId) => ({
        itemId,
        signerRole,
        signerName: signerName.trim() || defaultName || roleLabel,
        signatureData: dataUrl,
      })),
    );
    setEditing(false);
  }

  return (
    <div className="sig-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <strong style={{ fontSize: 14 }}>{roleLabel}</strong>
          <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            {items.length > 0
              ? `Signs ${items.length} checklist signature item${items.length === 1 ? "" : "s"}`
              : "Site visit confirmation"}
          </div>
        </div>
        <span className={"badge " + (existingSignature ? "badge-ok" : "badge-warn")}>
          {existingSignature ? "Signed" : "Pending"}
        </span>
      </div>

      {existingSignature && !editing ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {existingSignature.signatureData && (
            <img
              src={existingSignature.signatureData}
              alt={`${roleLabel} signature`}
              className="sig-preview"
            />
          )}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div style={{ fontSize: 12 }}>
              <strong>{existingSignature.signerName || existingSignature.signedBy || roleLabel}</strong>
              {existingSignature.signedAt && (
                <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  {new Date(existingSignature.signedAt).toLocaleString()}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
                <Icon n="sign" s={13} /> Re-sign
              </button>
              {onDelete && existingSignature.itemId && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label={`Delete ${roleLabel}`}
                  disabled={saving}
                  onClick={() => onDelete(items.length > 0 ? items.map((i) => i.id) : [existingSignature.itemId])}
                >
                  <Icon n="trash" s={13} />
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
              Signer Name
            </span>
            <input
              type="text"
              className="input"
              style={{ minHeight: 36, fontSize: 13 }}
              placeholder={defaultName || roleLabel}
              value={signerName}
              onChange={(e) => setSignerName(e.target.value)}
            />
          </label>

          <div style={{ position: "relative" }}>
            <canvas
              ref={canvasRef}
              className="sig-canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            />
            {!hasStroke && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 12,
                  color: "var(--ink-muted)",
                  pointerEvents: "none",
                  padding: "0 12px",
                  textAlign: "center",
                }}
              >
                Sign here with finger or stylus
              </div>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", gap: 4 }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={handleClear}>
                Clear
              </button>
              {existingSignature && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
                  Cancel
                </button>
              )}
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!hasStroke || saving}
              onClick={handleSaveSignature}
            >
              <Icon n="check" s={14} />
              {saving ? "Saving..." : `Save ${signerRole === "Customer" ? "Homeowner" : "Consultant"}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function SignHandoffView({
  visitId,
  user,
  snapshot,
  isEmbedded = Boolean(INITIAL_CONFIG.embed),
  offlineCount = 0,
  syncingOffline = false,
  onSyncOffline,
  onUpdateVisit,
  onSaveSignatures,
  onDeleteSignature,
  onToast,
  onFinalized,
  onOpenFollowUp,
}) {
  const meta = snapshot?.meta || {};
  const visit = snapshot?.visit || {};
  const summary = visit.summary || {};
  const checklist = snapshot?.checklist || {};
  const signatures = snapshot?.signatures || [];
  const pendingPhotos = snapshot?.pendingPhotos || [];

  const [customerName, setCustomerName] = useState(meta.customerName || "");
  const [siteAddress, setSiteAddress] = useState(meta.siteAddress || "");
  const [customerPhone, setCustomerPhone] = useState(meta.customerPhone || "");
  const [plannerNote, setPlannerNote] = useState(meta.plannerNote || "");
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [savingSig, setSavingSig] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [downloadingMd, setDownloadingMd] = useState(false);

  useEffect(() => {
    setCustomerName(meta.customerName || "");
    setSiteAddress(meta.siteAddress || "");
    setCustomerPhone(meta.customerPhone || "");
    setPlannerNote(meta.plannerNote || "");
  }, [visitId, meta.customerName, meta.siteAddress, meta.customerPhone, meta.plannerNote]);

  const { userSigItems, customerSigItems } = useMemo(() => {
    const userItems = [];
    const custItems = [];
    for (const blk of checklist.blocks || []) {
      for (const seg of blk.segments || []) {
        for (const it of seg.items || []) {
          if (it.type !== "Signature") continue;
          if (it.signingPersonType === "Customer") custItems.push(it);
          else userItems.push(it);
        }
      }
    }
    return { userSigItems: userItems, customerSigItems: custItems };
  }, [checklist]);

  const userSig = useMemo(() => {
    const ids = new Set(userSigItems.map((i) => i.id));
    return signatures.find((s) => ids.has(s.itemId) || s.signerRole === "User") || null;
  }, [signatures, userSigItems]);

  const customerSig = useMemo(() => {
    const ids = new Set(customerSigItems.map((i) => i.id));
    return signatures.find((s) => ids.has(s.itemId) || s.signerRole === "Customer") || null;
  }, [signatures, customerSigItems]);

  const analyzedPhotos = pendingPhotos.filter((p) => p.analyzed).length;
  const sigRolesDone = Number(Boolean(userSig)) + Number(Boolean(customerSig));
  const completionPct = Math.round((summary.completionRate || 0) * 100);
  const openRisks = (summary.highFlagsCount || 0) + (summary.conflictCount || 0);
  const isFinalized = meta.status === "finalized";
  const noteDirty = plannerNote.trim() !== (meta.plannerNote || "").trim();

  async function handleSaveMeta(e) {
    e.preventDefault();
    setSavingMeta(true);
    try {
      await onUpdateVisit?.({
        customerName: customerName.trim() || undefined,
        siteAddress: siteAddress.trim() || undefined,
        customerPhone: customerPhone.trim() || undefined,
      });
      onToast?.("Site details updated", "ok");
      setEditMetaOpen(false);
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleSavePlannerNote() {
    setSavingNote(true);
    try {
      await onUpdateVisit?.({ plannerNote: plannerNote.trim() });
      onToast?.("Planner note saved", "ok");
    } finally {
      setSavingNote(false);
    }
  }

  async function handlePersistSignatures(entries) {
    setSavingSig(true);
    try {
      await onSaveSignatures?.(entries);
    } finally {
      setSavingSig(false);
    }
  }

  async function handleRemoveSignatures(itemIds) {
    setSavingSig(true);
    try {
      for (const itemId of itemIds) {
        await onDeleteSignature?.(itemId);
      }
    } finally {
      setSavingSig(false);
    }
  }

  async function handleToggleFinalize() {
    setFinalizing(true);
    try {
      const nextStatus = isFinalized ? "active" : "finalized";
      const patch = { status: nextStatus };
      if (noteDirty || nextStatus === "finalized") {
        patch.plannerNote = plannerNote.trim();
      }
      await onUpdateVisit?.(patch);
      if (nextStatus === "finalized") {
        onToast?.("Visit finalized & sent to planning", "ok");
        onFinalized?.();
      } else {
        onToast?.("Visit reopened for live edits", "ok");
      }
    } catch (err) {
      onToast?.(err?.message || "Could not update visit status", "bad");
    } finally {
      setFinalizing(false);
    }
  }

  async function handleDownloadMarkdown() {
    if (!visitId) return;
    setDownloadingMd(true);
    try {
      const base = (INITIAL_CONFIG?.base || "").replace(/\/+$/, "");
      const headers = {};
      const tok = getSessionToken?.();
      if (tok) headers.Authorization = `Bearer ${tok}`;
      else headers["x-user-id"] = user || "anna";
      const res = await fetch(
        `${base}/api/visits/${encodeURIComponent(visitId)}/export?format=markdown`,
        { headers },
      );
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `site-visit-${visitId.slice(0, 8)}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onToast?.("Markdown handoff downloaded", "ok");
    } catch (err) {
      onToast?.(err?.message || "Could not download Markdown export", "bad");
    } finally {
      setDownloadingMd(false);
    }
  }

  async function handleCopyVisitLink() {
    const url = `${window.location.origin}/onsite/?visit=${encodeURIComponent(visitId)}`;
    try {
      await navigator.clipboard.writeText(url);
      onToast?.("Visit link copied", "ok");
    } catch {
      onToast?.(url, "warn");
    }
  }

  const dashboardHref = `/dashboard/?visit=${encodeURIComponent(visitId || "")}&user=${encodeURIComponent(user || "anna")}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Calm Quote-Readiness Summary Card */}
      <section className="handoff-hero">
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 16, lineHeight: 1.25 }}>Quote Readiness &amp; Handoff</h2>
            <div
              style={{
                fontSize: 12,
                color: "var(--ink-muted)",
                marginTop: 2,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {[meta.customerName, meta.siteAddress].filter(Boolean).join(" · ") ||
                "Confirm details, collect signatures, and send to planning."}
            </div>
          </div>
          <span className={"badge " + (isFinalized ? "badge-ok" : "badge-info")}>
            {isFinalized ? "Finalized" : "Active"}
          </span>
        </div>

        <div className="handoff-kpis">
          <div className="handoff-kpi">
            <span style={{ fontSize: 11, color: "var(--ink-muted)", fontWeight: 500 }}>Completion</span>
            <strong className="mono" style={{ fontSize: 18, color: "var(--ink)" }}>
              {completionPct}%
            </strong>
          </div>
          <div className="handoff-kpi">
            <span style={{ fontSize: 11, color: "var(--ink-muted)", fontWeight: 500 }}>Risks / Conflicts</span>
            <strong
              className="mono"
              style={{ fontSize: 18, color: openRisks > 0 ? "var(--bad-ink)" : "var(--ok-ink)" }}
            >
              {summary.highFlagsCount || 0} / {summary.conflictCount || 0}
            </strong>
          </div>
          <div className="handoff-kpi">
            <span style={{ fontSize: 11, color: "var(--ink-muted)", fontWeight: 500 }}>Photos Analyzed</span>
            <strong className="mono" style={{ fontSize: 18, color: "var(--ink)" }}>
              {analyzedPhotos}/{pendingPhotos.length}
            </strong>
          </div>
          <div className="handoff-kpi">
            <span style={{ fontSize: 11, color: "var(--ink-muted)", fontWeight: 500 }}>Signatures</span>
            <strong
              className="mono"
              style={{ fontSize: 18, color: sigRolesDone === 2 ? "var(--ok-ink)" : "var(--warn-ink)" }}
            >
              {sigRolesDone}/2
            </strong>
          </div>
        </div>

        {/* Collapsible Site Metadata Row */}
        <div style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ width: "100%", justifyContent: "space-between", padding: "0 4px" }}
            aria-expanded={editMetaOpen}
            onClick={() => setEditMetaOpen((v) => !v)}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--ink-secondary)" }}>
              <Icon n="pin" s={14} /> Edit Customer &amp; Site Details
            </span>
            <Icon n={editMetaOpen ? "chevronDown" : "chevronRight"} s={14} />
          </button>

          {editMetaOpen && (
            <form
              onSubmit={handleSaveMeta}
              style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>Customer Name</span>
                <input
                  type="text"
                  className="input"
                  style={{ minHeight: 36, fontSize: 13 }}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>Site Address</span>
                <input
                  type="text"
                  className="input"
                  style={{ minHeight: 36, fontSize: 13 }}
                  value={siteAddress}
                  onChange={(e) => setSiteAddress(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>Phone</span>
                <input
                  type="tel"
                  className="input"
                  style={{ minHeight: 36, fontSize: 13 }}
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                />
              </label>
              <button type="submit" className="btn btn-sm" style={{ alignSelf: "flex-end" }} disabled={savingMeta}>
                <Icon n="check" s={13} />
                {savingMeta ? "Saving..." : "Save Details"}
              </button>
            </form>
          )}
        </div>
      </section>

      {/* Offline Queue Safety Check */}
      {offlineCount > 0 && (
        <div className="banner warn" role="alert" style={{ flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            <Icon n="alert" s={16} />
            <div>
              <strong>
                {offlineCount} pending capture{offlineCount === 1 ? "" : "s"} in offline queue
              </strong>
              <div style={{ fontSize: 12 }}>
                Sync pending captures before sending to planning.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ width: "100%" }}
            disabled={syncingOffline}
            onClick={() => onSyncOffline?.()}
          >
            <Icon n="refresh" s={14} />
            {syncingOffline ? "Syncing..." : "Sync Pending Captures Now"}
          </button>
        </div>
      )}

      {/* Planner Note */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 13.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Icon n="fileText" s={15} /> Planner Handoff Note
          </span>
          {noteDirty && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={savingNote}
              onClick={handleSavePlannerNote}
            >
              <Icon n="check" s={13} />
              {savingNote ? "Saving..." : "Save Note"}
            </button>
          )}
        </div>
        <textarea
          rows={3}
          className="textarea"
          placeholder="Site constraints, quote assumptions, or special requests for the planner..."
          value={plannerNote}
          onChange={(e) => setPlannerNote(e.target.value)}
        />
      </section>

      {/* Dual Signature Pads — Single-Column Full-Width Smartphone Canvases */}
      <div className="sig-grid">
        <SignaturePadCard
          roleLabel="Consultant Signature"
          signerRole="User"
          defaultName={user || "Consultant"}
          items={userSigItems}
          existingSignature={userSig}
          saving={savingSig}
          onSave={handlePersistSignatures}
          onDelete={handleRemoveSignatures}
        />

        <SignaturePadCard
          roleLabel="Homeowner Signature"
          signerRole="Customer"
          defaultName={meta.customerName || "Homeowner"}
          items={customerSigItems}
          existingSignature={customerSig}
          saving={savingSig}
          onSave={handlePersistSignatures}
          onDelete={handleRemoveSignatures}
        />
      </div>

      {/* Primary Sign & Send to Planning CTA + Secondary Handoff Links */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <button
          type="button"
          className={"btn " + (isFinalized ? "" : "btn-primary")}
          style={{ width: "100%" }}
          disabled={finalizing}
          onClick={handleToggleFinalize}
        >
          <Icon n={isFinalized ? "refresh" : "send"} s={15} />
          {finalizing
            ? "Sending..."
            : isFinalized
              ? "Reopen Visit for Edits"
              : "Sign & Send to Planning"}
        </button>

        <a
          href={dashboardHref}
          target={isEmbedded ? "_top" : undefined}
          className={"btn " + (isFinalized ? "btn-primary" : "")}
          style={{ width: "100%", textDecoration: "none" }}
        >
          Open Post-Interview Dashboard <Icon n="chevronRight" s={15} />
        </a>

        <div
          style={{
            display: "flex",
            gap: 6,
            flexWrap: "wrap",
            justifyContent: "space-between",
            borderTop: "1px solid var(--line)",
            paddingTop: 8,
          }}
        >
          {onOpenFollowUp && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onOpenFollowUp()}
            >
              <Icon n="link" s={13} /> Magic Link
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={downloadingMd}
            onClick={handleDownloadMarkdown}
          >
            <Icon n="fileText" s={13} />
            {downloadingMd ? "Exporting..." : "Markdown"}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleCopyVisitLink}>
            <Icon n="copy" s={13} /> Copy Link
          </button>
        </div>
      </section>
    </div>
  );
}
