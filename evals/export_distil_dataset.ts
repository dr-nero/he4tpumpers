import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface DistilMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface DistilJsonlRow {
  messages: DistilMessage[];
}

interface CatalogImage {
  file: string;
  category: string;
  qualityOk: boolean;
  qualityIssues: string[];
  hazards: string[];
  summary: string;
}

interface RawChecklistPart {
  id: string;
  text?: string;
  title?: string;
}

interface RawChecklistItem {
  id: string;
  type: string;
  title?: string;
  description?: string;
  required?: boolean;
  parts?: RawChecklistPart[];
}

interface RawChecklist {
  name?: string;
  type: string;
  blocks: Array<{
    name: string;
    segments: Array<{
      name: string;
      items: RawChecklistItem[];
    }>;
  }>;
}

interface RawExpectedVisit {
  visitId: string;
  title: string;
  scenario: string;
  difficulty: string;
  checklistPath: string;
  transcriptPath: string;
  expectedReadyForQuote: boolean;
  hiddenItemIds?: string[];
  photos: Array<{
    file: string;
    sourcePath: string;
    expectedItemId: string | null;
    expectedPartId: string | null;
    expectedQualityOk: boolean;
    expectedQualityIssues?: string[];
    expectedHazards?: string[];
  }>;
  items: Array<{
    itemId: string;
    itemType: "Radio" | "Checkbox" | "Image" | "Freetext" | "Signature";
    title: string;
    expectedStatus: "filled" | "missing" | "conflict" | "needs_human";
    expectedValue?: unknown;
    expectedKeywords?: string[];
    notes?: string;
  }>;
  expectedFlags: Array<{
    id: string;
    level: string;
    category: string;
    keywordsAny: string[];
    relatedItemId?: string;
    description?: string;
  }>;
}

interface RawTranscript {
  meetingName?: string;
  segments: Array<{
    timeSeconds: number;
    speaker: string;
    text: string;
  }>;
}

const DEFAULT_TEST_VISITS = new Set([
  "visit_02_asbestos_roof_tank_conflict",
  "visit_03_clean_ready_for_quote",
]);

const SYNTHETIC_IMAGE_SUMMARIES: Record<string, string> = {
  "boiler_room_too_dark.jpeg":
    "Severely underexposed, very dark photo of basement boiler/utility room corner; pipes faintly visible but too dark to inspect details.",
  "meter_overexposed.jpeg":
    "Severely overexposed, blown-out photo of digital electricity meter; casing, OBIS label, and serial number are washed out white and unreadable.",
};

const ITEM_SYSTEM_PROMPT =
  "You are an offline Reonic solar PV & heat pump site-visit checklist extractor running locally without internet access. " +
  "Given one target checklist item (with allowed option UUIDs), visual photo observations, and the numbered meeting transcript, " +
  "output strict JSON with keys {itemId, itemType, status, value, displayValue, note}. " +
  "Rules: (1) Never invent facts — if unsupported, set status='missing' and value=null. " +
  "(2) Signature items are always status='needs_human' and value=null. " +
  "(3) If photo observations and homeowner transcript disagree, set status='conflict' and explain both in note. " +
  "(4) Prefer later consultant measurements or corrections over earlier homeowner guesses. " +
  "(5) Return exact option/part UUIDs from the item schema.";

const FULL_VISIT_SYSTEM_PROMPT =
  "You are an offline Reonic solar PV & heat pump site-visit checklist extractor running locally without internet access. " +
  "Given target checklist items, visual photo observations, and the numbered meeting transcript, output strict JSON " +
  "mapping every itemId to {status, value, note} plus readyForQuote (boolean) and high-priority cost-impact flags. " +
  "Never hallucinate missing fields; Signature items must be status='needs_human' with value=null.";

function indexChecklistItems(checklist: RawChecklist): Map<string, { block: string; segment: string; item: RawChecklistItem }> {
  const map = new Map<string, { block: string; segment: string; item: RawChecklistItem }>();
  for (const block of checklist.blocks) {
    for (const seg of block.segments) {
      for (const item of seg.items) {
        map.set(item.id, { block: block.name, segment: seg.name, item });
      }
    }
  }
  return map;
}

function resolveDisplayValue(
  itemType: string,
  expectedValue: unknown,
  expectedKeywords: string[] | undefined,
  schemaItem?: RawChecklistItem,
): unknown {
  if (expectedValue === null || expectedValue === undefined) {
    if (itemType === "Freetext" && expectedKeywords && expectedKeywords.length > 0) {
      return expectedKeywords.join(", ");
    }
    return null;
  }
  const partLabelById = new Map((schemaItem?.parts ?? []).map((p) => [p.id, p.text ?? p.title ?? p.id]));
  if (itemType === "Radio" && typeof expectedValue === "string") {
    return partLabelById.get(expectedValue) ?? expectedValue;
  }
  if (itemType === "Checkbox" && Array.isArray(expectedValue)) {
    return expectedValue.map((id) => partLabelById.get(String(id)) ?? String(id));
  }
  return expectedValue;
}

