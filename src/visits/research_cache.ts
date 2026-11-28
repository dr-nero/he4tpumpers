import { z } from "zod";
import { EvidenceRefSchema } from "../../shared/contract.schema.js";
import type { EvidenceRef, PlannerFlag } from "../../shared/contract.types.js";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { enrichFlagsWithResearch, type TavilyResearchOptions } from "../integrations/tavily.js";
import { ownsLease } from "../jobs/queue.js";
import { defineHandler, PermanentError, type Handler } from "../jobs/types.js";
import { log } from "../log.js";
import { buildVisitResponse } from "./build.js";
import { exampleChecklist } from "./checklist.js";

export const ENRICH_VISIT_FLAGS = "enrich_visit_flags";

type ExternalRuleEvidence = Extract<EvidenceRef, { type: "external_rule" }>;

const RESEARCH_RULE_PATTERNS: RegExp[] = [
  /meter.?cabinet|screw.?fuse|z[äa]hlerschrank/i,
  /asbestos|fibre.?cement|fiber.?cement|eternit/i,
  /hak|house connection box|service connection box|main fuse|14a/i,
];

/** True when a flag matches one of the domain regulatory lookup rules in tavily.ts. */
export function matchesResearchRule(flag: PlannerFlag): boolean {
  const text = `${flag.id} ${flag.title} ${flag.text}`;
  return RESEARCH_RULE_PATTERNS.some((re) => re.test(text));
}

function parseExternalRuleCitations(raw: unknown): ExternalRuleEvidence[] {
  if (!Array.isArray(raw)) return [];
  const out: ExternalRuleEvidence[] = [];
  for (const item of raw) {
    const parsed = EvidenceRefSchema.safeParse(item);
    if (parsed.success && parsed.data.type === "external_rule") {
      out.push(parsed.data);
    }
  }
  return out;
}

/**
 * Fast single-query lookup of cached Tavily `external_rule` citations for a visit's flags.
 * Never performs external HTTP requests.
 */
export async function applyCachedFlagCitations(
  q: Pick<Db, "query">,
  visitId: string,
  flags: PlannerFlag[],
  opts: { apiKey?: string } = {},
): Promise<{ flags: PlannerFlag[]; hasCitations: boolean; needsEnrichment: boolean }> {
  if (flags.length === 0) {
    return { flags, hasCitations: false, needsEnrichment: false };
  }

  const { rows } = await q.query<{ flag_id: string; citations: unknown }>(
    "SELECT flag_id, citations FROM visit_flag_citations WHERE visit_id = $1",
    [visitId],
  );

  const cachedByFlagId = new Map<string, ExternalRuleEvidence[]>();
  for (const row of rows) {
    cachedByFlagId.set(row.flag_id, parseExternalRuleCitations(row.citations));
  }

  let hasCitations = false;
  const merged = flags.map((flag) => {
    const stored = cachedByFlagId.get(flag.id);
    if (!stored || stored.length === 0) {
      if (flag.evidence.some((e) => e.type === "external_rule")) hasCitations = true;
      return flag;
    }

    const evidence = [...flag.evidence];
    const seenUrls = new Set(
      evidence.filter((e): e is ExternalRuleEvidence => e.type === "external_rule").map((e) => e.url),
    );
    for (const ref of stored) {
      if (!seenUrls.has(ref.url)) {
        evidence.push(ref);
        seenUrls.add(ref.url);
      }
    }
    if (seenUrls.size > 0) hasCitations = true;
    return { ...flag, evidence };
  });

  const apiKey = opts.apiKey ?? env.TAVILY_API_KEY;
  const needsEnrichment =
    Boolean(apiKey) &&
    flags.some((f) => f.level !== "low" && !cachedByFlagId.has(f.id) && matchesResearchRule(f));

  return { flags: merged, hasCitations, needsEnrichment };
}

/**
 * Background job handler factory for `enrich_visit_flags`.
 * Enriches uncached high/medium regulatory flags via Tavily and upserts into `visit_flag_citations`.
 */
export function createEnrichVisitFlagsHandler(
  tavilyOpts: Omit<TavilyResearchOptions, "query"> = {},
): Handler {
  return defineHandler(
    z.object({ visitId: z.uuid() }),
    async ({ visitId }, ctx) => {
      const snap = await buildVisitResponse(
        ctx.db,
        visitId,
        exampleChecklist,
        ctx.pipeline.models,
        { enqueueResearch: false },
      );
      if (!snap) throw new PermanentError("visit_not_found");

      const existing = await ctx.db.query<{ flag_id: string }>(
        "SELECT flag_id FROM visit_flag_citations WHERE visit_id = $1",
        [visitId],
      );
      const cachedFlagIds = new Set(existing.rows.map((r) => r.flag_id));

      const candidates = snap.flags.filter(
        (f) => f.level !== "low" && !cachedFlagIds.has(f.id) && matchesResearchRule(f),
      );
      if (candidates.length === 0) return;

      const researched = await enrichFlagsWithResearch(candidates, {
        ...tavilyOpts,
        signal: ctx.signal,
      });

      const toSave: Array<{ flagId: string; citations: ExternalRuleEvidence[] }> = [];
      for (const flag of researched.flags) {
        const citations = flag.evidence.filter(
          (e): e is ExternalRuleEvidence => e.type === "external_rule",
        );
        if (citations.length > 0) {
          toSave.push({ flagId: flag.id, citations });
        }
      }

      await ctx.db.transaction(async (tx) => {
        if (!(await ownsLease(tx, ctx))) return;
        const stillExists = await tx.query("SELECT id FROM visits WHERE id = $1", [visitId]);
        if (!stillExists.rows[0]) return;

        for (const entry of toSave) {
          await tx.query(
            `INSERT INTO visit_flag_citations (visit_id, flag_id, citations, updated_at)
             VALUES ($1, $2, $3::jsonb, now())
             ON CONFLICT (visit_id, flag_id)
             DO UPDATE SET citations = EXCLUDED.citations, updated_at = now()`,
            [visitId, entry.flagId, JSON.stringify(entry.citations)],
          );
        }

        // Release dedupe_key once citations are persisted so future new flags on this visit can also enrich.
        if (toSave.length > 0) {
          await tx.query("UPDATE jobs SET dedupe_key = NULL WHERE id = $1", [ctx.jobId]);
        }
      });

      log.info("visit_flags_enriched", {
        visitId,
        jobId: ctx.jobId,
        flagsEnriched: toSave.length,
        citationsAdded: researched.citationsAdded,
      });
    },
  );
}

export const enrichVisitFlagsHandler = createEnrichVisitFlagsHandler();
