import { GoogleGenAI } from "@google/genai";
import type { EvidenceRef } from "../../shared/contract.types.js";
import { env } from "../env.js";
import { PermanentError } from "../jobs/handlers.js";

export type ThinkingLevel = "low" | "medium" | "high" | "xhigh";

export interface ExtractedFact {
  /** Real Reonic ChecklistItem.id UUID when this fact maps directly to a checklist line. */
  itemId?: string;
  fieldHint: string;
  /**
   * - Radio: selected partId UUID (string)
   * - Checkbox: selected partId UUIDs (string[])
   * - Freetext / Image: string or string[]
   */
  value: string | string[];
  /** Human-readable option text(s) corresponding to partId value(s), when applicable. */
  displayValue?: string | string[];
  confidence: number;
  source: "photo" | "transcript" | "voice_note";
  /** Typed EvidenceRef matching shared/contract.types.ts. */
  evidence?: EvidenceRef;
  /** Legacy untyped evidence payload kept for backwards compatibility. */
  evidenceRef: Record<string, unknown>;
}

/** Alias matching the simplified Fact = { itemId, value, evidence, confidence } contract. */
export type Fact = ExtractedFact;

export interface GenerateJsonOptions {
  model?: string;
  systemInstruction?: string;
  prompt: string;
  imageBase64?: { mimeType: string; data: string };
  responseJsonSchema?: Record<string, unknown>;
  thinkingLevel?: ThinkingLevel;
  temperature?: number;
  maxRetries?: number;
  signal?: AbortSignal;
}

export interface LlmClient {
  readonly name: string;
  generateJson<T>(opts: GenerateJsonOptions): Promise<T>;
}

const NON_RETRYABLE_STATUS = new Set([400, 401, 403, 404]);

function extractStatusCode(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const e = err as Record<string, unknown>;
  if (typeof e.status === "number") return e.status;
  if (typeof e.statusCode === "number") return e.statusCode;
  if (typeof e.code === "number") return e.code;
  return undefined;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error("Aborted"));
      },
      { once: true },
    );
  });
}

/**
 * Production Gemini adapter backed by @google/genai Interactions API (GA v1, store: false)
 * with Gemini 4 defaults, PermanentError on 4xx, and light internal backoff so retries
 * don't multiply excessively with the job runner.
 */
export class GeminiLlmClient implements LlmClient {
  readonly name = "gemini";
  private readonly ai: GoogleGenAI;

  constructor(apiKey = env.GEMINI_API_KEY) {
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required to instantiate GeminiLlmClient");
    }
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generateJson<T>(opts: GenerateJsonOptions): Promise<T> {
    const contentParts: Array<Record<string, unknown>> = [{ type: "text", text: opts.prompt }];
    if (opts.imageBase64) {
      contentParts.push({
        type: "image",
        data: opts.imageBase64.data,
        mime_type: opts.imageBase64.mimeType,
      });
    }

    const maxRetries = opts.maxRetries ?? 2;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (opts.signal?.aborted) {
        throw opts.signal.reason ?? new Error("Aborted");
      }
      try {
        const model = opts.model ?? env.GEMINI_MODEL_FAST;
        const generationConfig: Record<string, unknown> = {
          thinking_level: opts.thinkingLevel ?? env.GEMINI_THINKING_LEVEL,
        };
        if (!/^gemini-4/i.test(model) && opts.temperature !== undefined) {
          generationConfig.temperature = opts.temperature;
        }
        const request: Record<string, unknown> = {
          model,
          input: [{ type: "user_input", content: contentParts }],
          generation_config: generationConfig,
          store: false,
        };
        if (opts.systemInstruction) {
          request.system_instruction = opts.systemInstruction;
        }
        if (opts.responseJsonSchema) {
          request.response_format = {
            type: "text",
            mime_type: "application/json",
            schema: opts.responseJsonSchema,
          };
        }

        const createInteraction = this.ai.interactions.create.bind(
          this.ai.interactions,
        ) as unknown as (
          params: Record<string, unknown>,
          options?: { signal?: AbortSignal },
        ) => Promise<{ output_text?: string | null }>;

        const interaction = await createInteraction(
          request,
          opts.signal ? { signal: opts.signal } : undefined,
        );

        const text = interaction.output_text;
        if (!text) {
          throw new Error("Gemini Interactions API returned empty output_text");
        }
        return JSON.parse(text) as T;
      } catch (err) {
        lastError = err;
        const status = extractStatusCode(err);
        if (status !== undefined && NON_RETRYABLE_STATUS.has(status)) {
          throw new PermanentError(
            `Gemini API non-retryable error (${status}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        if (attempt + 1 < maxRetries) {
          const backoffMs = Math.min(1500 * 2 ** attempt, 10_000) + Math.random() * 500;
          await sleep(backoffMs, opts.signal);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

/** Deterministic in-memory LLM double for vitest and offline development. */
export class FakeLlmClient implements LlmClient {
  readonly name = "fake";
  constructor(private readonly responder: (prompt: string) => unknown) {}

  async generateJson<T>(opts: GenerateJsonOptions): Promise<T> {
    return this.responder(opts.prompt) as T;
  }
}
