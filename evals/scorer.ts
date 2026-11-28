import type {
  ChecklistItemResult,
  ChecklistItemValue,
  EvidenceRef,
  PlannerFlag,
  SiteVisitCopilotResponse,
} from "../shared/contract.types.js";
import type { ExpectedFlag, ExpectedItem, ExpectedVisit } from "./types.js";

export interface FailureDetail {
  category:
    | "item_value"
    | "item_status"
    | "hallucination"
    | "evidence"
    | "photo_slot"
    | "photo_quality"
    | "photo_hazard"
    | "conditional_visibility"
    | "flag_missed"
    | "flag_false_high"
    | "ready_for_quote"
    | "override_transition";
  target: string;
  message: string;
}

export interface VisitEvalScore {
  visitId: string;
  title: string;
  difficulty: ExpectedVisit["difficulty"];
  overallScore: number; // 0..1
  metrics: {
    itemValueAccuracy: number;
    statusAccuracy: number;
    antiHallucinationRate: number;
    evidenceGroundingRate: number;
    photoSlotAccuracy: number;
    photoQualityAccuracy: number;
    photoHazardRecall: number;
    conditionalVisibilityAccuracy: number;
    highFlagRecall: number;
    allFlagRecall: number;
    conflictRecall: number;
    readyForQuoteMatch: boolean;
  };
  counts: {
    evaluatedItems: number;
    correctItems: number;
    missingGroundTruthItems: number;
    hallucinatedItems: number;
    expectedPhotoHazards: number;
    matchedPhotoHazards: number;
    hiddenItemsChecked: number;
    hiddenItemsViolated: number;
    expectedHighFlags: number;
    matchedHighFlags: number;
    unexpectedHighFlags: number;
    latencyMs: number;
  };
  failures: FailureDetail[];
}

export interface EvalSuiteSummary {
  mode: string;
  visitsEvaluated: number;
  meanOverallScore: number;
  meanItemValueAccuracy: number;
  meanAntiHallucinationRate: number;
  meanPhotoSlotAccuracy: number;
  meanPhotoHazardRecall: number;
  meanHighFlagRecall: number;
  readyForQuoteMatches: number;
  results: VisitEvalScore[];
}

function normalizeStringArray(arr: string[]): string[] {
  return [...arr].map((s) => s.trim().toLowerCase()).sort();
}

function singleValueMatches(
  itemType: ExpectedItem["itemType"],
  expectedStatus: ExpectedItem["expectedStatus"],
  expectedVal: ChecklistItemValue | undefined,
  expectedKeywords: string[] | undefined,
  actual: ChecklistItemResult,
): boolean {
  if (itemType === "Signature") {
    return actual.value === null && actual.status === "needs_human";
  }

  if (expectedStatus === "missing") {
    if (itemType === "Image") {
      // Multi-part Image items can be partially filled while still status="missing" (one required part empty).
      const hasExpectedFiles =
        expectedVal !== undefined &&
        expectedVal !== null &&
        typeof expectedVal === "object" &&
        !Array.isArray(expectedVal) &&
        Object.values(expectedVal).some((files) => files.length > 0);
      if (hasExpectedFiles) {
        // Fall through to exact Image part map comparison below.
      } else {
        if (!actual.value || typeof actual.value !== "object" || Array.isArray(actual.value)) {
          return actual.value === null;
        }
        return Object.values(actual.value).every((files) => files.length === 0);
      }
    } else {
      return actual.value === null || actual.value === "" || (Array.isArray(actual.value) && actual.value.length === 0);
    }
  }

  if (itemType === "Freetext") {
    if (typeof actual.value !== "string" || actual.value.trim().length === 0) return false;
    if (!expectedKeywords || expectedKeywords.length === 0) return true;
    const hay = actual.value.toLowerCase();
    return expectedKeywords.every((kw) => hay.includes(kw.toLowerCase()));
  }

  if (itemType === "Radio") {
    if (expectedVal === null && (expectedStatus === "conflict" || expectedStatus === "needs_human")) {
      return actual.value === null;
    }
    return typeof actual.value === "string" && actual.value === expectedVal;
  }

  if (itemType === "Checkbox") {
    if (expectedVal === null && (expectedStatus === "conflict" || expectedStatus === "needs_human")) {
      return actual.value === null || (Array.isArray(actual.value) && actual.value.length === 0);
    }
    if (!Array.isArray(actual.value) || !Array.isArray(expectedVal)) return false;
    const a = normalizeStringArray(actual.value);
    const e = normalizeStringArray(expectedVal);
    return a.length === e.length && a.every((v, idx) => v === e[idx]);
  }

  if (itemType === "Image") {
    if (
      !actual.value ||
      typeof actual.value !== "object" ||
      Array.isArray(actual.value) ||
      !expectedVal ||
      typeof expectedVal !== "object" ||
      Array.isArray(expectedVal)
    ) {
      return false;
    }
    const expMap = expectedVal as Record<string, string[]>;
    const actMap = actual.value as Record<string, string[]>;
    const allPartIds = new Set([...Object.keys(expMap), ...Object.keys(actMap)]);
    for (const partId of allPartIds) {
      const expFiles = expMap[partId] ?? [];
      const actFiles = actMap[partId] ?? [];
      const expSet = new Set(expFiles);
      const actSet = new Set(actFiles);
      if (expSet.size !== actSet.size) return false;
      for (const f of expSet) {
        if (!actSet.has(f)) return false;
      }
    }
    return true;
  }

  return false;
}

