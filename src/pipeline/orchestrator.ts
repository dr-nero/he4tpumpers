import type { SiteVisitCopilotResponse } from "../../shared/contract.types.js";
import { decideChecklist } from "../integrations/decide.js";
import { evaluateOverlookedRules } from "../integrations/rules.js";
import type { LlmClient } from "./llm_client.js";
import { mapFactsToChecklist } from "./checklist_mapper.js";
import { analyzePhoto, type ImageSlotCandidate } from "./photo_triage.js";
import { parseTranscriptFacts, type TranscriptInput } from "./transcript_parser.js";

export interface RunVisitPipelineInput {
  visitId: string;
  checklist: Record<string, unknown>;
  transcript: TranscriptInput;
  photos: Array<{ file: string; mimeType: string; base64Data: string }>;
  overrides?: Record<string, unknown>;
  llm: LlmClient;
  signal?: AbortSignal;
}

/**
 * Modular 4-step pipeline:
 * 1) Photo quality + slot triage
 * 2) Transcript fact extraction
 * 3) Deterministic conflict & hazard/overlooked rule evaluation (Person 2)
 * 4) Schema-grounded checklist mapping
 */
export async function runVisitPipeline(input: RunVisitPipelineInput): Promise<SiteVisitCopilotResponse> {
  const started = Date.now();
  const slotCandidates: ImageSlotCandidate[] = [];

  const photoResults = await Promise.all(
    input.photos.map((photo) =>
      analyzePhoto({
        file: photo.file,
        mimeType: photo.mimeType,
        base64Data: photo.base64Data,
        slotCandidates,
        llm: input.llm,
        signal: input.signal,
      }),
    ),
  );

  const transcriptFacts = await parseTranscriptFacts({
    transcript: input.transcript,
    checklistSummary: String(input.checklist.type ?? "unknown"),
    llm: input.llm,
    signal: input.signal,
  });

  const allFacts = [...photoResults.flatMap((r) => r.facts), ...transcriptFacts];
  const mappedItems = await mapFactsToChecklist({
    checklist: input.checklist,
    facts: allFacts,
    llm: input.llm,
    signal: input.signal,
  });

  const photosByFile = Object.fromEntries(photoResults.map((r) => [r.analysis.file, r.analysis]));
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
  return {
    visitId: input.visitId,
    checklistName: input.transcript.meetingName ?? String(input.checklist.name ?? "Site Visit"),
    checklistType: String(input.checklist.type ?? "unknown"),
    processingStatus: "completed",
    summary: {
      ...decided.summary,
      highFlagsCount,
      readyForQuote: highFlagsCount === 0,
    },
    photos: photosByFile,
    items: decided.items,
    flags,
    metadata: {
      pipelineVersion: "0.1.0",
      latencyMs: Date.now() - started,
      modelsUsed: [input.llm.name],
      partnerServicesUsed: [],
    },
  };
}
