import type {
  ChecklistItemResult,
  FlagLevel,
  PhotoAnalysis,
  PlannerFlag,
} from "../../shared/contract.types.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";
import { computeHiddenItemIds, type ConditionalAction } from "../visits/checklist.js";
import { hazardContradicts, type HazardAnswerCheck } from "./decide.js";

const LEVEL_RANK: Record<FlagLevel, number> = { high: 0, medium: 1, low: 2 };

export interface CostEstimateEur {
  minEur: number;
  maxEur: number;
}

export interface CostAtRiskSummary {
  openRiskFlagsCount: number;
  resolvedRiskFlagsCount: number;
  openMinEur: number;
  openMaxEur: number;
  preventedMinEur: number;
  preventedMaxEur: number;
}

/**
 * Embedded EUR surprise-cost constants mirroring `fixtures/reonic/hazard_taxonomy.json`
 * (kept in TypeScript with zero runtime fs reads so Cloud Run containers remain self-contained).
 */
const COST_EUR = {
  meterCabinetScrewFuses: { minEur: 2500, maxEur: 4500 },
  meterCabinetNoSpace: { minEur: 2500, maxEur: 4000 },
  asbestosRoof: { minEur: 5000, maxEur: 15000 },
  mainFuseOrHak: { minEur: 1000, maxEur: 3000 },
  narrowPassage: { minEur: 500, maxEur: 2000 },
  hotWaterTank: { minEur: 1500, maxEur: 3000 },
  neighborNoise: { minEur: 500, maxEur: 2500 },
  scaffoldingObstructed: { minEur: 1000, maxEur: 2500 },
  oilTankRemoval: { minEur: 1500, maxEur: 3500 },
  damagedRoofTiles: { minEur: 500, maxEur: 2000 },
} as const satisfies Record<string, CostEstimateEur>;