function valuesMatch(expected: ExpectedItem, actual: ChecklistItemResult | undefined): boolean {
  if (!actual) return false;
  if (singleValueMatches(expected.itemType, expected.expectedStatus, expected.expectedValue, expected.expectedKeywords, actual)) {
    return true;
  }
  if (expected.acceptableValues && expected.acceptableValues.length > 0) {
    return expected.acceptableValues.some((alt) =>
      singleValueMatches(expected.itemType, expected.expectedStatus, alt, expected.expectedKeywords, actual),
    );
  }
  return false;
}

function isEvidenceValid(
  evidence: EvidenceRef[],
  validPhotoFiles: Set<string>,
  transcriptSegmentCount: number,
  requiredTypes?: Array<EvidenceRef["type"]>,
): boolean {
  if (evidence.length === 0) return false;
  for (const ref of evidence) {
    if (ref.type === "photo" && !validPhotoFiles.has(ref.file)) return false;
    if (ref.type === "transcript") {
      if (ref.segmentIndex < 0 || ref.segmentIndex >= transcriptSegmentCount) return false;
      if (ref.quote.trim().length === 0) return false;
    }
  }
  if (requiredTypes && requiredTypes.length > 0) {
    const present = new Set(evidence.map((e) => e.type));
    for (const req of requiredTypes) {
      if (!present.has(req)) return false;
    }
  }
  return true;
}

function flagMatches(expected: ExpectedFlag, actual: PlannerFlag): boolean {
  if (actual.resolved) return false;
  if (actual.level !== expected.level) return false;
  if (actual.category !== expected.category) return false;
  if (expected.relatedItemId && !actual.relatedItemIds.includes(expected.relatedItemId)) {
    return false;
  }
  const haystack = `${actual.title} ${actual.text}`.toLowerCase();
  return expected.keywordsAny.some((kw) => haystack.includes(kw.toLowerCase()));
}

function safeRate(num: number, den: number): number {
  if (den === 0) return 1;
  return Number((num / den).toFixed(4));
}

