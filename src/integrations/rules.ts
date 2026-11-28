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

    if (photo.hazardsDetected.includes("electrical_capacity_issue")) {
      flags.push({
        id: `flag-electrical-capacity-${photo.file}`,
        level: "high",
        category: "overlooked",
        title: "Meter cabinet space / electrical capacity limitation",
        text: "Meter cabinet lacks spare space or modern main switch; replacement or upgrade likely required.",
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: "Verify free meter bays and main fuse capacity; quote cabinet upgrade if needed.",
        resolved: false,
      });
    }

    if (photo.hazardsDetected.includes("existing_oil_heating_or_tank")) {
      flags.push({
        id: `flag-oil-tank-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Existing oil heating system / oil tanks present",
        text: "Oil boiler and storage tanks require decommissioning and specialist disposal before heat pump installation.",
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: "Include oil tank decommissioning and disposal in the offer.",
        resolved: false,
      });
    }

    if (photo.hazardsDetected.includes("existing_solar_thermal")) {
      flags.push({
        id: `flag-solar-thermal-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Existing solar thermal collectors on roof",
        text: "Existing solar thermal collectors reduce usable PV roof area and affect roof layout.",
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: "Confirm whether to keep or remove existing solar thermal collectors.",
        resolved: false,
      });
    }

    if (photo.hazardsDetected.includes("shading_obstacles")) {
      flags.push({
        id: `flag-shading-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Potential roof shading obstacles visible",
        text: "Trees, dormers, chimneys, or adjacent buildings may cast shade on the PV array.",
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: "Verify shading impact in PV layout planner and consider optimizers if needed.",
        resolved: false,
      });
    }

    if (photo.hazardsDetected.includes("access_clearance_issue")) {
      flags.push({
        id: `flag-access-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Access or scaffolding clearance concern",
        text: "Sloped terrain, vegetation, conservatory, or tight doorways may complicate scaffolding or indoor unit delivery.",
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: "Verify scaffolding setup and indoor delivery path dimensions.",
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

  // Flag missing house connection box (HAK / service connection box) when checklist includes it
  for (const item of Object.values(opts.items)) {
    const lowTitle = item.title.toLowerCase();
    if (
      item.itemType === "Image" &&
      item.status === "missing" &&
      (lowTitle.includes("service connection box") || lowTitle.includes("house connection box"))
    ) {
      flags.push({
        id: `flag-missing-hak-${item.itemId}`,
        level: "high",
        category: "missing_info",
        title: "Missing photo of house connection box (HAK / service connection box)",
        text: "No photo of the service connection box (HAK) to verify main fuse rating before PV/heat pump connection.",
        relatedItemIds: [item.itemId],
        evidence: [],
        recommendedAction: "Request a clear photo of the service connection box and main fuse rating.",
        resolved: false,
      });
    }
  }

  return flags.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}
