import { describe, expect, it } from "vitest";
import { loadAllSyntheticVisits } from "../evals/loader.js";
import { buildOracleResponse, scoreVisit } from "../evals/scorer.js";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";

type RawChecklist = {
  blocks: Array<{
    segments: Array<{
      items: Array<{
        id: string;
        type: string;
        parts?: Array<{ id: string }>;
      }>;
    }>;
  }>;
};

function indexChecklist(raw: RawChecklist) {
  const byId = new Map<string, { type: string; partIds: Set<string> }>();
  for (const block of raw.blocks) {
    for (const seg of block.segments) {
      for (const item of seg.items) {
        byId.set(item.id, {
          type: item.type,
          partIds: new Set((item.parts ?? []).map((p) => p.id)),
        });
      }
    }
  }
  return byId;
}

describe("synthetic visits ground-truth integrity", () => {
  it("loads all 5 synthetic visits with valid checklist UUIDs, partIds, transcripts, and photos", async () => {
    const visits = await loadAllSyntheticVisits();
    expect(visits.length).toBeGreaterThanOrEqual(5);

    for (const v of visits) {
      const checklistIndex = indexChecklist(v.checklist as RawChecklist);
      expect(v.transcript.segments.length).toBeGreaterThan(5);
      expect(v.photoPaths.length).toBe(v.expected.photos.length);

      for (const p of v.expected.photos) {
        if (p.expectedItemId !== null) {
          const schemaItem = checklistIndex.get(p.expectedItemId);
          expect(schemaItem, `Missing checklist itemId ${p.expectedItemId} in ${v.expected.visitId}`).toBeDefined();
          expect(schemaItem?.type).toBe("Image");
          if (p.expectedPartId !== null) {
            expect(
              schemaItem?.partIds.has(p.expectedPartId),
              `Missing Image partId ${p.expectedPartId} in ${v.expected.visitId}`,
            ).toBe(true);
          }
        }
      }

      for (const item of v.expected.items) {
        const schemaItem = checklistIndex.get(item.itemId);
        expect(schemaItem, `Missing itemId ${item.itemId} in ${v.expected.visitId}`).toBeDefined();
        expect(schemaItem?.type).toBe(item.itemType);

        if (item.itemType === "Radio" && typeof item.expectedValue === "string") {
          expect(schemaItem?.partIds.has(item.expectedValue)).toBe(true);
        }
        if (item.itemType === "Checkbox" && Array.isArray(item.expectedValue)) {
          for (const partId of item.expectedValue) {
            expect(schemaItem?.partIds.has(partId)).toBe(true);
          }
        }
        if (
          item.itemType === "Image" &&
          item.expectedValue &&
          typeof item.expectedValue === "object" &&
          !Array.isArray(item.expectedValue)
        ) {
          for (const partId of Object.keys(item.expectedValue)) {
            expect(schemaItem?.partIds.has(partId)).toBe(true);
          }
        }
      }

      const oracle = buildOracleResponse(v.expected);
      SiteVisitCopilotResponseSchema.parse(oracle);
      const score = scoreVisit({
        expected: v.expected,
        actual: oracle,
        transcriptSegmentCount: v.transcript.segments.length,
      });

      expect(score.failures).toEqual([]);
      expect(score.overallScore).toBe(1);
    }
  });
});

describe("eval scorer regression checks", () => {
  it("penalizes hallucinations on missing fields and missed high-cost asbestos flags", async () => {
    const [visit] = await loadAllSyntheticVisits(undefined, "visit_02_asbestos_roof_tank_conflict");
    expect(visit).toBeDefined();

    const broken = buildOracleResponse(visit!.expected);
    // Hallucinate heritage status (which is ground-truth missing)
    broken.items["e38f2040-5ad2-462f-8bc6-6a44b1dc9762"] = {
      itemId: "e38f2040-5ad2-462f-8bc6-6a44b1dc9762",
      itemType: "Radio",
      title: "Is the building listed (heritage protection)?",
      value: "5f14b66f-ab89-4d37-acaa-bddc0666d4fd",
      status: "filled",
      confidence: 0.9,
      evidence: [],
    };
    // Drop asbestos hazard flag
    broken.flags = broken.flags.filter((f) => f.id !== "exp-asbestos-roof");

    const score = scoreVisit({
      expected: visit!.expected,
      actual: broken,
      transcriptSegmentCount: visit!.transcript.segments.length,
    });

    expect(score.metrics.antiHallucinationRate).toBeLessThan(1);
    expect(score.metrics.highFlagRecall).toBeLessThan(1);
    expect(score.failures.some((f) => f.category === "hallucination")).toBe(true);
    expect(score.failures.some((f) => f.category === "flag_missed")).toBe(true);
  });

  it("penalizes false-positive high flags on clean ready-for-quote control visit", async () => {
    const [clean] = await loadAllSyntheticVisits(undefined, "visit_03_clean_ready_for_quote");
    expect(clean).toBeDefined();

    const falseAlarm = buildOracleResponse(clean!.expected);
    falseAlarm.summary.readyForQuote = false;
    falseAlarm.summary.highFlagsCount = 1;
    falseAlarm.flags.push({
      id: "false-cabinet-alarm",
      level: "high",
      category: "overlooked",
      title: "False alarm meter cabinet",
      text: "Incorrectly flagged modern cabinet.",
      relatedItemIds: [],
      evidence: [],
      resolved: false,
    });

    const score = scoreVisit({
      expected: clean!.expected,
      actual: falseAlarm,
      transcriptSegmentCount: clean!.transcript.segments.length,
    });

    expect(score.metrics.readyForQuoteMatch).toBe(false);
    expect(score.counts.unexpectedHighFlags).toBe(1);
    expect(score.failures.some((f) => f.category === "flag_false_high")).toBe(true);
    expect(score.overallScore).toBeLessThan(0.9);
  });
});
