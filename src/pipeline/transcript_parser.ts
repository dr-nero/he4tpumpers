import { z, ZodError } from "zod";
import type { EvidenceRef } from "../../shared/contract.types.js";
import { env } from "../env.js";
import {
  extractFillableChecklistItems,
  formatItemsForPrompt,
  type FillableChecklistItem,
} from "./checklist_catalog.js";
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

const RawTranscriptFactSchema = z.object({
  itemKey: z.string(),
  optionKeys: z.array(z.string()).default([]),
  textValue: z.string().nullable().optional(),
  segmentIndex: z.number().int().min(0),
  quote: z.string().min(1),
  confidence: z.number().min(0).max(1),
});

const RawTranscriptExtractionSchema = z.object({
  speakerRoles: z
    .array(
      z.object({
        speaker: z.string(),
        role: z.enum(["consultant", "homeowner", "other"]),
      }),
    )
    .default([]),
  facts: z.array(RawTranscriptFactSchema).default([]),
});

function buildTranscriptResponseSchema(itemKeys: string[]): Record<string, unknown> {
  const itemKeySchema: Record<string, unknown> =
    itemKeys.length > 0 ? { type: "string", enum: itemKeys } : { type: "string" };

  return {
    type: "object",
    properties: {
      speakerRoles: {
        type: "array",
        items: {
          type: "object",
          properties: {
            speaker: { type: "string" },
            role: { type: "string", enum: ["consultant", "homeowner", "other"] },
          },
          required: ["speaker", "role"],
        },
      },
      facts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            itemKey: itemKeySchema,
            optionKeys: { type: "array", items: { type: "string" } },
            textValue: { type: ["string", "null"] },
            segmentIndex: { type: "integer", minimum: 0 },
            quote: { type: "string" },
            confidence: { type: "number", minimum: 0, maximum: 1 },
          },
          required: ["itemKey", "optionKeys", "segmentIndex", "quote", "confidence"],
        },
      },
    },
    required: ["speakerRoles", "facts"],
  };
}

const TRANSCRIPT_SYSTEM_INSTRUCTION = `You are an expert technical analyst for residential solar PV, battery storage, and heat pump site visits (Reonic site-visit copilot).

Given a numbered site-visit meeting transcript and a checklist item catalog, extract ONLY facts that are explicitly stated or clearly implied in the transcript.

Rules:
1. First identify speakerRoles (who is the installer's "consultant" vs the "homeowner" vs "other").
2. For each checklist item that IS answered in the conversation:
   - Use the exact itemKey (e.g. "I03").
   - For Radio items: return exactly ONE matching optionKey in optionKeys (e.g. ["O1"]).
   - For Checkbox items: return all applicable optionKeys (e.g. ["O1", "O2"]).
   - For Freetext items: put a concise, factual summary in textValue and leave optionKeys as [].
   - Cite the exact 0-based segmentIndex from the numbered transcript and a short verbatim quote from that segment.
3. NEVER guess or hallucinate answers for items not discussed in the transcript—simply omit them.
4. If the same item is repeated across PV and Heat Pump registration segments (e.g. date of birth, meter number, grid fee module), emit a fact for each applicable itemKey.`;

function buildTranscriptPrompt(
  transcript: TranscriptInput,
  items: FillableChecklistItem[],
  checklistSummary: string,
): string {
  const numberedLines = transcript.segments.map(
    (seg, idx) => `[${idx}] (${seg.timeSeconds.toFixed(1)}s) ${seg.speaker}: ${seg.text}`,
  );

  const header = items.length > 0
    ? ["Checklist Item Catalog:", "", formatItemsForPrompt(items)]
    : [`Checklist summary: ${checklistSummary}`];

  return [
    ...header,
    "",
    `Meeting: ${transcript.meetingName ?? "Site Visit"}`,
    "Numbered Transcript:",
    ...numberedLines,
    "",
    "Extract all grounded checklist facts as JSON.",
  ].join("\n");
}

/**
 * Step 2 (Person 1): Extract atomic facts from a Reonic meeting transcript,
 * grounded to real checklist itemId/partId UUIDs with verified 0-based segmentIndex,
 * timeSeconds, speaker, and verbatim quote.
 */