export function scoreVisit(opts: {
  expected: ExpectedVisit;
  actual: SiteVisitCopilotResponse;
  transcriptSegmentCount: number;
}): VisitEvalScore {
  const { expected, actual, transcriptSegmentCount } = opts;
  const failures: FailureDetail[] = [];
  const validPhotoFiles = new Set(expected.photos.map((p) => p.file));

  let correctValues = 0;
  let correctStatuses = 0;
  let missingGtCount = 0;
  let nonHallucinatedCount = 0;
  let evidenceRequiredCount = 0;
  let evidenceValidCount = 0;
  let conflictGtCount = 0;
  let conflictDetectedCount = 0;

  for (const expItem of expected.items) {
    const actItem = actual.items[expItem.itemId];

    const statusOk = actItem?.status === expItem.expectedStatus;
    if (statusOk) {
      correctStatuses += 1;
    } else {
      failures.push({
        category: "item_status",
        target: `${expItem.title} (${expItem.itemId})`,
        message: `Expected status="${expItem.expectedStatus}", got "${actItem?.status ?? "absent"}"`,
      });
    }

    const valOk = valuesMatch(expItem, actItem);
    if (valOk) {
      correctValues += 1;
    } else {
      failures.push({
        category: "item_value",
        target: `${expItem.title} (${expItem.itemId})`,
        message: `Value mismatch (expected=${JSON.stringify(expItem.expectedValue ?? expItem.expectedKeywords)}, actual=${JSON.stringify(actItem?.value ?? null)})`,
      });
    }

    if (expItem.expectedStatus === "missing") {
      missingGtCount += 1;
      const stayedEmpty = actItem?.status === "missing" && valOk;
      if (stayedEmpty) {
        nonHallucinatedCount += 1;
      } else {
        failures.push({
          category: "hallucination",
          target: `${expItem.title} (${expItem.itemId})`,
          message: `Hallucinated value on missing item: status="${actItem?.status}", value=${JSON.stringify(actItem?.value)}`,
        });
      }
    }

    if (expItem.expectedStatus === "conflict") {
      conflictGtCount += 1;
      if (actItem?.status === "conflict") {
        conflictDetectedCount += 1;
      }
    }

    if (expItem.requireEvidence && (expItem.expectedStatus === "filled" || expItem.expectedStatus === "conflict")) {
      evidenceRequiredCount += 1;
      const evOk = Boolean(
        actItem && isEvidenceValid(actItem.evidence, validPhotoFiles, transcriptSegmentCount, expItem.requiredEvidenceTypes),
      );
      if (evOk) {
        evidenceValidCount += 1;
      } else {
        failures.push({
          category: "evidence",
          target: `${expItem.title} (${expItem.itemId})`,
          message: `Missing or invalid evidence (required types: ${JSON.stringify(expItem.requiredEvidenceTypes ?? ["any"])})`,
        });
      }
    }
  }

  // Conditional visibility checks (hidden items must remain omitted or empty/missing)
  const hiddenIds = expected.hiddenItemIds ?? [];
  let hiddenCompliant = 0;
  for (const hiddenId of hiddenIds) {
    const actHidden = actual.items[hiddenId];
    const isEmptyVal =
      actHidden === undefined ||
      actHidden.value === null ||
      actHidden.value === "" ||
      (Array.isArray(actHidden.value) && actHidden.value.length === 0) ||
      (typeof actHidden.value === "object" &&
        !Array.isArray(actHidden.value) &&
        Object.values(actHidden.value).every((files) => files.length === 0));
    const hiddenOk = actHidden === undefined || (actHidden.status === "missing" && isEmptyVal);
    if (hiddenOk) {
      hiddenCompliant += 1;
    } else {
      failures.push({
        category: "conditional_visibility",
        target: hiddenId,
        message: `Conditionally hidden item should be omitted/empty, got status="${actHidden.status}" value=${JSON.stringify(actHidden.value)}`,
      });
    }
  }

  // Photo slot, quality, and hazard recall
  let photoSlotCorrect = 0;
  let photoQualityCorrect = 0;
  let expectedPhotoHazards = 0;
  let matchedPhotoHazards = 0;

  for (const expPhoto of expected.photos) {
    const actPhoto = actual.photos[expPhoto.file];
    const slotOk =
      actPhoto !== undefined &&
      actPhoto.assignedItemId === expPhoto.expectedItemId &&
      actPhoto.assignedPartId === expPhoto.expectedPartId;
    if (slotOk) {
      photoSlotCorrect += 1;
    } else {
      failures.push({
        category: "photo_slot",
        target: expPhoto.file,
        message: `Expected slot (${expPhoto.expectedItemId}/${expPhoto.expectedPartId}), got (${actPhoto?.assignedItemId ?? "none"}/${actPhoto?.assignedPartId ?? "none"})`,
      });
    }

    const issuesMatch =
      actPhoto !== undefined &&
      actPhoto.qualityOk === expPhoto.expectedQualityOk &&
      expPhoto.expectedQualityIssues.every((issue) => actPhoto.qualityIssues.includes(issue));
    if (issuesMatch) {
      photoQualityCorrect += 1;
    } else {
      failures.push({
        category: "photo_quality",
        target: expPhoto.file,
        message: `Expected qualityOk=${expPhoto.expectedQualityOk} issues=${JSON.stringify(expPhoto.expectedQualityIssues)}, got qualityOk=${actPhoto?.qualityOk} issues=${JSON.stringify(actPhoto?.qualityIssues ?? [])}`,
      });
    }

    const detectedHazards = new Set((actPhoto?.hazardsDetected ?? []).map((h) => h.trim().toLowerCase()));
    for (const expHazard of expPhoto.expectedHazards) {
      expectedPhotoHazards += 1;
      if (detectedHazards.has(expHazard.trim().toLowerCase())) {
        matchedPhotoHazards += 1;
      } else {
        failures.push({
          category: "photo_hazard",
          target: expPhoto.file,
          message: `Missed expected visual hazard "${expHazard}" (detected: ${JSON.stringify(actPhoto?.hazardsDetected ?? [])})`,
        });
      }
    }
  }

  // Flag recall & unexpected high flags
  const matchedActualFlagIds = new Set<string>();
  let matchedAllFlags = 0;
  let expectedHighFlags = 0;
  let matchedHighFlags = 0;

  for (const expFlag of expected.expectedFlags) {
    if (expFlag.level === "high") expectedHighFlags += 1;
    const match = actual.flags.find((f) => flagMatches(expFlag, f));
    if (match) {
      matchedAllFlags += 1;
      matchedActualFlagIds.add(match.id);
      if (expFlag.level === "high") matchedHighFlags += 1;
    } else {
      failures.push({
        category: "flag_missed",
        target: `${expFlag.level.toUpperCase()} ${expFlag.category} (${expFlag.id})`,
        message: `Missed expected open flag matching keywords ${JSON.stringify(expFlag.keywordsAny)}`,
      });
    }
  }

  const unexpectedHighFlags = actual.flags.filter(
    (f) => f.level === "high" && !f.resolved && !matchedActualFlagIds.has(f.id),
  );
  if (unexpectedHighFlags.length > expected.maxUnexpectedHighFlags) {
    for (const extra of unexpectedHighFlags) {
      failures.push({
        category: "flag_false_high",
        target: extra.id,
        message: `Unexpected high-cost flag raised: "${extra.title}"`,
      });
    }
  }

  const readyForQuoteMatch = actual.summary.readyForQuote === expected.expectedReadyForQuote;
  if (!readyForQuoteMatch) {
    failures.push({
      category: "ready_for_quote",
      target: "summary.readyForQuote",
      message: `Expected readyForQuote=${expected.expectedReadyForQuote}, got ${actual.summary.readyForQuote}`,
    });
  }

  const itemValueAccuracy = safeRate(correctValues, expected.items.length);
  const statusAccuracy = safeRate(correctStatuses, expected.items.length);
  const antiHallucinationRate = safeRate(nonHallucinatedCount, missingGtCount);
  const evidenceGroundingRate = safeRate(evidenceValidCount, evidenceRequiredCount);
  const photoSlotAccuracy = safeRate(photoSlotCorrect, expected.photos.length);
  const photoQualityAccuracy = safeRate(photoQualityCorrect, expected.photos.length);
  const photoHazardRecall = safeRate(matchedPhotoHazards, expectedPhotoHazards);
  const conditionalVisibilityAccuracy = safeRate(hiddenCompliant, hiddenIds.length);
  const highFlagRecall = safeRate(matchedHighFlags, expectedHighFlags);
  const allFlagRecall = safeRate(matchedAllFlags, expected.expectedFlags.length);
  const conflictRecall = safeRate(conflictDetectedCount, conflictGtCount);

  // Weighted composite reflecting Reonic judging criteria (pipeline accuracy + hazards + high-cost flags + grounding)
  const falseHighPenalty = unexpectedHighFlags.length > expected.maxUnexpectedHighFlags ? 0.1 : 0;
  const rawOverall =
    itemValueAccuracy * 0.22 +
    statusAccuracy * 0.08 +
    antiHallucinationRate * 0.14 +
    evidenceGroundingRate * 0.1 +
    photoSlotAccuracy * 0.13 +
    photoQualityAccuracy * 0.05 +
    photoHazardRecall * 0.08 +
    highFlagRecall * 0.13 +
    conditionalVisibilityAccuracy * 0.02 +
    (readyForQuoteMatch ? 0.05 : 0) -
    falseHighPenalty;

  return {
    visitId: expected.visitId,
    title: expected.title,
    difficulty: expected.difficulty,
    overallScore: Number(Math.max(0, Math.min(1, rawOverall)).toFixed(4)),
    metrics: {
      itemValueAccuracy,
      statusAccuracy,
      antiHallucinationRate,
      evidenceGroundingRate,
      photoSlotAccuracy,
      photoQualityAccuracy,
      photoHazardRecall,
      conditionalVisibilityAccuracy,
      highFlagRecall,
      allFlagRecall,
      conflictRecall,
      readyForQuoteMatch,
    },
    counts: {
      evaluatedItems: expected.items.length,
      correctItems: correctValues,
      missingGroundTruthItems: missingGtCount,
      hallucinatedItems: missingGtCount - nonHallucinatedCount,
      expectedPhotoHazards,
      matchedPhotoHazards,
      hiddenItemsChecked: hiddenIds.length,
      hiddenItemsViolated: hiddenIds.length - hiddenCompliant,
      expectedHighFlags,
      matchedHighFlags,
      unexpectedHighFlags: unexpectedHighFlags.length,
      latencyMs: actual.metadata.latencyMs,
    },
    failures,
  };
}

