import type { PhotoAnalysis, SiteVisitCopilotResponse } from "../../shared/contract.types.js";
import { decideChecklist } from "../integrations/decide.js";
import { evaluateOverlookedRules } from "../integrations/rules.js";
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
  overrides?: Record<string, unknown>;
  llm: LlmClient;
  maxPhotoConcurrency?: number;
  signal?: AbortSignal;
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
 * 2) Transcript fact extraction
 * 3) Schema-grounded checklist mapping (deterministic for Image/Signature)
 * 4) Deterministic conflict & hazard/overlooked rule evaluation (Person 2)
 */
export async function runVisitPipeline(
  input: RunVisitPipelineInput,
): Promise<SiteVisitCopilotResponse> {
  const started = Date.now();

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

  const photoResults: PhotoTriageResult[] = await mapWithConcurrency(
    input.photos,
    concurrency,
    async (photo): Promise<PhotoTriageResult> => {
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
        failedPhotosCount += 1;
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

  let transcriptFailed = false;
  let transcriptFacts: Awaited<ReturnType<typeof parseTranscriptFacts>> = [];
  try {
    transcriptFacts = await parseTranscriptFacts({
      transcript: input.transcript,
      checklist: input.checklist,
      checklistSummary: String(input.checklist.type ?? "unknown"),
      llm: input.llm,
      signal: input.signal,
    });
  } catch {
    transcriptFailed = true;
    transcriptFacts = [];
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
  });
  const flags = evaluateOverlookedRules({
    items: decided.items,
    photos: photosByFile,
    facts: allFacts,
  });

  const highFlagsCount = flags.filter((f) => f.level === "high" && !f.resolved).length;
  // Matches team decision in notes.md: "Ready for quote = no open high-cost flags"
  // (plus no failed processing steps or unresolved conflicts).
  const readyForQuote =
    highFlagsCount === 0 &&
    failedPhotosCount === 0 &&
    !transcriptFailed &&
    decided.summary.conflictCount === 0;

  return {
    visitId: input.visitId,
    checklistName: input.transcript.meetingName ?? String(input.checklist.name ?? "Site Visit"),
    checklistType: String(input.checklist.type ?? "unknown"),
    processingStatus: failedPhotosCount > 0 || transcriptFailed ? "failed" : "completed",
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
      partnerServicesUsed: [],
    },
  };
}
