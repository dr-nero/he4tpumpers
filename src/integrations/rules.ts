import type {
  ChecklistItemResult,
  FlagLevel,
  PhotoAnalysis,
  PlannerFlag,
} from "../../shared/contract.types.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";
import { computeHiddenItemIds, type ConditionalAction } from "../visits/checklist.js";

const LEVEL_RANK: Record<FlagLevel, number> = { high: 0, medium: 1, low: 2 };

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
  const captionOf = (photo: PhotoAnalysis) => photo.observations.join("; ") || undefined;
  const relatedOf = (photo: PhotoAnalysis) => (photo.assignedItemId ? [photo.assignedItemId] : []);

  for (const photo of Object.values(opts.photos)) {
    const hazards = new Set(photo.hazardsDetected);

    if (hazards.has("outdated_meter_cabinet_screw_fuses")) {
      flags.push({
        id: `flag-meter-cabinet-${photo.file}`,
        level: "high",
        category: "overlooked",
        title: "Old meter cabinet (screw fuses / no spare field)",
        text: "Meter cabinet likely requires replacement before PV or heat pump grid connection.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Include meter cabinet replacement in initial customer offer.",
        resolved: false,
      });
    }

    if (hazards.has("outdated_meter_cabinet_no_space") || hazards.has("electrical_capacity_issue")) {
      flags.push({
        id: `flag-meter-cabinet-space-${photo.file}`,
        level: "high",
        category: "overlooked",
        title: "Meter cabinet lacks space / replacement required",
        text: "Undersized meter cabinet has no spare meter slot or APZ compartment; replacement is required before PV or heat pump installation.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Include a new VDE-AR-N 4100 meter cabinet in the customer offer.",
        resolved: false,
      });
    }

    if (hazards.has("possible_asbestos_roof")) {
      flags.push({
        id: `flag-asbestos-${photo.file}`,
        level: "high",
        category: "hazard",
        title: "Possible asbestos corrugated fibre-cement roof",
        text: "Mounting PV on asbestos-containing roofs is restricted and requires specialist remediation.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Verify roof material before planning PV installation.",
        resolved: false,
      });
    }

    if (hazards.has("low_main_fuse_3x35a")) {
      flags.push({
        id: `flag-main-fuse-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "House connection box (HAK) main fuse rated 3x35A",
        text: "A 3x35A main fuse may require a grid load check or fuse upgrade for combined heat pump and wallbox operation.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Confirm grid capacity with the distribution system operator (DSO).",
        resolved: false,
      });
    }

    if (hazards.has("narrow_access_passage") || hazards.has("access_clearance_issue")) {
      flags.push({
        id: `flag-access-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Narrow access passage or clearance concern",
        text: "Narrow basement doorway, steep stairs, or low overhead beam may restrict heat pump indoor unit or buffer tank delivery.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Verify delivery path width and height against indoor unit dimensions.",
        resolved: false,
      });
    }

    if (hazards.has("no_hot_water_tank_new_tank_needed")) {
      flags.push({
        id: `flag-no-tank-photo-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Combi boiler / no hot water storage tank visible",
        text: "Compact wall-mounted combi boiler or instantaneous heater with no hot water storage tank; heat pump installation requires a new tank.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Include a hot water storage tank in the offer.",
        resolved: false,
      });
    }

    if (hazards.has("neighbor_too_close_noise_risk")) {
      flags.push({
        id: `flag-neighbor-noise-${photo.file}`,
        level: "medium",
        category: "regulation",
        title: "Outdoor heat pump location < 5 m from neighbour (TA Lärm)",
        text: "Planned heat pump placement is close to a neighbouring building or window, creating an acoustic compliance risk.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Check TA Lärm setback and include a sound-protection hood if needed.",
        resolved: false,
      });
    }

    if (hazards.has("possible_heritage_listed_building")) {
      flags.push({
        id: `flag-heritage-${photo.file}`,
        level: "medium",
        category: "regulation",
        title: "Possible heritage-protected building (Denkmalschutz)",
        text: "Historic facade or roof may require a heritage protection permit before PV or heat pump installation.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Confirm Denkmalschutz permit requirements with the homeowner.",
        resolved: false,
      });
    }

    if (hazards.has("scaffolding_obstructed")) {
      flags.push({
        id: `flag-scaffolding-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Scaffolding setup obstructed",
        text: "Glass conservatory, steep slope, or facade obstacle prevents standard scaffolding setup.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Plan special bridging scaffolding and include additional setup cost.",
        resolved: false,
      });
    }

    if (hazards.has("oil_tank_removal_needed") || hazards.has("existing_oil_heating_or_tank")) {
      flags.push({
        id: `flag-oil-tank-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Existing oil heating / oil storage tanks require removal",
        text: "Existing oil boiler and basement oil storage tanks require certified cleaning, decommissioning, and disposal.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Include certified oil tank cleaning and disposal in the offer.",
        resolved: false,
      });
    }

    if (hazards.has("damaged_roof_tiles")) {
      flags.push({
        id: `flag-roof-tiles-${photo.file}`,
        level: "medium",
        category: "hazard",
        title: "Damaged or slipped roof tiles",
        text: "Cracked, spalled, or slipped clay tiles need repair before PV roof hook installation.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Schedule roof tile repair or replacement spare tiles prior to PV mounting.",
        resolved: false,
      });
    }

    if (hazards.has("existing_solar_thermal")) {
      flags.push({
        id: `flag-solar-thermal-${photo.file}`,
        level: "medium",
        category: "overlooked",
        title: "Existing solar thermal collectors on roof",
        text: "Existing solar thermal collectors reduce usable PV roof area and affect string layout.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Confirm whether to keep or remove the solar thermal collectors.",
        resolved: false,
      });
    }

    if (hazards.has("heavy_tree_shading") || hazards.has("shading_obstacles")) {
      flags.push({
        id: `flag-shading-${photo.file}`,
        level: "low",
        category: "overlooked",
        title: "Roof shading from trees or obstacles",
        text: "Large tree canopy or roof obstacles cast shade on the roof surface and may reduce PV yield.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Account for shading in string layout or include module optimizers.",
        resolved: false,
      });
    }

    if (hazards.has("tight_boiler_room_space")) {
      flags.push({
        id: `flag-boiler-space-${photo.file}`,
        level: "low",
        category: "overlooked",
        title: "Tight or cluttered boiler room space",
        text: "Cluttered or narrow utility room requires clearance before indoor unit and tank installation.",
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
        recommendedAction: "Ask homeowner to clear the installation area before монтаж/delivery.",
        resolved: false,
      });
    }

    if (!photo.qualityOk && photo.qualityIssues.length > 0) {
      flags.push({
        id: `flag-quality-${photo.file}`,
        level: "low",
        category: "photo_quality",
        title: `Photo quality issue (${photo.qualityIssues.join(", ")})`,
        text: `${photo.file} has quality issues (${photo.qualityIssues.join(", ")}) that may obscure key details.`,
        relatedItemIds: relatedOf(photo),
        evidence: [{ type: "photo", file: photo.file, caption: captionOf(photo) }],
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
          text: "The main fuse rating decides whether a heat pump and wallbox can be connected without a grid upgrade.",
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
      text: "The main fuse rating decides whether a heat pump and wallbox can be connected without a grid upgrade.",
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