export async function parseTranscriptFacts(opts: {
  transcript: TranscriptInput;
  checklist?: Record<string, unknown>;
  checklistSummary: string;
  llm: LlmClient;
  signal?: AbortSignal;
}): Promise<ExtractedFact[]> {
  if (!opts.transcript.segments || opts.transcript.segments.length === 0) {
    return [];
  }

  const allItems = opts.checklist
    ? extractFillableChecklistItems(opts.checklist).filter(
        (it) => it.itemType !== "Signature" && !it.isPhotoQualityCheck,
      )
    : [];
  const itemByKey = new Map(allItems.map((it) => [it.itemKey, it]));
  const prompt = buildTranscriptPrompt(opts.transcript, allItems, opts.checklistSummary);
  const responseJsonSchema = buildTranscriptResponseSchema(allItems.map((it) => it.itemKey));

  let parsed: z.infer<typeof RawTranscriptExtractionSchema> | undefined;
  let lastZodErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await opts.llm.generateJson<unknown>({
      model: env.GEMINI_MODEL_FAST,
      systemInstruction: TRANSCRIPT_SYSTEM_INSTRUCTION,
      prompt,
      responseJsonSchema,
      thinkingLevel: "medium",
      temperature: 0.1,
      signal: opts.signal,
    });
    try {
      parsed = RawTranscriptExtractionSchema.parse(raw);
      break;
    } catch (err) {
      if (err instanceof ZodError && attempt === 0) {
        lastZodErr = err;
        continue;
      }
      throw err;
    }
  }
  if (!parsed) throw lastZodErr;

  const roleBySpeaker = new Map(parsed.speakerRoles.map((r) => [r.speaker, r.role]));
  const facts: ExtractedFact[] = [];

  for (const f of parsed.facts) {
    // Strictly validate segmentIndex against input transcript (never trust invented indices/timestamps)
    const seg = opts.transcript.segments[f.segmentIndex];
    if (!seg) continue;

    const item = itemByKey.get(f.itemKey);
    const inferredRole = roleBySpeaker.get(seg.speaker);
    const speakerLabel = inferredRole ? `${seg.speaker} (${inferredRole})` : seg.speaker;
    const evidence: EvidenceRef = {
      type: "transcript",
      segmentIndex: f.segmentIndex,
      timeSeconds: seg.timeSeconds,
      speaker: speakerLabel,
      quote: f.quote,
    };

    if (!item) {
      // Fallback when called without full checklist JSON
      if (f.textValue && f.textValue.trim()) {
        facts.push({
          fieldHint: f.itemKey,
          value: f.textValue.trim(),
          confidence: f.confidence,
          source: "transcript",
          evidence,
          evidenceRef: evidence as unknown as Record<string, unknown>,
        });
      }
      continue;
    }

    if (item.itemType === "Radio") {
      const optByKey = new Map(item.options.map((o) => [o.optionKey, o]));
      const chosenOpt = f.optionKeys.map((k) => optByKey.get(k)).find(Boolean);
      if (!chosenOpt) continue;
      facts.push({
        itemId: item.itemId,
        fieldHint: `item:${item.itemId}`,
        value: chosenOpt.partId,
        displayValue: chosenOpt.text,
        confidence: f.confidence,
        source: "transcript",
        evidence,
        evidenceRef: evidence as unknown as Record<string, unknown>,
      });
    } else if (item.itemType === "Checkbox") {
      const optByKey = new Map(item.options.map((o) => [o.optionKey, o]));
      const chosenOpts = f.optionKeys
        .map((k) => optByKey.get(k))
        .filter((o): o is NonNullable<typeof o> => Boolean(o));
      if (chosenOpts.length === 0) continue;
      facts.push({
        itemId: item.itemId,
        fieldHint: `item:${item.itemId}`,
        value: chosenOpts.map((o) => o.partId),
        displayValue: chosenOpts.map((o) => o.text),
        confidence: f.confidence,
        source: "transcript",
        evidence,
        evidenceRef: evidence as unknown as Record<string, unknown>,
      });
    } else if (item.itemType === "Freetext") {
      const text = f.textValue?.trim();
      if (!text) continue;
      facts.push({
        itemId: item.itemId,
        fieldHint: `item:${item.itemId}`,
        value: text,
        displayValue: text,
        confidence: f.confidence,
        source: "transcript",
        evidence,
        evidenceRef: evidence as unknown as Record<string, unknown>,
      });
    }
  }

  return facts;
}
