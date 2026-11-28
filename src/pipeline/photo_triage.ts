import type { PhotoAnalysis } from "../../shared/contract.types.js";
import type { ExtractedFact, LlmClient } from "./llm_client.js";

export interface ImageSlotCandidate {
  itemId: string;
  partId: string;
  title: string;
  description: string;
}

export interface PhotoTriageResult {
  analysis: PhotoAnalysis;
  facts: ExtractedFact[];
}

/**
 * Step 1 (Person 1): Classify photo into a checklist ImagePart, check photo quality
 * (blur, glare, fingers, brightness), and extract structured visual observations + hazards.
 */
export async function analyzePhoto(opts: {
  file: string;
  mimeType: string;
  base64Data: string;
  slotCandidates: ImageSlotCandidate[];
  llm: LlmClient;
  signal?: AbortSignal;
}): Promise<PhotoTriageResult> {
  // TODO (Person 1): Prompt Gemini with slotCandidates + PhotoQualityIssue rules
  // and return zod-validated PhotoAnalysis + ExtractedFact[] with photo evidence.
  void opts.mimeType;
  void opts.base64Data;
  void opts.slotCandidates;
  void opts.llm;
  void opts.signal;

  return {
    analysis: {
      file: opts.file,
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: null,
      assignedPartId: null,
      detectedCategory: "unclassified",
      observations: [],
      hazardsDetected: [],
      confidence: 0,
    },
    facts: [],
  };
}
