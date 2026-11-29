import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ChecklistItemResult, EvidenceRef, PhotoAnalysis, PlannerFlag } from "../shared/contract.types.js";
import { decideChecklist, hazardContradicts } from "../src/integrations/decide.js";
import {
  estimateFlagCostEur,
  evaluateOverlookedRules,
  hazardAnswerChecks,
  parsePassageDimensionsCm,
  summarizeCostAtRisk,
} from "../src/integrations/rules.js";
import { candidatesFromFacts, templateItems } from "../src/visits/build.js";
import { exampleChecklist as checklist, parseChecklist, type Checklist, type RawChecklist } from "../src/visits/checklist.js";

const conditionalChecklistRaw = JSON.parse(
  readFileSync(path.resolve("fixtures/synthetic_checklists/conditional_pv_hp_checklist.json"), "utf8"),
) as RawChecklist;
const conditionalChecklist = parseChecklist(conditionalChecklistRaw);

const part = (c: Checklist, itemId: string, label: RegExp) => {
  const found = c.byId.get(itemId)?.parts.find((p) => label.test(p.label));
  if (!found) throw new Error(`Missing part ${label} on ${itemId}`);
  return found.id;
};

// Canonical item UUIDs in fixtures/reonic/checklist/checklist.example.en.json
const SOLAR = "1de0a7b5-efbc-484b-8b99-b7894753754a"; // Radio "Is there a solar thermal system?"
const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de"; // Radio "Meter cabinet replacement"
const HERITAGE = "e38f2040-5ad2-462f-8bc6-6a44b1dc9762"; // Radio "Is the building listed (heritage protection)?"
const SCAFFOLDING = "bd6aa2b7-d067-4bd8-8f8b-f002d9411e13"; // Radio "Can scaffolding be put up?"
const NEIGHBOUR = "a2aa5384-bca5-49f5-8528-3055955fa440"; // Radio "How far is the heat pump's location from neighbouring buildings?"
const PASSAGE = "4de79312-09c1-4786-af04-56ff91d32a12"; // Freetext narrowest passage
const HOT_WATER = "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a"; // Checkbox "How is hot water supplied?"
const HAK = "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287"; // Image "Photo of the service connection box"

const quoteEv: EvidenceRef = {
  type: "transcript",
  segmentIndex: 5,
  timeSeconds: 42,
  speaker: "Speaker 2",
  quote: "Spoken answer from homeowner",
};

type Fact = {
  item_id: string;
  value: unknown;
  source: "photo" | "transcript";
  evidence: EvidenceRef[];
  confidence: number;
};

const spokenFact = (item_id: string, value: unknown, confidence = 0.92): Fact => ({
  item_id,
  value,
  source: "transcript",
  evidence: [quoteEv],
  confidence,
});

const makeHazardPhoto = (file: string, hazards: string[], observation = "Visual hazard observed"): PhotoAnalysis => ({
  file,
  qualityOk: true,
  qualityIssues: [],
  assignedItemId: null,
  assignedPartId: null,
  detectedCategory: "site_photo",
  observations: [observation],
  hazardsDetected: hazards,
  confidence: 0.9,
});

function runDecision(
  facts: Fact[],
  photos: PhotoAnalysis[] = [],
  overrides: Record<string, unknown> = {},
  targetChecklist: Checklist = checklist,
) {
  const items = templateItems(targetChecklist, photos);
  const photoMap = Object.fromEntries(photos.map((p) => [p.file, p]));
  const decided = decideChecklist({
    items,
    photos: photoMap,
    overrides,
    candidates: candidatesFromFacts(targetChecklist, facts),
    checklist: targetChecklist,
    hazardChecks: hazardAnswerChecks(targetChecklist),
  });
  const flags = evaluateOverlookedRules({
    items: decided.items,
    photos: photoMap,
    facts: [],
    checklist: targetChecklist,
  });
  return { ...decided, flags, flagIds: flags.map((f) => f.id) };
}