/** One flag per photo per hazard token (covers hazard_taxonomy.json + pipeline tokens). */
const PHOTO_HAZARD_RULES: {
  hazard: string;
  id: string;
  level: FlagLevel;
  category: PlannerFlag["category"];
  title: string;
  text: string;
  action: string;
}[] = [
  {
    hazard: "outdated_meter_cabinet_screw_fuses",
    id: "meter-cabinet",
    level: "high",
    category: "overlooked",
    title: "Old meter cabinet (screw fuses / no spare field)",
    text: "Meter cabinet likely requires replacement before PV or heat pump grid connection (est. €2,500–€4,500).",
    action: "Include meter cabinet replacement (€2,500–€4,500) in initial customer offer.",
  },
  {
    hazard: "outdated_meter_cabinet_no_space",
    id: "meter-cabinet-space",
    level: "high",
    category: "overlooked",
    title: "Meter cabinet lacks space / replacement required",
    text: "Undersized meter cabinet has no spare meter slot or APZ compartment; replacement is required before PV or heat pump installation (est. €2,500–€4,000).",
    action: "Include a new VDE-AR-N 4100 meter cabinet (€2,500–€4,000) in the customer offer.",
  },
  {
    hazard: "possible_asbestos_roof",
    id: "asbestos",
    level: "high",
    category: "hazard",
    title: "Possible asbestos corrugated fibre-cement roof",
    text: "Mounting PV on asbestos-containing roofs is restricted and requires specialist remediation (est. €5,000–€15,000+).",
    action: "Verify roof material before planning PV installation; budget €5,000–€15,000+ if remediation is required.",
  },
  // Pipeline teammate's rules (feat/pipeline-photo-triage)
  {
    hazard: "electrical_capacity_issue",
    id: "electrical-capacity",
    level: "high",
    category: "overlooked",
    title: "Meter cabinet space / electrical capacity limitation",
    text: "Meter cabinet lacks spare space or modern main switch; replacement or upgrade likely required (est. €2,500–€4,000).",
    action: "Verify free meter bays and main fuse capacity; quote cabinet upgrade (€2,500–€4,000) if needed.",
  },
  {
    hazard: "existing_oil_heating_or_tank",
    id: "oil-tank",
    level: "medium",
    category: "overlooked",
    title: "Existing oil heating system / oil tanks present",
    text: "Oil boiler and storage tanks require decommissioning and specialist disposal before heat pump installation (est. €1,500–€3,500).",
    action: "Include oil tank decommissioning and disposal (€1,500–€3,500) in the offer.",
  },
  {
    hazard: "oil_tank_removal_needed",
    id: "oil-tank",
    level: "medium",
    category: "overlooked",
    title: "Existing oil heating / oil storage tanks require removal",
    text: "Existing oil boiler and basement oil storage tanks require certified cleaning, decommissioning, and disposal (est. €1,500–€3,500).",
    action: "Include certified oil tank cleaning and disposal (€1,500–€3,500) in the offer.",
  },
  {
    hazard: "existing_solar_thermal",
    id: "solar-thermal",
    level: "medium",
    category: "overlooked",
    title: "Existing solar thermal collectors on roof",
    text: "Existing solar thermal collectors reduce usable PV roof area and affect roof layout.",
    action: "Confirm whether to keep or remove existing solar thermal collectors.",
  },
  {
    hazard: "shading_obstacles",
    id: "shading",
    level: "medium",
    category: "overlooked",
    title: "Potential roof shading obstacles visible",
    text: "Trees, dormers, chimneys, or adjacent buildings may cast shade on the PV array.",
    action: "Verify shading impact in PV layout planner and consider optimizers if needed.",
  },
  {
    hazard: "heavy_tree_shading",
    id: "shading",
    level: "low",
    category: "overlooked",
    title: "Roof shading from trees or obstacles",
    text: "Large tree canopy or roof obstacles cast shade on the roof surface and may reduce PV yield.",
    action: "Account for shading in string layout or include module optimizers.",
  },
  {
    hazard: "access_clearance_issue",
    id: "access",
    level: "medium",
    category: "overlooked",
    title: "Access or scaffolding clearance concern",
    text: "Sloped terrain, vegetation, conservatory, or tight doorways may complicate scaffolding or indoor unit delivery (est. €500–€2,000).",
    action: "Verify scaffolding setup and indoor delivery path dimensions (est. €500–€2,000).",
  },
  {
    hazard: "narrow_access_passage",
    id: "access",
    level: "medium",
    category: "overlooked",
    title: "Narrow access passage or clearance concern",
    text: "Narrow basement doorway, steep stairs, or low overhead beam may restrict heat pump indoor unit or buffer tank delivery (est. €500–€2,000).",
    action: "Verify delivery path width and height against indoor unit dimensions (est. €500–€2,000).",
  },
  {
    hazard: "low_main_fuse_3x35a",
    id: "main-fuse",
    level: "medium",
    category: "overlooked",
    title: "House connection box (HAK) main fuse rated 3x35A",
    text: "A 3x35A main fuse may require a grid load check or fuse upgrade for combined heat pump and wallbox operation (est. €1,000–€3,000).",
    action: "Confirm grid capacity with the distribution system operator (DSO) and budget €1,000–€3,000 if upgrade is needed.",
  },
  {
    hazard: "no_hot_water_tank_new_tank_needed",
    id: "no-tank-photo",
    level: "medium",
    category: "overlooked",
    title: "Combi boiler / no hot water storage tank visible",
    text: "Compact wall-mounted combi boiler or instantaneous heater with no hot water storage tank; heat pump installation requires a new tank (est. €1,500–€3,000).",
    action: "Include a hot water storage tank (€1,500–€3,000) in the offer.",
  },
  {
    hazard: "neighbor_too_close_noise_risk",
    id: "neighbor-noise",
    level: "medium",
    category: "regulation",
    title: "Outdoor heat pump location < 5 m from neighbour (TA Lärm)",
    text: "Planned heat pump placement is close to a neighbouring building or window, creating an acoustic compliance risk (est. €500–€2,500).",
    action: "Check TA Lärm setback and include a sound-protection hood (€500–€2,500) if needed.",
  },
  {
    hazard: "possible_heritage_listed_building",
    id: "heritage",
    level: "medium",
    category: "regulation",
    title: "Possible heritage-protected building (Denkmalschutz)",
    text: "Historic facade or roof may require a heritage protection permit before PV or heat pump installation.",
    action: "Confirm Denkmalschutz permit requirements with the homeowner.",
  },
  {
    hazard: "scaffolding_obstructed",
    id: "scaffolding",
    level: "medium",
    category: "overlooked",
    title: "Scaffolding setup obstructed",
    text: "Glass conservatory, steep slope, or facade obstacle prevents standard scaffolding setup (est. €1,000–€2,500).",
    action: "Plan special bridging scaffolding and include additional setup cost (€1,000–€2,500).",
  },
  {
    hazard: "damaged_roof_tiles",
    id: "roof-tiles",
    level: "medium",
    category: "hazard",
    title: "Damaged or slipped roof tiles",
    text: "Cracked, spalled, or slipped clay tiles need repair before PV roof hook installation (est. €500–€2,000).",
    action: "Schedule roof tile repair or replacement spare tiles (€500–€2,000) prior to PV mounting.",
  },
  {
    hazard: "tight_boiler_room_space",
    id: "boiler-space",
    level: "low",
    category: "overlooked",
    title: "Tight or cluttered boiler room space",
    text: "Cluttered or narrow utility room requires clearance before indoor unit and tank installation.",
    action: "Ask homeowner to clear the installation area before delivery.",
  },
];

