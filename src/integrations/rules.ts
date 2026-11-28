import type {
  ChecklistItemResult,
  FlagLevel,
  PhotoAnalysis,
  PlannerFlag,
} from "../../shared/contract.types.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";
import { hazardContradicts, type HazardAnswerCheck } from "./decide.js";

const LEVEL_RANK: Record<FlagLevel, number> = { high: 0, medium: 1, low: 2 };

/** One flag per photo per hazard token (tokens: CANONICAL_HAZARD_TOKENS in src/pipeline/photo_triage.ts). */
const PHOTO_HAZARD_RULES: {
  hazard: string; id: string; level: FlagLevel; category: PlannerFlag["category"]; title: string; text: string; action: string;
}[] = [
  { hazard: "outdated_meter_cabinet_screw_fuses", id: "meter-cabinet", level: "high", category: "overlooked",
    title: "Old meter cabinet (screw fuses / no spare field)",
    text: "Meter cabinet likely requires replacement before PV or heat pump grid connection.",
    action: "Include meter cabinet replacement in initial customer offer." },
  { hazard: "possible_asbestos_roof", id: "asbestos", level: "high", category: "hazard",
    title: "Possible asbestos corrugated fibre-cement roof",
    text: "Mounting PV on asbestos-containing roofs is restricted and requires specialist remediation.",
    action: "Verify roof material before planning PV installation." },
  // The next five come from the pipeline teammate's rules (feat/pipeline-photo-triage).
  { hazard: "electrical_capacity_issue", id: "electrical-capacity", level: "high", category: "overlooked",
    title: "Meter cabinet space / electrical capacity limitation",
    text: "Meter cabinet lacks spare space or modern main switch; replacement or upgrade likely required.",
    action: "Verify free meter bays and main fuse capacity; quote cabinet upgrade if needed." },
  { hazard: "existing_oil_heating_or_tank", id: "oil-tank", level: "medium", category: "overlooked",
    title: "Existing oil heating system / oil tanks present",
    text: "Oil boiler and storage tanks require decommissioning and specialist disposal before heat pump installation.",
    action: "Include oil tank decommissioning and disposal in the offer." },
  { hazard: "existing_solar_thermal", id: "solar-thermal", level: "medium", category: "overlooked",
    title: "Existing solar thermal collectors on roof",
    text: "Existing solar thermal collectors reduce usable PV roof area and affect roof layout.",
    action: "Confirm whether to keep or remove existing solar thermal collectors." },
  { hazard: "shading_obstacles", id: "shading", level: "medium", category: "overlooked",
    title: "Potential roof shading obstacles visible",
    text: "Trees, dormers, chimneys, or adjacent buildings may cast shade on the PV array.",
    action: "Verify shading impact in PV layout planner and consider optimizers if needed." },
  { hazard: "access_clearance_issue", id: "access", level: "medium", category: "overlooked",
    title: "Access or scaffolding clearance concern",
    text: "Sloped terrain, vegetation, conservatory, or tight doorways may complicate scaffolding or indoor unit delivery.",
    action: "Verify scaffolding setup and indoor delivery path dimensions." },
];

/**
 * Photo hazards that imply an answer. When the answer says otherwise, the item becomes a conflict
 * (decide.ts) and gets its own medium flag. Items are found by title, options by label.
 */
const HAZARD_ANSWER_RULES: { hazard: string; itemTitle: RegExp; expected: RegExp; shows: string }[] = [
  { hazard: "existing_solar_thermal", itemTitle: /is there a solar thermal system/i, expected: /^yes$/i, shows: "a solar thermal system" },
];

/** The hazard/answer rules resolved against a checklist (item id, implied option id, option labels). */
export function hazardAnswerChecks(checklist: RulesChecklist): HazardAnswerCheck[] {
  const out: HazardAnswerCheck[] = [];
  for (const r of HAZARD_ANSWER_RULES) {
    for (const it of checklist.items.filter((i) => i.type === "Radio" && r.itemTitle.test(i.title))) {
      const expected = it.parts.find((p) => r.expected.test(p.label));
      if (!expected) continue;
      out.push({ hazard: r.hazard, itemId: it.id, expected: expected.id, shows: r.shows,
        labels: Object.fromEntries(it.parts.map((p) => [p.id, p.label])) });
    }
  }
  return out;
}

function hazardAnswerConflictFlags(
  items: Record<string, ChecklistItemResult>, photos: Record<string, PhotoAnalysis>, checks: HazardAnswerCheck[],
): PlannerFlag[] {
  const flags: PlannerFlag[] = [];
  for (const c of checks) {
    const item = items[c.itemId];
    if (!item || item.status !== "conflict" || item.userOverridden || !hazardContradicts(item, photos, c)) continue;
    flags.push({
      id: `flag-hazard-answer-${c.hazard}-${c.itemId}`,
      level: "medium",
      category: "conflict",
      title: `Photo shows ${c.shows}, but the answer says ${c.labels[String(item.value)] ?? String(item.value)}`,
      text: item.note ?? `A photo shows ${c.shows}, which contradicts the recorded answer.`,
      relatedItemIds: [c.itemId],
      evidence: item.evidence,
      recommendedAction: "Check the photo and the quote, then correct the answer.",
      resolved: false,
    });
  }
  return flags;
}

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
    for (const r of PHOTO_HAZARD_RULES) {
      if (!photo.hazardsDetected.includes(r.hazard)) continue;
      flags.push({
        id: `flag-${r.id}-${photo.file}`,
        level: r.level,
        category: r.category,
        title: r.title,
        text: r.text,
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
        recommendedAction: r.action,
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

  const hazardConflicts = opts.checklist ? hazardAnswerConflictFlags(opts.items, opts.photos, hazardAnswerChecks(opts.checklist)) : [];
  flags.push(...hazardConflicts);
  const ownConflictFlag = new Set(hazardConflicts.flatMap((f) => f.relatedItemIds));

  for (const item of Object.values(opts.items)) {
    if (item.status === "conflict" && !ownConflictFlag.has(item.itemId)) {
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
