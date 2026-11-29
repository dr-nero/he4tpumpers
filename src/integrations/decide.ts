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

/** null, "", [] and an image value without files are "no answer". */
export function isEmptyValue(v: ChecklistItemValue): boolean {
  if (v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  return Object.values(v).every((files) => files.length === 0);
}

/** Items the conversation answers better than a photo (neighbour distance, property type, scaffolding). */
const TRANSCRIPT_WINS_TITLE = /neighbou?r|property type|type of (?:property|building)|scaffolding/i;
const PAN_TILE = /pan\s?tile|pantile|frankfurt/i;
const sameTileFamily = (a?: string, b?: string) => !!a && !!b && PAN_TILE.test(a) && PAN_TILE.test(b);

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
    // Questions about the whole property or its surroundings: the conversation is the better source, a single
    // photo only shows a corner of it (measured: photo guesses here caused false conflicts). Not a conflict.
    if (TRANSCRIPT_WINS_TITLE.test(item.title)) {
      return {
        ...base,
        value: spoken.value,
        status: "filled",
        confidence: spoken.confidence,
        evidence: [...spoken.evidence, ...photo.evidence],
        note: `Photo suggests ${show(photo)}; the conversation (${show(spoken)}) is used.`,
      };
    }
    // Pantile and Frankfurt pan tile are the same roof tile family: not a disagreement.
    if (sameTileFamily(photo.display, spoken.display)) {
      return {
        ...base,
        value: spoken.value,
        status: "filled",
        confidence: Math.max(photo.confidence, spoken.confidence),
        evidence: [...spoken.evidence, ...photo.evidence],
      };
    }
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

/** A photo hazard that implies an answer, resolved against the checklist (rules.ts `hazardAnswerChecks`). */
export interface HazardAnswerCheck {
  hazard: string;
  itemId: string;
  /** The option id the hazard implies, e.g. "Yes" for "Is there a solar thermal system?". */
  expected?: string;
  /** Option ids that explicitly contradict the photo hazard (leaving e.g. "Not sure" non-conflicting). */
  contradictedBy?: string[];
  /** What the photo shows, for notes and flag titles: "a solar thermal system". */
  shows: string;
  /** Option id -> label. */
  labels: Record<string, string>;
}

/** Photos that show the hazard while the item's answer contradicts what the photo shows. */
export function hazardContradicts(item: ChecklistItemResult, photos: Record<string, PhotoAnalysis>, c: HazardAnswerCheck): PhotoAnalysis[] | null {
  if (item.itemId !== c.itemId || isEmptyValue(item.value)) return null;
  if (c.contradictedBy !== undefined) {
    const contradicts =
      (typeof item.value === "string" && c.contradictedBy.includes(item.value)) ||
      (Array.isArray(item.value) && item.value.some((v) => c.contradictedBy!.includes(v)));
    if (!contradicts) return null;
  } else {
    if (c.expected === undefined || sameValue(item.value, c.expected)) return null;
  }
  const seen = Object.values(photos).filter((p) => p.hazardsDetected.includes(c.hazard));
  return seen.length ? seen : null;
}

/**
 * Answer contradicted by a photo hazard -> "conflict". The answer stays (the photo shows a thing, not an
 * option); the photo goes in front of the quote as evidence, and the note says what disagrees.
 */
function applyHazardChecks(item: ChecklistItemResult, photos: Record<string, PhotoAnalysis>, checks: HazardAnswerCheck[]): ChecklistItemResult {
  if (item.status !== "filled") return item;
  for (const c of checks) {
    const seen = hazardContradicts(item, photos, c);
    if (!seen) continue;
    const said = Array.isArray(item.value)
      ? item.value.map((v) => c.labels[v] ?? v).join(", ")
      : (c.labels[String(item.value)] ?? JSON.stringify(item.value));
    return {
      ...item,
      status: "conflict",
      confidence: Math.min(item.confidence, ...seen.map((p) => p.confidence)),
      evidence: [
        ...seen.map((p): EvidenceRef => ({ type: "photo", file: p.file, ...(p.observations.length ? { caption: p.observations.join("; ").slice(0, 500) } : {}) })),
        ...item.evidence,
      ],
      note: `Photo shows ${c.shows}, but the answer says "${said}". Please confirm.`,
    };
  }
  return item;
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
  /** Photo hazard vs answer cross-checks (rules.ts `hazardAnswerChecks`). */
  hazardChecks?: HazardAnswerCheck[];
}): {
  items: Record<string, ChecklistItemResult>;
  summary: Omit<SiteVisitSummary, "readyForQuote" | "highFlagsCount">;
} {
  const resolvedItems: Record<string, ChecklistItemResult> = {};

  for (const [itemId, item] of Object.entries(opts.items)) {
    if (item.itemType === "Signature") {
      resolvedItems[itemId] = { ...item, value: null, status: "needs_human" };
      continue;
    }

    const cands = opts.candidates?.[itemId];
    const decided = applyHazardChecks(cands?.length ? decideItem(item, cands) : item, opts.photos, opts.hazardChecks ?? []);

    // Override wins, but keeps the extracted evidence visible (raw facts are never deleted).
    if (Object.prototype.hasOwnProperty.call(opts.overrides, itemId)) {
      const overrideVal = opts.overrides[itemId] as ChecklistItemValue;
      const { note: _decidedNote, ...rest } = decided;
      resolvedItems[itemId] = {
        ...rest,
        value: overrideVal,
        status: isEmptyValue(overrideVal) ? "missing" : "filled",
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
