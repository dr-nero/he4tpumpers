import type {
  ChecklistItemResult,
  EvidenceRef,
  PhotoAnalysis,
  SiteVisitCopilotResponse,
} from "../../shared/contract.types.js";
import type { Db } from "../db.js";
import { isClickHouseConfigured } from "../integrations/clickhouse.js";
import { decideChecklist, type Candidate } from "../integrations/decide.js";
import { evaluateOverlookedRules, hazardAnswerChecks } from "../integrations/rules.js";
import { enqueue } from "../jobs/queue.js";
import { emptyValue, parseChecklist, type Checklist, type RawChecklist } from "./checklist.js";
import { retakeFor, type QuickCheck } from "./quickCheck.js";
import { applyCachedFlagCitations, ENRICH_VISIT_FLAGS } from "./research_cache.js";

type Q = Pick<Db, "query">;
type FactRow = { item_id: string; value: unknown; source: "photo" | "transcript" | "voice_note"; evidence: EvidenceRef[]; confidence: number };

export const PIPELINE_VERSION = "0.1.0";

/** Visit processing state from its jobs: queued (none yet) → processing → completed | failed. */
export async function processingStatus(q: Q, visitId: string): Promise<SiteVisitCopilotResponse["processingStatus"]> {
  const { rows } = await q.query<{ status: string; n: number }>(
    "SELECT status, count(*)::int AS n FROM jobs WHERE visit_id = $1 GROUP BY status", [visitId]);
  const n = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
  if (rows.length === 0) return "queued";
  if (n("queued") + n("running") > 0) return "processing";
  if (n("failed") > 0) return "failed";
  return "completed";
}

/**
 * The blank checklist: one result per fillable item, "missing" with an empty value (never an invented answer).
 * Image items are filled here from the photos sorted into their slots.
 */
export function templateItems(checklist: Checklist, photos: PhotoAnalysis[] = []): Record<string, ChecklistItemResult> {
  const items: Record<string, ChecklistItemResult> = {};
  for (const item of checklist.items) {
    if (item.type === "Image") {
      const inSlot = photos.filter((p) => p.assignedItemId === item.id && p.assignedPartId);
      const value: Record<string, string[]> = {};
      for (const p of inSlot) (value[p.assignedPartId!] ??= []).push(p.file);
      items[item.id] = {
        itemId: item.id, itemType: "Image", title: item.title, value,
        status: inSlot.length ? "filled" : "missing",
        confidence: inSlot.length ? Math.min(...inSlot.map((p) => p.confidence)) : 0,
        evidence: inSlot.map((p) => ({ type: "photo" as const, file: p.file })),
        ...(!inSlot.length && item.required ? { note: "Required photo not uploaded yet." } : {}),
      };
      continue;
    }
    items[item.id] = {
      itemId: item.id, itemType: item.type, title: item.title, value: emptyValue(item.type),
      status: "missing", confidence: 0, evidence: [],
      ...(item.required ? { note: "Required, but no photo or transcript evidence found." } : {}),
    };
  }
  return items;
}

/** Stored facts grouped per item, as decide.ts candidates (with option labels for conflict notes). */
export function candidatesFromFacts(checklist: Checklist, facts: FactRow[]): Record<string, Candidate[]> {
  const out: Record<string, Candidate[]> = {};
  for (const f of facts) {
    const item = checklist.byId.get(f.item_id);
    if (!item || item.type === "Image") continue;
    const label = (v: unknown) => item.parts.find((p) => p.id === v)?.label ?? String(v);
    const display = Array.isArray(f.value) ? `"${f.value.map(label).join(", ") || "nothing"}"` : `"${label(f.value)}"`;
    (out[f.item_id] ??= []).push({
      value: f.value as Candidate["value"], source: f.source, evidence: f.evidence, confidence: f.confidence, display,
    });
  }
  return out;
}

/** Resolves a visit's effective checklist (custom per-visit checklist when stored, else default). */
export function resolveVisitChecklist(rawChecklist: RawChecklist | null | undefined, fallback: Checklist): Checklist {
  if (rawChecklist && Array.isArray(rawChecklist.blocks)) {
    return parseChecklist(rawChecklist);
  }
  return fallback;
}

