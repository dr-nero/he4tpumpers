import type {
  ChecklistItemResult,
  EvidenceRef,
  ItemStatus,
  PhotoAnalysis,
} from "../../shared/contract.types.js";
import {
  extractFillableChecklistItems,
  type FillableChecklistItem,
} from "./checklist_catalog.js";
import type { ExtractedFact, LlmClient } from "./llm_client.js";
import { extractImageSlotCandidates, type ImageSlotCandidate } from "./photo_triage.js";

const CONFIDENCE_THRESHOLD = 0.55;

const OCR_CRITICAL_PATTERNS = [
  "meter 1.8.0",
  "meter 2.8.0",
  "readable meter",
  "nameplate",
  "zähler 1.8.0",
  "zähler 2.8.0",
  "typenschild",
];

function isOcrCritical(candidate: ImageSlotCandidate): boolean {
  const text = candidate.title.toLowerCase();
  return OCR_CRITICAL_PATTERNS.some((tok) => text.includes(tok));
}

function isRoofToCover(candidate: ImageSlotCandidate): boolean {
  const low = candidate.title.toLowerCase();
  return (
    (low.includes("roof surface") || low.includes("dachfläche")) &&
    !low.includes("not to cover") &&
    !low.includes("nicht zu belegen")
  );
}

function isRoofNotToCover(candidate: ImageSlotCandidate): boolean {
  const low = candidate.title.toLowerCase();
  return low.includes("not to cover") || low.includes("nicht zu belegen");
}

function hasRegisterConflict(
  candidate: ImageSlotCandidate,
  ocrFactsForPhoto: ExtractedFact[],
): boolean {
  const low = candidate.title.toLowerCase();
  const wants180 = low.includes("1.8.0");
  const wants280 = low.includes("2.8.0");
  if (!wants180 && !wants280) return false;

  const registers = ocrFactsForPhoto
    .filter((f) => f.fieldHint.startsWith("ocr:meter_register"))
    .map((f) => `${f.fieldHint} ${String(f.value)}`.toLowerCase());
  if (registers.length === 0) return false;

  const has180 = registers.some((r) => r.includes("1.8.0"));
  const has280 = registers.some((r) => r.includes("2.8.0"));
  if (wants180 && has280 && !has180) return true;
  if (wants280 && has180 && !has280) return true;
  return false;
}

function getOcrDeficiencyReason(
  candidate: ImageSlotCandidate,
  ocrFactsForPhoto: ExtractedFact[],
): string | null {
  if (!isOcrCritical(candidate)) return null;
  const combined = `${candidate.itemTitle ?? ""} ${candidate.title} ${candidate.description}`.toLowerCase();
  const wants180 = combined.includes("1.8.0");
  const wants280 = combined.includes("2.8.0");
  const wantsMeterNum = combined.includes("meter number") || combined.includes("zählernummer");

  if (wants180 || wants280) {
    const reg = wants180 ? "1.8.0" : "2.8.0";
    const hasReg = ocrFactsForPhoto.some(
      (f) =>
        f.fieldHint.startsWith("ocr:meter_register") &&
        `${f.fieldHint} ${String(f.value)}`.toLowerCase().includes(reg),
    );
    const hasNum = ocrFactsForPhoto.some((f) => f.fieldHint.startsWith("ocr:meter_number"));
    const missing: string[] = [];
    if (!hasReg) missing.push(`legible ${reg} reading`);
    if (wantsMeterNum && !hasNum) missing.push("legible meter number");
    if (missing.length > 0) {
      return `Meter photo lacks positive OCR for ${missing.join(" and ")}; human verification or clearer photo needed.`;
    }
    return null;
  }

  // Nameplate requires nameplate-specific OCR (not a fuse_rating or unrelated meter number)
  const hasNameplateOcr = ocrFactsForPhoto.some(
    (f) => f.fieldHint.startsWith("ocr:nameplate") || f.fieldHint.startsWith("ocr:other"),
  );
  if (!hasNameplateOcr) {
    return "OCR-critical photo has no legible nameplate readings; human verification needed.";
  }
  return null;
}

