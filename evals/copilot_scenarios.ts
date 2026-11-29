import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type {
  ChecklistItemValue,
  FlagCategory,
  PhotoQualityIssue,
} from "../shared/contract.types.js";
import type { TranscriptInput } from "../src/pipeline/transcript_parser.js";
import type { LoadedSyntheticVisit } from "./loader.js";
import type { ExpectedFlag, ExpectedItem, ExpectedPhoto, ExpectedVisit } from "./types.js";

const SlotRefSchema = z.object({
  itemId: z.string().min(1),
  partId: z.string().min(1),
});

export const ScenarioPhotoManifestEntrySchema = z.object({
  file: z.string().min(1),
  capturedAtSeconds: z.number().min(0),
  subject: z.string().min(1),
  expectedSlot: SlotRefSchema.nullable(),
  additionalSlots: z.array(SlotRefSchema).optional(),
  qualityIssues: z.array(z.string()).default([]),
  overlayText: z.string().nullable().optional(),
  figmaPrompt: z.string().min(1),
});

const ScenarioEvidenceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("transcript"),
    segmentIndex: z.number().int().min(0),
    timeSeconds: z.number().min(0),
    quote: z.string().min(1),
  }),
  z.object({
    type: z.literal("photo"),
    file: z.string().min(1),
  }),
]);

export const ScenarioExpectedItemSchema = z.object({
  title: z.string().min(1),
  value: z.union([z.string(), z.array(z.string()), z.record(z.string(), z.array(z.string())), z.null()]),
  status: z.enum(["filled", "missing", "conflict", "needs_human", "not_applicable"]),
  confidence: z.number().min(0).max(1),
  evidence: z.array(ScenarioEvidenceSchema),
  note: z.string().default(""),
});

export const ScenarioExpectedOutputSchema = z.object({
  scenarioId: z.string().min(1),
  items: z.record(z.string(), ScenarioExpectedItemSchema),
  rejectedPhotos: z.array(z.object({ file: z.string().min(1), reason: z.string().min(1) })),
  unassignedPhotos: z.array(z.object({ file: z.string().min(1), reason: z.string().min(1) })),
  flags: z.array(
    z.object({
      level: z.enum(["high", "medium", "low"]),
      text: z.string().min(1),
      evidence: z.array(ScenarioEvidenceSchema),
    }),
  ),
});

export type ScenarioPhotoManifestEntry = z.infer<typeof ScenarioPhotoManifestEntrySchema>;
export type ScenarioExpectedOutput = z.infer<typeof ScenarioExpectedOutputSchema>;

type RawChecklist = {
  name?: string;
  type: string;
  blocks: Array<{
    name: string;
    segments: Array<{
      name: string;
      items: Array<{
        id: string;
        type: string;
        title?: string;
        parts?: Array<{ id: string; text?: string; title?: string }>;
      }>;
    }>;
  }>;
};

export interface LoadedCopilotScenario {
  scenarioDirName: string;
  dirPath: string;
  transcript: TranscriptInput;
  photoManifest: ScenarioPhotoManifestEntry[];
  expectedOutput: ScenarioExpectedOutput;
  checklist: Record<string, unknown>;
  /** Actual image files present in `<scenarioDir>/photos/<file>`. */
  availablePhotos: Array<{ file: string; absolutePath: string }>;
  /** Filenames in `photos.json` not yet exported into `<scenarioDir>/photos/`. */
  missingPhotoFiles: string[];
}

const QUALITY_ISSUE_MAP: Record<string, PhotoQualityIssue> = {
  blur: "blurry",
  blurry: "blurry",
  reflection: "glare_reflection",
  glare: "glare_reflection",
  "glare_reflection": "glare_reflection",
  finger: "finger_or_obstruction",
  "finger_or_obstruction": "finger_or_obstruction",
  "too dark": "too_dark",
  too_dark: "too_dark",
  overexposed: "overexposed",
  "partial view": "cut_off",
  cut_off: "cut_off",
};

function mapQualityIssues(raw: string[]): PhotoQualityIssue[] {
  const mapped = new Set<PhotoQualityIssue>();
  for (const label of raw) {
    const hit = QUALITY_ISSUE_MAP[label.trim().toLowerCase()];
    if (hit) mapped.add(hit);
  }
  return [...mapped];
}