/** GET /api/visits/:id. Computed on every read from stored facts; flags are never stored. */
export async function buildVisitResponse(
  q: Q,
  visitId: string,
  defaultChecklist: Checklist,
  models: string[],
  opts: { enqueueResearch?: boolean } = {},
): Promise<SiteVisitCopilotResponse | null> {
  const started = Date.now();
  const v = await q.query<{
    checklist_type: string;
    checklist: RawChecklist | null;
    transcript: { meetingName?: string } | null;
    customer_name: string | null;
  }>(
    "SELECT checklist_type, checklist, transcript, customer_name FROM visits WHERE id = $1", [visitId]);
  const visit = v.rows[0];
  if (!visit) return null;

  const checklist = resolveVisitChecklist(visit.checklist, defaultChecklist);

  const [facts, photoRows, status] = await Promise.all([
    q.query<FactRow>("SELECT item_id, value, source, evidence, confidence FROM facts WHERE visit_id = $1 ORDER BY id", [visitId]),
    // Only analyzed photos: an uploaded-but-unprocessed photo has no PhotoAnalysis yet (processingStatus says so).
    q.query<{ analysis: PhotoAnalysis; quick_check: QuickCheck | null }>(
      "SELECT analysis, quick_check FROM photos WHERE visit_id = $1 AND analysis IS NOT NULL ORDER BY created_at, filename", [visitId]),
    processingStatus(q, visitId),
  ]);
  const [overrideRows, resolutionRows] = await Promise.all([
    // Latest override per item wins; older rows stay as history.
    q.query<{ item_id: string; value: unknown; note: string | null }>(
      `SELECT DISTINCT ON (item_id) item_id, value, note FROM overrides
       WHERE visit_id = $1 ORDER BY item_id, created_at DESC, id DESC`, [visitId]),
    q.query<{ flag_id: string; note: string | null }>("SELECT flag_id, note FROM flag_resolutions WHERE visit_id = $1", [visitId]),
  ]);
  const overrides = Object.fromEntries(overrideRows.rows.map((o) => [o.item_id, o.value]));
  const resolved = new Map(resolutionRows.rows.map((r) => [r.flag_id, r.note]));
  const photoList = photoRows.rows.map((r) => r.analysis);
  // Each photo carries `retake`: the upload-time quick check combined with Gemini's quality verdict.
  const photos: Record<string, PhotoAnalysis> = Object.fromEntries(
    photoRows.rows.map((r) => [r.analysis.file, { ...r.analysis, retake: retakeFor(r.analysis, r.quick_check) }]));

  const decided = decideChecklist({
    items: templateItems(checklist, photoList),
    photos,
    overrides,
    candidates: candidatesFromFacts(checklist, facts.rows),
    checklist,
    hazardChecks: hazardAnswerChecks(checklist),
  });
  for (const o of overrideRows.rows) {
    const item = decided.items[o.item_id];
    if (item && o.note) item.note = o.note;
  }
  // Option labels next to the option ids (contract `displayValue`), so a UI needn't load the checklist.
  for (const it of Object.values(decided.items)) {
    const parts = checklist.byId.get(it.itemId)?.parts ?? [];
    const label = (id: string) => parts.find((p) => p.id === id)?.label ?? id;
    if (it.itemType === "Radio" && typeof it.value === "string") it.displayValue = label(it.value);
    if (it.itemType === "Checkbox" && Array.isArray(it.value)) it.displayValue = it.value.map(label);
  }
  const rawFlags = evaluateOverlookedRules({ items: decided.items, photos, facts: [], checklist }).map((f) =>
    resolved.has(f.id) ? { ...f, resolved: true, ...(resolved.get(f.id) ? { resolutionNote: resolved.get(f.id)! } : {}) } : f);
  const cached = await applyCachedFlagCitations(q, visitId, rawFlags);
  if (cached.needsEnrichment && opts.enqueueResearch !== false && "query" in q) {
    enqueue(q as Db, ENRICH_VISIT_FLAGS, { visitId }, { dedupeKey: `enrich_flags:${visitId}` }).catch(() => {});
  }
  const flags = cached.flags;
  const highFlagsCount = flags.filter((f) => f.level === "high" && !f.resolved).length;

  const partnerServicesUsed: string[] = [];
  if (facts.rows.length > 0 || photoList.length > 0) partnerServicesUsed.push("gemini");
  if (facts.rows.some((r) => r.source === "voice_note")) partnerServicesUsed.push("gradium");
  if (cached.hasCitations) partnerServicesUsed.push("tavily");
  if (isClickHouseConfigured()) partnerServicesUsed.push("clickhouse");

  return {
    visitId,
    checklistName: visit.customer_name?.trim() || (visit.transcript?.meetingName ?? checklist.name ?? "Site Visit"),
    checklistType: visit.checklist_type,
    processingStatus: status,
    summary: { ...decided.summary, highFlagsCount, readyForQuote: highFlagsCount === 0 },
    photos,
    items: decided.items,
    flags,
    metadata: {
      pipelineVersion: PIPELINE_VERSION,
      latencyMs: Date.now() - started,
      modelsUsed: facts.rows.length || photoList.length ? models : [],
      partnerServicesUsed,
    },
  };
}
