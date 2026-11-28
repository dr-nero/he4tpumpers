import type { LlmClient } from "../src/pipeline/llm_client.js";

export interface OpenAiCompatLlmOptions {
  /** Local OpenAI-compatible base URL (e.g. Ollama http://localhost:11434/v1 or vLLM http://localhost:8000/v1). */
  baseUrl: string;
  /** Served model name (e.g. "reonic-distil-qwen" or "qwen2.5:7b"). */
  model: string;
  /** Optional API key / bearer token (defaults to "ollama" for local servers). */
  apiKey?: string;
}

/**
 * Local OpenAI-compatible LlmClient adapter for benchmarking Person 5's Distil Labs offline model
 * directly inside evals/run_eval.ts (--mode=offline) without modifying src/pipeline/.
 */
export class OpenAiCompatLlmClient implements LlmClient {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string;

  constructor(opts: OpenAiCompatLlmOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.model = opts.model;
    this.apiKey = opts.apiKey ?? "local-offline";
    this.name = `offline:${opts.model}`;
  }

  buildRequestBody(opts: {
    model?: string;
    prompt: string;
    imageBase64?: { mimeType: string; data: string };
  }): Record<string, unknown> {
    const userContent: string | Array<Record<string, unknown>> = opts.imageBase64
      ? [
          { type: "text", text: opts.prompt },
          {
            type: "image_url",
            image_url: { url: `data:${opts.imageBase64.mimeType};base64,${opts.imageBase64.data}` },
          },
        ]
      : opts.prompt;

    return {
      model: opts.model ?? this.model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Return strictly valid JSON only. Never wrap JSON in markdown fences." },
        { role: "user", content: userContent },
      ],
    };
  }

  async generateJson<T>(opts: {
    model?: string;
    prompt: string;
    imageBase64?: { mimeType: string; data: string };
    responseJsonSchema?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<T> {
    void opts.responseJsonSchema;
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(this.buildRequestBody(opts)),
      signal: opts.signal,
    });

    if (!res.ok) {
      throw new Error(`Offline LLM request failed (${res.status}): ${await res.text()}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const raw = data.choices?.[0]?.message?.content?.trim();
    if (!raw) {
      throw new Error("Offline LLM returned an empty response");
    }

    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    return JSON.parse(cleaned) as T;
  }
}
