import type {
  ChecklistItemResult,
  EvidenceRef,
  ItemStatus,
  PhotoAnalysis,
} from "../../shared/contract.types.js";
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

  if (ocrFactsForPhoto.length === 0) {
    return "OCR-critical photo has no legible nameplate/text readings; human verification needed.";
  }
  return null;
}

interface SlotPhotoCandidate {
  file: string;
  confidence: number;
  usable: boolean;
  ocrReason: string | null;
  evidence: EvidenceRef;
}

/**
 * Deterministic assembler for Image & Signature checklist items (ported from validated v0 rules).
 * Produces ChecklistItemResult entries matching shared/contract.schema.ts without an LLM call.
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

  // Group ImageSlotCandidates by parent itemId
  const partsByItem = new Map<string, ImageSlotCandidate[]>();
  for (const c of candidates) {
    const list = partsByItem.get(c.itemId) ?? [];
    list.push(c);
    partsByItem.set(c.itemId, list);
  }

  const roofToCoverCand = candidates.find(isRoofToCover);
  const partCandidates = new Map<string, SlotPhotoCandidate[]>();
  let anyRoofPhotoSeen = false;

  // Map image_slot:<itemId>:<partId> facts into candidate pools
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

    // Reroute "Roof surfaces not to cover" to "Roof surfaces to cover" review pool (no transcript yet)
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

  // Assemble each Image item's Record<partId, photoFilename[]> and status
  for (const [itemId, itemParts] of partsByItem.entries()) {
    const valueRecord: Record<string, string[]> = {};
    const evidenceByFile = new Map<string, EvidenceRef>();
    const notes: string[] = [];
    let anyNeedsHuman = false;
    let anyRequiredMissing = false;
    let anyPartFilled = false;
    let maxConfidence = 0;

    for (const part of itemParts) {
      // Special policy: ambiguous roof surfaces stay needs_human when roof photos exist
      if (isRoofNotToCover(part) && anyRoofPhotoSeen) {
        valueRecord[part.partId] = [];
        anyNeedsHuman = true;
        notes.push(
          "Roof photos detected; confirm via transcript or consultant which surfaces to cover vs. exclude.",
        );
        continue;
      }

      const rawList = partCandidates.get(part.partId) ?? [];
      // Deduplicate by file keeping highest confidence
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
    if (anyNeedsHuman) {
      status = "needs_human";
    } else if (anyRequiredMissing || !anyPartFilled) {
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

  // Also initialize Signature items deterministically as needs_human
  const blocks = Array.isArray(opts.checklist.blocks) ? opts.checklist.blocks : [];
  for (const block of blocks) {
    if (typeof block !== "object" || block === null) continue;
    const segments = Array.isArray((block as Record<string, unknown>).segments)
      ? ((block as Record<string, unknown>).segments as unknown[])
      : [];
    for (const seg of segments) {
      if (typeof seg !== "object" || seg === null) continue;
      const items = Array.isArray((seg as Record<string, unknown>).items)
        ? ((seg as Record<string, unknown>).items as unknown[])
        : [];
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const it = item as Record<string, unknown>;
        if (it.type === "Signature" && typeof it.id === "string") {
          results[it.id] = {
            itemId: it.id,
            itemType: "Signature",
            title: typeof it.title === "string" ? it.title : "Signature",
            value: null,
            status: "needs_human",
            confidence: 1,
            evidence: [],
            note: "Requires human signature on device.",
          };
        }
      }
    }
  }

  return results;
}

/**
 * Step 4 (Person 1): Ground extracted facts against the checklist schema (UUID itemId/partId),
 * using deterministic assembly for Image & Signature items (no LLM needed for photo slot sorting).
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

  // Deterministic Image & Signature mapping (v0); Radio/Checkbox/Freetext LLM mapping lands in v1
  return mapImageAndSignatureItemsDeterministic({
    checklist: opts.checklist,
    facts: opts.facts,
    photos: opts.photos,
  });
}