/**
 * Photo hazards that imply or contradict specific checklist answers. When the answer contradicts
 * the photo hazard, the item becomes a conflict (decide.ts) and gets its own medium flag.
 * Items are found by title, options by label.
 */
const HAZARD_ANSWER_RULES: {
  hazard: string;
  itemTitle: RegExp;
  expected?: RegExp;
  contradictedByLabel?: RegExp;
  shows: string;
}[] = [
  {
    hazard: "existing_solar_thermal",
    itemTitle: /is there a solar thermal system/i,
    expected: /^yes$/i,
    shows: "a solar thermal system",
  },
  {
    hazard: "outdated_meter_cabinet_screw_fuses",
    itemTitle: /meter cabinet replacement/i,
    contradictedByLabel: /^no$/i,
    shows: "an outdated screw-fuse meter cabinet",
  },
  {
    hazard: "outdated_meter_cabinet_no_space",
    itemTitle: /meter cabinet replacement/i,
    contradictedByLabel: /^no$/i,
    shows: "a meter cabinet with no spare space",
  },
  {
    hazard: "electrical_capacity_issue",
    itemTitle: /meter cabinet replacement/i,
    contradictedByLabel: /^no$/i,
    shows: "a meter cabinet capacity limitation",
  },
  {
    hazard: "possible_heritage_listed_building",
    itemTitle: /listed.*heritage|heritage protection/i,
    contradictedByLabel: /^no$/i,
    shows: "a possible heritage-listed facade",
  },
  {
    hazard: "scaffolding_obstructed",
    itemTitle: /can scaffolding be put up/i,
    contradictedByLabel: /^yes$/i,
    shows: "an obstacle blocking standard scaffolding",
  },
  {
    hazard: "neighbor_too_close_noise_risk",
    itemTitle: /how far is the heat pump.*neighbour|distance to nearest neighbour/i,
    contradictedByLabel: /^(?:(?:>=?|≥)\s*5|>\s*5|more than 5|over 5|>\s*3\s*m|(?:5|10|20)\s*[-–]\s*\d+|detached)/i,
    shows: "a neighbouring building within 5 m",
  },
];

