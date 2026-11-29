import React, { useState, useEffect } from "react";
import { Icon } from "../icons.jsx";
import { cx, valueToDisplay, estimateCostExposure } from "../utils.js";

export function HandoffView({
  dossier,
  visit,
  audit,
  index,
  provStats,
  prefillMissing,
  onSendSms,
  onSelectItemAndGo,
  busy,
}) {
  const missingFlags = (visit?.flags || []).filter((f) => f.category === "missing_info" && !f.resolved);
  const openHigh = (visit?.flags || []).filter((f) => f.level === "high" && !f.resolved);
  const signatures = Object.values(visit?.items || {}).filter((i) => i.itemType === "Signature");

  const [phone, setPhone] = useState(dossier?.meta?.phone || "+491701234567");
  const [summaryText, setSummaryText] = useState("");
  const [smsResult, setSmsResult] = useState(null);

  useEffect(() => {
    setPhone(dossier?.meta?.phone || "+491701234567");
    setSummaryText(
      prefillMissing ||
        missingFlags.map((f) => f.title).slice(0, 3).join("; ") ||
        "Photo of closed service connection box (HAK) and main fuse rating",
    );
    setSmsResult(null);
  }, [dossier?.id, prefillMissing]);

  const handleSend = async () => {
    const res = await onSendSms({ toPhoneNumber: phone.trim(), missingSummary: summaryText.trim() });
    setSmsResult(res);
  };

  const handleExportMarkdown = async () => {
    let md = "";
    if (!dossier?.isDemo) {
      try {
        const res = await fetch(`/api/visits/${encodeURIComponent(visit.visitId)}/export?format=markdown`, {
          headers: { "x-user-id": localStorage.getItem("reonic_dash_user") || "anna" },
        });
        if (res.ok) md = await res.text();
      } catch {
        // fall back to client-generated markdown below
      }
    }
    if (!md) {
      const lines = [
        `# Site Visit Planner Handoff: ${visit.checklistName}`,
        "",
        `- **Visit ID:** \`${visit.visitId}\``,
        `- **Quote Readiness:** ${visit.summary.readyForQuote ? "**READY FOR QUOTE**" : `**BLOCKED (${openHigh.length} High Flags)**`}`,
        `- **Completion:** ${Math.round(visit.summary.completionRate * 100)}% (${visit.summary.filledCount} filled, ${visit.summary.missingCount} missing, ${visit.summary.conflictCount} conflicts)`,
        `- **Evidence Grounding:** ${provStats.groundingRate}% (${provStats.totalPhotos} photos, ${provStats.totalQuotesCited} transcript quotes)`,
        "",
        "## Risk Flags",
        ...(visit.flags || []).map((f) => `- **[${f.resolved ? "RESOLVED" : f.level.toUpperCase()}]** ${f.title} — ${f.text}`),
        "",
        "## Override History",
        ...(audit?.overrides || []).map((o) => `- **${o.createdAt}** (\`${o.createdBy}\`): ${o.itemTitle} → ${o.displayValue}${o.note ? ` — "${o.note}"` : ""}`),
      ];
      md = lines.join("\n");
    }
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reonic-handoff-${visit.visitId}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: "Reonic Site Visit Copilot — Post-Interview Evidence Dossier",
      visit,
      audit,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reonic-dossier-${visit.visitId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const keySpecs = [
    ["Desired PV Size", "6c27d96c-a094-4a04-a792-66b929c22029"],
    ["Roof Tile Type", "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b"],
    ["Roof Pitch", "faf31360-166e-49e0-b2e1-0448c2138fc5"],
    ["Meter Cabinet Replacement", "9e18fc3f-02f8-4064-bc94-9179ee9393de"],
    ["Hot Water Supply", "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a"],
    ["Passage Dimensions", "4de79312-09c1-4786-af04-56ff91d32a12"],
    ["HP Distance to Neighbor", "a2aa5384-bca5-49f5-8528-3055955fa440"],
    ["§ 14a EnWG Grid Fee Option", "5b22bc4f-0c46-4db2-acca-80a4c1ad48a5"],
    ["Project Timeline", "9e6950c6-70b7-4121-acb7-f4a348826585"],
  ];

  const costExposure = estimateCostExposure(visit?.flags);

  return (
    <div className="workspace-full">
      <div style={{ maxWidth: 1180, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        {/* Readiness & Export Header Card */}
        <section className="card" style={{ padding: 20, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
              <span className={cx("readiness-pill", visit.summary.readyForQuote ? "ready" : "blocked")}>
                <Icon n={visit.summary.readyForQuote ? "shieldCheck" : "shieldAlert"} s={15} />
                {visit.summary.readyForQuote ? "READY FOR QUOTE & BOM" : `NOT READY — ${openHigh.length} HIGH BLOCKER${openHigh.length === 1 ? "" : "S"}`}
              </span>
              {costExposure && <span className="badge warn">Open cost risk: {costExposure}</span>}
            </div>
            <h2 style={{ margin: "10px 0 4px", fontSize: 18, fontWeight: 700 }}>
              Post-Interview Offer Handoff &amp; Evidence Package
            </h2>
            <div style={{ fontSize: 13, color: "var(--ink-muted)" }}>
              {provStats.groundingRate}% evidence grounding · {provStats.humanVerifiedCount} human-verified overrides · {provStats.totalPhotos} site photos · {provStats.totalQuotesCited} transcript citations
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn" onClick={() => window.print()}>
              <Icon n="printer" s={14} /> Print Audit PDF
            </button>
            <button className="btn" onClick={handleExportMarkdown}>
              <Icon n="fileText" s={14} /> Export Markdown
            </button>
            <button className="btn primary" onClick={handleExportJson}>
              <Icon n="download" s={14} /> Export Evidence JSON
            </button>
          </div>
        </section>

        <div className="grid-2">
          {/* Homeowner Follow-up via Vonage SMS */}
          <section className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>
                <Icon n="phone" s={16} /> Homeowner Follow-Up Request (Vonage SMS)
              </h3>
              <span className="badge info">POST /request-missing-info</span>
            </div>
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--ink-muted)" }}>
              Avoid a costly second site visit: ask the homeowner directly for any missing photo (such as the closed service connection box / HAK) or unasked question.
            </p>
            <div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)", marginBottom: 4 }}>
                Homeowner Phone Number
              </label>
              <input className="field-input mono" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)", marginBottom: 4 }}>
                Missing Item(s) Summary
              </label>
              <textarea className="field-textarea" rows={2} value={summaryText} onChange={(e) => setSummaryText(e.target.value)} />
            </div>
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-muted)", marginBottom: 4 }}>SMS Message Preview</div>
              <div className="sms-preview">
                “Hi from your Reonic solar &amp; heat pump team! Quick follow-up from today's site visit ({visit.visitId.slice(0, 12)}): could you send us a quick photo/detail for: <b>{summaryText || "…"}</b>? That lets us finalize your accurate quote without a second visit.”
              </div>
            </div>
            <button className="btn primary" disabled={busy || !phone.trim() || !summaryText.trim()} onClick={handleSend}>
              <Icon n="send" s={14} /> Send Follow-Up SMS &amp; Log to History
            </button>
            {smsResult && (
              <div className="decision-box" style={{ background: "var(--ok-soft)", borderColor: "var(--ok-border)" }}>
                <Icon n="checkCircle" s={15} />
                <div style={{ fontSize: 12.5, color: "var(--ok-ink)" }}>
                  <b>{smsResult.sent ? "SMS dispatched via Vonage" : "Dry-run preview logged"}</b> ({smsResult.provider || "vonage"})
                  {smsResult.previewText ? ` — ${smsResult.previewText}` : ""}
                </div>
              </div>
            )}
          </section>

          {/* Offer / BOM Spec Summary with Provenance */}
          <section className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>
                <Icon n="fileText" s={16} /> Quote &amp; BOM Parameters
              </h3>
              <span className="badge mute">Grounded specs</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {keySpecs.map(([label, iid]) => {
                const it = visit.items?.[iid];
                const def = index.itemDefById.get(iid);
                const val = valueToDisplay(it, def);
                return (
                  <button
                    key={iid}
                    type="button"
                    onClick={() => onSelectItemAndGo(iid)}
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
                      padding: "8px 10px", borderRadius: 8, border: "1px solid var(--line)", background: "#fff", textAlign: "left",
                    }}
                  >
                    <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{label}</span>
                    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <b style={{ fontSize: 13 }}>{val || "Missing"}</b>
                      {it?.status === "conflict" ? (
                        <span className="badge bad">Conflict</span>
                      ) : it?.userOverridden ? (
                        <span className="badge ok">Verified</span>
                      ) : it?.evidence?.length ? (
                        <span className="badge ai">{it.evidence.length} src</span>
                      ) : (
                        <span className="badge warn">Open</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Human Signature Compliance Gate */}
        <section className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>
              <Icon n="lock" s={16} /> Human Signature Compliance Gate ({signatures.length} blocks)
            </h3>
            <span className="badge info">Copilot never auto-signs</span>
          </div>
          <div className="grid-3">
            {signatures.map((sig) => {
              const loc = index.itemLocationById.get(sig.itemId);
              const def = index.itemDefById.get(sig.itemId);
              return (
                <div key={sig.itemId} style={{ border: "1px solid var(--line)", borderRadius: 9, padding: "10px 12px", background: "var(--surface-subtle)" }}>
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{loc?.segmentName}</div>
                  <div style={{ fontWeight: 600, fontSize: 13, marginTop: 2 }}>{sig.title}</div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
                    <span className="badge info">{def?.signingPersonType || "Consultant"}</span>
                    <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>Pending sign-off</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
