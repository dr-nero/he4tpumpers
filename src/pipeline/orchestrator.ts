import type { PhotoAnalysis, PlannerFlag, SiteVisitCopilotResponse } from "../../shared/contract.types.js";
import { logVisitRun, saveChecklistSnapshot } from "../integrations/clickhouse.js";
import { decideChecklist } from "../integrations/decide.js";
import { transcribeVoiceNote } from "../integrations/gradium.js";
import { evaluateOverlookedRules, hazardAnswerChecks } from "../integrations/rules.js";
import { enrichFlagsWithResearch } from "../integrations/tavily.js";
import { log } from "../log.js";
import { parseChecklist, type RawChecklist } from "../visits/checklist.js";
import type { LlmClient } from "./llm_client.js";
import { extractFillableChecklistItems } from "./checklist_catalog.js";
import { mapFactsToChecklist } from "./checklist_mapper.js";
import {
  analyzePhoto,
  extractImageSlotCandidates,
  type PhotoTriageResult,
} from "./photo_triage.js";
import { parseTranscriptFacts, type TranscriptInput } from "./transcript_parser.js";

export interface RunVisitPipelineInput {
  visitId: string;
  checklist: Record<string, unknown>;
  transcript: TranscriptInput;
  photos: Array<{ file: string; mimeType: string; base64Data: string }>;
  voiceNotes?: Array<{ filename: string; audioBuffer: Buffer }>;
  overrides?: Record<string, unknown>;
  llm: LlmClient;
  maxPhotoConcurrency?: number;
  signal?: AbortSignal;
  /** Optional: enrich domain flags with Tavily citations when TAVILY_API_KEY is configured. */
  enrichWithResearch?: boolean;
  /** Optional: persist visit_runs & checklist_snapshots to ClickHouse when CLICKHOUSE_HOST is configured. */
  persistAnalytics?: boolean;
}

/** Run async mapper over items with bounded concurrency while preserving input order. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIdx < items.length) {
      const current = nextIdx++;
      results[current] = await fn(items[current]!, current);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Modular 4-step pipeline:
 * 1) Photo quality + slot triage (bounded concurrency + per-photo error isolation)
 * 2) Transcript (+ optional Gradium voice note) fact extraction
 * 3) Schema-grounded checklist mapping (deterministic for Image/Signature)
 * 4) Deterministic conflict & hazard/overlooked rule evaluation (Person 2) + optional Tavily/ClickHouse
 */