/** The hazard/answer rules resolved against a checklist (item id, implied/contradicting option ids, option labels). */
export function hazardAnswerChecks(checklist: RulesChecklist): HazardAnswerCheck[] {
  const out: HazardAnswerCheck[] = [];
  for (const r of HAZARD_ANSWER_RULES) {
    for (const it of checklist.items.filter((i) => (i.type === "Radio" || i.type === "Checkbox") && r.itemTitle.test(i.title))) {
      const labels = Object.fromEntries(it.parts.map((p) => [p.id, p.label]));
      if (r.contradictedByLabel) {
        const contradictedBy = it.parts.filter((p) => r.contradictedByLabel!.test(p.label)).map((p) => p.id);
        if (contradictedBy.length === 0) continue;
        out.push({ hazard: r.hazard, itemId: it.id, contradictedBy, shows: r.shows, labels });
      } else if (r.expected) {
        const expected = it.parts.find((p) => r.expected!.test(p.label));
        if (!expected) continue;
        out.push({ hazard: r.hazard, itemId: it.id, expected: expected.id, shows: r.shows, labels });
      }
    }
  }
  return out;
}

function hazardAnswerConflictFlags(
  items: Record<string, ChecklistItemResult>,
  photos: Record<string, PhotoAnalysis>,
  checks: HazardAnswerCheck[],
): PlannerFlag[] {
  const flags: PlannerFlag[] = [];
  for (const c of checks) {
    const item = items[c.itemId];
    if (!item || item.status !== "conflict" || item.userOverridden || !hazardContradicts(item, photos, c)) continue;
    const said = Array.isArray(item.value)
      ? item.value.map((v) => c.labels[v] ?? v).join(", ")
      : (c.labels[String(item.value)] ?? String(item.value));
    flags.push({
      id: `flag-hazard-answer-${c.hazard}-${c.itemId}`,
      level: "medium",
      category: "conflict",
      title: `Photo shows ${c.shows}, but the answer says ${said}`,
      text: item.note ?? `A photo shows ${c.shows}, which contradicts the recorded answer.`,
      relatedItemIds: [c.itemId],
      evidence: item.evidence,
      recommendedAction: "Check the photo and the quote, then correct the answer.",
      resolved: false,
    });
  }
  return flags;
}

const PASSAGE_HEIGHT_LABEL = /\b(?:beam|height|high|ceiling|headroom|overhead)\b/i;
const PASSAGE_WIDTH_EXPLICIT = /\b(?:width|wide)\b/i;
const PASSAGE_WIDTH_CONTEXT = /\b(?:door(?:way)?|stair(?:s|way|case)?|passage(?:way)?)\b/i;
const CLAUSE_SPLIT = /[,;|/\n]|\b(?:and|but|while|vs\.?)\b|[×]/i;
const POST_LABEL_RE = /^\s*(?:clear\s+)?(door(?:way)?|width|wide|stair(?:s|way|case)?|passage(?:way)?|beam|height|high|ceiling|headroom|overhead)\b/i;

/**
 * Deterministic extractor for boiler-room delivery passage measurements in `cm` or `m` (or `mm`).
 * Supports labeled values (`"door 68 cm, beam 182 cm"`, `"0.68 m wide"`, `"95 cm door, 205 cm ceiling"`)
 * and unlabeled/paired dimensions (`"71cm x 185cm"`, `"71 x 185 cm"` — treating `>= 140 cm` as height
 * and `40..139 cm` as doorway/stair width when unlabeled).
 */
