import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import type { EvidenceRef } from "../../shared/contract.types.js";
import { env } from "../env.js";
import {
  transcribeVoiceNote,
  wrapPcmAsWav,
  type VoiceTranscriptSegment,
  type WebSocketFactory,
} from "../integrations/gradium.js";
import { PermanentError } from "../jobs/types.js";

export interface AudioTranscriptionResult {
  text: string;
  segments: VoiceTranscriptSegment[];
  evidence: EvidenceRef[];
  provider: "gradium" | "gemini" | "unconfigured";
}

const MIME_ALIASES = new Map<string, string>([
  ["audio/wav", "audio/wav"],
  ["audio/x-wav", "audio/wav"],
  ["audio/wave", "audio/wav"],
  ["audio/vnd.wave", "audio/wav"],
  ["audio/mpeg", "audio/mpeg"],
  ["audio/mp3", "audio/mpeg"],
  ["audio/mp4", "audio/mp4"],
  ["audio/x-m4a", "audio/mp4"],
  ["audio/m4a", "audio/mp4"],
  ["audio/aac", "audio/aac"],
  ["audio/ogg", "audio/ogg"],
  ["audio/vorbis", "audio/ogg"],
  ["audio/webm", "audio/webm"],
  ["audio/flac", "audio/flac"],
]);

const EXT_TO_MIME = new Map<string, string>([
  [".wav", "audio/wav"],
  [".mp3", "audio/mpeg"],
  [".m4a", "audio/mp4"],
  [".mp4", "audio/mp4"],
  [".aac", "audio/aac"],
  [".ogg", "audio/ogg"],
  [".webm", "audio/webm"],
  [".flac", "audio/flac"],
]);

const NON_RETRYABLE_STATUS = new Set([400, 401, 403, 404]);

function extractStatusCode(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const e = err as Record<string, unknown>;
  if (typeof e.status === "number") return e.status;
  if (typeof e.statusCode === "number") return e.statusCode;
  if (typeof e.code === "number") return e.code;
  return undefined;
}

export function normalizeAudioForGemini(
  audioBuffer: Buffer,
  filename: string,
  mimeType?: string,
): { buffer: Buffer; mimeType: string } {
  const baseMime = (mimeType ?? "").toLowerCase().split(";")[0]!.trim();
  const ext = path.extname(filename).toLowerCase();

  if (baseMime === "audio/pcm" || baseMime === "audio/l16" || ext === ".pcm") {
    return { buffer: wrapPcmAsWav(audioBuffer), mimeType: "audio/wav" };
  }

  const normalized = MIME_ALIASES.get(baseMime) ?? EXT_TO_MIME.get(ext) ?? "audio/wav";
  return { buffer: audioBuffer, mimeType: normalized };
}

const TRANSCRIPTION_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string" },
    segments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          timeSeconds: { type: "number" },
          text: { type: "string" },
        },
        required: ["timeSeconds", "text"],
      },
    },
  },
  required: ["text", "segments"],
};