/**
 * Verifies Minimum Goal #4 ("correct a field or add a photo -> checklist updates"):
 * human override wins, raw evidence is preserved, targeted flags resolve, and readyForQuote updates.
 */
export function scoreOverrideTransition(opts: {
  before: SiteVisitCopilotResponse;
  after: SiteVisitCopilotResponse;
  itemId: string;
  newValue: ChecklistItemValue;
  resolvedFlagIds?: string[];
}): { passed: boolean; failures: FailureDetail[] } {
  const { before, after, itemId, newValue, resolvedFlagIds = [] } = opts;
  const failures: FailureDetail[] = [];

  const prevItem = before.items[itemId];
  const nextItem = after.items[itemId];

  if (!nextItem) {
    failures.push({
      category: "override_transition",
      target: itemId,
      message: "Overridden item is missing from post-PATCH response.",
    });
    return { passed: false, failures };
  }

  if (JSON.stringify(nextItem.value) !== JSON.stringify(newValue)) {
    failures.push({
      category: "override_transition",
      target: itemId,
      message: `Override value did not stick: expected ${JSON.stringify(newValue)}, got ${JSON.stringify(nextItem.value)}`,
    });
  }

  if (!nextItem.userOverridden) {
    failures.push({
      category: "override_transition",
      target: itemId,
      message: "Expected userOverridden=true after human correction.",
    });
  }

  const expectedStatus = newValue === null ? "missing" : "filled";
  if (nextItem.status !== expectedStatus) {
    failures.push({
      category: "override_transition",
      target: itemId,
      message: `Expected status="${expectedStatus}" after override, got "${nextItem.status}"`,
    });
  }

  if (prevItem && nextItem.evidence.length < prevItem.evidence.length) {
    failures.push({
      category: "override_transition",
      target: itemId,
      message: `Override deleted raw evidence (before=${prevItem.evidence.length}, after=${nextItem.evidence.length})`,
    });
  }

  for (const flagId of resolvedFlagIds) {
    const flag = after.flags.find((f) => f.id === flagId);
    if (!flag || !flag.resolved) {
      failures.push({
        category: "override_transition",
        target: flagId,
        message: `Expected flag "${flagId}" to be marked resolved=true after PATCH.`,
      });
    }
  }

  const openHighFlags = after.flags.filter((f) => f.level === "high" && !f.resolved).length;
  if (after.summary.highFlagsCount !== openHighFlags) {
    failures.push({
      category: "override_transition",
      target: "summary.highFlagsCount",
      message: `summary.highFlagsCount (${after.summary.highFlagsCount}) disagrees with open high flags (${openHighFlags}).`,
    });
  }

  const expectedReady = openHighFlags === 0;
  if (after.summary.readyForQuote !== expectedReady) {
    failures.push({
      category: "override_transition",
      target: "summary.readyForQuote",
      message: `Expected readyForQuote=${expectedReady} with ${openHighFlags} open high flags, got ${after.summary.readyForQuote}.`,
    });
  }

  return { passed: failures.length === 0, failures };
}

