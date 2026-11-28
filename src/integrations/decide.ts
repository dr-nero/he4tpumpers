import type {
  ChecklistItemResult,
  ChecklistItemValue,
  PhotoAnalysis,
  SiteVisitSummary,
} from "../../shared/contract.types.js";

/**
 * Deterministic decision layer (Person 2):
 * "LLM extracts, plain code decides."
 * Applies user overrides (which always win), enforces Signature -> needs_human,
 * and computes completion counts without hallucinating missing answers.
 */
export function decideChecklist(opts: {
  items: Record<string, ChecklistItemResult>;
  photos: Record<string, PhotoAnalysis>;
  overrides: Record<string, unknown>;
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

    if (Object.prototype.hasOwnProperty.call(opts.overrides, itemId)) {
      const overrideVal = opts.overrides[itemId] as ChecklistItemValue;
      resolvedItems[itemId] = {
        ...item,
        value: overrideVal,
        displayValue: overrideVal,
        status: overrideVal === null ? "missing" : "filled",
        confidence: 1,
        evidence: [],
        note: undefined,
        userOverridden: true,
      };
      continue;
    }

    resolvedItems[itemId] = item;
  }

  const values = Object.values(resolvedItems);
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
