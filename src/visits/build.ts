import type {
  ChecklistItemResult,
  EvidenceRef,
  PhotoAnalysis,
  SiteVisitCopilotResponse,
} from "../../shared/contract.types.js";
import type { Db } from "../db.js";
import { decideChecklist } from "../integrations/decide.js";
import { evaluateOverlookedRules } from "../integrations/rules.js";
import { emptyValue, type Checklist } from "./checklist.js";

type Q = Pick<Db, "query">;
type FactRow = { item_id: string; value: unknown; source: "photo" | "transcript"; evidence: EvidenceRef[]; confidence: number };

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
 * One result per fillable checklist item. Image items: the photos sorted into their slots.
 * Other items: highest-confidence fact wins. Nothing found → empty value, "missing".
 */
export function itemsFromFacts(checklist: Checklist, facts: FactRow[], photos: PhotoAnalysis[] = []): Record<string, ChecklistItemResult> {
  const byItem = new Map<string, FactRow[]>();
  for (const f of facts) byItem.set(f.item_id, [...(byItem.get(f.item_id) ?? []), f]);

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
    const found = (byItem.get(item.id) ?? []).sort((a, b) => b.confidence - a.confidence);
    const top = found[0];
    if (!top) {
      items[item.id] = {
        itemId: item.id, itemType: item.type, title: item.title, value: emptyValue(item.type),
        status: "missing", confidence: 0, evidence: [],
        ...(item.required ? { note: "Required, but no photo or transcript evidence found." } : {}),
      };
      continue;
    }
    const same = found.filter((f) => JSON.stringify(f.value) === JSON.stringify(top.value));
    items[item.id] = {
      itemId: item.id, itemType: item.type, title: item.title, value: top.value as ChecklistItemResult["value"],
      status: "filled", confidence: top.confidence, evidence: same.flatMap((f) => f.evidence),
    };
  }
  return items;
}

/** GET /api/visits/:id. Computed on every read from stored facts; flags are never stored. */
export async function buildVisitResponse(q: Q, visitId: string, checklist: Checklist, models: string[]): Promise<SiteVisitCopilotResponse | null> {
  const started = Date.now();
  const v = await q.query<{ checklist_type: string; transcript: { meetingName?: string } | null }>(
    "SELECT checklist_type, transcript FROM visits WHERE id = $1", [visitId]);
  const visit = v.rows[0];
  if (!visit) return null;

  const [facts, photoRows, status] = await Promise.all([
    q.query<FactRow>("SELECT item_id, value, source, evidence, confidence FROM facts WHERE visit_id = $1 ORDER BY id", [visitId]),
    // Only analyzed photos: an uploaded-but-unprocessed photo has no PhotoAnalysis yet (processingStatus says so).
    q.query<{ analysis: PhotoAnalysis }>(
      "SELECT analysis FROM photos WHERE visit_id = $1 AND analysis IS NOT NULL ORDER BY created_at, filename", [visitId]),
    processingStatus(q, visitId),
  ]);
  const photoList = photoRows.rows.map((r) => r.analysis);
  const photos: Record<string, PhotoAnalysis> = Object.fromEntries(photoList.map((p) => [p.file, p]));

  const decided = decideChecklist({ items: itemsFromFacts(checklist, facts.rows, photoList), photos, overrides: {} });
  const flags = evaluateOverlookedRules({ items: decided.items, photos, facts: [] });
  const highFlagsCount = flags.filter((f) => f.level === "high" && !f.resolved).length;

  return {
    visitId,
    checklistName: visit.transcript?.meetingName ?? checklist.name ?? "Site Visit",
    checklistType: visit.checklist_type,
    processingStatus: status,
    summary: { ...decided.summary, highFlagsCount, readyForQuote: highFlagsCount === 0 },
    photos,
    items: decided.items,
    flags,
    metadata: { pipelineVersion: PIPELINE_VERSION, latencyMs: Date.now() - started, modelsUsed: facts.rows.length ? models : [], partnerServicesUsed: [] },
  };
}
