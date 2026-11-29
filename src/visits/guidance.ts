import type { EvidenceRef, SiteVisitCopilotResponse } from "../../shared/contract.types.js";
import { estimateFlagCostEur } from "../integrations/rules.js";
import type { AuditSignatureEntry, LivePendingPhoto, SerializedChecklist, SerializedChecklistItem } from "./audit.js";
import { computeHiddenItemIds, type ConditionalAction } from "./checklist.js";

export interface LiveGuidance {
  retakePhotos: Array<{ photoId: string; filename: string; reasons: string[]; message: string }>;
  highRisks: Array<{
    flagId: string;
    level: string;
    category: string;
    title: string;
    text: string;
    recommendedAction?: string;
    costRange?: { minEur: number; maxEur: number } | null;
    relatedItemIds: string[];
    evidence: EvidenceRef[];
  }>;
  conflicts: Array<{
    itemId: string;
    title: string;
    currentValue: unknown;
    displayValue: unknown;
    note?: string;
    evidence: EvidenceRef[];
  }>;
  missingPhotos: Array<{
    itemId: string;
    partId: string;
    title: string;
    slotTitle: string;
    description: string;
    blockName: string;
    segmentName: string;
    required: boolean;
    priority: "high" | "normal";
  }>;
  askNext: Array<{
    itemId: string;
    title: string;
    itemType: string;
    blockName: string;
    segmentName: string;
    prompt: string;
    required: boolean;
    priority: "high" | "normal";
    options?: Array<{ id: string; label: string }>;
  }>;
  unsignedRoles: Array<"User" | "Customer">;
  counts: {
    retakes: number;
    highRisks: number;
    conflicts: number;
    missingRequiredPhotos: number;
    missingRequiredQuestions: number;
    totalBlockers: number;
  };
}

const HAK_RE = /service connection box|house connection box|\bhak\b/i;
const METER_CABINET_RE = /meter cabinet/i;
const ROOF_PHOTO_RE = /\broof\b/i;
const PASSAGE_RE = /narrowest.*passage|boiler room.*passage/i;
const HIGH_PRIORITY_QUESTION_RE = /narrowest.*passage|meter cabinet|tile type|neighbour|neighbor|heritage|listed|scaffolding|how is hot water supplied/i;

