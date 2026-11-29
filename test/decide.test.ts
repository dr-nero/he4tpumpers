import { describe, expect, it } from "vitest";
import type { EvidenceRef, PhotoAnalysis } from "../shared/contract.types.js";
import { decideChecklist, type Candidate } from "../src/integrations/decide.js";
import { evaluateOverlookedRules, hazardAnswerChecks } from "../src/integrations/rules.js";
import { candidatesFromFacts, templateItems } from "../src/visits/build.js";
import { exampleChecklist as checklist } from "../src/visits/checklist.js";

// Real ids from the example checklist (see also fixtures/synthetic_visits ground truth)
const TILE = "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b"; // Radio "Tile type"
const part = (itemId: string, label: RegExp) => checklist.byId.get(itemId)!.parts.find((p) => label.test(p.label))!.id;
const FRANKFURT = part(TILE, /frankfurt/i);
const BEAVER = part(TILE, /beaver/i);
const HOT_WATER = "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a"; // Checkbox "How is hot water supplied?"
const TANK = part(HOT_WATER, /tank/i);
const INSTANT = part(HOT_WATER, /instantaneous/i);
const HAK = "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287"; // Image "Photo of the service connection box"
const PASSAGE = "4de79312-09c1-4786-af04-56ff91d32a12"; // Freetext narrowest passage

const photoEv: EvidenceRef = { type: "photo", file: "05_roof_tiles_frankfurt_pan.jpg" };
const quoteEv: EvidenceRef = { type: "transcript", segmentIndex: 14, timeSeconds: 80, speaker: "Speaker 2", quote: "I think they're beaver tails" };
type Fact = { item_id: string; value: unknown; source: "photo" | "transcript"; evidence: EvidenceRef[]; confidence: number };
const fact = (item_id: string, value: unknown, source: "photo" | "transcript", confidence = 0.8): Fact =>
  ({ item_id, value, source, evidence: [source === "photo" ? photoEv : quoteEv], confidence });

const decide = (facts: Fact[], photos: PhotoAnalysis[] = [], overrides: Record<string, unknown> = {}) => {
  const items = templateItems(checklist, photos);
  const photoMap = Object.fromEntries(photos.map((p) => [p.file, p]));
  const decided = decideChecklist({ items, photos: photoMap, overrides, candidates: candidatesFromFacts(checklist, facts),
    hazardChecks: hazardAnswerChecks(checklist) });
  const flags = evaluateOverlookedRules({ items: decided.items, photos: photoMap, facts: [], checklist });
  return { ...decided, flags, flagIds: flags.map((f) => f.id) };
};

const SCAFFOLDING = "bd6aa2b7-d067-4bd8-8f8b-f002d9411e13"; // Radio "Can scaffolding be put up?"
const PANTILE = part(TILE, /^pantile$/i);

describe("decide: conversation wins on property-level questions; pan tile family", () => {
  it("scaffolding: a photo guess does not create a conflict, the conversation answer is used", () => {
    const yes = part(SCAFFOLDING, /^yes$/i);
    const no = part(SCAFFOLDING, /^no$/i);
    const { items } = decide([fact(SCAFFOLDING, no, "photo"), fact(SCAFFOLDING, yes, "transcript")]);
    expect(items[SCAFFOLDING]).toMatchObject({ status: "filled", value: yes });
    expect(items[SCAFFOLDING]!.evidence).toHaveLength(2);
  });

  it("Pantile (spoken) vs Frankfurt pan tile (photo) is the same tile family: filled, no conflict flag", () => {
    const { items, flagIds } = decide([fact(TILE, FRANKFURT, "photo"), fact(TILE, PANTILE, "transcript")]);
    expect(items[TILE]).toMatchObject({ status: "filled", value: PANTILE });
    expect(flagIds).not.toContain(`flag-conflict-${TILE}`);
  });
});

