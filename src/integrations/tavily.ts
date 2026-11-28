import type { EvidenceRef } from "../../shared/contract.types.js";
import { env } from "../env.js";

/**
 * Tavily regulatory lookup adapter (Person 2):
 * Fetches external grid-operator (§ 14a EnWG / VDE-AR-N 4100) or asbestos (TRGS 519) guidance.
 */
export async function lookupRegulatoryGuidance(query: string): Promise<EvidenceRef[]> {
  if (!env.TAVILY_API_KEY) {
    return [];
  }

  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: env.TAVILY_API_KEY,
      query,
      max_results: 2,
    }),
  });

  if (!res.ok) return [];
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };

  return (data.results ?? [])
    .filter((r) => r.title && r.url && r.content)
    .map((r) => ({
      type: "external_rule" as const,
      title: r.title!,
      url: r.url!,
      snippet: r.content!.slice(0, 280),
    }));
}