describe("HAZARD_ANSWER_RULES deterministic cross-checks", () => {
  it("preserves solar thermal Yes/No conflict format exactly", () => {
    const noId = part(checklist, SOLAR, /^no$/i);
    const yesId = part(checklist, SOLAR, /^yes$/i);
    const photo = makeHazardPhoto("roof.jpg", ["existing_solar_thermal"], "collectors on the south roof");

    const conflictRun = runDecision([spokenFact(SOLAR, noId)], [photo]);
    expect(conflictRun.items[SOLAR]?.status).toBe("conflict");
    expect(conflictRun.flags.find((f) => f.id === `flag-hazard-answer-existing_solar_thermal-${SOLAR}`)).toMatchObject({
      level: "medium",
      category: "conflict",
      title: "Photo shows a solar thermal system, but the answer says No",
      relatedItemIds: [SOLAR],
    });

    const okRun = runDecision([spokenFact(SOLAR, yesId)], [photo]);
    expect(okRun.items[SOLAR]?.status).toBe("filled");
  });

  it.each([
    ["outdated_meter_cabinet_screw_fuses", "an outdated screw-fuse meter cabinet"],
    ["outdated_meter_cabinet_no_space", "a meter cabinet with no spare space"],
    ["electrical_capacity_issue", "a meter cabinet capacity limitation"],
  ])("meter cabinet hazard %s contradicts 'No' but allows 'Yes' and 'Not sure' (visit_07 compatibility)", (hazard, shows) => {
    const noId = part(checklist, REPLACEMENT, /^no$/i);
    const yesId = part(checklist, REPLACEMENT, /^yes$/i);
    const notSureId = part(checklist, REPLACEMENT, /not sure/i);
    const photo = makeHazardPhoto("cabinet.jpg", [hazard], "legacy cabinet");

    // "No" -> conflict + dedicated medium flag, no generic duplicate conflict flag
    const whenNo = runDecision([spokenFact(REPLACEMENT, noId)], [photo]);
    expect(whenNo.items[REPLACEMENT]?.status).toBe("conflict");
    expect(whenNo.items[REPLACEMENT]?.note).toContain(`Photo shows ${shows}, but the answer says "No"`);
    expect(whenNo.flags.find((f) => f.id === `flag-hazard-answer-${hazard}-${REPLACEMENT}`)).toMatchObject({
      level: "medium",
      category: "conflict",
      title: `Photo shows ${shows}, but the answer says No`,
      relatedItemIds: [REPLACEMENT],
    });
    expect(whenNo.flagIds).not.toContain(`flag-conflict-${REPLACEMENT}`);

    // "Not sure" -> stays filled, zero conflict flags!
    const whenNotSure = runDecision([spokenFact(REPLACEMENT, notSureId)], [photo]);
    expect(whenNotSure.items[REPLACEMENT]?.status).toBe("filled");
    expect(whenNotSure.summary.conflictCount).toBe(0);
    expect(whenNotSure.flagIds).not.toContain(`flag-hazard-answer-${hazard}-${REPLACEMENT}`);

    // "Yes" -> stays filled, zero conflict flags!
    const whenYes = runDecision([spokenFact(REPLACEMENT, yesId)], [photo]);
    expect(whenYes.items[REPLACEMENT]?.status).toBe("filled");
    expect(whenYes.summary.conflictCount).toBe(0);
  });

  it("heritage facade hazard contradicts 'No' on listed building question, while 'Yes' stays filled", () => {
    const noId = part(checklist, HERITAGE, /^no$/i);
    const yesId = part(checklist, HERITAGE, /^yes$/i);
    const photo = makeHazardPhoto("facade.jpg", ["possible_heritage_listed_building"], "Fachwerk timber facade");

    const whenNo = runDecision([spokenFact(HERITAGE, noId)], [photo]);
    expect(whenNo.items[HERITAGE]?.status).toBe("conflict");
    expect(whenNo.flags.find((f) => f.id === `flag-hazard-answer-possible_heritage_listed_building-${HERITAGE}`)).toMatchObject({
      level: "medium",
      category: "conflict",
      title: "Photo shows a possible heritage-listed facade, but the answer says No",
      relatedItemIds: [HERITAGE],
    });

    const whenYes = runDecision([spokenFact(HERITAGE, yesId)], [photo]);
    expect(whenYes.items[HERITAGE]?.status).toBe("filled");
  });

  it("scaffolding obstructed hazard contradicts 'Yes' on 'Can scaffolding be put up?', while 'No' stays filled", () => {
    const yesId = part(checklist, SCAFFOLDING, /^yes$/i);
    const noId = part(checklist, SCAFFOLDING, /^no$/i);
    const photo = makeHazardPhoto("conservatory.jpg", ["scaffolding_obstructed"], "glass conservatory below roof");

    const whenYes = runDecision([spokenFact(SCAFFOLDING, yesId)], [photo]);
    expect(whenYes.items[SCAFFOLDING]?.status).toBe("conflict");
    expect(whenYes.flags.find((f) => f.id === `flag-hazard-answer-scaffolding_obstructed-${SCAFFOLDING}`)).toMatchObject({
      level: "medium",
      category: "conflict",
      title: "Photo shows an obstacle blocking standard scaffolding, but the answer says Yes",
      relatedItemIds: [SCAFFOLDING],
    });

    const whenNo = runDecision([spokenFact(SCAFFOLDING, noId)], [photo]);
    expect(whenNo.items[SCAFFOLDING]?.status).toBe("filled");
  });

  it("close neighbour noise hazard contradicts >= 5 m / 10-20 m answers on both standard and conditional checklists", () => {
    const photo = makeHazardPhoto("side_yard.jpg", ["neighbor_too_close_noise_risk"], "neighbour window ~3 m away");

    // Standard Reonic checklist ("How far is the heat pump's location from neighbouring buildings?")
    const farId = part(checklist, NEIGHBOUR, /10-20 m/i);
    const closeId = part(checklist, NEIGHBOUR, /<\s*5\s*m/i);

    const stdConflict = runDecision([spokenFact(NEIGHBOUR, farId)], [photo]);
    expect(stdConflict.items[NEIGHBOUR]?.status).toBe("conflict");
    expect(stdConflict.flags.find((f) => f.id === `flag-hazard-answer-neighbor_too_close_noise_risk-${NEIGHBOUR}`)).toMatchObject({
      level: "medium",
      category: "conflict",
      title: "Photo shows a neighbouring building within 5 m, but the answer says 10-20 m",
    });

    const stdOk = runDecision([spokenFact(NEIGHBOUR, closeId)], [photo]);
    expect(stdOk.items[NEIGHBOUR]?.status).toBe("filled");

    // Conditional PV+HP checklist ("Distance to nearest neighbour": "< 5 m" vs ">= 5 m")
    const SCOPE = "c1000000-0000-4000-8000-000000000002";
    const HP_PART = "p1000000-0000-4000-8000-000000000002";
    const COND_NEIGHBOUR = "c3000000-0000-4000-8000-000000000001";
    const GTE_5M = "p3000000-0000-4000-8000-000000000002";
    const LT_5M = "p3000000-0000-4000-8000-000000000001";

    const condConflict = runDecision(
      [spokenFact(SCOPE, [HP_PART]), spokenFact(COND_NEIGHBOUR, GTE_5M)],
      [photo],
      {},
      conditionalChecklist,
    );
    expect(condConflict.items[COND_NEIGHBOUR]?.status).toBe("conflict");
    expect(
      condConflict.flags.find((f) => f.id === `flag-hazard-answer-neighbor_too_close_noise_risk-${COND_NEIGHBOUR}`),
    ).toMatchObject({
      level: "medium",
      category: "conflict",
      title: "Photo shows a neighbouring building within 5 m, but the answer says >= 5 m",
    });

    const condOk = runDecision(
      [spokenFact(SCOPE, [HP_PART]), spokenFact(COND_NEIGHBOUR, LT_5M)],
      [photo],
      {},
      conditionalChecklist,
    );
    expect(condOk.items[COND_NEIGHBOUR]?.status).toBe("filled");
  });

  it("supports Checkbox contradictedBy checks in hazardContradicts", () => {
    const checkboxItem: ChecklistItemResult = {
      itemId: "chk-1",
      itemType: "Checkbox",
      title: "Access options",
      value: ["opt-standard-scaffold", "opt-ladder"],
      status: "filled",
      confidence: 0.9,
      evidence: [quoteEv],
    };
    const photos = { "obs.jpg": makeHazardPhoto("obs.jpg", ["scaffolding_obstructed"]) };
    const matched = hazardContradicts(checkboxItem, photos, {
      hazard: "scaffolding_obstructed",
      itemId: "chk-1",
      contradictedBy: ["opt-standard-scaffold"],
      shows: "an obstacle blocking standard scaffolding",
      labels: { "opt-standard-scaffold": "Standard scaffold", "opt-ladder": "Ladder" },
    });
    expect(matched).toHaveLength(1);
    expect(matched?.[0]?.file).toBe("obs.jpg");
  });
});

