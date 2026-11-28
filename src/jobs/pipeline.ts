import { env } from "../env.js";
import { GeminiLlmClient, type ExtractedFact, type LlmClient } from "../pipeline/llm_client.js";
import { analyzePhoto, type ImageSlotCandidate, type PhotoTriageResult } from "../pipeline/photo_triage.js";
import { parseTranscriptFacts, type TranscriptInput } from "../pipeline/transcript_parser.js";
import { PermanentError } from "./types.js";

// The pipeline steps the job handlers call. The real ones live in src/pipeline/ (pipeline teammate);
// tests pass a fake that returns fixed facts.
export type Pipeline = {
  models: string[];
  parseTranscript(input: { transcript: TranscriptInput; checklistSummary: string; signal: AbortSignal }): Promise<ExtractedFact[]>;
  analyzePhoto(input: {
    file: string;
    mimeType: string;
    base64Data: string;
    slotCandidates: ImageSlotCandidate[];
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

export function realPipeline(llm: LlmClient = env.GEMINI_API_KEY ? new GeminiLlmClient() : new MissingKeyLlm()): Pipeline {
  return {
    models: [env.GEMINI_MODEL_FAST],
    parseTranscript: (i) => parseTranscriptFacts({ ...i, llm }),
    analyzePhoto: (i) => analyzePhoto({ ...i, llm }),
  };
}