function inferFlagCategory(text: string): FlagCategory {
  const lower = text.toLowerCase();
  if (/asbestos|fibre cement/.test(lower)) return "hazard";
  if (/contradict|conflict|disagree/.test(lower)) return "conflict";
  if (/missing|not yet collected|not collected|unusable|retake/.test(lower)) return "missing_info";
  if (/blur|dark|glare|reflection|finger/.test(lower)) return "photo_quality";
  if (/§\s*14a|heritage|noise limit|grid operator/.test(lower)) return "regulation";
  return "overlooked";
}

function extractFlagKeywords(text: string): string[] {
  const lower = text.toLowerCase();
  if (lower.includes("asbestos")) return ["asbestos", "fibre cement", "corrugated"];
  if (lower.includes("wooden board") || lower.includes("screw-in fuses") || lower.includes("meter cabinet")) {
    return ["meter cabinet", "screw", "wooden", "replacement"];
  }
  if (lower.includes("hot water")) return ["hot water", "tank", "combi"];
  if (lower.includes("narrow access") || lower.includes("64 cm")) return ["narrow", "64", "door", "stairs"];
  if (lower.includes("neighbour") || lower.includes("noise")) return ["neighbour", "neighbor", "noise"];
  if (lower.includes("not the owner") || lower.includes("parents own")) return ["owner", "sign", "consent"];
  if (lower.includes("heritage")) return ["heritage", "listed", "ensemble"];
  if (lower.includes("balcony solar")) return ["balcony", "800 w", "existing"];
  if (lower.includes("competing offer")) return ["competing", "18,000", "offer"];
  if (lower.includes("timeline")) return ["timeline", "bonus", "summer"];
  if (lower.includes("party wall")) return ["party wall", "1.25", "semi-detached"];
  if (lower.includes("power of attorney")) return ["power of attorney", "date of birth"];
  if (lower.includes("gas meter") || lower.includes("gas connection")) return ["gas", "meter"];
  if (lower.includes("missing required photos")) return ["missing", "service connection", "scaffolding", "tile"];
  if (lower.includes("meter documentation unusable")) return ["dark", "blur", "meter", "retake"];
  // Fallback: first distinctive words
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 5);
  return tokens.slice(0, 3).length > 0 ? tokens.slice(0, 3) : [text.slice(0, 20)];
}

function extractFreetextKeywords(value: string): string[] | undefined {
  // Dates like "04.07.1979" -> match the 4-digit year so both DD.MM.YYYY and ISO YYYY-MM-DD pass
  const dateMatch = value.match(/\b\d{2}\.\d{2}\.(\d{4})\b/);
  if (dateMatch?.[1]) {
    return [dateMatch[1]];
  }
  // Keep distinctive alphanumeric meter IDs or primary integer measurements (avoid brittle "1.85" vs "185 cm" / "2.00" vs "2 m")
  const meterIds = value.match(/\b(?:1[A-Z]{2,3}\d{8,}|\d{8,})\b/g);
  if (meterIds && meterIds.length > 0) {
    return [...new Set(meterIds)].slice(0, 2);
  }
  const intDims = value.match(/\b\d{2,3}\b/g);
  if (intDims && intDims.length > 0) {
    return [intDims[0]!];
  }
  const words = value
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  return words.length > 0 ? [words[0]!] : undefined;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function loadCopilotScenario(
  scenarioDir: string,
  checklistPath = path.resolve("fixtures/reonic/checklist/checklist.example.en.json"),
): Promise<LoadedCopilotScenario> {
  const [transcriptRaw, photosRaw, expectedRaw, checklistRaw] = await Promise.all([
    readFile(path.join(scenarioDir, "transcript.json"), "utf8"),
    readFile(path.join(scenarioDir, "photos.json"), "utf8"),
    readFile(path.join(scenarioDir, "expected_output.json"), "utf8"),
    readFile(checklistPath, "utf8"),
  ]);

  const transcript = JSON.parse(transcriptRaw) as TranscriptInput;
  const photoManifest = z.array(ScenarioPhotoManifestEntrySchema).parse(JSON.parse(photosRaw));
  const expectedOutput = ScenarioExpectedOutputSchema.parse(JSON.parse(expectedRaw));
  const checklist = JSON.parse(checklistRaw) as Record<string, unknown>;

  const availablePhotos: Array<{ file: string; absolutePath: string }> = [];
  const missingPhotoFiles: string[] = [];

  for (const p of photoManifest) {
    const abs = path.join(scenarioDir, "photos", p.file);
    if (await fileExists(abs)) {
      availablePhotos.push({ file: p.file, absolutePath: abs });
    } else {
      missingPhotoFiles.push(p.file);
    }
  }

  return {
    scenarioDirName: path.basename(scenarioDir),
    dirPath: scenarioDir,
    transcript,
    photoManifest,
    expectedOutput,
    checklist,
    availablePhotos,
    missingPhotoFiles,
  };
}

export async function loadAllCopilotScenarios(
  rootDir = path.resolve("fixtures/copilot_test_scenarios"),
  filterVisitId?: string,
): Promise<LoadedCopilotScenario[]> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .filter((name) => !filterVisitId || name === filterVisitId);

  return Promise.all(dirs.map((name) => loadCopilotScenario(path.join(rootDir, name))));
}