describe("decide: filled / conflict / missing", () => {
  it("photo vs conversation disagree → conflict, photo's value, both as evidence, a conflict flag", () => {
    const { items, flags, summary } = decide([fact(TILE, FRANKFURT, "photo", 0.9), fact(TILE, BEAVER, "transcript", 0.6)]);
    expect(items[TILE]).toMatchObject({ status: "conflict", value: FRANKFURT, confidence: 0.6, evidence: [photoEv, quoteEv] });
    expect(items[TILE]!.note).toMatch(/Frankfurt.*beaver/i);
    expect(summary.conflictCount).toBe(1);
    expect(flags.find((f) => f.id === `flag-conflict-${TILE}`)).toMatchObject({ level: "medium", category: "conflict", relatedItemIds: [TILE] });
  });

  it("sources that agree → filled with both as evidence; checkbox order doesn't matter", () => {
    const { items } = decide([
      fact(TILE, FRANKFURT, "photo"), fact(TILE, FRANKFURT, "transcript"),
      fact(HOT_WATER, [TANK, INSTANT], "photo"), fact(HOT_WATER, [INSTANT, TANK], "transcript"),
    ]);
    expect(items[TILE]).toMatchObject({ status: "filled", value: FRANKFURT, evidence: [photoEv, quoteEv] });
    expect(items[TILE]!.note).toBeUndefined();
    expect(items[HOT_WATER]!.status).toBe("filled");
  });

  it("two facts from the same source: the more confident one wins, no conflict", () => {
    const { items } = decide([fact(TILE, BEAVER, "transcript", 0.4), fact(TILE, FRANKFURT, "transcript", 0.7)]);
    expect(items[TILE]).toMatchObject({ status: "filled", value: FRANKFURT, confidence: 0.7 });
  });

  it("no evidence → missing with an empty value, never an invented answer", () => {
    const { items } = decide([]);
    expect(items[TILE]).toMatchObject({ status: "missing", value: null, evidence: [], confidence: 0 });
    expect(items[HOT_WATER]).toMatchObject({ status: "missing", value: [] });
    expect(items[HAK]).toMatchObject({ status: "missing", value: {} });
  });

  it("an override wins over a conflict", () => {
    const { items } = decide([fact(TILE, FRANKFURT, "photo"), fact(TILE, BEAVER, "transcript")], [], { [TILE]: BEAVER });
    expect(items[TILE]).toMatchObject({ status: "filled", value: BEAVER, userOverridden: true });
  });
});

describe("rules", () => {
  const hakPhoto: PhotoAnalysis = {
    file: "hak.jpg", qualityOk: true, qualityIssues: [], assignedItemId: HAK, assignedPartId: checklist.byId.get(HAK)!.parts[0]!.id,
    detectedCategory: "hak", observations: [], hazardsDetected: [], confidence: 0.9,
  };

  it("missing HAK photo → high missing_info flag, so not ready for quote", () => {
    const { flags } = decide([]);
    expect(flags[0]).toMatchObject({ id: `flag-missing-hak-${HAK}`, level: "high", category: "missing_info", relatedItemIds: [HAK] });
    expect(`${flags[0]!.title} ${flags[0]!.text}`.toLowerCase()).toContain("service connection");
  });

  it("HAK photo present → no HAK flag", () => {
    expect(decide([], [hakPhoto]).flagIds).not.toContain(`flag-missing-hak-${HAK}`);
  });

  it("hot water without a storage tank → medium flag; with a tank → none", () => {
    expect(decide([fact(HOT_WATER, [INSTANT], "transcript")]).flags.find((f) => f.id.startsWith("flag-no-hot-water-tank")))
      .toMatchObject({ level: "medium", category: "overlooked", relatedItemIds: [HOT_WATER] });
    expect(decide([fact(HOT_WATER, [TANK], "photo")]).flagIds.some((id) => id.startsWith("flag-no-hot-water-tank"))).toBe(false);
    expect(decide([]).flagIds.some((id) => id.startsWith("flag-no-hot-water-tank"))).toBe(false); // unknown ≠ no tank
  });

  it("passage to the boiler room not measured → medium flag; measured → none", () => {
    expect(decide([]).flags.find((f) => f.id === `flag-passage-unmeasured-${PASSAGE}`)).toMatchObject({ level: "medium" });
    expect(decide([fact(PASSAGE, "door 71 cm, beam 185 cm", "transcript")]).flagIds).not.toContain(`flag-passage-unmeasured-${PASSAGE}`);
  });

  it("each missing required item gets one low flag; optional items and signatures get none", () => {
    const { flags, items } = decide([], [hakPhoto]);
    const requiredMissing = checklist.items.filter((i) => i.required && i.type !== "Signature" && items[i.id]!.status === "missing");
    const low = flags.filter((f) => f.level === "low" && f.category === "missing_info");
    // the passage item has its own medium flag instead of a low one
    expect(low.length).toBe(requiredMissing.filter((i) => i.id !== PASSAGE).length);
    expect(flags.some((f) => checklist.byId.get(f.relatedItemIds[0] ?? "")?.type === "Signature")).toBe(false);
  });

  it("flags are sorted high → medium → low", () => {
    const levels = decide([fact(TILE, FRANKFURT, "photo"), fact(TILE, BEAVER, "transcript")]).flags.map((f) => f.level);
    const rank = { high: 0, medium: 1, low: 2 };
    expect(levels).toEqual([...levels].sort((a, b) => rank[a] - rank[b]));
  });

  it("maps all canonical hazard taxonomy slugs to high/medium/low PlannerFlags", () => {
    const hazardPhoto: PhotoAnalysis = {
      file: "hazards.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: HAK,
      assignedPartId: checklist.byId.get(HAK)!.parts[0]!.id,
      detectedCategory: "hazards",
      observations: ["multiple site hazards"],
      hazardsDetected: [
        "outdated_meter_cabinet_no_space",
        "low_main_fuse_3x35a",
        "narrow_access_passage",
        "no_hot_water_tank_new_tank_needed",
        "neighbor_too_close_noise_risk",
        "possible_heritage_listed_building",
        "scaffolding_obstructed",
        "oil_tank_removal_needed",
        "damaged_roof_tiles",
        "existing_solar_thermal",
        "heavy_tree_shading",
        "tight_boiler_room_space",
      ],
      confidence: 0.9,
    };
    const { flagIds } = decide([], [hazardPhoto]);
    expect(flagIds).toContain("flag-meter-cabinet-space-hazards.jpg");
    expect(flagIds).toContain("flag-main-fuse-hazards.jpg");
    expect(flagIds).toContain("flag-access-hazards.jpg");
    expect(flagIds).toContain("flag-no-tank-photo-hazards.jpg");
    expect(flagIds).toContain("flag-neighbor-noise-hazards.jpg");
    expect(flagIds).toContain("flag-heritage-hazards.jpg");
    expect(flagIds).toContain("flag-scaffolding-hazards.jpg");
    expect(flagIds).toContain("flag-oil-tank-hazards.jpg");
    expect(flagIds).toContain("flag-roof-tiles-hazards.jpg");
    expect(flagIds).toContain("flag-solar-thermal-hazards.jpg");
    expect(flagIds).toContain("flag-shading-hazards.jpg");
    expect(flagIds).toContain("flag-boiler-space-hazards.jpg");
  });
});