describe("parsePassageDimensionsCm & numeric freetext passage clearance rules", () => {
  it("parses width and height across cm, m, comma decimals, labeled, and unlabeled pair formats", () => {
    expect(parsePassageDimensionsCm("door 68 cm, beam 182 cm")).toEqual({ minWidthCm: 68, minHeightCm: 182 });
    expect(parsePassageDimensionsCm("0.68 m wide")).toEqual({ minWidthCm: 68 });
    expect(parsePassageDimensionsCm("0,70 m")).toEqual({ minWidthCm: 70 });
    expect(parsePassageDimensionsCm("68 cm")).toEqual({ minWidthCm: 68 });
    expect(parsePassageDimensionsCm("71cm x 185cm")).toEqual({ minWidthCm: 71, minHeightCm: 185 });
    expect(parsePassageDimensionsCm("71 x 185 cm")).toEqual({ minWidthCm: 71, minHeightCm: 185 });
    expect(parsePassageDimensionsCm("95 cm door, 205 cm ceiling")).toEqual({ minWidthCm: 95, minHeightCm: 205 });
    expect(parsePassageDimensionsCm("door height 184 cm, stair width 78 cm")).toEqual({ minWidthCm: 78, minHeightCm: 184 });
    expect(parsePassageDimensionsCm("hallway door 85 cm, cellar door 69 cm, headroom 1.88 m")).toEqual({
      minWidthCm: 69,
      minHeightCm: 188,
    });
    expect(parsePassageDimensionsCm("")).toEqual({});
  });

  it("emits flag-passage-tight-* (medium, overlooked) when width < 75 cm or height < 190 cm, and none when >= 75 / >= 190", () => {
    // Tight width in cm ("68 cm")
    const tightCm = runDecision([spokenFact(PASSAGE, "68 cm")]);
    expect(tightCm.flagIds).not.toContain(`flag-passage-unmeasured-${PASSAGE}`);
    const flagCm = tightCm.flags.find((f) => f.id === `flag-passage-tight-${PASSAGE}`);
    expect(flagCm).toMatchObject({
      level: "medium",
      category: "overlooked",
      title: "Narrow boiler-room delivery passage measured",
      relatedItemIds: [PASSAGE],
      evidence: [quoteEv],
    });
    expect(flagCm?.text).toContain("68 cm");
    expect(flagCm?.text).toContain("75 cm");
    expect(flagCm?.text).toContain("190 cm");

    // Tight width in metres ("0.70 m")
    const tightMeters = runDecision([spokenFact(PASSAGE, "0.70 m")]);
    expect(tightMeters.flagIds).toContain(`flag-passage-tight-${PASSAGE}`);

    // Adequate width (76 cm) but tight height (185 cm) -> still flagged
    const tightHeight = runDecision([spokenFact(PASSAGE, "76 cm door, 185 cm beam")]);
    expect(tightHeight.flagIds).toContain(`flag-passage-tight-${PASSAGE}`);

    // Exact clearance threshold (75 cm width, 190 cm height) -> no flag
    const exactOk = runDecision([spokenFact(PASSAGE, "75 cm door, 190 cm ceiling")]);
    expect(exactOk.flagIds).not.toContain(`flag-passage-tight-${PASSAGE}`);
    expect(exactOk.flagIds).not.toContain(`flag-passage-unmeasured-${PASSAGE}`);

    // Ample clearance ("95 cm door, 205 cm ceiling") -> no flag
    const ampleOk = runDecision([spokenFact(PASSAGE, "95 cm door, 205 cm ceiling")]);
    expect(ampleOk.flagIds).not.toContain(`flag-passage-tight-${PASSAGE}`);
    expect(ampleOk.flagIds).not.toContain(`flag-passage-unmeasured-${PASSAGE}`);

    // Planner override suppresses automatic tight-passage flag
    const overridden = runDecision([spokenFact(PASSAGE, "68 cm")], [], { [PASSAGE]: "68 cm (monobloc outdoor unit confirmed)" });
    expect(overridden.flagIds).not.toContain(`flag-passage-tight-${PASSAGE}`);
  });
});