/**
 * Converts a `fixtures/copilot_test_scenarios/*` fixture into the shared `LoadedSyntheticVisit`
 * contract used by `evals/scorer.ts` and `evals/run_eval.ts`.
 *
 * When `includeMissingPhotos=false` (default for non-oracle runs if Figma JPEGs haven't been exported
 * into `<scenario>/photos/` yet), photo-only slots and missing photos are skipped so transcript extraction
 * can still be benchmarked cleanly without failing on missing image files.
 */
export function adaptScenarioToSyntheticVisit(
  scenario: LoadedCopilotScenario,
  opts: { includeMissingPhotos?: boolean } = {},
): LoadedSyntheticVisit {
  const includeAllPhotos = opts.includeMissingPhotos ?? scenario.missingPhotoFiles.length === 0;
  const rawChecklist = scenario.checklist as RawChecklist;
  const schemaIndex = new Map<
    string,
    { type: "Radio" | "Checkbox" | "Image" | "Freetext" | "Signature"; partsByText: Map<string, string> }
  >();

  for (const block of rawChecklist.blocks) {
    for (const seg of block.segments) {
      for (const item of seg.items) {
        if (
          item.type === "Radio" ||
          item.type === "Checkbox" ||
          item.type === "Image" ||
          item.type === "Freetext" ||
          item.type === "Signature"
        ) {
          const partsByText = new Map<string, string>();
          for (const part of item.parts ?? []) {
            const label = part.text ?? part.title;
            if (label) partsByText.set(label, part.id);
          }
          schemaIndex.set(item.id, { type: item.type, partsByText });
        }
      }
    }
  }

  const availableSet = new Set(scenario.availablePhotos.map((p) => p.file));
  const rejectedSet = new Set(scenario.expectedOutput.rejectedPhotos.map((r) => r.file));

  const photos: ExpectedPhoto[] = [];
  for (const p of scenario.photoManifest) {
    if (!includeAllPhotos && !availableSet.has(p.file)) continue;
    const issues = mapQualityIssues(p.qualityIssues);
    const hazards: string[] = [];
    const subjLower = p.subject.toLowerCase();
    if (/asbestos|corrugated fibre cement/.test(subjLower)) hazards.push("possible_asbestos_roof");
    if (/wooden board.*screw-in fuses|screw-in fuses.*wooden/.test(subjLower)) {
      hazards.push("outdated_meter_cabinet_screw_fuses");
    }

    const isRejected = rejectedSet.has(p.file);
    photos.push({
      file: p.file,
      sourcePath: `photos/${p.file}`,
      expectedItemId: p.expectedSlot?.itemId ?? null,
      expectedPartId: p.expectedSlot?.partId ?? null,
      // Non-rejected photos (e.g. corner fingertip leaving roof fully visible) remain usable (qualityOk=true)
      expectedQualityOk: !isRejected,
      expectedQualityIssues: isRejected ? issues : issues.filter((i) => i === "finger_or_obstruction"),
      expectedHazards: hazards,
    });
  }

  const items: ExpectedItem[] = [];
  const hiddenItemIds: string[] = [];

  for (const [itemId, entry] of Object.entries(scenario.expectedOutput.items)) {
    const schemaItem = schemaIndex.get(itemId);
    if (!schemaItem) continue;

    if (entry.status === "not_applicable") {
      // Non-signature out-of-scope items should remain omitted or missing (never filled)
      if (schemaItem.type !== "Signature") {
        hiddenItemIds.push(itemId);
      }
      continue;
    }

    // In transcript-only fallback mode (no JPEGs on disk yet), skip Image items & photo-only items
    if (!includeAllPhotos) {
      if (schemaItem.type === "Image") continue;
      const hasOnlyPhotoEvidence =
        entry.evidence.length > 0 && entry.evidence.every((ev) => ev.type === "photo");
      if (hasOnlyPhotoEvidence && entry.status === "filled") continue;
    }

    let expectedValue: ChecklistItemValue | undefined;
    let acceptableValues: ChecklistItemValue[] | undefined;
    let expectedKeywords: string[] | undefined;

    if (schemaItem.type === "Signature") {
      expectedValue = null;
    } else if (schemaItem.type === "Radio") {
      if (typeof entry.value === "string") {
        expectedValue = schemaItem.partsByText.get(entry.value) ?? entry.value;
      } else {
        expectedValue = null;
      }
      if (entry.status === "needs_human" && expectedValue !== null) {
        acceptableValues = [null];
      }
    } else if (schemaItem.type === "Checkbox") {
      if (Array.isArray(entry.value)) {
        expectedValue = entry.value.map((txt) => schemaItem.partsByText.get(txt) ?? txt);
      } else {
        expectedValue = null;
      }
      if (entry.status === "conflict" && expectedValue === null) {
        acceptableValues = [
          [],
          ["9bf40ee2-5231-49c2-af35-8b44eccbd5eb"],
          ["827fc899-04bc-45eb-856c-1256b88c168c"],
        ];
      }
    } else if (schemaItem.type === "Image") {
      expectedValue = entry.value;
    } else if (schemaItem.type === "Freetext") {
      if (typeof entry.value === "string") {
        expectedKeywords = extractFreetextKeywords(entry.value);
      } else {
        expectedValue = null;
      }
    }

    const evTypes = new Set(entry.evidence.map((e) => e.type));
    const requiredEvidenceTypes: Array<"photo" | "transcript"> | undefined =
      includeAllPhotos && evTypes.size > 0
        ? ([...evTypes] as Array<"photo" | "transcript">)
        : evTypes.has("transcript")
          ? ["transcript"]
          : undefined;

    items.push({
      itemId,
      itemType: schemaItem.type,
      title: entry.title,
      expectedStatus: entry.status,
      expectedValue,
      acceptableValues,
      expectedKeywords,
      requireEvidence: entry.evidence.length > 0 && (entry.status === "filled" || entry.status === "conflict"),
      requiredEvidenceTypes,
      notes: entry.note || undefined,
    });
  }

  const expectedFlags: ExpectedFlag[] = scenario.expectedOutput.flags
    .filter((f) => includeAllPhotos || f.evidence.some((e) => e.type === "transcript"))
    .map((f, idx) => ({
      id: `${scenario.scenarioDirName}-flag-${idx + 1}`,
      level: f.level,
      category: inferFlagCategory(f.text),
      keywordsAny: extractFlagKeywords(f.text),
      description: f.text,
    }));

  const hasHighFlag = expectedFlags.some((f) => f.level === "high");
  const difficulty: ExpectedVisit["difficulty"] =
    scenario.scenarioDirName.includes("baseline")
      ? "standard"
      : scenario.scenarioDirName.includes("hazards")
        ? "tricky"
        : "edge_case";

  const expected: ExpectedVisit = {
    visitId: scenario.scenarioDirName,
    title: scenario.transcript.meetingName ?? scenario.scenarioDirName,
    scenario: `Copilot scenario ${scenario.expectedOutput.scenarioId} (${scenario.availablePhotos.length}/${scenario.photoManifest.length} photos on disk)`,
    difficulty,
    checklistPath: "../../reonic/checklist/checklist.example.en.json",
    transcriptPath: "transcript.json",
    expectedReadyForQuote: !hasHighFlag,
    maxUnexpectedHighFlags: hasHighFlag ? 1 : 0,
    hiddenItemIds,
    photos,
    items,
    expectedFlags,
  };

  return {
    dirPath: scenario.dirPath,
    expected,
    checklist: scenario.checklist,
    transcript: scenario.transcript,
    photoPaths: scenario.availablePhotos,
  };
}