function factToEvidenceRef(fact: ExtractedFact): EvidenceRef | null {
  if (fact.evidence) return fact.evidence;
  const ref = fact.evidenceRef;
  if (ref.type === "photo" && typeof ref.file === "string") {
    return {
      type: "photo",
      file: ref.file,
      ...(typeof ref.caption === "string" ? { caption: ref.caption } : {}),
    };
  }
  if (
    ref.type === "transcript" &&
    typeof ref.segmentIndex === "number" &&
    typeof ref.timeSeconds === "number" &&
    typeof ref.speaker === "string" &&
    typeof ref.quote === "string"
  ) {
    return {
      type: "transcript",
      segmentIndex: ref.segmentIndex,
      timeSeconds: ref.timeSeconds,
      speaker: ref.speaker,
      quote: ref.quote,
    };
  }
  return null;
}

function dedupeEvidence(refs: EvidenceRef[]): EvidenceRef[] {
  const seen = new Set<string>();
  const out: EvidenceRef[] = [];
  for (const r of refs) {
    const key =
      r.type === "photo"
        ? `photo:${r.file}`
        : r.type === "transcript"
          ? `transcript:${r.segmentIndex}:${r.quote}`
          : JSON.stringify(r);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

interface SlotPhotoCandidate {
  file: string;
  confidence: number;
  usable: boolean;
  ocrReason: string | null;
  evidence: EvidenceRef;
}

function mapPhotoQualityCheckboxDeterministic(
  item: FillableChecklistItem,
  photos: Record<string, PhotoAnalysis>,
  imageResults: Record<string, ChecklistItemResult>,
  imageCandidates: ImageSlotCandidate[],
): ChecklistItemResult {
  // Scope to photos assigned to Image items in this segment (falling back to all processed photos)
  const segItemIds = new Set(
    imageCandidates
      .filter((c) => (c.segmentName ?? "") === item.segmentName)
      .map((c) => c.itemId),
  );
  const segFiles = new Set<string>();
  let anySlotHasMultipleAngles = false;

  for (const [itemId, res] of Object.entries(imageResults)) {
    if (res.itemType !== "Image" || typeof res.value !== "object" || res.value === null) continue;
    const valRec = res.value as Record<string, string[]>;
    for (const files of Object.values(valRec)) {
      const uniqueFiles = new Set(files);
      if (segItemIds.has(itemId)) {
        for (const f of uniqueFiles) segFiles.add(f);
        if (uniqueFiles.size >= 2) anySlotHasMultipleAngles = true;
      } else if (segItemIds.size === 0 && uniqueFiles.size >= 2) {
        anySlotHasMultipleAngles = true;
      }
    }
  }

  const allProcessed = Object.values(photos).filter(
    (p) => p.detectedCategory !== "processing_failed",
  );
  // Strictly scope to photos assigned to this segment (do not fall back to unrelated segments)
  const scopedPhotos = allProcessed.filter((p) => segFiles.has(p.file));

  if (scopedPhotos.length === 0) {
    return {
      itemId: item.itemId,
      itemType: "Checkbox",
      title: item.title,
      value: [],
      displayValue: [],
      status: "missing",
      confidence: 0,
      evidence: [],
      note: `No photos assigned in segment "${item.segmentName}" to evaluate photo quality.`,
    };
  }

  const hasGlare = scopedPhotos.some((p) => p.qualityIssues.includes("glare_reflection"));
  const hasBrightness = scopedPhotos.some(
    (p) => p.qualityIssues.includes("too_dark") || p.qualityIssues.includes("overexposed"),
  );
  const hasObstruction = scopedPhotos.some((p) =>
    p.qualityIssues.includes("finger_or_obstruction"),
  );

  const passedIds: string[] = [];
  const passedTexts: string[] = [];
  const failedTexts: string[] = [];

  for (const opt of item.options) {
    const low = opt.text.toLowerCase();
    let passed = true;
    if (low.includes("reflection")) passed = !hasGlare;
    else if (low.includes("brightness")) passed = !hasBrightness;
    else if (low.includes("finger") || low.includes("shadow")) passed = !hasObstruction;
    else if (low.includes("angle")) passed = anySlotHasMultipleAngles;

    if (passed) {
      passedIds.push(opt.partId);
      passedTexts.push(opt.text);
    } else {
      failedTexts.push(opt.text);
    }
  }

  const avgConf =
    scopedPhotos.reduce((acc, p) => acc + p.confidence, 0) / scopedPhotos.length;
  const evidence: EvidenceRef[] = scopedPhotos.slice(0, 5).map((p) => ({
    type: "photo",
    file: p.file,
  }));

  return {
    itemId: item.itemId,
    itemType: "Checkbox",
    title: item.title,
    value: passedIds,
    displayValue: passedTexts,
    status: failedTexts.length === 0 ? "filled" : "needs_human",
    confidence: Number(avgConf.toFixed(2)),
    evidence,
    ...(failedTexts.length > 0
      ? { note: `Quality check issues detected for: ${failedTexts.join("; ")}` }
      : {}),
  };
}

function mergeNonImageItemDeterministic(
  item: FillableChecklistItem,
  itemFacts: ExtractedFact[],
  photos: Record<string, PhotoAnalysis>,
  imageResults: Record<string, ChecklistItemResult>,
  imageCandidates: ImageSlotCandidate[],
): ChecklistItemResult {
  if (item.itemType === "Signature") {
    return {
      itemId: item.itemId,
      itemType: "Signature",
      title: item.title,
      value: null,
      status: "needs_human",
      confidence: 1,
      evidence: [],
      note: "Requires human signature on device.",
    };
  }

  if (item.isPhotoQualityCheck) {
    return mapPhotoQualityCheckboxDeterministic(item, photos, imageResults, imageCandidates);
  }

  const validFacts = itemFacts.filter((f) => f.confidence >= CONFIDENCE_THRESHOLD);
  if (validFacts.length === 0) {
    return {
      itemId: item.itemId,
      itemType: item.itemType,
      title: item.title,
      value: item.itemType === "Checkbox" ? [] : null,
      status: "missing",
      confidence: 0,
      evidence: [],
    };
  }

  const optTextById = new Map(item.options.map((o) => [o.partId, o.text]));
  const photoFacts = validFacts
    .filter((f) => f.source === "photo")
    .sort((a, b) => b.confidence - a.confidence);
  const textFacts = validFacts
    .filter((f) => f.source !== "photo")
    .sort((a, b) => b.confidence - a.confidence);
  const allEvidence = dedupeEvidence(
    validFacts.map(factToEvidenceRef).filter((e): e is EvidenceRef => e !== null),
  );

  if (item.itemType === "Radio") {
    const validPartIds = new Set(item.options.map((o) => o.partId));
    const bestPhoto = photoFacts.find(
      (f) => typeof f.value === "string" && validPartIds.has(f.value),
    );
    const bestText = textFacts.find(
      (f) => typeof f.value === "string" && validPartIds.has(f.value),
    );

    if (bestPhoto && bestText && bestPhoto.value !== bestText.value && bestPhoto.confidence >= 0.8) {
      const photoVal = bestPhoto.value as string;
      const textVal = bestText.value as string;
      const photoLabel = optTextById.get(photoVal) ?? photoVal;
      const textLabel = optTextById.get(textVal) ?? textVal;
      return {
        itemId: item.itemId,
        itemType: "Radio",
        title: item.title,
        value: photoVal,
        displayValue: photoLabel,
        status: "conflict",
        confidence: Math.max(bestPhoto.confidence, bestText.confidence),
        evidence: allEvidence,
        note: `Photo indicates "${photoLabel}", but transcript states "${textLabel}". Please confirm.`,
      };
    }

    const winner = bestText ?? bestPhoto;
    if (!winner) {
      return {
        itemId: item.itemId,
        itemType: "Radio",
        title: item.title,
        value: null,
        status: "missing",
        confidence: 0,
        evidence: [],
      };
    }
    const val = winner.value as string;
    return {
      itemId: item.itemId,
      itemType: "Radio",
      title: item.title,
      value: val,
      displayValue: optTextById.get(val) ?? val,
      status: "filled",
      confidence: winner.confidence,
      evidence: allEvidence,
    };
  }

  if (item.itemType === "Checkbox") {
    const validPartIds = new Set(item.options.map((o) => o.partId));
    const extractIds = (facts: ExtractedFact[]): string[] => {
      const out = new Set<string>();
      for (const f of facts) {
        const vals = Array.isArray(f.value) ? f.value : [f.value];
        for (const v of vals) {
          if (validPartIds.has(v)) out.add(v);
        }
      }
      return [...out];
    };

    const photoIds = extractIds(photoFacts);
    const textIds = extractIds(textFacts);

    // Disjoint non-empty sets between photo and transcript:
    // flag explicit conflict for mutually-exclusive checkboxes (e.g. hot water supply),
    // otherwise union and mark needs_human for review.
    const overlap = photoIds.filter((id) => textIds.includes(id));
    if (photoIds.length > 0 && textIds.length > 0 && overlap.length === 0) {
      const photoLabels = photoIds.map((id) => optTextById.get(id) ?? id);
      const textLabels = textIds.map((id) => optTextById.get(id) ?? id);
      const isMutuallyExclusive = item.title.toLowerCase().includes("hot water");
      return {
        itemId: item.itemId,
        itemType: "Checkbox",
        title: item.title,
        value: isMutuallyExclusive ? photoIds : [...new Set([...photoIds, ...textIds])],
        displayValue: isMutuallyExclusive
          ? photoLabels
          : [...new Set([...photoLabels, ...textLabels])],
        status: isMutuallyExclusive ? "conflict" : "needs_human",
        confidence: Math.max(...validFacts.map((f) => f.confidence)),
        evidence: allEvidence,
        note: `Photo shows [${photoLabels.join(", ")}], while transcript mentions [${textLabels.join(", ")}]. Please confirm.`,
      };
    }

    const mergedIds = [...new Set([...photoIds, ...textIds])];
    if (mergedIds.length === 0) {
      return {
        itemId: item.itemId,
        itemType: "Checkbox",
        title: item.title,
        value: [],
        status: "missing",
        confidence: 0,
        evidence: [],
      };
    }
    return {
      itemId: item.itemId,
      itemType: "Checkbox",
      title: item.title,
      value: mergedIds,
      displayValue: mergedIds.map((id) => optTextById.get(id) ?? id),
      status: "filled",
      confidence: Math.max(...validFacts.map((f) => f.confidence)),
      evidence: allEvidence,
    };
  }

  // Freetext
  const sorted = [...validFacts].sort((a, b) => b.confidence - a.confidence);
  const topVal = Array.isArray(sorted[0]!.value)
    ? sorted[0]!.value.join("; ")
    : sorted[0]!.value;
  return {
    itemId: item.itemId,
    itemType: "Freetext",
    title: item.title,
    value: topVal,
    displayValue: topVal,
    status: "filled",
    confidence: sorted[0]!.confidence,
    evidence: allEvidence,
  };
}

/**
 * Deterministic assembler for ALL Reonic checklist items (Image, Signature, Radio, Checkbox, Freetext).
 * Merges photo + transcript Fact[] grouped by itemId and flags photo-vs-transcript conflicts.
 */
export function mapImageAndSignatureItemsDeterministic(opts: {
  checklist: Record<string, unknown>;
  facts: ExtractedFact[];
  photos?: Record<string, PhotoAnalysis>;
}): Record<string, ChecklistItemResult> {
  const results: Record<string, ChecklistItemResult> = {};
  const candidates = extractImageSlotCandidates(opts.checklist);
  const photoMap = opts.photos ?? {};

  // Index legible OCR facts by photo file
  const ocrByFile = new Map<string, ExtractedFact[]>();
  for (const f of opts.facts) {
    if (f.source === "photo" && f.fieldHint.startsWith("ocr:")) {
      const file = typeof f.evidenceRef.file === "string" ? f.evidenceRef.file : "";
      if (!file) continue;
      const list = ocrByFile.get(file) ?? [];
      list.push(f);
      ocrByFile.set(file, list);
    }
  }

  // 1. Assemble Image items
  const partsByItem = new Map<string, ImageSlotCandidate[]>();
  for (const c of candidates) {
    const list = partsByItem.get(c.itemId) ?? [];
    list.push(c);
    partsByItem.set(c.itemId, list);
  }

  const roofToCoverCand = candidates.find(isRoofToCover);
  const partCandidates = new Map<string, SlotPhotoCandidate[]>();
  let anyRoofPhotoSeen = false;

  for (const fact of opts.facts) {
    if (fact.source !== "photo" || !fact.fieldHint.startsWith("image_slot:")) continue;
    if (fact.confidence < CONFIDENCE_THRESHOLD) continue;

    const [, itemId, partId] = fact.fieldHint.split(":");
    if (!itemId || !partId) continue;

    const file = typeof fact.value === "string" ? fact.value : "";
    if (!file) continue;

    const matchedCand = candidates.find((c) => c.itemId === itemId && c.partId === partId);
    if (!matchedCand) continue;

    const photoOcr = ocrByFile.get(file) ?? [];
    if (hasRegisterConflict(matchedCand, photoOcr)) continue;

    const targetCand =
      isRoofNotToCover(matchedCand) && roofToCoverCand ? roofToCoverCand : matchedCand;

    if (isRoofToCover(targetCand) || isRoofNotToCover(matchedCand)) {
      anyRoofPhotoSeen = true;
    }

    const analysis = photoMap[file];
    const ocrReason = getOcrDeficiencyReason(targetCand, photoOcr);
    const qualityOk = analysis ? analysis.qualityOk : true;
    const isBlurryOnOcr =
      isOcrCritical(targetCand) && Boolean(analysis?.qualityIssues.includes("blurry"));
    const usable = qualityOk && !isBlurryOnOcr && ocrReason === null;

    const caption =
      typeof fact.evidenceRef.caption === "string" ? fact.evidenceRef.caption : undefined;
    const evidence: EvidenceRef = { type: "photo", file, ...(caption ? { caption } : {}) };

    const list = partCandidates.get(targetCand.partId) ?? [];
    list.push({ file, confidence: fact.confidence, usable, ocrReason, evidence });
    partCandidates.set(targetCand.partId, list);
  }

  for (const [itemId, itemParts] of partsByItem.entries()) {
    const valueRecord: Record<string, string[]> = {};
    const evidenceByFile = new Map<string, EvidenceRef>();
    const notes: string[] = [];
    let anyNeedsHuman = false;
    let anyRequiredMissing = false;
    let anyPartFilled = false;
    let maxConfidence = 0;

    for (const part of itemParts) {
      if (isRoofNotToCover(part) && anyRoofPhotoSeen) {
        valueRecord[part.partId] = [];
        anyNeedsHuman = true;
        notes.push(
          "Roof photos detected; confirm via transcript or consultant which surfaces to cover vs. exclude.",
        );
        continue;
      }

      const rawList = partCandidates.get(part.partId) ?? [];
      const bestByFile = new Map<string, SlotPhotoCandidate>();
      for (const cand of rawList) {
        const existing = bestByFile.get(cand.file);
        if (!existing || cand.confidence > existing.confidence) {
          bestByFile.set(cand.file, cand);
        }
      }
      const deduped = [...bestByFile.values()];
      const clean = deduped.filter((c) => c.usable).sort((a, b) => b.confidence - a.confidence);
      const poor = deduped.filter((c) => !c.usable).sort((a, b) => b.confidence - a.confidence);
      const maxAtt = part.maxAttachments ?? 10;

      let chosen: SlotPhotoCandidate[] = [];
      if (clean.length > 0) {
        chosen = clean.slice(0, maxAtt);
        if (isRoofToCover(part)) {
          anyNeedsHuman = true;
          notes.push(
            "Roof photos detected; confirm via transcript or consultant which surfaces to cover vs. exclude.",
          );
        } else {
          anyPartFilled = true;
        }
      } else if (poor.length > 0) {
        chosen = poor.slice(0, maxAtt);
        anyNeedsHuman = true;
        const reason =
          chosen.find((c) => c.ocrReason)?.ocrReason ??
          `Only poor-quality photo(s) matched for "${part.title}"; retake recommended.`;
        notes.push(reason);
      } else {
        chosen = [];
        if (part.required) {
          anyRequiredMissing = true;
          notes.push(`Required photo missing: ${part.title}`);
        }
      }

      valueRecord[part.partId] = chosen.map((c) => c.file);
      for (const c of chosen) {
        if (!evidenceByFile.has(c.file)) {
          evidenceByFile.set(c.file, c.evidence);
        }
        if (c.confidence > maxConfidence) {
          maxConfidence = c.confidence;
        }
      }
    }

    let status: ItemStatus;
    if (anyRequiredMissing) {
      // Never hide a missing required part behind needs_human on a sibling part
      status = "missing";
    } else if (anyNeedsHuman) {
      status = "needs_human";
    } else if (!anyPartFilled) {
      status = "missing";
    } else {
      status = "filled";
    }

    const firstPart = itemParts[0]!;
    results[itemId] = {
      itemId,
      itemType: "Image",
      title: firstPart.itemTitle || firstPart.title,
      value: valueRecord,
      status,
      confidence: maxConfidence,
      evidence: [...evidenceByFile.values()],
      ...(notes.length > 0 ? { note: [...new Set(notes)].join(" | ") } : {}),
    };
  }

  // 2. Assemble all non-Image fillable items (Radio, Checkbox, Freetext, Signature)
  const factsByItemId = new Map<string, ExtractedFact[]>();
  for (const f of opts.facts) {
    if (!f.itemId || f.fieldHint.startsWith("image_slot:")) continue;
    const list = factsByItemId.get(f.itemId) ?? [];
    list.push(f);
    factsByItemId.set(f.itemId, list);
  }

  const fillableItems = extractFillableChecklistItems(opts.checklist);
  for (const item of fillableItems) {
    results[item.itemId] = mergeNonImageItemDeterministic(
      item,
      factsByItemId.get(item.itemId) ?? [],
      photoMap,
      results,
      candidates,
    );
  }

  return results;
}

/** Preferred name for the full deterministic checklist assembler. */
export const mapChecklistDeterministic = mapImageAndSignatureItemsDeterministic;

/**
 * Step 4 (Person 1): Ground extracted photo + transcript Fact[] against the checklist schema
 * deterministically ("LLM extracts, plain code decides").
 */
export async function mapFactsToChecklist(opts: {
  checklist: Record<string, unknown>;
  facts: ExtractedFact[];
  photos?: Record<string, PhotoAnalysis>;
  llm: LlmClient;
  signal?: AbortSignal;
}): Promise<Record<string, ChecklistItemResult>> {
  void opts.llm;
  void opts.signal;

  return mapImageAndSignatureItemsDeterministic({
    checklist: opts.checklist,
    facts: opts.facts,
    photos: opts.photos,
  });
}
