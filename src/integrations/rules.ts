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
  /** Enables the checklist rules (HAK, hot water tank, passage, missing required items). */
  checklist?: RulesChecklist;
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

  if (opts.checklist) flags.push(...checklistRules(opts.items, opts.checklist));

  return flags.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}

/** The parts of a checklist template the rules need. Items are found by title, so other checklists work too. */
export interface RulesChecklist {
  items: { id: string; type: string; title: string; required: boolean; parts: { id: string; label: string }[] }[];
}

const HAK_TITLE = /service connection box|house connection box/i;
const HOT_WATER_TITLE = /how is hot water supplied/i;
const PASSAGE_TITLE = /narrowest.*passage/i;

/** Rules that need the checklist (required markers, option labels). Rule sources: CONTEXT.md §8, TASK.md. */
function checklistRules(items: Record<string, ChecklistItemResult>, checklist: RulesChecklist): PlannerFlag[] {
  const flags: PlannerFlag[] = [];
  const unanswered = (id: string) => items[id]?.status === "missing" && !items[id]?.userOverridden;

  // HAK (high): heat pump + wallbox draw a lot of current; the main fuse is in the closed service connection box.
  for (const it of checklist.items.filter((i) => i.type === "Image" && HAK_TITLE.test(i.title))) {
    if (!unanswered(it.id)) continue;
    flags.push({
      id: `flag-missing-hak-${it.id}`,
      level: "high",
      category: "missing_info",
      title: "No photo of the service connection box (HAK)",
      text: "The main fuse rating decides whether a heat pump and wallbox can be connected without a grid upgrade.",
      relatedItemIds: [it.id],
      evidence: [],
      recommendedAction: "Ask the homeowner for a photo of the closed house connection box, including the main fuse rating.",
      resolved: false,
    });
  }

  // No hot water storage tank (medium): a heat pump usually needs a new tank.
  for (const it of checklist.items.filter((i) => i.type === "Checkbox" && HOT_WATER_TITLE.test(i.title))) {
    const res = items[it.id];
    const tank = it.parts.find((p) => /tank/i.test(p.label));
    if (!res || !tank || !Array.isArray(res.value) || res.value.length === 0) continue;
    if (res.value.includes(tank.id)) continue;
    flags.push({
      id: `flag-no-hot-water-tank-${it.id}`,
      level: "medium",
      category: "overlooked",
      title: "No hot water storage tank",
      text: "Without a hot water tank (combi boiler, instantaneous heater) a heat pump usually needs a new tank.",
      relatedItemIds: [it.id],
      evidence: res.evidence,
      recommendedAction: "Include a hot water storage tank in the offer, and check there is room for it.",
      resolved: false,
    });
  }

  // Passage to the boiler room not measured (medium): narrow doors or stairs can block the indoor unit.
  for (const it of checklist.items.filter((i) => i.type === "Freetext" && PASSAGE_TITLE.test(i.title))) {
    if (!unanswered(it.id)) continue;
    flags.push({
      id: `flag-passage-unmeasured-${it.id}`,
      level: "medium",
      category: "missing_info",
      title: "Passage to the boiler room not measured",
      text: "Narrow doors or steep stairs can make it impossible to bring the heat pump indoor unit in.",
      relatedItemIds: [it.id],
      evidence: [],
      recommendedAction: "Measure the narrowest and lowest point on the way to the boiler room.",
      resolved: false,
    });
  }

  // Every other required item without an answer (low). Signatures are always for a human.
  const ownFlag = (i: RulesChecklist["items"][number]) =>
    (i.type === "Image" && HAK_TITLE.test(i.title)) || (i.type === "Freetext" && PASSAGE_TITLE.test(i.title));
  for (const it of checklist.items) {
    if (!it.required || it.type === "Signature" || ownFlag(it) || !unanswered(it.id)) continue;
    flags.push({
      id: `flag-missing-${it.id}`,
      level: "low",
      category: "missing_info",
      title: `Missing: ${it.title}`,
      text: it.type === "Image" ? "Required photo not uploaded." : "Required answer not found in photos or conversation.",
      relatedItemIds: [it.id],
      evidence: [],
      recommendedAction: it.type === "Image" ? "Take or request this photo." : "Ask the homeowner or consultant.",
      resolved: false,
    });
  }
  return flags;
}
