import { GoogleGenAI } from "@google/genai";
import {
  ChecklistItemResultSchema,
  PhotoAnalysisSchema,
  PlannerFlagSchema,
  SiteVisitCopilotResponseSchema,
} from "../shared/contract.schema.js";
import type {
  ChecklistItemResult,
  PhotoAnalysis,
  PlannerFlag,
  SiteVisitCopilotResponse,
} from "../shared/contract.types.js";
import { env } from "../src/env.js";
import type { TranscriptInput } from "../src/pipeline/transcript_parser.js";

/**
 * Naive single-giant-prompt baseline (Person 4):
 * Sends the entire checklist JSON, full transcript, and all photos in ONE unstructured Gemini call
 * with NO separate photo-triage stage and NO deterministic decision/rule engine.
 *
 * Used strictly as a benchmark comparator (`--mode=baseline` vs `--mode=live`) to prove Reonic's
 * #1 Technical Depth criterion: "a thoughtful multi-step pipeline beats one giant prompt."
 */
export function buildSingleGiantPrompt(opts: {
  visitId: string;
  checklist: Record<string, unknown>;
  transcript: TranscriptInput;
  photoFilenames: string[];
}): string {
  const numberedTranscript = opts.transcript.segments
    .map((s, idx) => `[${idx}] (${s.timeSeconds}s) ${s.speaker}: ${s.text}`)
    .join("\n");

  return [
    "You are an AI assistant filling out a Reonic solar PV & heat pump site-visit checklist in one pass.",
    "Given the checklist JSON template, the site-visit transcript, and the attached photos (listed in order below),",
    "return a single JSON object matching this shape:",
    '{ "photos": { "<filename>": PhotoAnalysis }, "items": { "<itemId>": ChecklistItemResult }, "flags": PlannerFlag[] }',
    "",
    "Rules:",
    "- Use exact itemId and partId UUIDs from the checklist.",
    "- Set status to 'filled', 'missing', 'conflict', or 'needs_human' (Signature items must be needs_human with value null).",
    "- Provide photo or transcript evidence where possible.",
    "- Flag cost-impacting issues (high/medium/low).",
    "",
    `Visit ID: ${opts.visitId}`,
    `Attached photos (in exact order): ${opts.photoFilenames.join(", ")}`,
    "",
    "CHECKLIST TEMPLATE JSON:",
    JSON.stringify(opts.checklist),
    "",
    "TRANSCRIPT:",
    numberedTranscript,
  ].join("\n");
}

function normalizeBaselinePayload(opts: {
  visitId: string;
  checklist: Record<string, unknown>;
  transcript: TranscriptInput;
  photoFilenames: string[];
  raw: Record<string, unknown>;
  latencyMs: number;
  model: string;
}): SiteVisitCopilotResponse {
  const rawPhotos = (opts.raw.photos && typeof opts.raw.photos === "object" ? opts.raw.photos : {}) as Record<
    string,
    unknown
  >;
  const photos: Record<string, PhotoAnalysis> = {};
  for (const file of opts.photoFilenames) {
    const parsed = PhotoAnalysisSchema.safeParse(rawPhotos[file]);
    photos[file] = parsed.success
      ? parsed.data
      : {
          file,
          qualityOk: true,
          qualityIssues: [],
          assignedItemId: null,
          assignedPartId: null,
          detectedCategory: "unclassified",
          observations: [],
          hazardsDetected: [],
          confidence: 0,
        };
  }

  const rawItems = (opts.raw.items && typeof opts.raw.items === "object" ? opts.raw.items : {}) as Record<
    string,
    unknown
  >;
  const items: Record<string, ChecklistItemResult> = {};
  for (const [id, val] of Object.entries(rawItems)) {
    const parsed = ChecklistItemResultSchema.safeParse(val);
    if (parsed.success) {
      items[id] = parsed.data;
    }
  }

  const rawFlags = Array.isArray(opts.raw.flags) ? opts.raw.flags : [];
  const flags: PlannerFlag[] = [];
  for (const f of rawFlags) {
    const parsed = PlannerFlagSchema.safeParse(f);
    if (parsed.success) flags.push(parsed.data);
  }

  const itemValues = Object.values(items);
  const filledCount = itemValues.filter((i) => i.status === "filled").length;
  const missingCount = itemValues.filter((i) => i.status === "missing").length;
  const conflictCount = itemValues.filter((i) => i.status === "conflict").length;
  const needsHumanCount = itemValues.filter((i) => i.status === "needs_human").length;
  const fillableTotal = itemValues.filter((i) => i.itemType !== "Signature").length;
  const highFlagsCount = flags.filter((f) => f.level === "high" && !f.resolved).length;

  return SiteVisitCopilotResponseSchema.parse({
    visitId: opts.visitId,
    checklistName: opts.transcript.meetingName ?? String(opts.checklist.name ?? "Site Visit"),
    checklistType: String(opts.checklist.type ?? "unknown"),
    processingStatus: "completed",
    summary: {
      readyForQuote: highFlagsCount === 0,
      completionRate: fillableTotal > 0 ? Number((filledCount / fillableTotal).toFixed(2)) : 0,
      filledCount,
      missingCount,
      conflictCount,
      needsHumanCount,
      highFlagsCount,
    },
    photos,
    items,
    flags,
    metadata: {
      pipelineVersion: "baseline-single-prompt",
      latencyMs: opts.latencyMs,
      modelsUsed: [opts.model],
      partnerServicesUsed: [],
    },
  });
}

export async function runSinglePromptBaseline(opts: {
  visitId: string;
  checklist: Record<string, unknown>;
  transcript: TranscriptInput;
  photos: Array<{ file: string; mimeType: string; base64Data: string }>;
  apiKey?: string;
  model?: string;
}): Promise<SiteVisitCopilotResponse> {
  const apiKey = opts.apiKey ?? env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is required to run --mode=baseline");
  }

  const model = opts.model ?? env.GEMINI_MODEL_FAST;
  const ai = new GoogleGenAI({ apiKey });
  const started = Date.now();

  const prompt = buildSingleGiantPrompt({
    visitId: opts.visitId,
    checklist: opts.checklist,
    transcript: opts.transcript,
    photoFilenames: opts.photos.map((p) => p.file),
  });

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  for (const photo of opts.photos) {
    parts.push({ text: `Photo filename: ${photo.file}` });
    parts.push({
      inlineData: {
        mimeType: photo.mimeType,
        data: photo.base64Data,
      },
    });
  }

  const res = await ai.models.generateContent({
    model,
    contents: [{ role: "user", parts }],
    config: {
      responseMimeType: "application/json",
    },
  });

  const rawText = res.text ?? "{}";
  let parsedJson: Record<string, unknown> = {};
  try {
    parsedJson = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    parsedJson = {};
  }

  return normalizeBaselinePayload({
    visitId: opts.visitId,
    checklist: opts.checklist,
    transcript: opts.transcript,
    photoFilenames: opts.photos.map((p) => p.file),
    raw: parsedJson,
    latencyMs: Date.now() - started,
    model,
  });
}
