import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSingleGiantPrompt } from "../evals/baseline.js";
import { exportDistilDataset } from "../evals/export_distil_dataset.js";
import { loadAllSyntheticVisits } from "../evals/loader.js";
import { OpenAiCompatLlmClient } from "../evals/offline_client.js";
import { buildOracleResponse, scoreOverrideTransition, scoreVisit } from "../evals/scorer.js";
import { PhotoQualityIssueSchema, SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";

type ConditionalAction = {
  action: "show" | "hide";
  condition: {
    type: "partFilled";
    filled: boolean;
    itemId: string;
    partId: string;
  };
};

type RawChecklist = {
  blocks: Array<{
    name: string;
    conditionalAction?: ConditionalAction;
    segments: Array<{
      name: string;
      conditionalAction?: ConditionalAction;
      items: Array<{
        id: string;
        type: string;
        conditionalAction?: ConditionalAction;
        parts?: Array<{ id: string }>;
      }>;
    }>;
  }>;
};

function indexChecklist(raw: RawChecklist) {
  const byId = new Map<string, { type: string; partIds: Set<string>; blockIndex: number; segmentIndex: number; itemIndex: number }>();
  for (let bi = 0; bi < raw.blocks.length; bi += 1) {
    const block = raw.blocks[bi]!;
    for (let si = 0; si < block.segments.length; si += 1) {
      const seg = block.segments[si]!;
      for (let ii = 0; ii < seg.items.length; ii += 1) {
        const item = seg.items[ii]!;
        byId.set(item.id, {
          type: item.type,
          partIds: new Set((item.parts ?? []).map((p) => p.id)),
          blockIndex: bi,
          segmentIndex: si,
          itemIndex: ii,
        });
      }
    }
  }
  return byId;
}

describe("synthetic visits ground-truth integrity", () => {
  it("loads all 9 synthetic visits with valid checklist UUIDs, partIds, conditional rules, transcripts, and photos", async () => {
    const visits = await loadAllSyntheticVisits();
    expect(visits.length).toBeGreaterThanOrEqual(9);

    const seenTranscriptPaths = new Set<string>();
    const seenQualityIssues = new Set<string>();

    for (const v of visits) {
      seenTranscriptPaths.add(v.expected.transcriptPath);
      const checklistRaw = v.checklist as RawChecklist;
      const checklistIndex = indexChecklist(checklistRaw);
      expect(v.transcript.segments.length).toBeGreaterThan(5);
      expect(v.photoPaths.length).toBe(v.expected.photos.length);

      // Verify conditionalAction ordering constraints defined in checklist.types.ts
      for (let bi = 0; bi < checklistRaw.blocks.length; bi += 1) {
        const block = checklistRaw.blocks[bi]!;
        if (block.conditionalAction) {
          const ref = checklistIndex.get(block.conditionalAction.condition.itemId);
          expect(ref, `Invalid block conditionalAction itemId in ${v.expected.visitId}`).toBeDefined();
          expect(ref!.blockIndex).toBeLessThan(bi);
          expect(ref!.partIds.has(block.conditionalAction.condition.partId)).toBe(true);
        }
        for (let si = 0; si < block.segments.length; si += 1) {
          const seg = block.segments[si]!;
          if (seg.conditionalAction) {
            const ref = checklistIndex.get(seg.conditionalAction.condition.itemId);
            expect(ref).toBeDefined();
            expect(ref!.blockIndex).toBe(bi);
            expect(ref!.segmentIndex).toBeLessThan(si);
            expect(ref!.partIds.has(seg.conditionalAction.condition.partId)).toBe(true);
          }
          for (let ii = 0; ii < seg.items.length; ii += 1) {
            const item = seg.items[ii]!;
            if (item.conditionalAction) {
              const ref = checklistIndex.get(item.conditionalAction.condition.itemId);
              expect(ref).toBeDefined();
              expect(ref!.blockIndex).toBe(bi);
              expect(ref!.segmentIndex).toBe(si);
              expect(ref!.itemIndex).toBeLessThan(ii);
              expect(ref!.partIds.has(item.conditionalAction.condition.partId)).toBe(true);
            }
          }
        }
      }

      for (const p of v.expected.photos) {
        for (const issue of p.expectedQualityIssues) {
          seenQualityIssues.add(issue);
        }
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

      for (const hiddenId of v.expected.hiddenItemIds) {
        expect(checklistIndex.has(hiddenId), `Missing hiddenItemId ${hiddenId} in ${v.expected.visitId}`).toBe(true);
      }

      for (const item of v.expected.items) {
        const schemaItem = checklistIndex.get(item.itemId);
        expect(schemaItem, `Missing itemId ${item.itemId} in ${v.expected.visitId}`).toBeDefined();
        expect(schemaItem?.type).toBe(item.itemType);

        const valuesToValidate = [
          ...(item.expectedValue !== undefined ? [item.expectedValue] : []),
          ...(item.acceptableValues ?? []),
        ];
        for (const val of valuesToValidate) {
          if (item.itemType === "Radio" && typeof val === "string") {
            expect(schemaItem?.partIds.has(val)).toBe(true);
          }
          if (item.itemType === "Checkbox" && Array.isArray(val)) {
            for (const partId of val) {
              expect(schemaItem?.partIds.has(partId)).toBe(true);
            }
          }
          if (item.itemType === "Image" && val && typeof val === "object" && !Array.isArray(val)) {
            for (const partId of Object.keys(val)) {
              expect(schemaItem?.partIds.has(partId)).toBe(true);
            }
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

    // All 3 Reonic starter transcripts must be scored in the suite
    expect(seenTranscriptPaths.has("../../reonic/transcripts/transcript-1.json")).toBe(true);
    expect(seenTranscriptPaths.has("../../reonic/transcripts/transcript-2.json")).toBe(true);
    expect(seenTranscriptPaths.has("../../reonic/transcripts/transcript-3.json")).toBe(true);

    // All 6 PhotoQualityIssue enum values must be covered across synthetic visits
    for (const issue of PhotoQualityIssueSchema.options) {
      expect(seenQualityIssues.has(issue), `Missing eval coverage for PhotoQualityIssue "${issue}"`).toBe(true);
    }
  });

  it("validates companion demo pack, hazard taxonomy, and multi-source fixtures", async () => {
    const demoDir = path.resolve("fixtures/demo_pack");
    const demoManifest = JSON.parse(await readFile(path.join(demoDir, "demo_manifest.json"), "utf8")) as {
      checklistPath: string;
      transcriptPath: string;
      initialUploadPhotos: string[];
      liveFollowUpUploadPhoto: { path: string };
      backupAsbestosVisual: { path: string };
    };
    await access(path.resolve(demoDir, demoManifest.checklistPath));
    await access(path.resolve(demoDir, demoManifest.transcriptPath));
    await access(path.resolve(demoDir, demoManifest.liveFollowUpUploadPhoto.path));
    await access(path.resolve(demoDir, demoManifest.backupAsbestosVisual.path));
    for (const p of demoManifest.initialUploadPhotos) {
      await access(path.resolve(demoDir, p));
    }

    const taxonomy = JSON.parse(await readFile(path.resolve("fixtures/reonic/hazard_taxonomy.json"), "utf8")) as {
      hazards: Array<{ slug: string; examplePhotos: string[] }>;
    };
    expect(taxonomy.hazards.length).toBeGreaterThanOrEqual(10);
    for (const h of taxonomy.hazards) {
      for (const file of h.examplePhotos) {
        await access(path.resolve("fixtures/reonic/images", file));
      }
    }

    const v9Dir = path.resolve("fixtures/synthetic_visits/visit_09_multisource_exposure_edge_cases");
    const email = JSON.parse(await readFile(path.join(v9Dir, "follow_up_email.json"), "utf8")) as {
      sourceType: string;
      expectedSupplementalFacts: unknown[];
    };
    const voice = JSON.parse(await readFile(path.join(v9Dir, "voice_note.json"), "utf8")) as {
      sourceType: string;
      transcriptText: string;
    };
    expect(email.sourceType).toBe("email");
    expect(email.expectedSupplementalFacts.length).toBeGreaterThanOrEqual(4);
    expect(voice.sourceType).toBe("voice_note");
    expect(voice.transcriptText.length).toBeGreaterThan(20);
  });
});

describe("eval scorer regression checks", () => {
  it("penalizes hallucinations on missing fields, missed visual hazards, and missed high-cost asbestos flags", async () => {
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
    // Drop visual hazard from asbestos photo
    broken.photos["Gemini_Generated_Image_j2dsl7j2dsl7j2ds.jpeg"]!.hazardsDetected = [];
    // Mark asbestos hazard flag as wrongly pre-resolved
    const asbestosFlag = broken.flags.find((f) => f.id === "exp-asbestos-roof");
    expect(asbestosFlag).toBeDefined();
    asbestosFlag!.resolved = true;

    const score = scoreVisit({
      expected: visit!.expected,
      actual: broken,
      transcriptSegmentCount: visit!.transcript.segments.length,
    });

    expect(score.metrics.antiHallucinationRate).toBeLessThan(1);
    expect(score.metrics.photoHazardRecall).toBeLessThan(1);
    expect(score.metrics.highFlagRecall).toBeLessThan(1);
    expect(score.failures.some((f) => f.category === "hallucination")).toBe(true);
    expect(score.failures.some((f) => f.category === "photo_hazard")).toBe(true);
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

  it("catches conditional visibility violations and Image extra-part leaks", async () => {
    const [condVisit] = await loadAllSyntheticVisits(undefined, "visit_08_conditional_pv_only");
    expect(condVisit).toBeDefined();

    const violated = buildOracleResponse(condVisit!.expected);
    // Wrongly fill conditionally hidden Heat Pump item
    violated.items["c3000000-0000-4000-8000-000000000001"] = {
      itemId: "c3000000-0000-4000-8000-000000000001",
      itemType: "Radio",
      title: "Distance to nearest neighbour",
      value: "p3000000-0000-4000-8000-000000000002",
      status: "filled",
      confidence: 0.7,
      evidence: [],
    };
    // Leak an unexpected extra partId into an Image item
    violated.items["c2000000-0000-4000-8000-000000000003"]!.value = {
      "p2000000-0000-4000-8000-000000000005": ["Gemini_Generated_Image_89lk0k89lk0k89lk.jpeg"],
      "unexpected-extra-part": ["rogue.jpeg"],
    };

    const score = scoreVisit({
      expected: condVisit!.expected,
      actual: violated,
      transcriptSegmentCount: condVisit!.transcript.segments.length,
    });

    expect(score.metrics.conditionalVisibilityAccuracy).toBeLessThan(1);
    expect(score.counts.hiddenItemsViolated).toBe(1);
    expect(score.failures.some((f) => f.category === "conditional_visibility")).toBe(true);
    expect(score.failures.some((f) => f.category === "item_value")).toBe(true);
  });

  it("accepts alternative acceptableValues (visit_07 meter cabinet replacement Yes vs Not sure)", async () => {
    const [visit07] = await loadAllSyntheticVisits(undefined, "visit_07_hoffmann_oil_hp_only");
    expect(visit07).toBeDefined();

    const alt = buildOracleResponse(visit07!.expected);
    alt.items["9e18fc3f-02f8-4064-bc94-9179ee9393de"]!.value = "b174a574-ffc1-40ec-9b8d-82e9fa590dd1"; // Yes
    const score = scoreVisit({
      expected: visit07!.expected,
      actual: alt,
      transcriptSegmentCount: visit07!.transcript.segments.length,
    });
    expect(score.overallScore).toBe(1);
    expect(score.failures).toEqual([]);
  });

  it("verifies override + flag-resolution transition flips readyForQuote and preserves raw evidence", async () => {
    const [visit01] = await loadAllSyntheticVisits(undefined, "visit_01_old_cabinet_frankfurt");
    expect(visit01).toBeDefined();

    const before = buildOracleResponse(visit01!.expected);
    const after = structuredClone(before);
    const itemId = "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b";
    after.items[itemId]!.value = "60547455-9b00-432e-81f4-38548958e783";
    after.items[itemId]!.status = "filled";
    after.items[itemId]!.userOverridden = true;
    for (const flag of after.flags) {
      if (flag.level === "high") flag.resolved = true;
    }
    after.summary.highFlagsCount = 0;
    after.summary.readyForQuote = true;

    const ok = scoreOverrideTransition({
      before,
      after,
      itemId,
      newValue: "60547455-9b00-432e-81f4-38548958e783",
      resolvedFlagIds: ["exp-old-cabinet", "exp-missing-hak"],
    });
    expect(ok.passed).toBe(true);
    expect(ok.failures).toEqual([]);

    // Now break raw evidence preservation and verify failure is detected
    const brokenAfter = structuredClone(after);
    brokenAfter.items[itemId]!.evidence = [];
    const bad = scoreOverrideTransition({
      before,
      after: brokenAfter,
      itemId,
      newValue: "60547455-9b00-432e-81f4-38548958e783",
      resolvedFlagIds: ["exp-old-cabinet", "exp-missing-hak"],
    });
    expect(bad.passed).toBe(false);
    expect(bad.failures.some((f) => f.message.includes("raw evidence"))).toBe(true);
  });

  it("builds a complete single-giant-prompt baseline payload for benchmarking", async () => {
    const [visit08] = await loadAllSyntheticVisits(undefined, "visit_08_conditional_pv_only");
    expect(visit08).toBeDefined();
    const prompt = buildSingleGiantPrompt({
      visitId: visit08!.expected.visitId,
      checklist: visit08!.checklist,
      transcript: visit08!.transcript,
      photoFilenames: visit08!.photoPaths.map((p) => p.file),
    });
    expect(prompt).toContain("visit_08_conditional_pv_only");
    expect(prompt).toContain("Gemini_Generated_Image_89lk0k89lk0k89lk.jpeg");
    expect(prompt).toContain("[0]");
    expect(prompt).toContain("c1000000-0000-4000-8000-000000000002");
  });

  it("validates Distil Labs JSONL dataset bundle (zero train/test visit leakage) and offline client payload", async () => {
    const distilDir = path.resolve("fixtures/distil_labs");
    const [trainRaw, testRaw, fullRaw, jobRaw] = await Promise.all([
      readFile(path.join(distilDir, "train.jsonl"), "utf8"),
      readFile(path.join(distilDir, "test.jsonl"), "utf8"),
      readFile(path.join(distilDir, "visits_full.jsonl"), "utf8"),
      readFile(path.join(distilDir, "job_description.json"), "utf8"),
    ]);

    const parseJsonl = (raw: string) =>
      raw
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { messages: Array<{ role: string; content: string }> });

    const trainRows = parseJsonl(trainRaw);
    const testRows = parseJsonl(testRaw);
    const fullRows = parseJsonl(fullRaw);
    const job = JSON.parse(jobRaw) as { train_visits: string[]; test_visits: string[] };

    expect(trainRows.length).toBeGreaterThan(100);
    expect(testRows.length).toBeGreaterThan(25);
    expect(fullRows.length).toBeGreaterThanOrEqual(9);
    expect(job.train_visits.filter((v) => job.test_visits.includes(v))).toEqual([]);

    for (const row of [...trainRows, ...testRows]) {
      expect(row.messages.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
      const parsedAssistant = JSON.parse(row.messages[2]!.content) as { itemId: string; status: string };
      expect(parsedAssistant.itemId).toBeTruthy();
      expect(["filled", "missing", "conflict", "needs_human"]).toContain(parsedAssistant.status);
    }

    const client = new OpenAiCompatLlmClient({ baseUrl: "http://localhost:11434/v1/", model: "reonic-distil" });
    const req = client.buildRequestBody({ prompt: "Extract checklist item" });
    expect(req.model).toBe("reonic-distil");
    expect(req.response_format).toEqual({ type: "json_object" });
    expect(typeof exportDistilDataset).toBe("function");
  });
});
