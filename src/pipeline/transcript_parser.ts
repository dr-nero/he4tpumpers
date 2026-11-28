import type { ExtractedFact, LlmClient } from "./llm_client.js";

export interface TranscriptSegment {
  timeSeconds: number;
  speaker: string;
  text: string;
}

export interface TranscriptInput {
  meetingName?: string;
  segments: TranscriptSegment[];
}

/**
 * Step 2 (Person 1): Extract atomic facts from a Reonic meeting transcript,
 * preserving exact 0-based segmentIndex, timeSeconds, speaker, and verbatim quote.
 */
export async function parseTranscriptFacts(opts: {
  transcript: TranscriptInput;
  checklistSummary: string;
  llm: LlmClient;
  signal?: AbortSignal;
}): Promise<ExtractedFact[]> {
  // TODO (Person 1): Number segments [0..N-1], ask Gemini for JSON facts with
  // exact segmentIndex + verbatim quote, and validate segment indices against input.
  void opts.transcript;
  void opts.checklistSummary;
  void opts.llm;
  void opts.signal;

  return [];
}
