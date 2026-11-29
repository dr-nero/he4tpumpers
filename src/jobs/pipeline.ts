import { env } from "../env.js";
import { GeminiLlmClient, type ExtractedFact, type LlmClient } from "../pipeline/llm_client.js";
import { extractFillableChecklistItems } from "../pipeline/checklist_catalog.js";
import { analyzePhoto, extractImageSlotCandidates, type ImageSlotCandidate, type PhotoTriageResult } from "../pipeline/photo_triage.js";
import { parseTranscriptFacts, type TranscriptInput } from "../pipeline/transcript_parser.js";
import { exampleChecklistRaw } from "../visits/checklist.js";
import { PermanentError } from "./types.js";

// The pipeline steps the job handlers call. The real ones live in src/pipeline/ (pipeline teammate);
// tests pass a fake that returns fixed facts.
export type Pipeline = {
  models: string[];
  parseTranscript(input: {
    transcript: TranscriptInput;
    checklistSummary: string;
    rawChecklist?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<ExtractedFact[]>;
  analyzePhoto(input: {
    file: string;
    mimeType: string;
    base64Data: string;
    slotCandidates: ImageSlotCandidate[];
    rawChecklist?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<PhotoTriageResult>;
};

/** Without GEMINI_API_KEY every LLM call fails permanently, so jobs end as `failed` instead of retrying. */
class MissingKeyLlm implements LlmClient {
  readonly name = "none";
  async generateJson<T>(): Promise<T> {
    throw new PermanentError("GEMINI_API_KEY is not set");
  }
}

/** What workers run: the fake with FAKE_PIPELINE=1 (dev page without Gemini), otherwise the real pipeline. */
export async function configuredPipeline(): Promise<Pipeline> {
  if (!env.FAKE_PIPELINE) return realPipeline();
  const { fakePipeline } = await import("./fakePipeline.js");
  return fakePipeline();
}

/**
 * The teammate's steps, called the way their orchestrator.ts calls them: both need the raw checklist JSON
 * (item/option keys for the prompt), photos also the full slot list and the visually observable items.
 */
export function realPipeline(llm: LlmClient = env.GEMINI_API_KEY ? new GeminiLlmClient() : new MissingKeyLlm()): Pipeline {
  const defaultRaw = exampleChecklistRaw as unknown as Record<string, unknown>;
  const defaultSlotCandidates = extractImageSlotCandidates(defaultRaw);
  const defaultVisualItems = extractFillableChecklistItems(defaultRaw).filter((it) => it.visuallyObservable);
  return {
    models: [env.GEMINI_MODEL_FAST],
    parseTranscript: (i) => {
      const checklist = i.rawChecklist ?? defaultRaw;
      return parseTranscriptFacts({ ...i, checklist, llm });
    },
    analyzePhoto: (i) => {
      const slotCandidates = i.rawChecklist ? extractImageSlotCandidates(i.rawChecklist) : defaultSlotCandidates;
      const visualItems = i.rawChecklist
        ? extractFillableChecklistItems(i.rawChecklist).filter((it) => it.visuallyObservable)
        : defaultVisualItems;
      return analyzePhoto({ ...i, slotCandidates, visualItems, llm });
    },
  };
}