function stripMarkup(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildQuestionPrompt(item: SerializedChecklistItem): string {
  const title = item.title.trim();
  if (title.endsWith("?")) return title;
  const desc = stripMarkup(item.description);
  if (desc.endsWith("?")) return desc;
  return title ? `Ask customer: ${title}` : "Confirm checklist item";
}

function photoPriorityRank(text: string): { priority: "high" | "normal"; rank: number } {
  if (HAK_RE.test(text)) return { priority: "high", rank: 0 };
  if (METER_CABINET_RE.test(text)) return { priority: "high", rank: 1 };
  if (ROOF_PHOTO_RE.test(text)) return { priority: "high", rank: 2 };
  return { priority: "normal", rank: 3 };
}

function questionPriorityRank(text: string): { priority: "high" | "normal"; rank: number } {
  if (PASSAGE_RE.test(text)) return { priority: "high", rank: 0 };
  if (METER_CABINET_RE.test(text)) return { priority: "high", rank: 1 };
  if (HIGH_PRIORITY_QUESTION_RE.test(text)) return { priority: "high", rank: 2 };
  return { priority: "normal", rank: 3 };
}

/**
 * Pure deterministic live on-site guidance generator.
 * Evaluates conditional visibility rules so hidden items are never prompted.
 */
export function computeLiveGuidance(opts: {
  checklist: SerializedChecklist;
  response: SiteVisitCopilotResponse;
  pendingPhotos: Pick<LivePendingPhoto, "id" | "filename" | "retake">[];
  signatures: Pick<AuditSignatureEntry, "itemId" | "signerRole">[];
}): LiveGuidance {
  const { checklist, response, pendingPhotos, signatures } = opts;

  // Flatten checklist items in display order with block/segment/item conditionalActions for visibility checks.
  const flatItems: Array<{
    item: SerializedChecklistItem;
    blockName: string;
    segmentName: string;
    conditions: ConditionalAction[];
  }> = [];

  for (const block of checklist.blocks) {
    for (const segment of block.segments) {
      for (const item of segment.items) {
        if (item.type === "Title" || item.type === "Description") continue;
        const conditions = [block.conditionalAction, segment.conditionalAction, item.conditionalAction].filter(
          (c): c is ConditionalAction => Boolean(c),
        );
        flatItems.push({ item, blockName: block.name, segmentName: segment.name, conditions });
      }
    }
  }

  const hiddenIds = computeHiddenItemIds(
    { items: flatItems.map((entry) => ({ id: entry.item.id, ...(entry.conditions.length ? { conditions: entry.conditions } : {}) })) },
    response.items,
  );

  // 1. Retake photos (covers both upload-time quickCheck failures on unanalyzed photos and Gemini verdicts).
  const retakePhotos: LiveGuidance["retakePhotos"] = [];
  const seenRetakeFiles = new Set<string>();
  for (const p of pendingPhotos) {
    if (!p.retake.needed) continue;
    seenRetakeFiles.add(p.filename);
    retakePhotos.push({
      photoId: p.id,
      filename: p.filename,
      reasons: [...p.retake.reasons],
      message: p.retake.message || "Please retake this photo.",
    });
  }
  for (const p of Object.values(response.photos)) {
    if (seenRetakeFiles.has(p.file)) continue;
    const needed = p.retake ? p.retake.needed : !p.qualityOk;
    if (!needed) continue;
    const reasons = p.retake ? p.retake.reasons : p.qualityIssues;
    retakePhotos.push({
      photoId: p.file,
      filename: p.file,
      reasons: [...reasons],
      message: p.retake?.message || "Please retake this photo.",
    });
  }

  // 2. High-severity unresolved risks (with EUR cost ranges from deterministic rules).
  const highRisks: LiveGuidance["highRisks"] = response.flags
    .filter((f) => !f.resolved && f.level === "high")
    .map((f) => ({
      flagId: f.id,
      level: f.level,
      category: f.category,
      title: f.title,
      text: f.text,
      ...(f.recommendedAction ? { recommendedAction: f.recommendedAction } : {}),
      costRange: estimateFlagCostEur(f),
      relatedItemIds: f.relatedItemIds,
      evidence: f.evidence,
    }));

  // 3. Conflicts on visible items.
  const conflicts: LiveGuidance["conflicts"] = [];
  const seenConflictItems = new Set<string>();
  for (const { item } of flatItems) {
    if (hiddenIds.has(item.id)) continue;
    const res = response.items[item.id];
    if (!res || res.status !== "conflict") continue;
    seenConflictItems.add(item.id);
    conflicts.push({
      itemId: res.itemId,
      title: res.title,
      currentValue: res.value,
      displayValue: res.displayValue ?? res.value,
      ...(res.note ? { note: res.note } : {}),
      evidence: res.evidence,
    });
  }
  for (const res of Object.values(response.items)) {
    if (hiddenIds.has(res.itemId) || seenConflictItems.has(res.itemId) || res.status !== "conflict") continue;
    conflicts.push({
      itemId: res.itemId,
      title: res.title,
      currentValue: res.value,
      displayValue: res.displayValue ?? res.value,
      ...(res.note ? { note: res.note } : {}),
      evidence: res.evidence,
    });
  }

  // 4. Missing photo slots & 5. Next questions to ask, excluding hidden conditional items.
  const missingPhotosIndexed: Array<{
    entry: LiveGuidance["missingPhotos"][number];
    rank: number;
    idx: number;
  }> = [];
  const askNextIndexed: Array<{
    entry: LiveGuidance["askNext"][number];
    rank: number;
    idx: number;
  }> = [];

  const signedItemIds = new Set(signatures.map((s) => s.itemId));
  const missingRoleSet = new Set<"User" | "Customer">();

  let orderIdx = 0;
  for (const { item, blockName, segmentName } of flatItems) {
    if (hiddenIds.has(item.id)) continue;

    if (item.type === "Signature") {
      if (!signedItemIds.has(item.id)) {
        const role: "User" | "Customer" = item.signingPersonType === "Customer" ? "Customer" : "User";
        missingRoleSet.add(role);
      }
      continue;
    }

    const res = response.items[item.id];

    if (item.type === "Image") {
      const slotMap =
        res?.value && typeof res.value === "object" && !Array.isArray(res.value)
          ? (res.value as Record<string, string[]>)
          : {};
      for (const part of item.parts) {
        const assigned = slotMap[part.id] ?? [];
        if (assigned.length > 0) continue;
        const combinedText = `${item.title} ${part.label} ${item.description} ${part.description}`;
        const { priority, rank } = photoPriorityRank(combinedText);
        missingPhotosIndexed.push({
          entry: {
            itemId: item.id,
            partId: part.id,
            title: item.title,
            slotTitle: part.label,
            description: stripMarkup(part.description || item.description),
            blockName,
            segmentName,
            required: part.required,
            priority,
          },
          rank,
          idx: orderIdx++,
        });
      }
      continue;
    }

    if (!res || res.status === "missing") {
      const combinedText = `${item.title} ${item.description}`;
      const { priority, rank } = questionPriorityRank(combinedText);
      askNextIndexed.push({
        entry: {
          itemId: item.id,
          title: item.title,
          itemType: item.type,
          blockName,
          segmentName,
          prompt: buildQuestionPrompt(item),
          required: item.required,
          priority,
          ...(item.type === "Radio" || item.type === "Checkbox"
            ? { options: item.parts.map((p) => ({ id: p.id, label: p.label })) }
            : {}),
        },
        rank,
        idx: orderIdx++,
      });
    }
  }

  missingPhotosIndexed.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.entry.required !== b.entry.required) return a.entry.required ? -1 : 1;
    return a.idx - b.idx;
  });

  askNextIndexed.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.entry.required !== b.entry.required) return a.entry.required ? -1 : 1;
    return a.idx - b.idx;
  });

  const missingPhotos = missingPhotosIndexed.map((x) => x.entry);
  const askNext = askNextIndexed.map((x) => x.entry);

  const unsignedRoles: Array<"User" | "Customer"> = [];
  if (missingRoleSet.has("User")) unsignedRoles.push("User");
  if (missingRoleSet.has("Customer")) unsignedRoles.push("Customer");

  const missingRequiredPhotos = missingPhotos.filter((p) => p.required).length;
  const missingRequiredQuestions = askNext.filter((q) => q.required).length;

  return {
    retakePhotos,
    highRisks,
    conflicts,
    missingPhotos,
    askNext,
    unsignedRoles,
    counts: {
      retakes: retakePhotos.length,
      highRisks: highRisks.length,
      conflicts: conflicts.length,
      missingRequiredPhotos,
      missingRequiredQuestions,
      totalBlockers: retakePhotos.length + highRisks.length + conflicts.length,
    },
  };
}