function formatPhotoContext(
  visit: RawExpectedVisit,
  catalogByFile: Map<string, CatalogImage>,
): string {
  if (visit.photos.length === 0) return "No photos attached.";
  return visit.photos
    .map((p) => {
      const cat = catalogByFile.get(p.file);
      const summary = cat?.summary ?? SYNTHETIC_IMAGE_SUMMARIES[p.file] ?? "Site inspection photo.";
      const issues = p.expectedQualityIssues ?? cat?.qualityIssues ?? [];
      const hazards = p.expectedHazards ?? cat?.hazards ?? [];
      return (
        `- ${p.file}: ${summary}` +
        ` | qualityOk=${p.expectedQualityOk}` +
        (issues.length > 0 ? ` | qualityIssues=${JSON.stringify(issues)}` : "") +
        (hazards.length > 0 ? ` | hazards=${JSON.stringify(hazards)}` : "")
      );
    })
    .join("\n");
}

function formatTranscript(transcript: RawTranscript, maxChars?: number): string {
  const full = transcript.segments
    .map((s, i) => `[${i}] (${Math.round(s.timeSeconds)}s) ${s.speaker}: ${s.text}`)
    .join("\n");
  if (!maxChars || full.length <= maxChars) return full;
  return `${full.slice(0, maxChars)}\n... [truncated at ${maxChars} chars]`;
}

export interface ExportDistilOptions {
  visitsRoot?: string;
  catalogPath?: string;
  outDir?: string;
  testVisits?: Set<string>;
  maxTranscriptChars?: number;
}

export interface ExportDistilSummary {
  outDir: string;
  trainVisits: string[];
  testVisits: string[];
  trainItemRows: number;
  testItemRows: number;
  fullVisitRows: number;
}