export function parsePassageDimensionsCm(text: string): { minWidthCm?: number; minHeightCm?: number } {
  if (!text || !text.trim()) return {};

  // Expand shared-unit dimension pairs like "71 x 185 cm" or "0.71 × 1.85 m" into explicit units on both numbers.
  const expanded = text.replace(
    /(\b\d+(?:[.,]\d+)?)\s*(?:x|×|by)\s*(\d+(?:[.,]\d+)?)\s*(cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?|m|met(?:er|re)s?)\b/gi,
    "$1 $3, $2 $3",
  ).replace(
    /(\b\d+(?:[.,]\d+)?\s*(?:cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?|m|met(?:er|re)s?))\s*(?:x|×|by)\s*(?=\d)/gi,
    "$1, ",
  );

  const unitRe = /\b(\d+(?:[.,]\d+)?)\s*(cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?|m|met(?:er|re)s?)\b/gi;
  const rawMatches: { cm: number; start: number; end: number }[] = [];
  for (const m of expanded.matchAll(unitRe)) {
    const num = Number(m[1]!.replace(",", "."));
    if (!Number.isFinite(num) || num <= 0) continue;
    const unit = m[2]!.toLowerCase();
    const factor = unit.startsWith("cm") || unit.startsWith("centimet")
      ? 1
      : unit.startsWith("mm") || unit.startsWith("millimet")
        ? 0.1
        : 100;
    const cm = Number((num * factor).toFixed(2));
    const start = m.index ?? 0;
    rawMatches.push({ cm, start, end: start + m[0].length });
  }

  const widths: number[] = [];
  const heights: number[] = [];
  let consumedUntil = 0;

  for (let idx = 0; idx < rawMatches.length; idx += 1) {
    const cur = rawMatches[idx]!;
    const prevBound = Math.max(consumedUntil, idx > 0 ? rawMatches[idx - 1]!.end : 0);
    const nextBound = idx + 1 < rawMatches.length ? rawMatches[idx + 1]!.start : expanded.length;

    const beforeRaw = expanded.slice(prevBound, cur.start);
    const afterRaw = expanded.slice(cur.end, nextBound);
    const beforeParts = beforeRaw.split(CLAUSE_SPLIT);
    const beforeLocal = beforeParts[beforeParts.length - 1] ?? "";
    const afterLocalFull = afterRaw.split(CLAUSE_SPLIT)[0] ?? "";

    const classify = (snippet: string): "width" | "height" | null => {
      if (PASSAGE_HEIGHT_LABEL.test(snippet)) return "height";
      if (PASSAGE_WIDTH_EXPLICIT.test(snippet)) return "width";
      if (PASSAGE_WIDTH_CONTEXT.test(snippet)) return "width";
      return null;
    };

    let role = classify(beforeLocal);
    if (!role) {
      if (idx + 1 < rawMatches.length && afterRaw.split(CLAUSE_SPLIT).length === 1) {
        // No delimiter before the next number: only consume an immediate post-modifier label (e.g. "95 cm door 205 cm ceiling").
        const postMatch = afterLocalFull.match(POST_LABEL_RE);
        if (postMatch) {
          role = classify(postMatch[0]);
          consumedUntil = cur.end + postMatch[0].length;
        }
      } else {
        role = classify(afterLocalFull);
      }
    }

    if (role === "height") {
      if (cur.cm <= 500) heights.push(cur.cm);
    } else if (role === "width") {
      if (cur.cm <= 500) widths.push(cur.cm);
    } else if (cur.cm >= 140 && cur.cm <= 400) {
      heights.push(cur.cm);
    } else if (cur.cm >= 40 && cur.cm < 140) {
      widths.push(cur.cm);
    }
  }

  return {
    ...(widths.length > 0 ? { minWidthCm: Math.min(...widths) } : {}),
    ...(heights.length > 0 ? { minHeightCm: Math.min(...heights) } : {}),
  };
}

