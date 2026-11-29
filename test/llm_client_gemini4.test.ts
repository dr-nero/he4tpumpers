import { describe, expect, it, vi } from "vitest";
import { GeminiLlmClient } from "../src/pipeline/llm_client.js";

function createStubbedClient() {
  const client = new GeminiLlmClient("test-dummy-api-key");
  const calls: Array<Record<string, unknown>> = [];
  const createStub = vi.fn(async (params: Record<string, unknown>) => {
    calls.push(params);
    return { output_text: JSON.stringify({ ok: true }) };
  });

  (
    client as unknown as {
      ai: { interactions: { create: typeof createStub } };
    }
  ).ai.interactions.create = createStub;

  return { client, calls, createStub };
}

describe("GeminiLlmClient Gemini 4 generation_config hygiene", () => {
  it("omits deprecated temperature for gemini-4-hydrogen even when passed, while sending thinking_level and store: false", async () => {
    const { client, calls, createStub } = createStubbedClient();

    const result = await client.generateJson<{ ok: boolean }>({
      model: "gemini-4-hydrogen",
      prompt: "Return JSON.",
      thinkingLevel: "low",
      temperature: 0.1,
    });

    expect(result).toEqual({ ok: true });
    expect(createStub).toHaveBeenCalledTimes(1);

    const request = calls[0];
    expect(request).toBeDefined();
    if (!request) throw new Error("Expected interactions.create request");

    expect(request.model).toBe("gemini-4-hydrogen");
    expect(request.store).toBe(false);

    const generationConfig = request.generation_config as Record<string, unknown>;
    expect(generationConfig.thinking_level).toBe("low");
    expect(generationConfig).not.toHaveProperty("temperature");
  });

  it("forwards explicit temperature for non-Gemini-4 models", async () => {
    const { client, calls, createStub } = createStubbedClient();

    const result = await client.generateJson<{ ok: boolean }>({
      model: "gemini-3.5-flash-lite",
      prompt: "Return JSON.",
      thinkingLevel: "medium",
      temperature: 0.2,
    });

    expect(result).toEqual({ ok: true });
    expect(createStub).toHaveBeenCalledTimes(1);

    const request = calls[0];
    expect(request).toBeDefined();
    if (!request) throw new Error("Expected interactions.create request");

    expect(request.model).toBe("gemini-3.5-flash-lite");
    expect(request.store).toBe(false);

    const generationConfig = request.generation_config as Record<string, unknown>;
    expect(generationConfig.thinking_level).toBe("medium");
    expect(generationConfig.temperature).toBe(0.2);
  });
});
