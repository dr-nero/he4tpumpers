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
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(260, Math.round(rect.width || 420));
    const h = 160;
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.scale(ratio, ratio);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = "#0b1d4a";
    }
    setHasStroke(false);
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
      ctx.fillStyle = "#0b1d4a";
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
        <div>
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
                <span style={{ color: "var(--ink-muted)" }}>
                  {" "}
                  · {new Date(existingSignature.signedAt).toLocaleString()}
                </span>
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
              style={{ minHeight: 34, fontSize: 13 }}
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
                }}
              >
                Sign here with finger, stylus, or mouse
              </div>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={handleClear}>
                Clear Pad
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
              {saving ? "Saving..." : `Save ${roleLabel}`}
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
  offlineCount = 0,
  syncingOffline = false,
  onSyncOffline,
  onUpdateVisit,
  onSaveSignatures,
  onDeleteSignature,
  onToast,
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
  const isFinalized = meta.status === "finalized";

  async function handleSaveMeta(e) {
    e.preventDefault();
    setSavingMeta(true);
    try {
      await onUpdateVisit?.({
        customerName: customerName.trim() || undefined,
        siteAddress: siteAddress.trim() || undefined,
        customerPhone: customerPhone.trim() || undefined,
      });
      onToast?.("Site metadata updated", "ok");
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleSavePlannerNote() {
    setSavingNote(true);
    try {
      await onUpdateVisit?.({ plannerNote: plannerNote.trim() });
      onToast?.("Planner handoff note saved", "ok");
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
      await onUpdateVisit?.({ status: nextStatus, plannerNote: plannerNote.trim() });
      onToast?.(
        nextStatus === "finalized"
          ? "Visit finalized — ready for Post-Interview Dashboard"
          : "Visit reopened for live edits",
        "ok",
      );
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
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Hero Summary & KPI Strip */}
      <div className="handoff-hero">
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>Sign &amp; Hand Off to Planner</h2>
            <div style={{ fontSize: 13, color: "#cbd5e1", marginTop: 2 }}>
              Verify site details, capture dual signatures, and open the full dossier in the Post-Interview Dashboard.
            </div>
          </div>
          <span className={"badge " + (isFinalized ? "badge-ok" : "badge-info")}>
            {isFinalized ? "Finalized" : "Active On-Site"}
          </span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
            gap: 10,
          }}
        >
          {[
            { label: "Completion", value: `${completionPct}%` },
            { label: "High Risks", value: summary.highFlagsCount || 0 },
            { label: "Conflicts", value: summary.conflictCount || 0 },
            { label: "Photos Analyzed", value: `${analyzedPhotos}/${pendingPhotos.length}` },
            { label: "Signatures", value: `${sigRolesDone}/2` },
          ].map((kpi) => (
            <div
              key={kpi.label}
              style={{
                background: "rgba(255,255,255,0.09)",
                border: "1px solid rgba(255,255,255,0.14)",
                borderRadius: "var(--r-sm)",
                padding: "9px 11px",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              <span style={{ fontSize: 11, color: "#bfdbfe" }}>{kpi.label}</span>
              <strong className="mono" style={{ fontSize: 18 }}>{kpi.value}</strong>
            </div>
          ))}
        </div>
      </div>

      {/* Offline Queue Safety Check */}
      {offlineCount > 0 && (
        <div
          className="banner warn"
          role="alert"
          style={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            <Icon n="alert" s={17} />
            <div>
              <strong>
                {offlineCount} pending capture{offlineCount === 1 ? "" : "s"} still in offline queue
              </strong>
              <div style={{ fontSize: 12 }}>
                Sync pending captures before finalizing and handing off to the planner.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={syncingOffline}
            onClick={() => onSyncOffline?.()}
          >
            <Icon n="refresh" s={14} />
            {syncingOffline ? "Syncing..." : "Sync Pending Captures Now"}
          </button>
        </div>
      )}

      {/* Visit Metadata Quick-Editor */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontWeight: 700, fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Icon n="pin" s={15} /> Customer &amp; Site Metadata
        </div>
        <form
          onSubmit={handleSaveMeta}
          style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}
        >
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>Customer Name</span>
            <input
              type="text"
              className="input"
              style={{ minHeight: 34 }}
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>Site Address</span>
            <input
              type="text"
              className="input"
              style={{ minHeight: 34 }}
              value={siteAddress}
              onChange={(e) => setSiteAddress(e.target.value)}
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>Phone</span>
            <input
              type="tel"
              className="input"
              style={{ minHeight: 34 }}
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
            />
          </label>
          <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="btn btn-sm" disabled={savingMeta}>
              <Icon n="check" s={14} />
              {savingMeta ? "Saving..." : "Save Site Details"}
            </button>
          </div>
        </form>
      </section>

      {/* Planner Note */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontWeight: 700, fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Icon n="fileText" s={15} /> Planner Handoff Note
        </div>
        <textarea
          rows={3}
          className="textarea"
          placeholder="Key site constraints, quote assumptions, or customer requests for the office planner..."
          value={plannerNote}
          onChange={(e) => setPlannerNote(e.target.value)}
        />
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={savingNote}
            onClick={handleSavePlannerNote}
          >
            <Icon n="check" s={14} />
            {savingNote ? "Saving..." : "Save Planner Note"}
          </button>
        </div>
      </section>

      {/* Dual Signature Pads */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(270px, 1fr))", gap: 14 }}>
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

      {/* Finalize & Post-Interview Dashboard Handoff */}
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            className={"btn " + (isFinalized ? "" : "btn-navy")}
            disabled={finalizing}
            onClick={handleToggleFinalize}
          >
            <Icon n={isFinalized ? "refresh" : "shield"} s={15} />
            {finalizing ? "Updating..." : isFinalized ? "Reopen Visit" : "Finalize Visit"}
          </button>

          <a href={dashboardHref} className="btn btn-primary" style={{ textDecoration: "none" }}>
            Open in Post-Interview Dashboard <Icon n="chevronRight" s={16} />
          </a>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--line)", paddingTop: 10 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={downloadingMd}
            onClick={handleDownloadMarkdown}
          >
            <Icon n="fileText" s={14} />
            {downloadingMd ? "Exporting..." : "Download Markdown Handoff"}
          </button>

          <button type="button" className="btn btn-ghost btn-sm" onClick={handleCopyVisitLink}>
            <Icon n="copy" s={14} /> Copy Visit Link
          </button>
        </div>
      </section>
    </div>
  );
}
