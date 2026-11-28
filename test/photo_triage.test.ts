import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PhotoAnalysisSchema,
  SiteVisitCopilotResponseSchema,
} from "../shared/contract.schema.js";
import { evaluateOverlookedRules } from "../src/integrations/rules.js";
import { FakeLlmClient, type GenerateJsonOptions, type LlmClient } from "../src/pipeline/llm_client.js";
import { runVisitPipeline } from "../src/pipeline/orchestrator.js";
import { analyzePhoto, extractImageSlotCandidates } from "../src/pipeline/photo_triage.js";

const CHECKLIST_PATH = path.resolve("fixtures/reonic/checklist/checklist.example.en.json");
const CHECKLIST = JSON.parse(readFileSync(CHECKLIST_PATH, "utf8")) as Record<string, unknown>;

function findSlotKey(prompt: string, titleSubstring: string): string {
  const escaped = titleSubstring.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = prompt.match(new RegExp(`- (S\\d{2}): [^\\n]*${escaped}`, "i"));
  if (!match?.[1]) throw new Error(`Slot key not found for "${titleSubstring}"`);
  return match[1];
}

describe("photo_triage & deterministic Image mapping (Person 1)", () => {
  it("extracts all 18 real Reonic ImagePart candidates from checklist.example.en.json", () => {
    const candidates = extractImageSlotCandidates(CHECKLIST);
    expect(candidates).toHaveLength(18);
    expect(candidates.some((c) => c.partId === "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5")).toBe(true);
    expect(candidates.some((c) => c.partId === "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f")).toBe(true);
    expect(candidates.some((c) => c.partId === "c2cc9f8f-e808-45d9-aae5-762d7e284408")).toBe(true);
  });

  it("fans out Meter 1.8.0 to BOTH PV and HP slots and enforces positive OCR before marking filled", async () => {
    const slotCandidates = extractImageSlotCandidates(CHECKLIST);

    // Case A: Illegible meter OCR -> fans out to 2 image_slot facts, stays needs_human in checklist
    const illegibleLlm = new FakeLlmClient((prompt) => ({
      slotKeys: [findSlotKey(prompt, "Meter 1.8.0")],
      detectedCategory: "electricity_meter",
      qualityOk: true,
      qualityIssues: [],
      caption: "Blurry digital meter display.",
      observations: ["Digital electricity meter"],
      ocrReadings: [{ kind: "meter_register", label: "1.8.0", value: "???", legible: false }],
      hazardsDetected: [],
      confidence: 0.9,
    }));

    const resIllegible = await runVisitPipeline({
      visitId: "visit-meter-illegible",
      checklist: CHECKLIST,
      transcript: { meetingName: "Meter test", segments: [] },
      photos: [{ file: "meter_blur.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" }],
      llm: illegibleLlm,
    });

    SiteVisitCopilotResponseSchema.parse(resIllegible);
    const pvMeter = resIllegible.items["2541a74d-d6fb-4c29-b866-1a159bdac688"]!;
    const hpMeter = resIllegible.items["8725cdfd-dd2a-4a6f-8de6-a927291132ab"]!;
    expect(pvMeter.value).toEqual({ "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f": ["meter_blur.jpg"] });
    expect(hpMeter.value).toEqual({ "c2cc9f8f-e808-45d9-aae5-762d7e284408": ["meter_blur.jpg"] });
    expect(pvMeter.status).toBe("needs_human");
    expect(hpMeter.status).toBe("needs_human");

    // Case B: Positive legible 1.8.0 reading + meter number -> BOTH PV and HP slots become filled
    const clearLlm = new FakeLlmClient((prompt) => ({
      slotKeys: [findSlotKey(prompt, "Meter 1.8.0")],
      detectedCategory: "electricity_meter",
      qualityOk: true,
      qualityIssues: [],
      caption: "Clear digital meter.",
      observations: ["Digital meter 1.8.0"],
      ocrReadings: [
        { kind: "meter_register", label: "1.8.0", value: "48312.7", unit: "kWh", legible: true },
        { kind: "meter_number", label: "Meter ID", value: "1EMH001234", legible: true },
      ],
      hazardsDetected: [],
      confidence: 0.95,
    }));

    const triageClear = await analyzePhoto({
      file: "meter_clear.jpg",
      mimeType: "image/jpeg",
      base64Data: "ZmFrZQ==",
      slotCandidates,
      llm: clearLlm,
    });
    const slotFacts = triageClear.facts.filter((f) => f.fieldHint.startsWith("image_slot:"));
    expect(slotFacts).toHaveLength(2);

    const resClear = await runVisitPipeline({
      visitId: "visit-meter-clear",
      checklist: CHECKLIST,
      transcript: { meetingName: "Meter clear", segments: [] },
      photos: [{ file: "meter_clear.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" }],
      llm: clearLlm,
    });
    expect(resClear.items["2541a74d-d6fb-4c29-b866-1a159bdac688"]?.status).toBe("filled");
    expect(resClear.items["8725cdfd-dd2a-4a6f-8de6-a927291132ab"]?.status).toBe("filled");
  });

  it("handles unrelated photos (slotKeys: []) and unknown keys without creating slot facts", async () => {
    const slotCandidates = extractImageSlotCandidates(CHECKLIST);
    const fakeLlm = new FakeLlmClient(() => ({
      slotKeys: ["S99"], // unknown key -> safely ignored
      detectedCategory: "ev_wallbox",
      qualityOk: true,
      qualityIssues: [],
      caption: "Existing EV wallbox in garage.",
      observations: ["Existing wallbox mounted on wall"],
      ocrReadings: [],
      hazardsDetected: [],
      confidence: 0.85,
    }));

    const result = await analyzePhoto({
      file: "wallbox.jpg",
      mimeType: "image/jpeg",
      base64Data: "ZmFrZQ==",
      slotCandidates,
      llm: fakeLlm,
    });
    PhotoAnalysisSchema.parse(result.analysis);
    expect(result.analysis.assignedItemId).toBeNull();
    expect(result.facts.filter((f) => f.fieldHint.startsWith("image_slot:"))).toHaveLength(0);
  });

  it("marks ambiguous roof photos needs_human, triggers Person 2 rules, and isolates per-photo failures", async () => {
    let callNum = 0;
    const mixedLlm: LlmClient = {
      name: "fake-mixed",
      async generateJson<T>(opts: GenerateJsonOptions): Promise<T> {
        callNum += 1;
        if (callNum === 1) {
          // Roof photo with suspected asbestos
          return {
            slotKeys: [findSlotKey(opts.prompt, "Roof surfaces not to cover")],
            detectedCategory: "roof",
            qualityOk: true,
            qualityIssues: [],
            caption: "Corrugated fibre cement roof.",
            observations: ["Weathered corrugated fibre cement panels"],
            ocrReadings: [],
            hazardsDetected: ["possible_asbestos_roof"],
            confidence: 0.91,
          } as T;
        }
        if (callNum === 2) {
          // Simulate transient failure on 2nd photo -> must NOT crash the visit
          throw new Error("Simulated timeout");
        }
        // 3rd photo: old meter cabinet
        return {
          slotKeys: [findSlotKey(opts.prompt, "Open meter cabinet")],
          detectedCategory: "meter_cabinet",
          qualityOk: true,
          qualityIssues: [],
          caption: "Old screw-fuse cabinet.",
          observations: ["Wooden board", "Ceramic screw-in fuses"],
          ocrReadings: [],
          hazardsDetected: ["outdated_meter_cabinet_screw_fuses"],
          confidence: 0.96,
        } as T;
      },
    };

    const res = await runVisitPipeline({
      visitId: "visit-mixed",
      checklist: CHECKLIST,
      transcript: { meetingName: "Mixed visit", segments: [] },
      photos: [
        { file: "roof_asbestos.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" },
        { file: "broken_photo.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" },
        { file: "cabinet_old.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" },
      ],
      maxPhotoConcurrency: 1,
      llm: mixedLlm,
    });

    SiteVisitCopilotResponseSchema.parse(res);

    // Failed photo isolated; other 2 succeeded
    expect(res.photos["broken_photo.jpg"]?.detectedCategory).toBe("processing_failed");
    expect(res.items["9b1143a1-f60c-4c6a-8344-c20a9f6817ee"]?.status).toBe("filled");

    // Ambiguous roof photo rerouted to "to cover" and held at needs_human
    const roofItem = res.items["1aa2942f-cf3c-4dbc-bd41-354d75390a11"]!;
    expect(roofItem.status).toBe("needs_human");
    expect(roofItem.value).toEqual({
      "842e9534-7f80-452a-b4af-4f8159b44e9a": ["roof_asbestos.jpg"],
      "c917b002-098d-4a22-bc66-b1846b33a641": [],
    });

    // Person 2 rules fired for BOTH asbestos and meter cabinet -> readyForQuote is false
    const flags = evaluateOverlookedRules({ items: res.items, photos: res.photos, facts: [] });
    expect(flags.filter((f) => f.level === "high").length).toBeGreaterThanOrEqual(2);
    expect(res.summary.readyForQuote).toBe(false);

    // Duplicate photo filenames rejected upfront
    await expect(
      runVisitPipeline({
        visitId: "visit-dup",
        checklist: CHECKLIST,
        transcript: { segments: [] },
        photos: [
          { file: "dup.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" },
          { file: "dup.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" },
        ],
        llm: mixedLlm,
      }),
    ).rejects.toThrow(/Duplicate photo identifier/);

    // Empty visit (0 photos, 0 transcript) must NEVER be readyForQuote
    const emptyRes = await runVisitPipeline({
      visitId: "visit-empty",
      checklist: CHECKLIST,
      transcript: { segments: [] },
      photos: [],
      llm: mixedLlm,
    });
    expect(emptyRes.summary.readyForQuote).toBe(false);
  });
});