/**
 * Builds an oracle SiteVisitCopilotResponse directly from ExpectedVisit ground truth.
 * Used to verify the eval suite itself has a 100% ceiling and valid references.
 */
export function buildOracleResponse(expected: ExpectedVisit): SiteVisitCopilotResponse {
  const photos: SiteVisitCopilotResponse["photos"] = {};
  for (const p of expected.photos) {
    photos[p.file] = {
      file: p.file,
      qualityOk: p.expectedQualityOk,
      qualityIssues: p.expectedQualityIssues,
      assignedItemId: p.expectedItemId,
      assignedPartId: p.expectedPartId,
      detectedCategory: p.expectedPartId ?? "unassigned",
      observations: [],
      hazardsDetected: p.expectedHazards,
      confidence: 1,
    };
  }

  const firstPhoto = expected.photos[0]?.file;
  const items: SiteVisitCopilotResponse["items"] = {};
  for (const item of expected.items) {
    let value: ChecklistItemValue = item.expectedValue ?? null;
    if (item.itemType === "Freetext" && item.expectedStatus !== "missing") {
      value = (item.expectedKeywords ?? ["verified"]).join(" ");
    }
    if (item.itemType === "Signature") {
      value = null;
    }

    const evidence: EvidenceRef[] = [];
    if (item.requireEvidence && (item.expectedStatus === "filled" || item.expectedStatus === "conflict")) {
      const types = item.requiredEvidenceTypes ?? (item.itemType === "Image" ? ["photo"] : ["transcript"]);
      for (const t of types) {
        if (t === "photo" && firstPhoto) {
          evidence.push({ type: "photo", file: firstPhoto, caption: "Oracle evidence" });
        } else if (t === "transcript") {
          evidence.push({ type: "transcript", segmentIndex: 0, timeSeconds: 0, speaker: "Speaker 1", quote: "Oracle quote" });
        }
      }
    }

    items[item.itemId] = {
      itemId: item.itemId,
      itemType: item.itemType,
      title: item.title,
      value,
      status: item.expectedStatus,
      confidence: 1,
      evidence,
    };
  }

  const flags: PlannerFlag[] = expected.expectedFlags.map((f) => ({
    id: f.id,
    level: f.level,
    category: f.category,
    title: `${f.keywordsAny[0]} (${f.id})`,
    text: f.description ?? f.keywordsAny.join(" "),
    relatedItemIds: f.relatedItemId ? [f.relatedItemId] : [],
    evidence: [],
    resolved: false,
  }));

  const vals = Object.values(items);
  const filledCount = vals.filter((v) => v.status === "filled").length;
  const missingCount = vals.filter((v) => v.status === "missing").length;
  const conflictCount = vals.filter((v) => v.status === "conflict").length;
  const needsHumanCount = vals.filter((v) => v.status === "needs_human").length;
  const highFlagsCount = flags.filter((f) => f.level === "high").length;

  return {
    visitId: expected.visitId,
    checklistName: expected.title,
    checklistType: "h360Offer",
    processingStatus: "completed",
    summary: {
      readyForQuote: expected.expectedReadyForQuote,
      completionRate: safeRate(filledCount, Math.max(1, vals.length - needsHumanCount)),
      filledCount,
      missingCount,
      conflictCount,
      needsHumanCount,
      highFlagsCount,
    },
    photos,
    items,
    flags,
    metadata: {
      pipelineVersion: "oracle",
      latencyMs: 0,
      modelsUsed: ["oracle"],
      partnerServicesUsed: [],
    },
  };
}

export function summarizeSuite(mode: string, results: VisitEvalScore[]): EvalSuiteSummary {
  const avg = (getter: (r: VisitEvalScore) => number) =>
    results.length === 0 ? 0 : Number((results.reduce((acc, r) => acc + getter(r), 0) / results.length).toFixed(4));

  return {
    mode,
    visitsEvaluated: results.length,
    meanOverallScore: avg((r) => r.overallScore),
    meanItemValueAccuracy: avg((r) => r.metrics.itemValueAccuracy),
    meanAntiHallucinationRate: avg((r) => r.metrics.antiHallucinationRate),
    meanPhotoSlotAccuracy: avg((r) => r.metrics.photoSlotAccuracy),
    meanPhotoHazardRecall: avg((r) => r.metrics.photoHazardRecall),
    meanHighFlagRecall: avg((r) => r.metrics.highFlagRecall),
    readyForQuoteMatches: results.filter((r) => r.metrics.readyForQuoteMatch).length,
    results,
  };
}