export async function exportDistilDataset(opts: ExportDistilOptions = {}): Promise<ExportDistilSummary> {
  const visitsRoot = path.resolve(opts.visitsRoot ?? "fixtures/synthetic_visits");
  const catalogPath = path.resolve(opts.catalogPath ?? "fixtures/reonic/image_catalog.json");
  const outDir = path.resolve(opts.outDir ?? "fixtures/distil_labs");
  const testVisitSet = opts.testVisits ?? DEFAULT_TEST_VISITS;

  const catalogRaw = JSON.parse(await readFile(catalogPath, "utf8")) as { images: CatalogImage[] };
  const catalogByFile = new Map(catalogRaw.images.map((im) => [im.file, im]));

  const entries = await readdir(visitsRoot, { withFileTypes: true });
  const visitDirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  const trainRows: DistilJsonlRow[] = [];
  const testRows: DistilJsonlRow[] = [];
  const fullVisitRows: DistilJsonlRow[] = [];
  const trainVisits: string[] = [];
  const testVisits: string[] = [];

  for (const dirName of visitDirs) {
    const visitDir = path.join(visitsRoot, dirName);
    const visit = JSON.parse(await readFile(path.join(visitDir, "expected_checklist.json"), "utf8")) as RawExpectedVisit;
    const checklist = JSON.parse(
      await readFile(path.resolve(visitDir, visit.checklistPath), "utf8"),
    ) as RawChecklist;
    const transcript = JSON.parse(
      await readFile(path.resolve(visitDir, visit.transcriptPath), "utf8"),
    ) as RawTranscript;

    const itemIndex = indexChecklistItems(checklist);
    const photoContext = formatPhotoContext(visit, catalogByFile);
    const transcriptText = formatTranscript(transcript, opts.maxTranscriptChars);
    const isTest = testVisitSet.has(visit.visitId);
    if (isTest) testVisits.push(visit.visitId);
    else trainVisits.push(visit.visitId);

    // 1) Per-item grounded rows (best suited for small 3B-8B local models in Distil Labs)
    for (const expItem of visit.items) {
      const schemaEntry = itemIndex.get(expItem.itemId);
      const schemaItem = schemaEntry?.item;
      const partsDesc = (schemaItem?.parts ?? []).map((p) => ({
        partId: p.id,
        label: p.text ?? p.title ?? "",
      }));

      const userPrompt = [
        `Visit ID: ${visit.visitId}`,
        `Checklist Section: ${schemaEntry ? `${schemaEntry.block} > ${schemaEntry.segment}` : "Unknown"}`,
        "Target Checklist Item:",
        JSON.stringify(
          {
            itemId: expItem.itemId,
            itemType: expItem.itemType,
            title: expItem.title,
            description: schemaItem?.description ?? "",
            parts: partsDesc,
          },
          null,
          2,
        ),
        "",
        "Photo Visual Observations:",
        photoContext,
        "",
        "Meeting Transcript:",
        transcriptText,
      ].join("\n");

      const canonicalValue =
        expItem.itemType === "Freetext" && expItem.expectedStatus !== "missing"
          ? expItem.notes ?? (expItem.expectedKeywords ?? []).join(", ")
          : (expItem.expectedValue ?? null);

      const assistantPayload = {
        itemId: expItem.itemId,
        itemType: expItem.itemType,
        status: expItem.expectedStatus,
        value: canonicalValue,
        displayValue: resolveDisplayValue(expItem.itemType, canonicalValue, expItem.expectedKeywords, schemaItem),
        note: expItem.notes ?? "",
      };

      const row: DistilJsonlRow = {
        messages: [
          { role: "system", content: ITEM_SYSTEM_PROMPT },
          { role: "user", content: userPrompt },
          { role: "assistant", content: JSON.stringify(assistantPayload) },
        ],
      };

      if (isTest) testRows.push(row);
      else trainRows.push(row);
    }

    // 2) Full-visit row (compact checklist extraction + readyForQuote + flags)
    const compactTargetItems = visit.items.map((expItem) => {
      const schemaItem = itemIndex.get(expItem.itemId)?.item;
      return {
        itemId: expItem.itemId,
        itemType: expItem.itemType,
        title: expItem.title,
        parts: (schemaItem?.parts ?? []).map((p) => ({ partId: p.id, label: p.text ?? p.title ?? "" })),
      };
    });

    const fullAssistant = {
      visitId: visit.visitId,
      readyForQuote: visit.expectedReadyForQuote,
      items: Object.fromEntries(
        visit.items.map((expItem) => {
          const val =
            expItem.itemType === "Freetext" && expItem.expectedStatus !== "missing"
              ? expItem.notes ?? (expItem.expectedKeywords ?? []).join(", ")
              : (expItem.expectedValue ?? null);
          return [
            expItem.itemId,
            {
              status: expItem.expectedStatus,
              value: val,
              note: expItem.notes ?? "",
            },
          ];
        }),
      ),
      flags: visit.expectedFlags.map((f) => ({
        level: f.level,
        category: f.category,
        description: f.description ?? f.keywordsAny.join(", "),
        relatedItemId: f.relatedItemId ?? null,
      })),
    };

    fullVisitRows.push({
      messages: [
        { role: "system", content: FULL_VISIT_SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            `Visit ID: ${visit.visitId}`,
            "Target Checklist Items:",
            JSON.stringify(compactTargetItems),
            "",
            "Photo Visual Observations:",
            photoContext,
            "",
            "Meeting Transcript:",
            transcriptText,
          ].join("\n"),
        },
        { role: "assistant", content: JSON.stringify(fullAssistant) },
      ],
    });
  }

  await mkdir(outDir, { recursive: true });

  const toJsonl = (rows: DistilJsonlRow[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

  const jobDescription = {
    project: "he4tpumpers-reonic-offline-copilot",
    task: "Extract structured, schema-grounded Reonic site-visit checklist answers from consultant-homeowner transcripts and photo visual observations completely offline (no internet).",
    input_description:
      "A target Reonic checklist item specification (with allowed option UUIDs), visual photo observations, and a numbered site-visit conversation transcript.",
    output_description:
      "Strict JSON object {itemId, itemType, status, value, displayValue, note} using exact checklist UUIDs, zero hallucination on unmentioned items (status='missing', value=null), Signature='needs_human', and cross-source conflict detection.",
    split_strategy: "Visit-level split (zero transcript/homeowner leakage between train.jsonl and test.jsonl).",
    train_visits: trainVisits,
    test_visits: testVisits,
    counts: {
      train_item_examples: trainRows.length,
      test_item_examples: testRows.length,
      full_visit_examples: fullVisitRows.length,
    },
  };

  await Promise.all([
    writeFile(path.join(outDir, "train.jsonl"), toJsonl(trainRows), "utf8"),
    writeFile(path.join(outDir, "test.jsonl"), toJsonl(testRows), "utf8"),
    writeFile(path.join(outDir, "visits_full.jsonl"), toJsonl(fullVisitRows), "utf8"),
    writeFile(path.join(outDir, "job_description.json"), JSON.stringify(jobDescription, null, 2) + "\n", "utf8"),
  ]);

  return {
    outDir,
    trainVisits,
    testVisits,
    trainItemRows: trainRows.length,
    testItemRows: testRows.length,
    fullVisitRows: fullVisitRows.length,
  };
}

// Run as CLI when executed directly
const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.normalize("evals/export_distil_dataset.ts"));

if (isDirectRun) {
  let outDir: string | undefined;
  let maxTranscriptChars: number | undefined;
  let testVisits: Set<string> | undefined;

  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--out-dir=")) outDir = arg.slice("--out-dir=".length);
    else if (arg.startsWith("--max-chars=")) maxTranscriptChars = Number(arg.slice("--max-chars=".length));
    else if (arg.startsWith("--test-visits=")) {
      testVisits = new Set(
        arg
          .slice("--test-visits=".length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    }
  }

  exportDistilDataset({ outDir, maxTranscriptChars, testVisits })
    .then((summary) => {
      console.log(
        `[distil-export] wrote ${summary.trainItemRows} train rows (${summary.trainVisits.length} visits), ` +
          `${summary.testItemRows} test rows (${summary.testVisits.length} visits), and ` +
          `${summary.fullVisitRows} full-visit rows to ${summary.outDir}`,
      );
    })
    .catch((err) => {
      console.error("[distil-export] failed:", err);
      process.exit(1);
    });
}