const FLAG_ID_COST_PREFIXES: { prefix: string; cost: CostEstimateEur }[] = [
  { prefix: "flag-meter-cabinet-space-", cost: COST_EUR.meterCabinetNoSpace },
  { prefix: "flag-meter-cabinet-", cost: COST_EUR.meterCabinetScrewFuses },
  { prefix: "flag-electrical-capacity-", cost: COST_EUR.meterCabinetNoSpace },
  { prefix: "flag-asbestos-", cost: COST_EUR.asbestosRoof },
  { prefix: "flag-main-fuse-", cost: COST_EUR.mainFuseOrHak },
  { prefix: "flag-missing-hak-", cost: COST_EUR.mainFuseOrHak },
  { prefix: "flag-no-tank-photo-", cost: COST_EUR.hotWaterTank },
  { prefix: "flag-no-hot-water-tank-", cost: COST_EUR.hotWaterTank },
  { prefix: "flag-oil-tank-", cost: COST_EUR.oilTankRemoval },
  { prefix: "flag-scaffolding-", cost: COST_EUR.scaffoldingObstructed },
  { prefix: "flag-neighbor-noise-", cost: COST_EUR.neighborNoise },
  { prefix: "flag-roof-tiles-", cost: COST_EUR.damagedRoofTiles },
  { prefix: "flag-access-", cost: COST_EUR.narrowPassage },
  { prefix: "flag-passage-tight-", cost: COST_EUR.narrowPassage },
  { prefix: "flag-passage-unmeasured-", cost: COST_EUR.narrowPassage },
];

/**
 * Returns the estimated EUR surprise-cost range for a domain risk `PlannerFlag`,
 * or `null` when the flag has no direct EUR cost impact (e.g. photo quality, conflict, permit-only).
 */
export function estimateFlagCostEur(flag: PlannerFlag): CostEstimateEur | null {
  if (flag.category === "conflict" || flag.category === "photo_quality") {
    return null;
  }
  for (const entry of FLAG_ID_COST_PREFIXES) {
    if (flag.id.startsWith(entry.prefix)) {
      return { minEur: entry.cost.minEur, maxEur: entry.cost.maxEur };
    }
  }
  const combined = `${flag.title} ${flag.text} ${flag.recommendedAction ?? ""}`;
  const rangeMatch = combined.match(/€\s*([\d,]+)\s*[-–]\s*€?\s*([\d,]+)/);
  if (rangeMatch) {
    const minEur = Number(rangeMatch[1]!.replace(/,/g, ""));
    const maxEur = Number(rangeMatch[2]!.replace(/,/g, ""));
    if (Number.isFinite(minEur) && Number.isFinite(maxEur) && maxEur >= minEur) {
      return { minEur, maxEur };
    }
  }
  const singleMatch = combined.match(/~?\s*€\s*([\d,]+)(?!\s*[-–])/);
  if (singleMatch) {
    const eur = Number(singleMatch[1]!.replace(/,/g, ""));
    if (Number.isFinite(eur) && eur > 0) {
      return { minEur: eur, maxEur: eur };
    }
  }
  return null;
}

/**
 * Aggregates open vs. resolved EUR surprise-cost exposure across a visit's flags
 * for planner quote exports and analytics endpoints.
 */
export function summarizeCostAtRisk(flags: PlannerFlag[]): CostAtRiskSummary {
  let openRiskFlagsCount = 0;
  let resolvedRiskFlagsCount = 0;
  let openMinEur = 0;
  let openMaxEur = 0;
  let preventedMinEur = 0;
  let preventedMaxEur = 0;

  for (const flag of flags) {
    const cost = estimateFlagCostEur(flag);
    if (!cost) continue;
    if (flag.resolved) {
      resolvedRiskFlagsCount += 1;
      preventedMinEur += cost.minEur;
      preventedMaxEur += cost.maxEur;
    } else {
      openRiskFlagsCount += 1;
      openMinEur += cost.minEur;
      openMaxEur += cost.maxEur;
    }
  }

  return {
    openRiskFlagsCount,
    resolvedRiskFlagsCount,
    openMinEur,
    openMaxEur,
    preventedMinEur,
    preventedMaxEur,
  };
}