describe("EUR surprise-cost metadata, estimateFlagCostEur & summarizeCostAtRisk", () => {
  it("embeds taxonomy EUR cost ranges into domain flags and estimates each flag's EUR range", () => {
    const instantId = part(checklist, HOT_WATER, /instantaneous/i);
    const photos: PhotoAnalysis[] = [
      makeHazardPhoto("cab.jpg", ["outdated_meter_cabinet_screw_fuses"]),
      makeHazardPhoto("roof.jpg", ["possible_asbestos_roof", "damaged_roof_tiles"]),
      makeHazardPhoto("hak_low.jpg", ["low_main_fuse_3x35a"]),
      makeHazardPhoto("boiler.jpg", ["oil_tank_removal_needed"]),
      makeHazardPhoto("scaff.jpg", ["scaffolding_obstructed"]),
      makeHazardPhoto("yard.jpg", ["neighbor_too_close_noise_risk"]),
      {
        ...makeHazardPhoto("blur.jpg", ["possible_heritage_listed_building"]),
        qualityOk: false,
        qualityIssues: ["blurry"],
      },
    ];

    const { flags } = runDecision(
      [spokenFact(HOT_WATER, [instantId]), spokenFact(PASSAGE, "68 cm door, 182 cm beam")],
      photos,
    );

    const byId = new Map(flags.map((f) => [f.id, f]));

    const cabFlag = byId.get("flag-meter-cabinet-cab.jpg")!;
    expect(`${cabFlag.text} ${cabFlag.recommendedAction}`).toContain("€2,500–€4,500");
    expect(estimateFlagCostEur(cabFlag)).toEqual({ minEur: 2500, maxEur: 4500 });

    const asbFlag = byId.get("flag-asbestos-roof.jpg")!;
    expect(`${asbFlag.text} ${asbFlag.recommendedAction}`).toContain("€5,000–€15,000+");
    expect(estimateFlagCostEur(asbFlag)).toEqual({ minEur: 5000, maxEur: 15000 });

    const fuseFlag = byId.get("flag-main-fuse-hak_low.jpg")!;
    expect(`${fuseFlag.text} ${fuseFlag.recommendedAction}`).toContain("€1,000–€3,000");
    expect(estimateFlagCostEur(fuseFlag)).toEqual({ minEur: 1000, maxEur: 3000 });

    const hakMissingFlag = byId.get(`flag-missing-hak-${HAK}`)!;
    expect(estimateFlagCostEur(hakMissingFlag)).toEqual({ minEur: 1000, maxEur: 3000 });

    const tankFlag = byId.get(`flag-no-hot-water-tank-${HOT_WATER}`)!;
    expect(`${tankFlag.text} ${tankFlag.recommendedAction}`).toContain("€1,500–€3,000");
    expect(estimateFlagCostEur(tankFlag)).toEqual({ minEur: 1500, maxEur: 3000 });

    const oilFlag = byId.get("flag-oil-tank-boiler.jpg")!;
    expect(`${oilFlag.text} ${oilFlag.recommendedAction}`).toContain("€1,500–€3,500");
    expect(estimateFlagCostEur(oilFlag)).toEqual({ minEur: 1500, maxEur: 3500 });

    const scaffFlag = byId.get("flag-scaffolding-scaff.jpg")!;
    expect(`${scaffFlag.text} ${scaffFlag.recommendedAction}`).toContain("€1,000–€2,500");
    expect(estimateFlagCostEur(scaffFlag)).toEqual({ minEur: 1000, maxEur: 2500 });

    const tilesFlag = byId.get("flag-roof-tiles-roof.jpg")!;
    expect(`${tilesFlag.text} ${tilesFlag.recommendedAction}`).toContain("€500–€2,000");
    expect(estimateFlagCostEur(tilesFlag)).toEqual({ minEur: 500, maxEur: 2000 });

    const passageFlag = byId.get(`flag-passage-tight-${PASSAGE}`)!;
    expect(`${passageFlag.text} ${passageFlag.recommendedAction}`).toContain("€500–€2,000");
    expect(estimateFlagCostEur(passageFlag)).toEqual({ minEur: 500, maxEur: 2000 });

    const noiseFlag = byId.get("flag-neighbor-noise-yard.jpg")!;
    expect(estimateFlagCostEur(noiseFlag)).toEqual({ minEur: 500, maxEur: 2500 });

    // Non-EUR flags (heritage permit delay, photo quality) return null
    expect(estimateFlagCostEur(byId.get("flag-heritage-blur.jpg")!)).toBeNull();
    expect(estimateFlagCostEur(byId.get("flag-quality-blur.jpg")!)).toBeNull();
  });

  it("summarizes open vs. prevented (resolved) EUR cost at risk accurately", () => {
    const sampleFlags: PlannerFlag[] = [
      {
        id: "flag-meter-cabinet-1.jpg",
        level: "high",
        category: "overlooked",
        title: "Old meter cabinet",
        text: "Requires replacement (est. €2,500–€4,500).",
        relatedItemIds: [],
        evidence: [],
        resolved: true,
        resolutionNote: "Added new cabinet to offer",
      },
      {
        id: "flag-oil-tank-2.jpg",
        level: "medium",
        category: "overlooked",
        title: "Oil tank disposal",
        text: "Requires disposal (est. €1,500–€3,500).",
        relatedItemIds: [],
        evidence: [],
        resolved: false,
      },
      {
        id: `flag-passage-tight-${PASSAGE}`,
        level: "medium",
        category: "overlooked",
        title: "Narrow boiler-room delivery passage measured",
        text: "Measured passage (68 cm width) is below 75 cm width / 190 cm height clearance (est. €500–€2,000).",
        relatedItemIds: [PASSAGE],
        evidence: [],
        resolved: false,
      },
      {
        id: "flag-quality-blur.jpg",
        level: "low",
        category: "photo_quality",
        title: "Blurry photo",
        text: "Blurry.",
        relatedItemIds: [],
        evidence: [],
        resolved: false,
      },
      {
        id: `flag-conflict-${SOLAR}`,
        level: "medium",
        category: "conflict",
        title: "Conflict on solar thermal",
        text: "Disagreement.",
        relatedItemIds: [SOLAR],
        evidence: [],
        resolved: true,
      },
    ];

    expect(summarizeCostAtRisk(sampleFlags)).toEqual({
      openRiskFlagsCount: 2,
      resolvedRiskFlagsCount: 1,
      openMinEur: 2000, // 1500 + 500
      openMaxEur: 5500, // 3500 + 2000
      preventedMinEur: 2500,
      preventedMaxEur: 4500,
    });

    expect(summarizeCostAtRisk([])).toEqual({
      openRiskFlagsCount: 0,
      resolvedRiskFlagsCount: 0,
      openMinEur: 0,
      openMaxEur: 0,
      preventedMinEur: 0,
      preventedMaxEur: 0,
    });
  });

  it("deduplicates repeated photo hazards across multiple photos and coalesces overlapping meter cabinet tokens without double-counting EUR cost", () => {
    const photos: PhotoAnalysis[] = [
      makeHazardPhoto("roof_wide.jpg", ["possible_asbestos_roof"], "wide shot of corrugated roof"),
      makeHazardPhoto("roof_macro.jpg", ["possible_asbestos_roof"], "close-up corrugated fibre cement"),
      makeHazardPhoto("roof_rear.jpg", ["possible_asbestos_roof"], "rear corrugated roof"),
      makeHazardPhoto("cab_old.jpg", ["outdated_meter_cabinet_screw_fuses", "electrical_capacity_issue"], "1979 wooden screw-fuse cabinet"),
    ];
    const flags = evaluateOverlookedRules({
      items: {},
      photos: Object.fromEntries(photos.map((p) => [p.file, p])),
      facts: [],
    });
    const highFlags = flags.filter((f) => f.level === "high");
    expect(highFlags).toHaveLength(2);

    const asb = highFlags.find((f) => f.id === "flag-asbestos-roof_wide.jpg");
    expect(asb?.evidence.map((e) => (e.type === "photo" ? e.file : ""))).toEqual([
      "roof_wide.jpg",
      "roof_macro.jpg",
      "roof_rear.jpg",
    ]);

    const cab = highFlags.find((f) => f.id === "flag-meter-cabinet-cab_old.jpg");
    expect(cab).toBeDefined();

    // Cost at risk counts ONE asbestos roof (€5k-€15k) + ONE meter cabinet (€2.5k-€4.5k), NOT 3x asbestos + 2x cabinet
    expect(summarizeCostAtRisk(highFlags)).toEqual({
      openRiskFlagsCount: 2,
      resolvedRiskFlagsCount: 0,
      openMinEur: 7500,
      openMaxEur: 19500,
      preventedMinEur: 0,
      preventedMaxEur: 0,
    });
  });
});
