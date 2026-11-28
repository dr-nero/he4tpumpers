import { Router } from "express";
import { z } from "zod";
import type {
  ChecklistItemResult,
  EvidenceRef,
  PlannerFlag,
  SiteVisitCopilotResponse,
} from "../../shared/contract.types.js";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { notFound } from "../errors.js";
import { estimateFlagCostEur } from "../integrations/clickhouse.js";
import { buildVisitResponse } from "../visits/build.js";
import { exampleChecklist } from "../visits/checklist.js";
import { VisitId } from "../visits/schemas.js";

const ExportQuerySchema = z.object({
  format: z.enum(["json", "markdown"]).default("json"),
});

export interface OverrideAuditEntry {
  itemId: string;
  title: string;
  value: unknown;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

export interface FlagResolutionAuditEntry {
  flagId: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

export interface EstimatedRiskEur {
  openMinEur: number;
  openMaxEur: number;
  preventedMinEur: number;
  preventedMaxEur: number;
}

function toIsoString(val: string | Date): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function formatEurRange(minEur: number, maxEur: number): string {
  return `€${minEur.toLocaleString("en-US")}–€${maxEur.toLocaleString("en-US")}`;
}

function formatItemValue(item: ChecklistItemResult): string {
  const v = item.displayValue ?? item.value;
  if (v === null || v === undefined || v === "") return "_(empty)_";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.length > 0 ? v.join(", ") : "_(none)_";
  const files = Object.values(v).flat();
  return files.length > 0 ? files.join(", ") : "_(no photos)_";
}

function formatEvidence(ref: EvidenceRef): string {
  switch (ref.type) {
    case "photo":
      return `Photo \`${ref.file}\`${ref.caption ? ` — ${ref.caption}` : ""}`;
    case "transcript":
      return `Transcript [${Math.round(ref.timeSeconds)}s, ${ref.speaker}]: "${ref.quote}"`;
    case "voice_note":
      return `Voice note \`${ref.file}\`: "${ref.quote}"`;
    case "external_rule":
      return `[${ref.title}](${ref.url}) — ${ref.snippet}`;
  }
}

function computeEstimatedRiskEur(
  flags: PlannerFlag[],
  flagResolutions: FlagResolutionAuditEntry[],
): EstimatedRiskEur {
  let openMinEur = 0;
  let openMaxEur = 0;
  let preventedMinEur = 0;
  let preventedMaxEur = 0;

  const countedResolvedIds = new Set<string>();
  for (const flag of flags) {
    const band = estimateFlagCostEur(flag);
    if (flag.resolved) {
      preventedMinEur += band.minEur;
      preventedMaxEur += band.maxEur;
      countedResolvedIds.add(flag.id);
    } else {
      openMinEur += band.minEur;
      openMaxEur += band.maxEur;
    }
  }

  // Include resolved flags whose underlying item override cleared the dynamic flag on read.
  for (const res of flagResolutions) {
    if (!countedResolvedIds.has(res.flagId)) {
      const band = estimateFlagCostEur(res.flagId);
      preventedMinEur += band.minEur;
      preventedMaxEur += band.maxEur;
      countedResolvedIds.add(res.flagId);
    }
  }

  return { openMinEur, openMaxEur, preventedMinEur, preventedMaxEur };
}

function renderMarkdownHandoff(params: {
  visit: SiteVisitCopilotResponse;
  estimatedRiskEur: EstimatedRiskEur;
  overrideHistory: OverrideAuditEntry[];
  flagResolutionHistory: FlagResolutionAuditEntry[];
  exportedAt: string;
}): string {
  const { visit, estimatedRiskEur, overrideHistory, flagResolutionHistory, exportedAt } = params;
  const lines: string[] = [];

  lines.push(`# Site Visit Planner Handoff: ${visit.checklistName}`);
  lines.push("");
  lines.push("## Executive Quote-Readiness Summary");
  lines.push("");
  lines.push(`- **Visit ID**: \`${visit.visitId}\``);
  lines.push(`- **Checklist Type**: \`${visit.checklistType}\``);
  lines.push(`- **Processing Status**: \`${visit.processingStatus}\``);
  lines.push(
    `- **Quote Readiness**: ${visit.summary.readyForQuote ? "**READY FOR QUOTE**" : "**BLOCKED — Open High-Severity Flags**"}`,
  );
  lines.push(
    `- **Completion**: ${Math.round(visit.summary.completionRate * 100)}% (${visit.summary.filledCount} filled, ${visit.summary.missingCount} missing, ${visit.summary.conflictCount} conflicts, ${visit.summary.needsHumanCount} needs human)`,
  );
  lines.push(`- **Open High Flags**: ${visit.summary.highFlagsCount}`);
  lines.push(
    `- **Open Surprise Risk**: ${formatEurRange(estimatedRiskEur.openMinEur, estimatedRiskEur.openMaxEur)}`,
  );
  lines.push(
    `- **Prevented Surprise Cost**: ${formatEurRange(estimatedRiskEur.preventedMinEur, estimatedRiskEur.preventedMaxEur)}`,
  );
  lines.push(`- **Exported At**: ${exportedAt}`);
  lines.push("");

  const openFlags = visit.flags.filter((f) => !f.resolved);
  const resolvedFlags = visit.flags.filter((f) => f.resolved);

  lines.push("## Risk Flags");
  lines.push("");
  lines.push(`### Open Flags (${openFlags.length})`);
  lines.push("");
  if (openFlags.length === 0) {
    lines.push("_No open risk flags._");
  } else {
    for (const f of openFlags) {
      const band = estimateFlagCostEur(f);
      lines.push(
        `- **[${f.level.toUpperCase()}] ${f.title}** (\`${f.id}\`, est. ${formatEurRange(band.minEur, band.maxEur)})`,
      );
      lines.push(`  - ${f.text}`);
      if (f.recommendedAction) lines.push(`  - *Recommended action*: ${f.recommendedAction}`);
      for (const ev of f.evidence) {
        lines.push(`  - *Citation*: ${formatEvidence(ev)}`);
      }
    }
  }
  lines.push("");

  lines.push(`### Resolved Flags (${Math.max(resolvedFlags.length, flagResolutionHistory.length)})`);
  lines.push("");
  if (resolvedFlags.length === 0 && flagResolutionHistory.length === 0) {
    lines.push("_No resolved flags yet._");
  } else {
    const shownIds = new Set<string>();
    for (const f of resolvedFlags) {
      shownIds.add(f.id);
      lines.push(
        `- **[RESOLVED] ${f.title}** (\`${f.id}\`)${f.resolutionNote ? ` — Note: ${f.resolutionNote}` : ""}`,
      );
    }
    for (const r of flagResolutionHistory) {
      if (shownIds.has(r.flagId)) continue;
      lines.push(
        `- **[RESOLVED] \`${r.flagId}\`** (by \`${r.createdBy}\` at ${r.createdAt})${r.note ? ` — Note: ${r.note}` : ""}`,
      );
    }
  }
  lines.push("");

  const notableItems = Object.values(visit.items).filter(
    (it) => it.status === "filled" || it.status === "conflict" || it.userOverridden,
  );
  lines.push(`## Filled & Reviewed Checklist Items (${notableItems.length})`);
  lines.push("");
  if (notableItems.length === 0) {
    lines.push("_No filled items yet._");
  } else {
    for (const item of notableItems) {
      const badge = item.userOverridden ? " *(human override)*" : "";
      lines.push(
        `- **${item.title}** (\`${item.itemId}\`, status: \`${item.status}\`${badge}): ${formatItemValue(item)}`,
      );
      if (item.note) lines.push(`  - *Note*: ${item.note}`);
      for (const ev of item.evidence) {
        lines.push(`  - *Evidence*: ${formatEvidence(ev)}`);
      }
    }
  }
  lines.push("");

  lines.push("## Human Override Audit Log");
  lines.push("");
  if (overrideHistory.length === 0) {
    lines.push("_No manual item overrides recorded._");
  } else {
    for (const entry of overrideHistory) {
      lines.push(
        `- **${entry.createdAt}** — \`${entry.createdBy}\` updated **${entry.title}** (\`${entry.itemId}\`) → \`${JSON.stringify(entry.value)}\`${entry.note ? ` — "${entry.note}"` : ""}`,
      );
    }
  }
  lines.push("");

  return lines.join("\n");
}

export function visitExportRoutes(db: Db) {
  const r = Router();

  r.get("/:id/export", async (req, res) => {
    const parsedId = VisitId.safeParse(req.params.id);
    if (!parsedId.success) throw notFound();
    const visitId = parsedId.data;
    const { format } = ExportQuerySchema.parse(req.query);

    const [visit, overridesRs, resolutionsRs] = await Promise.all([
      buildVisitResponse(db, visitId, exampleChecklist, [env.GEMINI_MODEL_FAST]),
      db.query<{
        item_id: string;
        value: unknown;
        note: string | null;
        created_by: string;
        created_at: string | Date;
      }>(
        `SELECT item_id, value, note, created_by, created_at
         FROM overrides
         WHERE visit_id = $1
         ORDER BY created_at ASC, id ASC`,
        [visitId],
      ),
      db.query<{
        flag_id: string;
        note: string | null;
        created_by: string;
        created_at: string | Date;
      }>(
        `SELECT flag_id, note, created_by, created_at
         FROM flag_resolutions
         WHERE visit_id = $1
         ORDER BY created_at ASC`,
        [visitId],
      ),
    ]);

    if (!visit) throw notFound();

    const overrideHistory: OverrideAuditEntry[] = overridesRs.rows.map((row) => ({
      itemId: row.item_id,
      title: visit.items[row.item_id]?.title ?? exampleChecklist.byId.get(row.item_id)?.title ?? row.item_id,
      value: row.value,
      note: row.note,
      createdBy: row.created_by,
      createdAt: toIsoString(row.created_at),
    }));

    const flagResolutionHistory: FlagResolutionAuditEntry[] = resolutionsRs.rows.map((row) => ({
      flagId: row.flag_id,
      note: row.note,
      createdBy: row.created_by,
      createdAt: toIsoString(row.created_at),
    }));

    const estimatedRiskEur = computeEstimatedRiskEur(visit.flags, flagResolutionHistory);
    const exportedAt = new Date().toISOString();

    if (format === "markdown") {
      const md = renderMarkdownHandoff({
        visit,
        estimatedRiskEur,
        overrideHistory,
        flagResolutionHistory,
        exportedAt,
      });
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.send(md);
      return;
    }

    res.json({
      visit,
      estimatedRiskEur,
      overrideHistory,
      flagResolutionHistory,
      exportedAt,
    });
  });

  return r;
}
