import type { EvidenceRef, PlannerFlag } from "../../shared/contract.types.js";
import { env } from "../env.js";
import { log } from "../log.js";

export type TavilyTopic = "general" | "news" | "finance";
export type TavilySearchDepth = "basic" | "advanced";

export interface TavilyResearchOptions {
  query: string;
  topic?: TavilyTopic;
  searchDepth?: TavilySearchDepth;
  maxResults?: number;
  includeAnswer?: boolean;
  includeDomains?: string[];
  excludeDomains?: string[];
  signal?: AbortSignal;
  apiKey?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  skipCache?: boolean;
}

export interface TavilyResearchResult {
  provider: "tavily" | "unconfigured";
  query: string;
  answer?: string;
  sources: EvidenceRef[];
  cached: boolean;
}

interface CacheEntry {
  expiresAt: number;
  value: Omit<TavilyResearchResult, "cached">;
}

const CACHE_TTL_MS = 15 * 60_000;
const MAX_CACHE_ENTRIES = 100;
const cache = new Map<string, CacheEntry>();

export function clearTavilyCache() {
  cache.clear();
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function combineSignals(callerSignal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) return timeoutSignal;
  return AbortSignal.any([callerSignal, timeoutSignal]);
}

function cacheKey(opts: {
  query: string;
  topic: TavilyTopic;
  searchDepth: TavilySearchDepth;
  maxResults: number;
  includeAnswer: boolean;
  includeDomains?: string[];
}): string {
  return JSON.stringify([
    opts.query.trim().toLowerCase(),
    opts.topic,
    opts.searchDepth,
    opts.maxResults,
    opts.includeAnswer,
    ...(opts.includeDomains ?? []).map((d) => d.toLowerCase()).sort(),
  ]);
}

function writeCache(key: string, value: Omit<TavilyResearchResult, "cached">) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

/**
 * General-purpose Tavily backend research adapter (Person 2):
 * Runs web research with bounded timeout + TTL cache and returns schema-valid `external_rule` citations.
 * Degrades cleanly when TAVILY_API_KEY is unset.
 */
export async function researchWithTavily(opts: TavilyResearchOptions): Promise<TavilyResearchResult> {
  const query = opts.query.trim();
  const apiKey = opts.apiKey ?? env.TAVILY_API_KEY;
  if (!query || !apiKey) {
    return { provider: "unconfigured", query, sources: [], cached: false };
  }

  const topic: TavilyTopic = opts.topic ?? "general";
  const searchDepth: TavilySearchDepth = opts.searchDepth ?? env.TAVILY_SEARCH_DEPTH;
  const maxResults = Math.min(Math.max(opts.maxResults ?? 3, 1), 5);
  const includeAnswer = opts.includeAnswer ?? false;
  const timeoutMs = opts.timeoutMs ?? env.TAVILY_TIMEOUT_MS;
  const key = cacheKey({
    query,
    topic,
    searchDepth,
    maxResults,
    includeAnswer,
    includeDomains: opts.includeDomains,
  });

  if (!opts.skipCache) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return { ...hit.value, cached: true };
    }
    if (hit) cache.delete(key);
  }

  const fetchImpl = opts.fetchFn ?? fetch;
  try {
    const res = await fetchImpl("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        topic,
        search_depth: searchDepth,
        max_results: maxResults,
        include_answer: includeAnswer,
        ...(opts.includeDomains?.length ? { include_domains: opts.includeDomains } : {}),
        ...(opts.excludeDomains?.length ? { exclude_domains: opts.excludeDomains } : {}),
      }),
      signal: combineSignals(opts.signal, timeoutMs),
    });

    if (!res.ok) {
      log.warn("tavily_http_error", { status: res.status });
      return { provider: "tavily", query, sources: [], cached: false };
    }

    const data = (await res.json()) as {
      answer?: string;
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };

    const sources: EvidenceRef[] = (data.results ?? [])
      .filter((r) => r.title && r.url && r.content && isSafeHttpUrl(r.url))
      .map((r) => ({
        type: "external_rule" as const,
        title: r.title!.trim(),
        url: r.url!.trim(),
        snippet: r.content!.trim().slice(0, 280),
      }));

    const result: Omit<TavilyResearchResult, "cached"> = {
      provider: "tavily",
      query,
      ...(data.answer ? { answer: data.answer.trim() } : {}),
      sources,
    };

    if (!opts.skipCache && sources.length > 0) {
      writeCache(key, result);
    }

    return { ...result, cached: false };
  } catch (err) {
    log.warn("tavily_request_failed", { message: String((err as Error)?.message ?? err) });
    return { provider: "tavily", query, sources: [], cached: false };
  }
}

