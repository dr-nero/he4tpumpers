import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PhotoAnalysis, PhotoQualityIssue } from "../../shared/contract.types.js";
import type { ExtractedFact } from "../pipeline/llm_client.js";
import { exampleChecklist as checklist } from "../visits/checklist.js";
import type { Pipeline } from "./pipeline.js";

// Fake pipeline with fixed answers, for tests and for `FAKE_PIPELINE=1` (dev page without Gemini).
// Photos: looked up in fixtures/reonic/image_catalog.json by filename, else by keywords in the filename.
// Transcript: up to 3 fixed answers, each quoting a segment that really contains it.

const part = (itemId: string, label: RegExp) => {
  const p = checklist.byId.get(itemId)?.parts.find((x) => label.test(x.label));
  if (!p) throw new Error(`fake pipeline: no part ${label} on ${itemId}`);
  return p.id;
};
export const FAKE_IDS = {
  METER_PHOTOS: "9b1143a1-f60c-4c6a-8344-c20a9f6817ee", // Image "Photos of the meter cabinet"
  HAK: "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287", // Image "Photo of the service connection box"
  ROOF_TILE_PHOTO: "8386b490-4831-4fd2-b8b1-2b2029872d15", // Image "Photo of a roof tile"
  REPLACEMENT: "9e18fc3f-02f8-4064-bc94-9179ee9393de", // Radio "Meter cabinet replacement"
  TILE: "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b", // Radio "Tile type"
  HOT_WATER: "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a", // Checkbox "How is hot water supplied?"
  SYSTEM_SIZE: "6c27d96c-a094-4a04-a792-66b929c22029", // Radio "Desired system size in kWp"
};
const I = FAKE_IDS;
const firstSlot = (itemId: string) => checklist.byId.get(itemId)!.parts[0]!.id;

type CatalogEntry = {
  file: string; category: string; suggestedItemId: string | null; suggestedPartId: string | null;
  qualityOk: boolean; qualityIssues: PhotoQualityIssue[]; hazards: string[]; summary: string;
};
const catalogFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "reonic", "image_catalog.json");
const catalog = new Map<string, CatalogEntry>(
  (JSON.parse(readFileSync(catalogFile, "utf8")) as { images: CatalogEntry[] }).images.map((e) => [e.file, e]));

const photoFact = (fieldHint: string, value: string, caption: string): ExtractedFact =>
  ({ fieldHint, value, confidence: 0.85, source: "photo", evidenceRef: { type: "photo", caption } });

function fakeAnalyze(file: string): { analysis: PhotoAnalysis; facts: ExtractedFact[] } {
  const base = { file, qualityOk: true, qualityIssues: [] as PhotoQualityIssue[], observations: [] as string[], hazardsDetected: [] as string[], confidence: 0.9 };
  const known = catalog.get(file);
  if (known) {
    const facts = known.hazards.includes("outdated_meter_cabinet_screw_fuses")
      ? [photoFact(I.REPLACEMENT, part(I.REPLACEMENT, /^yes$/i), known.summary.slice(0, 200))] : [];
    return {
      analysis: { ...base, assignedItemId: known.suggestedItemId, assignedPartId: known.suggestedPartId, detectedCategory: known.category,
        qualityOk: known.qualityOk, qualityIssues: known.qualityIssues, hazardsDetected: known.hazards, observations: [known.summary] },
      facts,
    };
  }
  const name = file.toLowerCase();
  if (/meter.?cabinet/.test(name)) return {
    analysis: { ...base, assignedItemId: I.METER_PHOTOS, assignedPartId: firstSlot(I.METER_PHOTOS), detectedCategory: "meter_cabinet_open",
      observations: ["screw fuses, no spare field"], hazardsDetected: ["outdated_meter_cabinet_screw_fuses"] },
    facts: [photoFact(I.REPLACEMENT, part(I.REPLACEMENT, /^yes$/i), "screw fuses, no spare field")],
  };
  if (/hak|service.?connection|house.?connection/.test(name)) return {
    analysis: { ...base, assignedItemId: I.HAK, assignedPartId: firstSlot(I.HAK), detectedCategory: "service_connection_box" },
    facts: [],
  };
  if (/roof|tile/.test(name)) return {
    analysis: { ...base, assignedItemId: I.ROOF_TILE_PHOTO, assignedPartId: firstSlot(I.ROOF_TILE_PHOTO), detectedCategory: "roof_tile",
      ...(/blur/.test(name) ? { qualityOk: false, qualityIssues: ["blurry" as const] } : {}) },
    facts: [photoFact(I.TILE, part(I.TILE, /frankfurt/i), "Frankfurt pan tiles")],
  };
  return { analysis: { ...base, assignedItemId: null, assignedPartId: null, detectedCategory: "unclassified", confidence: 0.3 }, facts: [] };
}

export function fakePipeline(): Pipeline {
  return {
    models: ["fake"],
    analyzePhoto: async ({ file }) => fakeAnalyze(file),
    // Each answer quotes the first segment that really says it (transcript-1: #222 "ten point eight kilowatt
    // peak", #211 "They're beaver tails, I think", #113 "the hot water comes from this tank"). No such segment → no fact.
    parseTranscript: async ({ transcript }) => {
      const facts: ExtractedFact[] = [];
      const answer = (pattern: RegExp, fieldHint: string, value: string | string[], confidence: number) => {
        const idx = transcript.segments.findIndex((s) => pattern.test(s.text));
        if (idx < 0) return;
        const s = transcript.segments[idx]!;
        facts.push({ fieldHint, value, confidence, source: "transcript",
          evidenceRef: { type: "transcript", segmentIndex: idx, timeSeconds: s.timeSeconds, speaker: s.speaker, quote: s.text.slice(0, 200) } });
      };
      answer(/kilowatt peak|kwp/i, I.SYSTEM_SIZE, part(I.SYSTEM_SIZE, /10-15/), 0.8);
      answer(/beaver/i, I.TILE, part(I.TILE, /beaver/i), 0.6); // the homeowner's guess; the photo says Frankfurt
      answer(/hot water.*tank|tank.*hot water/i, I.HOT_WATER, [part(I.HOT_WATER, /tank/i)], 0.7);
      return facts;
    },
  };
}