export async function runVisitPipeline(
  input: RunVisitPipelineInput,
): Promise<SiteVisitCopilotResponse> {
  const started = Date.now();
  const partnerServices = new Set<string>();
  if (input.llm.name === "gemini") partnerServices.add("gemini");

  const parsedChecklist = Array.isArray((input.checklist as RawChecklist).blocks)
    ? parseChecklist(input.checklist as RawChecklist)
    : undefined;

  // Reject duplicate photo identifiers upfront so evidence never collides
  const seenFiles = new Set<string>();
  for (const p of input.photos) {
    if (seenFiles.has(p.file)) {
      throw new Error(`Duplicate photo identifier detected: "${p.file}". Supply unique file IDs.`);
    }
    seenFiles.add(p.file);
  }

  const slotCandidates = extractImageSlotCandidates(input.checklist);
  const visualItems = extractFillableChecklistItems(input.checklist).filter(
    (it) => it.visuallyObservable,
  );
  const concurrency = input.maxPhotoConcurrency ?? 5;
  let failedPhotosCount = 0;

  const failedPhotoFiles: string[] = [];

  const photoResults: PhotoTriageResult[] = await mapWithConcurrency(
    input.photos,
    concurrency,
    async (photo): Promise<PhotoTriageResult> => {
      if (input.signal?.aborted) {
        throw input.signal.reason ?? new Error("Aborted");
      }
      try {
        return await analyzePhoto({
          file: photo.file,
          mimeType: photo.mimeType,
          base64Data: photo.base64Data,
          slotCandidates,
          visualItems,
          llm: input.llm,
          signal: input.signal,
        });
      } catch (err) {
        if (input.signal?.aborted) throw err;
        failedPhotosCount += 1;
        failedPhotoFiles.push(photo.file);
        const msg = err instanceof Error ? err.message : String(err);
        const failedAnalysis: PhotoAnalysis = {
          file: photo.file,
          qualityOk: false,
          qualityIssues: [],
          assignedItemId: null,
          assignedPartId: null,
          detectedCategory: "processing_failed",
          observations: [`Photo processing failed: ${msg}`],
          hazardsDetected: [],
          confidence: 0,
        };
        return { analysis: failedAnalysis, facts: [] };
      }
    },
  );

  if (input.signal?.aborted) {
    throw input.signal.reason ?? new Error("Aborted");
  }

  // Optional stretch path: transcribe consultant voice notes with Gradium STT and merge into transcript
  const mergedSegments = [...input.transcript.segments];
  if (input.voiceNotes && input.voiceNotes.length > 0) {
    for (const note of input.voiceNotes) {
      const transcribed = await transcribeVoiceNote({
        audioBuffer: note.audioBuffer,
        filename: note.filename,
        signal: input.signal,
      });
      if (transcribed.provider === "gradium" && transcribed.text.trim().length > 0) {
        partnerServices.add("gradium");
        const lastTime = mergedSegments[mergedSegments.length - 1]?.timeSeconds ?? 0;
        mergedSegments.push({
          timeSeconds: lastTime + 1,
          speaker: `VoiceNote:${note.filename}`,
          text: transcribed.text.trim(),
        });
      }
    }
  }

  let transcriptFailed = false;
  let transcriptFacts: Awaited<ReturnType<typeof parseTranscriptFacts>> = [];
  try {
    transcriptFacts = await parseTranscriptFacts({
      transcript: { ...input.transcript, segments: mergedSegments },
      checklist: input.checklist,
      checklistSummary: String(input.checklist.type ?? "unknown"),
      llm: input.llm,
      signal: input.signal,
    });
  } catch (err) {
    if (input.signal?.aborted) throw err;
    transcriptFailed = true;
    transcriptFacts = [];
    log.warn("transcript_failed", { visitId: input.visitId });
  }

  const photosByFile = Object.fromEntries(photoResults.map((r) => [r.analysis.file, r.analysis]));
  const allFacts = [...photoResults.flatMap((r) => r.facts), ...transcriptFacts];

  const mappedItems = await mapFactsToChecklist({
    checklist: input.checklist,
    facts: allFacts,
    photos: photosByFile,
    llm: input.llm,
    signal: input.signal,
  });

  const decided = decideChecklist({
    items: mappedItems,
    photos: photosByFile,
    overrides: input.overrides ?? {},
    checklist: parsedChecklist,
    ...(parsedChecklist ? { hazardChecks: hazardAnswerChecks(parsedChecklist) } : {}),
  });
  let flags: PlannerFlag[] = evaluateOverlookedRules({
    items: decided.items,
    photos: photosByFile,
    facts: allFacts,
  });

  if (failedPhotoFiles.length > 0) {
    flags.push({
      id: `flag-processing-photos-${input.visitId}`,
      level: "medium",
      category: "missing_info",
      title: `${failedPhotoFiles.length} photo(s) failed processing`,
      text: `Failed to analyze: ${failedPhotoFiles.join(", ")}. Retry before finalizing quote.`,
      relatedItemIds: [],
      evidence: failedPhotoFiles.map((file) => ({ type: "photo", file })),
      recommendedAction: "Retry failed photo uploads.",
      resolved: false,
    });
  }
  if (transcriptFailed) {
    flags.push({
      id: `flag-processing-transcript-${input.visitId}`,
      level: "medium",
      category: "missing_info",
      title: "Transcript extraction failed",
      text: "Meeting transcript could not be analyzed; conversation-derived items may be missing.",
      relatedItemIds: [],
      evidence: [],
      recommendedAction: "Retry transcript extraction.",
      resolved: false,
    });
  }

  if (input.enrichWithResearch !== false) {
    const researched = await enrichFlagsWithResearch(flags, { signal: input.signal });
    flags = researched.flags;
    if (researched.usedTavily) partnerServices.add("tavily");
  }

  const highFlagsCount = flags.filter((f) => f.level === "high" && !f.resolved).length;
  // Ready for quote requires: zero open high-cost flags, zero processing failures,
  // zero conflicts, and actual site evidence (at least 1 photo and 1 filled item).
  const readyForQuote =
    highFlagsCount === 0 &&
    failedPhotosCount === 0 &&
    !transcriptFailed &&
    decided.summary.conflictCount === 0 &&
    input.photos.length > 0 &&
    decided.summary.filledCount > 0;

  const allFailed =
    (input.photos.length > 0 && failedPhotosCount === input.photos.length) &&
    (input.transcript.segments.length === 0 || transcriptFailed);

  const response: SiteVisitCopilotResponse = {
    visitId: input.visitId,
    checklistName: input.transcript.meetingName ?? String(input.checklist.name ?? "Site Visit"),
    checklistType: String(input.checklist.type ?? "unknown"),
    processingStatus: allFailed ? "failed" : "completed",
    summary: {
      ...decided.summary,
      highFlagsCount,
      readyForQuote,
    },
    photos: photosByFile,
    items: decided.items,
    flags,
    metadata: {
      pipelineVersion: "0.2.0",
      latencyMs: Date.now() - started,
      modelsUsed: [input.llm.name],
      partnerServicesUsed: [...partnerServices],
    },
  };

  if (input.persistAnalytics) {
    const [runRes, snapRes] = await Promise.all([
      logVisitRun(response),
      saveChecklistSnapshot(response, "pipeline_completed"),
    ]);
    if (runRes.logged || snapRes.saved) {
      response.metadata.partnerServicesUsed = [...new Set([...response.metadata.partnerServicesUsed, "clickhouse"])];
    }
  }

  return response;
}
