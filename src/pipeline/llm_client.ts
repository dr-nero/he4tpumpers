import { GoogleGenAI } from "@google/genai";
import { env } from "../env.js";

export interface ExtractedFact {
  fieldHint: string;
  value: string | string[];
  confidence: number;
  source: "photo" | "transcript" | "voice_note";
  evidenceRef: Record<string, unknown>;
}

export interface LlmClient {
  readonly name: string;
  generateJson<T>(opts: {
    model?: string;
    prompt: string;
    imageBase64?: { mimeType: string; data: string };
    responseJsonSchema?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<T>;
}

/** Production Gemini adapter backed by @google/genai (Google AI Studio Tier 3). */
export class GeminiLlmClient implements LlmClient {
  readonly name = "gemini";
  private readonly ai: GoogleGenAI;

  constructor(apiKey = env.GEMINI_API_KEY) {
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required to instantiate GeminiLlmClient");
    }
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generateJson<T>(opts: {
    model?: string;
    prompt: string;
    imageBase64?: { mimeType: string; data: string };
    responseJsonSchema?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<T> {
    const parts: Array<Record<string, unknown>> = [{ text: opts.prompt }];
    if (opts.imageBase64) {
      parts.push({
        inlineData: {
          mimeType: opts.imageBase64.mimeType,
          data: opts.imageBase64.data,
        },
      });
    }

    const res = await this.ai.models.generateContent({
      model: opts.model ?? env.GEMINI_MODEL_FAST,
      contents: [{ role: "user", parts }],
      config: {
        responseMimeType: "application/json",
        ...(opts.responseJsonSchema ? { responseJsonSchema: opts.responseJsonSchema } : {}),
        ...(opts.signal ? { abortSignal: opts.signal } : {}),
      },
    });

    const text = res.text;
    if (!text) throw new Error("Gemini returned an empty JSON response");
    return JSON.parse(text) as T;
  }
}

/** Deterministic in-memory LLM double for vitest and offline development. */
export class FakeLlmClient implements LlmClient {
  readonly name = "fake";
  constructor(private readonly responder: (prompt: string) => unknown) {}

  async generateJson<T>(opts: { prompt: string }): Promise<T> {
    return this.responder(opts.prompt) as T;
  }
}
