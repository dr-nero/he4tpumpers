import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { extractFillableChecklistItems } from "../src/pipeline/checklist_catalog.js";
import { FakeLlmClient, type GenerateJsonOptions, type LlmClient } from "../src/pipeline/llm_client.js";
import { runVisitPipeline } from "../src/pipeline/orchestrator.js";
import {
  parseTranscriptFacts,
  type TranscriptInput,
} from "../src/pipeline/transcript_parser.js";

const CHECKLIST = JSON.parse(
  readFileSync(path.resolve("fixtures/reonic/checklist/checklist.example.en.json"), "utf8"),
) as Record<string, unknown>;

const TRANSCRIPT_1 = JSON.parse(
  readFileSync(path.resolve("fixtures/reonic/transcripts/transcript-1.json"), "utf8"),
) as TranscriptInput;

describe("transcript_parser & cross-source conflict detection (Person 1)", () => {
  it("extracts itemId-grounded Fact[] with verified segmentIndex and ignores out-of-range indices", async () => {
    const items = extractFillableChecklistItems(CHECKLIST);
    const timelineItem = items.find((i) => i.title.toLowerCase().includes("when should the project"));
    expect(timelineItem).toBeDefined();

    const fakeLlm = new FakeLlmClient(() => ({
      speakerRoles: [
        { speaker: "Speaker 1", role: "consultant" },
        { speaker: "Speaker 2", role: "homeowner" },
      ],
      facts: [
        {
          itemKey: timelineItem!.itemKey,
          optionKeys: ["O1"], // "As soon as possible"
          textValue: null,
          segmentIndex: 12,
          quote: "Honestly, as soon as possible. The old boiler is really struggling.",
          confidence: 0.95,
        },
        {
          // Negation-dropping quote at valid segmentIndex -> must be rejected!
          itemKey: timelineItem!.itemKey,
          optionKeys: ["O2"],
          textValue: null,
          segmentIndex: 12,
          quote: "Honestly, as soon as possible. The old boiler is not struggling.",
          confidence: 0.92,
        },
        {
          // Fabricated quote at a valid in-range segmentIndex -> must be rejected
          itemKey: timelineItem!.itemKey,
          optionKeys: ["O2"],
          textValue: null,
          segmentIndex: 12,
          quote: "We definitely want to wait six months before starting.",
          confidence: 0.92,
        },
        {
          // Ambiguous 2-option Radio response with real quote -> must be rejected
          itemKey: timelineItem!.itemKey,
          optionKeys: ["O1", "O2"],
          textValue: null,
          segmentIndex: 12,
          quote: "Honestly, as soon as possible. The old boiler is really struggling.",
          confidence: 0.91,
        },
        {
          // Out-of-bounds segmentIndex -> must be dropped
          itemKey: timelineItem!.itemKey,
          optionKeys: ["O2"],
          textValue: null,
          segmentIndex: 9999,
          quote: "Invented quote",
          confidence: 0.9,
        },
      ],
    }));

    const facts = await parseTranscriptFacts({
      transcript: TRANSCRIPT_1,
      checklist: CHECKLIST,
      checklistSummary: "h360Offer",
      llm: fakeLlm,
    });

    expect(facts).toHaveLength(1);
    const f = facts[0]!;
    expect(f.itemId).toBe(timelineItem!.itemId);
    expect(f.value).toBe(timelineItem!.options[0]!.partId);
    expect(f.displayValue).toBe("As soon as possible");
    expect(f.evidence?.type).toBe("transcript");
    if (f.evidence?.type === "transcript") {
      expect(f.evidence.segmentIndex).toBe(12);
      expect(f.evidence.timeSeconds).toBe(TRANSCRIPT_1.segments[12]!.timeSeconds);
      expect(f.evidence.speaker).toContain("homeowner");
    }
  });

  it("detects photo-vs-transcript conflict on hot water supply and emits a Person 2 conflict flag", async () => {
    const items = extractFillableChecklistItems(CHECKLIST);
    const hotWaterItem = items.find((i) => i.title.toLowerCase().includes("how is hot water supplied"));
    const timelineItem = items.find((i) => i.title.toLowerCase().includes("when should the project"));
    expect(hotWaterItem).toBeDefined();
    expect(timelineItem).toBeDefined();

    const tankOpt = hotWaterItem!.options.find((o) => o.text.toLowerCase().includes("tank"))!;
    const instantOpt = hotWaterItem!.options.find((o) =>
      o.text.toLowerCase().includes("instantaneous"),
    )!;

    const dualLlm: LlmClient = {
      name: "fake-dual",
      async generateJson<T>(opts: GenerateJsonOptions): Promise<T> {
        if (opts.imageBase64) {
          // Photo shows a standing hot water storage tank
          return {
            slotKeys: ["S07"],
            detectedCategory: "heating_system",
            qualityOk: true,
            qualityIssues: [],
            caption: "Gas boiler next to a standing hot water storage tank.",
            observations: ["Standing hot water storage cylinder visible"],
            ocrReadings: [],
            hazardsDetected: [],
            itemFacts: [
              {
                itemKey: hotWaterItem!.itemKey,
                optionKeys: [tankOpt.optionKey],
                textValue: null,
                confidence: 0.92,
              },
            ],
            confidence: 0.92,
          } as T;
        }
        // Transcript says homeowner has an instantaneous water heater + wants ASAP
        return {
          speakerRoles: [
            { speaker: "Speaker 1", role: "consultant" },
            { speaker: "Speaker 2", role: "homeowner" },
          ],
          facts: [
            {
              itemKey: hotWaterItem!.itemKey,
              optionKeys: [instantOpt.optionKey],
              textValue: null,
              segmentIndex: 0,
              quote: "We just have a small instantaneous heater under the sink.",
              confidence: 0.88,
            },
            {
              itemKey: timelineItem!.itemKey,
              optionKeys: ["O1"],
              textValue: null,
              segmentIndex: 1,
              quote: "As soon as possible please.",
              confidence: 0.95,
            },
          ],
        } as T;
      },
    };

    const res = await runVisitPipeline({
      visitId: "visit-conflict-test",
      checklist: CHECKLIST,
      transcript: {
        meetingName: "Conflict visit",
        segments: [
          {
            timeSeconds: 12.5,
            speaker: "Speaker 2",
            text: "We just have a small instantaneous heater under the sink.",
          },
          { timeSeconds: 20.0, speaker: "Speaker 2", text: "As soon as possible please." },
        ],
      },
      photos: [{ file: "boiler_tank.jpg", mimeType: "image/jpeg", base64Data: "ZmFrZQ==" }],
      llm: dualLlm,
    });

    SiteVisitCopilotResponseSchema.parse(res);

    // 1. Timeline item cleanly filled from transcript
    const tlResult = res.items[timelineItem!.itemId]!;
    expect(tlResult.status).toBe("filled");
    expect(tlResult.displayValue).toBe("As soon as possible");

    // 2. Hot water item flagged as CONFLICT with BOTH photo and transcript evidence
    const hwResult = res.items[hotWaterItem!.itemId]!;
    expect(hwResult.status).toBe("conflict");
    expect(hwResult.evidence.some((e) => e.type === "photo")).toBe(true);
    expect(hwResult.evidence.some((e) => e.type === "transcript")).toBe(true);
    expect(hwResult.note).toMatch(/Photo shows/i);

    // 3. Person 2's evaluateOverlookedRules automatically emitted a conflict PlannerFlag
    expect(res.flags.some((f) => f.category === "conflict" && f.relatedItemIds.includes(hotWaterItem!.itemId))).toBe(true);
    expect(res.summary.conflictCount).toBe(1);
    expect(res.summary.readyForQuote).toBe(false);
  });
});
