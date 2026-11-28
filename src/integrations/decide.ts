import type {
  ChecklistItemResult,
  ChecklistItemValue,
  EvidenceRef,
  PhotoAnalysis,
  SiteVisitSummary,
} from "../../shared/contract.types.js";
import { computeHiddenItemIds, emptyValue, type ConditionalAction } from "../visits/checklist.js";

/** One extracted answer for an item, with where it came from. */
export interface Candidate {
  value: ChecklistItemValue;
  source: "photo" | "transcript" | "voice_note";
  evidence: EvidenceRef[];
  confidence: number;
  /** Human-readable value (option labels) for notes; falls back to the raw value. */
  display?: string;
}

/** Same answer? Order of checkbox options and image keys doesn't matter. */
function sameValue(a: ChecklistItemValue, b: ChecklistItemValue): boolean {
  const norm = (v: ChecklistItemValue): string => {
    if (Array.isArray(v)) return JSON.stringify([...v].sort());
    if (v && typeof v === "object") return JSON.stringify(Object.keys(v).sort().map((k) => [k, [...(v[k] ?? [])].sort()]));
    return JSON.stringify(typeof v === "string" ? v.trim().toLowerCase() : v);
  };
  return norm(a) === norm(b);
}

const best = (cs: Candidate[]) => cs.reduce<Candidate | undefined>((top, c) => (!top || c.confidence > top.confidence ? c : top), undefined);
const show = (c: Candidate) => c.display ?? JSON.stringify(c.value);

/**
 * Plain-code decision for one item from its candidates:
 * - photo and conversation disagree → "conflict". The photo's value is shown (a photo usually beats a
 *   spoken guess, CONTEXT.md) and both are kept as evidence, so the planner can decide.
 * - otherwise → "filled" with the highest-confidence value and every agreeing source as evidence.
 */
export function decideItem(item: ChecklistItemResult, candidates: Candidate[]): ChecklistItemResult {
  const { note: _templateNote, ...base } = item;
  const photo = best(candidates.filter((c) => c.source === "photo"));
  const spoken = best(candidates.filter((c) => c.source !== "photo"));
  if (photo && spoken && !sameValue(photo.value, spoken.value)) {
    return {
      ...base,
      value: photo.value,
      status: "conflict",
      confidence: Math.min(photo.confidence, spoken.confidence),
      evidence: [...photo.evidence, ...spoken.evidence],
      note: `Photo shows ${show(photo)}, but the conversation says ${show(spoken)}. Showing the photo's answer; please confirm.`,
    };
  }
  const top = best(candidates)!;
  return {
    ...base,
    value: top.value,
    status: "filled",
    confidence: top.confidence,
    evidence: candidates.filter((c) => sameValue(c.value, top.value)).flatMap((c) => c.evidence),
  };
}

/**
 * Deterministic decision layer (Person 2):
 * "LLM extracts, plain code decides."
 * Applies user overrides (which always win), enforces Signature -> needs_human,
 * decides filled / conflict from per-source candidates (when given), never invents a value for an item
 * without candidates, and computes completion counts.
 */
export function decideChecklist(opts: {
  items: Record<string, ChecklistItemResult>;
  photos: Record<string, PhotoAnalysis>;
  overrides: Record<string, unknown>;
  /** Extracted answers per itemId. Items without candidates keep their incoming value/status. */
  candidates?: Record<string, Candidate[]>;
  /** Optional checklist definition to enforce conditionalAction show/hide rules. */
  checklist?: { items: { id: string; conditions?: ConditionalAction[] }[] };
}): {
  items: Record<string, ChecklistItemResult>;
  summary: Omit<SiteVisitSummary, "readyForQuote" | "highFlagsCount">;
} {
  void opts.photos;
  const resolvedItems: Record<string, ChecklistItemResult> = {};

  for (const [itemId, item] of Object.entries(opts.items)) {
    if (item.itemType === "Signature") {
      resolvedItems[itemId] = { ...item, value: null, status: "needs_human" };
      continue;
    }

    const cands = opts.candidates?.[itemId];
    const decided = cands?.length ? decideItem(item, cands) : item;

    // Override wins, but keeps the extracted evidence visible (raw facts are never deleted).
    if (Object.prototype.hasOwnProperty.call(opts.overrides, itemId)) {
      const overrideVal = opts.overrides[itemId] as ChecklistItemValue;
      const { note: _decidedNote, ...rest } = decided;
      resolvedItems[itemId] = {
        ...rest,
        value: overrideVal,
        status: overrideVal === null ? "missing" : "filled",
        confidence: 1,
        userOverridden: true,
      };
      continue;
    }

    resolvedItems[itemId] = decided;
  }

  // Enforce conditionalAction visibility: hidden items must stay empty/missing unless explicitly overridden.
  const hiddenIds = opts.checklist ? computeHiddenItemIds(opts.checklist, resolvedItems) : new Set<string>();
  for (const hiddenId of hiddenIds) {
    const cur = resolvedItems[hiddenId];
    if (cur && !cur.userOverridden && cur.itemType !== "Signature") {
      const { note: _hiddenNote, ...rest } = cur;
      resolvedItems[hiddenId] = {
        ...rest,
        value: emptyValue(cur.itemType),
        status: "missing",
        confidence: 0,
        evidence: [],
      };
    }
  }

  const values = Object.entries(resolvedItems)
    .filter(([id]) => !hiddenIds.has(id))
    .map(([, item]) => item);
  const filledCount = values.filter((i) => i.status === "filled").length;
  const missingCount = values.filter((i) => i.status === "missing").length;
  const conflictCount = values.filter((i) => i.status === "conflict").length;
  const needsHumanCount = values.filter((i) => i.status === "needs_human").length;
  const fillableTotal = values.filter((i) => i.itemType !== "Signature").length;

  return {
    items: resolvedItems,
    summary: {
      completionRate: fillableTotal > 0 ? Number((filledCount / fillableTotal).toFixed(2)) : 0,
      filledCount,
      missingCount,
      conflictCount,
      needsHumanCount,
    },
  };
}