/**
 * Deterministic domain-rule engine (Person 2):
 * Computes cost-impact flags on read from photo hazards, item conflicts, and quality checks.
 * Covers all canonical hazard slugs in `fixtures/reonic/hazard_taxonomy.json` plus checklist rules.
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
  /** Group key -> emitted PlannerFlag so multiple photos of the same hazard merge evidence without double-counting cost/high flags. */
  const hazardFlagByGroup = new Map<string, PlannerFlag>();

  const hazardGroupKey = (ruleId: string): string => {
    if (ruleId === "meter-cabinet" || ruleId === "meter-cabinet-space" || ruleId === "electrical-capacity") {
      return "meter-cabinet-replacement";
    }
    return ruleId;
  };

  for (const photo of Object.values(opts.photos)) {
    for (const r of PHOTO_HAZARD_RULES) {
      if (!photo.hazardsDetected.includes(r.hazard)) continue;
      const groupKey = hazardGroupKey(r.id);
      const photoEv = { type: "photo" as const, file: photo.file, caption: photo.observations.join("; ") || undefined };
      const existing = hazardFlagByGroup.get(groupKey);
      if (existing) {
        if (!existing.evidence.some((e) => e.type === "photo" && e.file === photo.file)) {
          existing.evidence.push(photoEv);
        }
        if (photo.assignedItemId && !existing.relatedItemIds.includes(photo.assignedItemId)) {
          existing.relatedItemIds.push(photo.assignedItemId);
        }
        continue;
      }

      const flag: PlannerFlag = {
        id: `flag-${r.id}-${photo.file}`,
        level: r.level,
        category: r.category,
        title: r.title,
        text: r.text,
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [photoEv],
        recommendedAction: r.action,
        resolved: false,
      };
      hazardFlagByGroup.set(groupKey, flag);
      flags.push(flag);
    }

    if (!photo.qualityOk && photo.qualityIssues.length > 0) {
      flags.push({
        id: `flag-quality-${photo.file}`,
        level: "low",
        category: "photo_quality",
        title: `Photo quality issue (${photo.qualityIssues.join(", ")})`,
        text: `${photo.file} has quality issues (${photo.qualityIssues.join(", ")}) that may obscure key details.`,
        relatedItemIds: photo.assignedItemId ? [photo.assignedItemId] : [],
        evidence: [{ type: "photo", file: photo.file, caption: photo.observations.join("; ") || undefined }],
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

  if (opts.checklist) {
    flags.push(...checklistRules(opts.items, opts.checklist));
  } else {
    // Even without a full checklist template (e.g. direct pipeline calls), flag missing HAK Image items.
    for (const item of Object.values(opts.items)) {
      if (item.itemType === "Image" && HAK_TITLE.test(item.title) && item.status === "missing" && !item.userOverridden) {
        flags.push({
          id: `flag-missing-hak-${item.itemId}`,
          level: "high",
          category: "missing_info",
          title: "No photo of the service connection box (HAK)",
          text: "The main fuse rating decides whether a heat pump and wallbox can be connected without a grid upgrade (est. €1,000–€3,000).",
          relatedItemIds: [item.itemId],
          evidence: [],
          recommendedAction: "Ask the homeowner for a photo of the closed house connection box, including the main fuse rating.",
          resolved: false,
        });
      }
    }
  }

  return flags.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}

/** The parts of a checklist template the rules need. Items are found by title, so other checklists work too. */
export interface RulesChecklist {
  items: {
    id: string;
    type: string;
    title: string;
    required: boolean;
    parts: { id: string; label: string }[];
    conditions?: ConditionalAction[];
  }[];
}

const HAK_TITLE = /service connection box|house connection box/i;
const HOT_WATER_TITLE = /how is hot water supplied/i;
const PASSAGE_TITLE = /narrowest.*passage/i;

/** Rules that need the checklist (required markers, option labels). Rule sources: CONTEXT.md §8, TASK.md. */
function checklistRules(items: Record<string, ChecklistItemResult>, checklist: RulesChecklist): PlannerFlag[] {
  const flags: PlannerFlag[] = [];
  const hiddenIds = computeHiddenItemIds(checklist, items);
  const unanswered = (id: string) => !hiddenIds.has(id) && items[id]?.status === "missing" && !items[id]?.userOverridden;

  // HAK (high): heat pump + wallbox draw a lot of current; the main fuse is in the closed service connection box.
  for (const it of checklist.items.filter((i) => i.type === "Image" && HAK_TITLE.test(i.title))) {
    if (!unanswered(it.id)) continue;
    flags.push({
      id: `flag-missing-hak-${it.id}`,
      level: "high",
      category: "missing_info",
      title: "No photo of the service connection box (HAK)",
      text: "The main fuse rating decides whether a heat pump and wallbox can be connected without a grid upgrade (est. €1,000–€3,000).",
      relatedItemIds: [it.id],
      evidence: [],
      recommendedAction: "Ask the homeowner for a photo of the closed house connection box, including the main fuse rating.",
      resolved: false,
    });
  }

  // No hot water storage tank (medium): a heat pump usually needs a new tank.
  for (const it of checklist.items.filter((i) => i.type === "Checkbox" && HOT_WATER_TITLE.test(i.title))) {
    if (hiddenIds.has(it.id)) continue;
    const res = items[it.id];
    const tank = it.parts.find((p) => /tank/i.test(p.label));
    if (!res || !tank || !Array.isArray(res.value) || res.value.length === 0) continue;
    if (res.value.includes(tank.id)) continue;
    flags.push({
      id: `flag-no-hot-water-tank-${it.id}`,
      level: "medium",
      category: "overlooked",
      title: "No hot water storage tank",
      text: "Without a hot water tank (combi boiler, instantaneous heater) a heat pump usually needs a new tank (est. €1,500–€3,000).",
      relatedItemIds: [it.id],
      evidence: res.evidence,
      recommendedAction: "Include a hot water storage tank (€1,500–€3,000) in the offer, and check there is room for it.",
      resolved: false,
    });
  }

  // Passage to the boiler room: flag unmeasured when missing, or tight clearance when < 75 cm wide or < 190 cm high.
  for (const it of checklist.items.filter((i) => i.type === "Freetext" && PASSAGE_TITLE.test(i.title))) {
    if (unanswered(it.id)) {
      flags.push({
        id: `flag-passage-unmeasured-${it.id}`,
        level: "medium",
        category: "missing_info",
        title: "Passage to the boiler room not measured",
        text: "Narrow doors or steep stairs can make it impossible to bring the heat pump indoor unit in (est. €500–€2,000).",
        relatedItemIds: [it.id],
        evidence: [],
        recommendedAction: "Measure the narrowest and lowest point on the way to the boiler room.",
        resolved: false,
      });
      continue;
    }

    if (hiddenIds.has(it.id)) continue;
    const res = items[it.id];
    if (!res || res.status !== "filled" || res.userOverridden || typeof res.value !== "string") continue;

    const dims = parsePassageDimensionsCm(res.value);
    const widthTight = dims.minWidthCm !== undefined && dims.minWidthCm < 75;
    const heightTight = dims.minHeightCm !== undefined && dims.minHeightCm < 190;
    if (widthTight || heightTight) {
      const measured: string[] = [];
      if (dims.minWidthCm !== undefined) measured.push(`${dims.minWidthCm} cm width`);
      if (dims.minHeightCm !== undefined) measured.push(`${dims.minHeightCm} cm height`);
      flags.push({
        id: `flag-passage-tight-${it.id}`,
        level: "medium",
        category: "overlooked",
        title: "Narrow boiler-room delivery passage measured",
        text: `Measured passage (${measured.join(", ")}) is below the 75 cm width / 190 cm height clearance needed for indoor heat pump or buffer tank delivery (est. €500–€2,000).`,
        relatedItemIds: [it.id],
        evidence: res.evidence,
        recommendedAction: "Verify indoor heat pump and buffer tank dimensions against the measured passage or plan modular delivery (est. €500–€2,000).",
        resolved: false,
      });
    }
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