const hazardPhoto = (file: string, hazard: string): PhotoAnalysis => ({
  file, qualityOk: true, qualityIssues: [], assignedItemId: null, assignedPartId: null, detectedCategory: "roof_overview",
  observations: ["collectors on the south roof"], hazardsDetected: [hazard], confidence: 0.9,
});

describe("rules: photo hazards", () => {
  it.each([
    ["electrical_capacity_issue", "electrical-capacity", "high"],
    ["existing_oil_heating_or_tank", "oil-tank", "medium"],
    ["existing_solar_thermal", "solar-thermal", "medium"],
    ["shading_obstacles", "shading", "medium"],
    ["access_clearance_issue", "access", "medium"],
  ])("%s → %s flag (%s)", (hazard, id, level) => {
    const { flags } = decide([], [hazardPhoto("p.jpg", hazard)]);
    expect(flags.find((f) => f.id === `flag-${id}-p.jpg`)).toMatchObject({ level, evidence: [{ type: "photo", file: "p.jpg" }] });
  });
});

describe("rules: photo hazard vs answer", () => {
  const SOLAR = "1de0a7b5-efbc-484b-8b99-b7894753754a"; // Radio "Is there a solar thermal system?"
  it("solar thermal on a photo but the answer is No → conflict with photo + quote, and its own medium flag", () => {
    const { items, flags, summary } = decide([fact(SOLAR, part(SOLAR, /^no$/i), "transcript", 0.95)], [hazardPhoto("roof.jpg", "existing_solar_thermal")]);
    expect(items[SOLAR]).toMatchObject({
      status: "conflict", value: part(SOLAR, /^no$/i), confidence: 0.9,
      evidence: [{ type: "photo", file: "roof.jpg", caption: "collectors on the south roof" }, quoteEv],
    });
    expect(summary.conflictCount).toBe(1);
    expect(flags.find((f) => f.id === `flag-hazard-answer-existing_solar_thermal-${SOLAR}`)).toMatchObject({
      level: "medium", category: "conflict", title: "Photo shows a solar thermal system, but the answer says No", relatedItemIds: [SOLAR],
    });
    expect(flags.some((f) => f.id === `flag-conflict-${SOLAR}`)).toBe(false); // no duplicate generic conflict flag
    // answer Yes → no conflict
    expect(decide([fact(SOLAR, part(SOLAR, /^yes$/i), "transcript")], [hazardPhoto("roof.jpg", "existing_solar_thermal")]).items[SOLAR]!.status).toBe("filled");
  });
});
