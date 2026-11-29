import React, { useEffect, useState } from "react";
import { Icon } from "../icons.jsx";

function fmtExpiry(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString([], {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function FollowUpSheet({
  open,
  visitId,
  meta,
  guidance,
  uploadLinks = [],
  initialPrompt = "",
  api,
  onRefresh,
  onToast,
  onClose,
}) {
  const [requestedInfo, setRequestedInfo] = useState("");
  const [toPhoneNumber, setToPhoneNumber] = useState("");
  const [maxFiles, setMaxFiles] = useState(5);
  const [ttlHours, setTtlHours] = useState(48);
  const [busy, setBusy] = useState(false);
  const [revokingId, setRevokingId] = useState(null);
  const [createdLink, setCreatedLink] = useState(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
    setCopied(false);
    setToPhoneNumber(meta?.customerPhone || "");

    if (initialPrompt) {
      setRequestedInfo(initialPrompt);
    } else {
      const missing = (guidance?.missingPhotos || [])
        .slice(0, 3)
        .map((m) => m.slotTitle || m.title)
        .filter(Boolean);
      setRequestedInfo(
        missing.length > 0
          ? `Please send clear photos of: ${missing.join("; ")}`
          : "Please upload clear photos of the house connection box (HAK) and meter cabinet.",
      );
    }
  }, [open, initialPrompt, meta?.customerPhone, guidance?.missingPhotos]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  async function handleGenerate(e) {
    e.preventDefault();
    if (!visitId) return;
    setBusy(true);
    setErrorMsg("");
    setCopied(false);
    try {
      const payload = {
        requestedInfo: requestedInfo.trim() || undefined,
        maxFiles: Math.max(1, Math.min(20, Number(maxFiles) || 5)),
        ttlHours: Math.max(1, Math.min(168, Number(ttlHours) || 48)),
        ...(toPhoneNumber.trim() ? { toPhoneNumber: toPhoneNumber.trim() } : {}),
        baseUrl: window.location.origin,
      };
      const res = await api.createUploadLink(visitId, payload);
      setCreatedLink(res);
      onToast?.(
        res?.sms?.sent
          ? "Magic upload link created & SMS dispatched via Vonage"
          : "Magic upload link created",
        "ok",
      );
      await onRefresh?.();
    } catch (err) {
      setErrorMsg(err?.message || "Failed to generate upload link");
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy(url) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      onToast?.("Upload link copied to clipboard", "ok");
      setTimeout(() => setCopied(false), 2500);
    } catch {
      onToast?.("Copy failed — select and copy the URL manually", "warn");
    }
  }

  async function handleRevoke(tokenId) {
    if (!visitId || !tokenId) return;
    setRevokingId(tokenId);
    setErrorMsg("");
    try {
      await api.revokeUploadLink(visitId, tokenId);
      onToast?.("Upload link revoked", "ok");
      if (createdLink?.tokenId === tokenId) setCreatedLink(null);
      await onRefresh?.();
    } catch (err) {
      setErrorMsg(err?.message || "Could not revoke upload link");
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="followup-sheet-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="modal-panel" style={{ maxWidth: 600 }}>
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
            padding: "16px 18px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: "var(--primary-soft)",
                color: "var(--primary-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon n="link" s={18} />
            </span>
            <div>
              <h2 id="followup-sheet-title" style={{ margin: 0, fontSize: 16 }}>
                Homeowner Magic-Link Upload &amp; SMS
              </h2>
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                Let the homeowner upload missing photos straight into this visit with no login.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn ghost"
            aria-label="Close magic link sheet"
            onClick={() => onClose?.()}
          >
            <Icon n="x" s={18} />
          </button>
        </div>

        <div
          style={{
            padding: "16px 18px",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          <form onSubmit={handleGenerate} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                Requested Missing Photos / Instructions
              </span>
              <textarea
                rows={2}
                className="textarea"
                style={{ minHeight: 64 }}
                value={requestedInfo}
                onChange={(e) => setRequestedInfo(e.target.value)}
                placeholder="e.g. Close-up photo of house connection box (HAK) and main fuse rating"
              />
            </label>

            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.5fr) 92px 100px", gap: 10 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  Phone <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>(optional SMS)</span>
                </span>
                <input
                  type="tel"
                  className="input"
                  placeholder="+49 170 1234567"
                  value={toPhoneNumber}
                  onChange={(e) => setToPhoneNumber(e.target.value)}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  Max Files
                </span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  className="input mono"
                  value={maxFiles}
                  onChange={(e) => setMaxFiles(Number(e.target.value))}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  TTL (hrs)
                </span>
                <input
                  type="number"
                  min={1}
                  max={168}
                  className="input mono"
                  value={ttlHours}
                  onChange={(e) => setTtlHours(Number(e.target.value))}
                />
              </label>
            </div>

            {errorMsg && <div className="banner bad">{errorMsg}</div>}

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Icon n="send" s={15} />
                {busy
                  ? "Generating..."
                  : toPhoneNumber.trim()
                    ? "Generate Link & Send SMS"
                    : "Generate Upload Link"}
              </button>
            </div>
          </form>

          {createdLink?.uploadUrl && (
            <div className="banner ok" style={{ flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 700 }}>
                <Icon n="checkCircle" s={16} /> Live Homeowner Upload Link Ready
              </div>

              <div style={{ display: "flex", gap: 6, width: "100%", flexWrap: "wrap" }}>
                <input
                  type="text"
                  readOnly
                  className="input mono"
                  style={{ flex: 1, minHeight: 34, fontSize: 12, background: "#fff" }}
                  value={createdLink.uploadUrl}
                  onFocus={(e) => e.target.select()}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => handleCopy(createdLink.uploadUrl)}
                >
                  <Icon n={copied ? "check" : "copy"} s={14} /> {copied ? "Copied" : "Copy Link"}
                </button>
                <a
                  href={createdLink.uploadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm"
                >
                  <Icon n="external" s={14} /> Open Preview
                </a>
              </div>

              {createdLink.sms && (
                <div className="card" style={{ width: "100%", padding: 10, display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className={"badge " + (createdLink.sms.sent ? "badge-ok" : "badge-info")}>
                      {createdLink.sms.sent
                        ? `SMS Sent (${createdLink.sms.provider || "Vonage"})`
                        : "SMS Dry-Run Preview"}
                    </span>
                    {createdLink.sms.to && <span className="mono" style={{ fontSize: 11.5 }}>{createdLink.sms.to}</span>}
                  </div>
                  {(createdLink.sms.body || createdLink.sms.preview || createdLink.sms.message) && (
                    <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                      {createdLink.sms.body || createdLink.sms.preview || createdLink.sms.message}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Active Upload Links */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <strong style={{ fontSize: 13 }}>Active Upload Links</strong>
              <span className="badge badge-mute mono">{uploadLinks.length}</span>
            </div>

            {uploadLinks.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--ink-muted)", fontStyle: "italic" }}>
                No active magic upload links for this visit yet.
              </div>
            ) : (
              uploadLinks.map((lnk) => (
                <div
                  key={lnk.id}
                  className="card-subtle"
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{lnk.requestedInfo}</div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-muted)", display: "flex", flexWrap: "wrap", gap: 6 }}>
                      <span className="mono">
                        {lnk.filesUploaded ?? 0}/{lnk.maxFiles ?? 5} uploaded
                      </span>
                      <span>·</span>
                      <span>Expires {fmtExpiry(lnk.expiresAt)}</span>
                      {lnk.toPhone && (
                        <>
                          <span>·</span>
                          <span className="mono">{lnk.toPhone}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={revokingId === lnk.id}
                    onClick={() => handleRevoke(lnk.id)}
                  >
                    <Icon n="trash" s={14} />
                    {revokingId === lnk.id ? "Revoking..." : "Revoke"}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