/**
 * Convenience wrapper for regulatory lookups (e.g., § 14a EnWG, VDE-AR-N 4100, TRGS 519).
 */
export async function lookupRegulatoryGuidance(
  query: string,
  opts: Omit<TavilyResearchOptions, "query"> = {},
): Promise<EvidenceRef[]> {
  const result = await researchWithTavily({ query, maxResults: 2, ...opts });
  return result.sources;
}

const FLAG_RESEARCH_RULES: Array<{
  match: (flag: PlannerFlag) => boolean;
  query: string;
}> = [
  {
    match: (f) => /meter.?cabinet|screw.?fuse|z[äa]hlerschrank/i.test(`${f.id} ${f.title} ${f.text}`),
    query: "VDE-AR-N 4100 old meter cabinet screw fuses replacement PV heat pump Germany",
  },
  {
    match: (f) => /asbestos|fibre.?cement|fiber.?cement|eternit/i.test(`${f.id} ${f.title} ${f.text}`),
    query: "TRGS 519 PV solar installation corrugated fibre cement asbestos roof Germany",
  },
  {
    match: (f) => /hak|house connection box|service connection box|main fuse|14a/i.test(`${f.id} ${f.title} ${f.text}`),
    query: "§ 14a EnWG heat pump wallbox house connection box HAK main fuse requirements Germany",
  },
];

/**
 * Enriches high/medium domain flags with grounded external regulatory citations via Tavily.
 * Non-blocking and no-op when TAVILY_API_KEY is unset.
 */
export async function enrichFlagsWithResearch(
  flags: PlannerFlag[],
  opts: Omit<TavilyResearchOptions, "query"> & { maxLookups?: number } = {},
): Promise<{ flags: PlannerFlag[]; usedTavily: boolean; citationsAdded: number }> {
  const apiKey = opts.apiKey ?? env.TAVILY_API_KEY;
  if (!apiKey || flags.length === 0) {
    return { flags, usedTavily: false, citationsAdded: 0 };
  }

  const maxLookups = opts.maxLookups ?? 3;
  const queryToIndices = new Map<string, number[]>();

  flags.forEach((flag, idx) => {
    if (flag.level === "low") return;
    for (const rule of FLAG_RESEARCH_RULES) {
      if (rule.match(flag)) {
        const list = queryToIndices.get(rule.query) ?? [];
        if (!queryToIndices.has(rule.query) && queryToIndices.size >= maxLookups) break;
        list.push(idx);
        queryToIndices.set(rule.query, list);
        break;
      }
    }
  });

  if (queryToIndices.size === 0) {
    return { flags, usedTavily: false, citationsAdded: 0 };
  }

  const entries = [...queryToIndices.entries()];
  const results = await Promise.all(
    entries.map(async ([query, indices]) => ({
      indices,
      res: await researchWithTavily({
        ...opts,
        apiKey,
        query,
        maxResults: opts.maxResults ?? 2,
      }),
    })),
  );

  const enriched = flags.map((f) => ({ ...f, evidence: [...f.evidence] }));
  let citationsAdded = 0;

  for (const { indices, res } of results) {
    if (res.sources.length === 0) continue;
    for (const idx of indices) {
      const target = enriched[idx];
      if (!target) continue;
      const existingUrls = new Set(
        target.evidence.filter((e) => e.type === "external_rule").map((e) => e.url),
      );
      for (const src of res.sources) {
        if (src.type === "external_rule" && !existingUrls.has(src.url)) {
          target.evidence.push(src);
          existingUrls.add(src.url);
          citationsAdded += 1;
        }
      }
    }
  }

  return {
    flags: enriched,
    usedTavily: citationsAdded > 0,
    citationsAdded,
  };
}
