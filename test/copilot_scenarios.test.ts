import { describe, expect, it } from "vitest";
import { adaptScenarioToSyntheticVisit, loadAllCopilotScenarios } from "../evals/copilot_scenarios.js";
import { buildOracleResponse, scoreVisit } from "../evals/scorer.js";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";

type RawChecklist = {
  blocks: Array<{
    segments: Array<{
      items: Array<{
        id: string;
        type: string;
        parts?: Array<{ id: string; text?: string; title?: string }>;
      }>;
    }>;
  }>;
};

describe("copilot_test_scenarios (A, B, C) integrity & eval adaptation", () => {
  it("validates all 3 scenarios: 62 checklist items, exact quotes, ascending timestamps, photo manifests, and 100% oracle score", async () => {
    const scenarios = await loadAllCopilotScenarios();
    expect(scenarios.map((s) => s.scenarioDirName)).toEqual([
      "scenario_a_baseline",
      "scenario_b_hazards_conflicts",
      "scenario_c_gaps_noise",
    ]);

    for (const sc of scenarios) {
      const checklist = sc.checklist as RawChecklist;
      const schemaById = new Map<string, { type: string; partIds: Set<string>; partTexts: Set<string> }>();
      for (const b of checklist.blocks) {
        for (const s of b.segments) {
          for (const it of s.items) {
            if (it.type === "Title" || it.type === "Description") continue;
            schemaById.set(it.id, {
              type: it.type,
              partIds: new Set((it.parts ?? []).map((p) => p.id)),
              partTexts: new Set((it.parts ?? []).map((p) => p.text ?? p.title ?? "").filter(Boolean)),
            });
          }
        }
      }

      // Every fillable/signature checklist item (62 total) must be present
      expect(Object.keys(sc.expectedOutput.items).length).toBe(schemaById.size);
      expect(schemaById.size).toBe(62);

      // Strictly ascending transcript timestamps
      const segments = sc.transcript.segments;
      expect(segments.length).toBeGreaterThan(100);
      for (let i = 1; i < segments.length; i += 1) {
        expect(segments[i]!.timeSeconds).toBeGreaterThan(segments[i - 1]!.timeSeconds);
      }
      const maxTime = segments[segments.length - 1]!.timeSeconds;

      // Photo manifest timestamps and slot consistency
      const manifestFiles = new Set(sc.photoManifest.map((p) => p.file));
      const rejectedFiles = new Set(sc.expectedOutput.rejectedPhotos.map((r) => r.file));
      const unassignedFiles = new Set(sc.expectedOutput.unassignedPhotos.map((u) => u.file));
      const assignedFiles = new Set<string>();

      for (const p of sc.photoManifest) {
        expect(p.capturedAtSeconds).toBeGreaterThanOrEqual(0);
        expect(p.capturedAtSeconds).toBeLessThanOrEqual(maxTime + 30);
        if (p.expectedSlot) {
          const item = schemaById.get(p.expectedSlot.itemId);
          expect(item?.type).toBe("Image");
          expect(item?.partIds.has(p.expectedSlot.partId)).toBe(true);
        }
      }

      // Validate every expected item's UUID, option text/partId, and verbatim quotes
      for (const [itemId, entry] of Object.entries(sc.expectedOutput.items)) {
        const schema = schemaById.get(itemId);
        expect(schema, `Unknown itemId ${itemId} in ${sc.scenarioDirName}`).toBeDefined();

        if (schema!.type === "Radio" && typeof entry.value === "string") {
          expect(schema!.partTexts.has(entry.value), `Bad Radio text "${entry.value}" in ${sc.scenarioDirName}`).toBe(
            true,
          );
        }
        if (schema!.type === "Checkbox" && Array.isArray(entry.value)) {
          for (const val of entry.value) {
            expect(schema!.partTexts.has(val), `Bad Checkbox text "${val}" in ${sc.scenarioDirName}`).toBe(true);
          }
        }
        if (schema!.type === "Image" && entry.value && typeof entry.value === "object" && !Array.isArray(entry.value)) {
          for (const [partId, files] of Object.entries(entry.value)) {
            expect(schema!.partIds.has(partId)).toBe(true);
            for (const f of files) {
              expect(manifestFiles.has(f)).toBe(true);
              assignedFiles.add(f);
            }
          }
        }

        for (const ev of entry.evidence) {
          if (ev.type === "transcript") {
            const seg = segments[ev.segmentIndex];
            expect(seg, `Invalid segmentIndex ${ev.segmentIndex} in ${sc.scenarioDirName}`).toBeDefined();
            expect(seg!.text.includes(ev.quote), `Quote not verbatim in seg ${ev.segmentIndex}: "${ev.quote}"`).toBe(
              true,
            );
          } else {
            expect(manifestFiles.has(ev.file)).toBe(true);
          }
        }
      }

      // Every photo in manifest is accounted for as assigned, rejected, or unassigned
      for (const file of manifestFiles) {
        expect(
          assignedFiles.has(file) || rejectedFiles.has(file) || unassignedFiles.has(file),
          `Photo ${file} unaccounted for in ${sc.scenarioDirName}`,
        ).toBe(true);
      }

      // Every photo in photos.json must now exist on disk in photos/
      expect(sc.missingPhotoFiles, `Missing exported photos in ${sc.scenarioDirName}`).toEqual([]);
      expect(sc.availablePhotos.length).toBe(sc.photoManifest.length);

      // Full oracle conversion reaches 100% with zero failures
      const adapted = adaptScenarioToSyntheticVisit(sc);
      expect(adapted.photoPaths.length).toBe(sc.photoManifest.length);
      const oracle = buildOracleResponse(adapted.expected);
      SiteVisitCopilotResponseSchema.parse(oracle);
      const score = scoreVisit({
        expected: adapted.expected,
        actual: oracle,
        transcriptSegmentCount: sc.transcript.segments.length,
      });

      expect(score.failures).toEqual([]);
      expect(score.overallScore).toBe(1);
    }
  });
});
