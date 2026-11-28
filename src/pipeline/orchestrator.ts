import type { SiteVisitCopilotResponse } from "../../shared/contract.types.js";
import { logVisitRun, saveChecklistSnapshot } from "../integrations/clickhouse.js";
import { decideChecklist } from "../integrations/decide.js";
import { transcribeVoiceNote } from "../integrations/gradium.js";
import { evaluateOverlookedRules } from "../integrations/rules.js";
import { enrichFlagsWithResearch } from "../integrations/tavily.js";
import { parseChecklist, type RawChecklist } from "../visits/checklist.js";
import type { LlmClient } from "./llm_client.js";
import { mapFactsToChecklist } from "./checklist_mapper.js";
import { analyzePhoto, type ImageSlotCandidate } from "./photo_triage.js";
import { parseTranscriptFacts, type TranscriptInput } from "./transcript_parser.js";

export interface RunVisitPipelineInput {
  visitId: string;
  checklist: Record<string, unknown>;
  transcript: TranscriptInput;
  photos: Array<{ file: string; mimeType: string; base64Data: string }>;
  voiceNotes?: Array<{ filename: string; audioBuffer: Buffer }>;
  overrides?: Record<string, unknown>;
  llm: LlmClient;
  signal?: AbortSignal;
  /** Optional: enrich domain flags with Tavily citations when TAVILY_API_KEY is configured. */
  enrichWithResearch?: boolean;
  /** Optional: persist visit_runs & checklist_snapshots to ClickHouse when CLICKHOUSE_HOST is configured. */
  persistAnalytics?: boolean;
}

/**
 * Modular 4-step pipeline:
 * 1) Photo quality + slot triage
 * 2) Transcript (+ optional Gradium voice note) fact extraction
 * 3) Deterministic conflict & hazard/overlooked rule evaluation (Person 2) + optional Tavily citations
 * 4) Schema-grounded checklist mapping (+ optional ClickHouse run & snapshot persistence)
 */
export async function runVisitPipeline(input: RunVisitPipelineInput): Promise<SiteVisitCopilotResponse> {
  const started = Date.now();
  const slotCandidates: ImageSlotCandidate[] = [];
  const partnerServices = new Set<string>();
  if (input.llm.name === "gemini") partnerServices.add("gemini");

  const parsedChecklist = Array.isArray((input.checklist as RawChecklist).blocks)
    ? parseChecklist(input.checklist as RawChecklist)
    : undefined;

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

  const transcriptFacts = await parseTranscriptFacts({
    transcript: { ...input.transcript, segments: mergedSegments },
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
    checklist: parsedChecklist,
  });
  let flags = evaluateOverlookedRules({
    items: decided.items,
    photos: photosByFile,
    facts: allFacts,
    checklist: parsedChecklist,
  });

  if (input.enrichWithResearch !== false) {
    const researched = await enrichFlagsWithResearch(flags, { signal: input.signal });
    flags = researched.flags;
    if (researched.usedTavily) partnerServices.add("tavily");
  }

  const highFlagsCount = flags.filter((f) => f.level === "high" && !f.resolved).length;
  const response: SiteVisitCopilotResponse = {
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