async function transcribeWithGemini(opts: {
  audioBuffer: Buffer;
  filename: string;
  mimeType?: string;
  language?: string;
  apiKey: string;
  signal?: AbortSignal;
}): Promise<AudioTranscriptionResult> {
  if (opts.signal?.aborted) {
    throw opts.signal.reason ?? new Error("Gemini audio transcription aborted");
  }

  const { buffer, mimeType } = normalizeAudioForGemini(opts.audioBuffer, opts.filename, opts.mimeType);
  const langHint = opts.language ? ` Spoken language hint: ${opts.language}.` : "";
  const prompt =
    `Transcribe this solar PV / heat pump site-visit audio recording accurately verbatim.` +
    ` Preserve technical domain terms (e.g. Frankfurt pan tile, beaver tail, asbestos, meter cabinet, screw fuses, HAK, house connection box, heat pump, wallbox, §14a, kWp, dimensions in cm/m).` +
    `${langHint} Return JSON with full "text" and timestamped "segments" (timeSeconds >= 0, text). If no speech is audible, return empty text and empty segments.`;

  const ai = new GoogleGenAI({ apiKey: opts.apiKey });
  const request: Record<string, unknown> = {
    model: env.GEMINI_MODEL_FAST,
    input: [
      {
        type: "user_input",
        content: [
          { type: "text", text: prompt },
          {
            type: "audio",
            data: buffer.toString("base64"),
            mime_type: mimeType,
          },
        ],
      },
    ],
    generation_config: {
      thinking_level: "low",
    },
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: TRANSCRIPTION_SCHEMA,
    },
    store: false,
  };

  const createInteraction = ai.interactions.create.bind(ai.interactions) as unknown as (
    params: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Promise<{ output_text?: string | null }>;

  let rawOutput: string | null | undefined;
  try {
    const interaction = await createInteraction(request, opts.signal ? { signal: opts.signal } : undefined);
    rawOutput = interaction.output_text;
  } catch (err) {
    const status = extractStatusCode(err);
    if (status !== undefined && NON_RETRYABLE_STATUS.has(status)) {
      throw new PermanentError(
        `Gemini audio transcription non-retryable error (${status}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    throw err;
  }

  if (!rawOutput) {
    return { text: "", segments: [], evidence: [], provider: "gemini" };
  }

  const parsed = JSON.parse(rawOutput) as {
    text?: unknown;
    segments?: Array<{ timeSeconds?: unknown; text?: unknown }>;
  };

  const rawSegments = Array.isArray(parsed.segments) ? parsed.segments : [];
  let segments: VoiceTranscriptSegment[] = rawSegments
    .filter((s) => s && typeof s.text === "string" && s.text.trim().length > 0)
    .map((s) => ({
      timeSeconds: Math.max(0, Number.isFinite(Number(s.timeSeconds)) ? Number(s.timeSeconds) : 0),
      text: String(s.text).trim(),
    }));

  const rawText = typeof parsed.text === "string" ? parsed.text.trim() : "";
  const text = rawText || segments.map((s) => s.text).join(" ").trim();
  if (segments.length === 0 && text.length > 0) {
    segments = [{ timeSeconds: 0, text }];
  }

  const evidence: EvidenceRef[] = segments.map((s) => ({
    type: "voice_note" as const,
    file: opts.filename,
    timeSeconds: s.timeSeconds,
    quote: s.text,
  }));

  return { text, segments, evidence, provider: "gemini" };
}

/**
 * Transcribes consultant voice notes using Gradium STT first when configured,
 * falling back to Gemini Interactions API inline audio when GEMINI_API_KEY is set,
 * or returning `provider: "unconfigured"` when neither key is available.
 */
export async function transcribeAudioWithFallback(opts: {
  audioBuffer: Buffer;
  filename: string;
  mimeType?: string;
  language?: string;
  gradium?: { apiKey?: string; wsUrl?: string; wsFactory?: WebSocketFactory };
  geminiApiKey?: string;
  signal?: AbortSignal;
}): Promise<AudioTranscriptionResult> {
  const hasGradiumKey = Boolean(opts.gradium?.apiKey ?? env.GRADIUM_API_KEY);
  if (hasGradiumKey || opts.gradium?.wsFactory) {
    const gradiumRes = await transcribeVoiceNote({
      audioBuffer: opts.audioBuffer,
      filename: opts.filename,
      language: opts.language,
      apiKey: opts.gradium?.apiKey,
      wsUrl: opts.gradium?.wsUrl,
      wsFactory: opts.gradium?.wsFactory,
      signal: opts.signal,
    });
    if (gradiumRes.provider !== "unconfigured") {
      return gradiumRes;
    }
  }

  const geminiKey = opts.geminiApiKey ?? env.GEMINI_API_KEY;
  if (geminiKey && geminiKey.trim().length > 0) {
    return transcribeWithGemini({
      audioBuffer: opts.audioBuffer,
      filename: opts.filename,
      mimeType: opts.mimeType,
      language: opts.language,
      apiKey: geminiKey,
      signal: opts.signal,
    });
  }

  return { text: "", segments: [], evidence: [], provider: "unconfigured" };
}
