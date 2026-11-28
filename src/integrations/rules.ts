import type {
  ChecklistItemResult,
  FlagLevel,
  PhotoAnalysis,
  PlannerFlag,
} from "../../shared/contract.types.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";

const LEVEL_RANK: Record<FlagLevel, number> = { high: 0, medium: 1, low: 2 };

/**
 * Deterministic domain-rule engine (Person 2):
 * Computes cost-impact flags on read from photo hazards, item conflicts, and quality checks.
 * Sorted high -> medium -> low so "readyForQuote" = zero open high flags.
 */
export function evaluateOverlookedRules(opts: {
  items: Record<string, ChecklistItemResult>;
  photos: Record<string, PhotoAnalysis>;
  facts: ExtractedFact[];
}): PlannerFlag[] {
  void opts.facts;
  const flags: PlannerFlag[] = [];

  for (const photo of Object.values(opts.photos)) {
    if (photo.hazardsDetected.includes("outdated_meter_cabinet_screw_fuses")) {
      flags.push({
        id: `flag-meter-cabinet-${photo.file}`,
        level: "high",
        category: "overlooked",
        title: "Old meter cabinet (screw fuses / no spare field)",
        text: "Meter cabinet likely requires replacement before PV or heat pump grid connection.",
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: "Include meter cabinet replacement in initial customer offer.",
        resolved: false,
      });
    }

    if (photo.hazardsDetected.includes("possible_asbestos_roof")) {
      flags.push({
        id: `flag-asbestos-${photo.file}`,
        level: "high",
        category: "hazard",
        title: "Possible asbestos corrugated fibre-cement roof",
        text: "Mounting PV on asbestos-containing roofs is restricted and requires specialist remediation.",
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: "Verify roof material before planning PV installation.",
        resolved: false,
      });
    }

    if (!photo.qualityOk && photo.qualityIssues.length > 0) {
      flags.push({
        id: `flag-quality-${photo.file}`,
        level: "low",
        category: "photo_quality",
        title: `Photo quality issue (${photo.qualityIssues.join(", ")})`,
        text: `${photo.file} has quality issues that may obscure key details.`,
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file }],
        recommendedAction: "Retake or request a clearer photo from a second angle.",
        resolved: false,
      });
    }
  }

  for (const item of Object.values(opts.items)) {
    if (item.status === "conflict") {
      flags.push({
        id: `flag-conflict-${item.itemId}`,
        level: "medium",
        category: "conflict",
        title: `Conflict on "${item.title}"`,
        text: item.note ?? "Photo and transcript sources disagree on this field.",
        relatedItemIds: [item.itemId],
        evidence: item.evidence,
        recommendedAction: "Review photo vs. transcript quote and confirm correct value.",
        resolved: false,
      });
    }
  }

  // TODO (Person 2): Add rules for missing house connection box (HAK), narrow boiler room passage,
  // and missing heating nameplate.
  return flags.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}
