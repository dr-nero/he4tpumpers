import { z, ZodError } from "zod";
import { PhotoAnalysisSchema, PhotoQualityIssueSchema } from "../../shared/contract.schema.js";
import type { EvidenceRef, PhotoAnalysis } from "../../shared/contract.types.js";
import { formatItemsForPrompt, type FillableChecklistItem } from "./checklist_catalog.js";
import type { ExtractedFact, LlmClient } from "./llm_client.js";

export const CANONICAL_HAZARD_TOKENS = [
  // The 13 slugs of fixtures/reonic/hazard_taxonomy.json (what the ground truth and rules.ts use) ...
  "outdated_meter_cabinet_screw_fuses",
  "outdated_meter_cabinet_no_space",
  "possible_asbestos_roof",
  "low_main_fuse_3x35a",
  "narrow_access_passage",
  "no_hot_water_tank_new_tank_needed",
  "neighbor_too_close_noise_risk",
  "possible_heritage_listed_building",
  "scaffolding_obstructed",
  "oil_tank_removal_needed",
  "damaged_roof_tiles",
  "heavy_tree_shading",
  "tight_boiler_room_space",
  // ... plus one extra that decide.ts cross-checks against the "solar thermal" answer.
  "existing_solar_thermal",
] as const;

export const CanonicalHazardTokenSchema = z.enum(CANONICAL_HAZARD_TOKENS);

export interface ImageSlotCandidate {
  itemId: string;
  partId: string;
  itemTitle?: string;
  title: string;
  description: string;
  segmentName?: string;
  required?: boolean;
  maxAttachments?: number;
  allowedAttachmentType?: string;
}

export interface PhotoTriageResult {
  analysis: PhotoAnalysis;
  facts: ExtractedFact[];
}

interface VisualSlotGroup {
  slotKey: string;
  title: string;
  description: string;
  targets: ImageSlotCandidate[];
}

const IMAGE_COMPATIBLE_TYPES = new Set(["Image", "Both", "All"]);

/**
 * Walk a native Reonic Checklist JSON (blocks -> segments -> items -> parts)
 * and extract all image-compatible ImagePart upload slots in display order.
 */
export function extractImageSlotCandidates(
  checklist: Record<string, unknown>,
): ImageSlotCandidate[] {
  const candidates: ImageSlotCandidate[] = [];
  const blocks = Array.isArray(checklist.blocks) ? checklist.blocks : [];

  for (const block of blocks) {
    if (typeof block !== "object" || block === null) continue;
    const segments = Array.isArray((block as Record<string, unknown>).segments)
      ? ((block as Record<string, unknown>).segments as unknown[])
      : [];

    for (const seg of segments) {
      if (typeof seg !== "object" || seg === null) continue;
      const segObj = seg as Record<string, unknown>;
      const segmentName = typeof segObj.name === "string" ? segObj.name : "";
      const items = Array.isArray(segObj.items) ? segObj.items : [];

      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const it = item as Record<string, unknown>;
        if (it.type !== "Image") continue;

        const itemId = typeof it.id === "string" ? it.id : "";
        const itemTitle = typeof it.title === "string" ? it.title : "";
        const itemDesc = typeof it.description === "string" ? it.description : "";
        const parts = Array.isArray(it.parts) ? it.parts : [];

        for (const part of parts) {
          if (typeof part !== "object" || part === null) continue;
          const p = part as Record<string, unknown>;
          const allowed =
            typeof p.allowedAttachmentType === "string" ? p.allowedAttachmentType : "Image";
          if (!IMAGE_COMPATIBLE_TYPES.has(allowed)) continue;

          const partId = typeof p.id === "string" ? p.id : "";
          const partTitle = typeof p.title === "string" ? p.title : itemTitle;
          const partDesc = typeof p.description === "string" ? p.description : "";
          const combinedDesc = [itemDesc, partDesc].filter(Boolean).join(" | ");

          candidates.push({
            itemId,
            partId,
            itemTitle,
            title: partTitle,
            description: combinedDesc || itemTitle,
            segmentName,
            required: Boolean(p.required),
            maxAttachments: typeof p.maxAttachments === "number" ? p.maxAttachments : 10,
            allowedAttachmentType: allowed,
          });
        }
      }
    }
  }

  return candidates;
}

/**
 * Deduplicate repeated visual slots by normalized (itemTitle, partTitle)
 * into short deterministic enum keys (S01..SN) so the LLM never outputs raw 36-char UUIDs.
 */
function buildVisualSlotGroups(candidates: ImageSlotCandidate[]): VisualSlotGroup[] {
  const byNormKey = new Map<string, ImageSlotCandidate[]>();
  for (const c of candidates) {
    const normItem = (c.itemTitle ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const normPart = c.title.trim().toLowerCase().replace(/\s+/g, " ");
    const key = `${normItem}::${normPart}`;
    const list = byNormKey.get(key) ?? [];
    list.push(c);
    byNormKey.set(key, list);
  }

  const groups: VisualSlotGroup[] = [];
  let idx = 1;
  for (const targets of byNormKey.values()) {
    const first = targets[0]!;
    groups.push({
      slotKey: `S${String(idx).padStart(2, "0")}`,
      title: first.title,
      description: first.description,
      targets,
    });
    idx += 1;
  }
  return groups;
}

const RawOcrSchema = z.object({
  kind: z.enum(["meter_register", "meter_number", "fuse_rating", "nameplate", "other"]),
  label: z.string().nullable().optional(),
  value: z.string(),
  unit: z.string().nullable().optional(),
  legible: z.boolean(),
});

const RawVisualItemFactSchema = z.object({
  itemKey: z.string(),
  optionKeys: z.array(z.string()).default([]),
  textValue: z.string().nullable().optional(),
  confidence: z.number().min(0).max(1),
});

const RawSlotMatchSchema = z.object({
  slotKey: z.string(),
  confidence: z.number().min(0).max(1),
});

const RawPhotoTriageResponseSchema = z.object({
  // Per-slot matches with individual confidence (also accepts legacy flat slotKeys[] for FakeLlmClient)
  slotMatches: z.array(RawSlotMatchSchema).optional(),
  slotKeys: z.array(z.string()).default([]),
  detectedCategory: z.string().min(1),
  qualityOk: z.boolean(),
  qualityIssues: z.array(PhotoQualityIssueSchema).default([]),
  caption: z.string().default(""),
  observations: z.array(z.string()).default([]),
  ocrReadings: z.array(RawOcrSchema).default([]),
  hazardsDetected: z.array(CanonicalHazardTokenSchema).default([]),
  itemFacts: z.array(RawVisualItemFactSchema).default([]),
  confidence: z.number().min(0).max(1),
});

function buildResponseJsonSchema(
  slotKeys: string[],
  visualItemKeys: string[],
  maxOptions: number,
): Record<string, unknown> {
  const slotKeySchema: Record<string, unknown> =
    slotKeys.length > 0 ? { type: "string", enum: slotKeys } : { type: "string" };
  const itemKeySchema: Record<string, unknown> =
    visualItemKeys.length > 0 ? { type: "string", enum: visualItemKeys } : { type: "string" };
  const optKeys = Array.from({ length: Math.max(1, maxOptions) }, (_, i) => `O${i + 1}`);

  return {
    type: "object",
    properties: {
      slotMatches: {
        type: "array",
        items: {
          type: "object",
          properties: {
            slotKey: slotKeySchema,
            confidence: { type: "number", minimum: 0, maximum: 1 },
          },
          required: ["slotKey", "confidence"],
        },
      },
      detectedCategory: { type: "string" },
      qualityOk: { type: "boolean" },
      qualityIssues: {
        type: "array",
        items: {
          type: "string",
          enum: [
            "blurry",
            "glare_reflection",
            "finger_or_obstruction",
            "too_dark",
            "overexposed",
            "cut_off",
          ],
        },
      },
      caption: { type: "string" },
      observations: { type: "array", items: { type: "string" } },
      ocrReadings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["meter_register", "meter_number", "fuse_rating", "nameplate", "other"],
            },
            label: { type: ["string", "null"] },
            value: { type: "string" },
            unit: { type: ["string", "null"] },
            legible: { type: "boolean" },
          },
          required: ["kind", "value", "legible"],
        },
      },
      hazardsDetected: {
        type: "array",
        items: { type: "string", enum: [...CANONICAL_HAZARD_TOKENS] },
      },
      itemFacts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            itemKey: itemKeySchema,
            optionKeys: { type: "array", items: { type: "string", enum: optKeys } },
            textValue: { type: ["string", "null"] },
            confidence: { type: "number", minimum: 0, maximum: 1 },
          },
          required: ["itemKey", "optionKeys", "confidence"],
        },
      },
      confidence: { type: "number", minimum: 0, maximum: 1 },
    },
    required: [
      "slotMatches",
      "detectedCategory",
      "qualityOk",
      "qualityIssues",
      "caption",
      "observations",
      "ocrReadings",
      "hazardsDetected",
      "itemFacts",
      "confidence",
    ],
  };
}

const PHOTO_TRIAGE_SYSTEM_INSTRUCTION = `You are an expert technical site-visit inspector for residential solar PV, battery storage, and heat pump installations (Reonic site-visit copilot).

Analyze a SINGLE site-visit photo and return strictly valid JSON matching the requested schema.

Rules:
1. Slot matching (slotKeys):
   - Return zero, one, or multiple slotKeys from the Visual Slot Catalog (put the primary slot first).
   - Return [] if the photo is unrelated to any checklist image slot (e.g., an EV wallbox in a garage).
   - For electricity meters, inspect register 1.8.0 (consumption) vs 2.8.0 (feed-in) carefully.
   - For Service connection box, note in observations whether the box cover is closed (with PV sticker visible) or open (showing main fuses).
2. Photo quality:
   - Set qualityOk=false if the photo cannot reliably serve its primary technical purpose.
   - Only emit qualityIssues actually visible: blurry, glare_reflection, finger_or_obstruction, too_dark, overexposed, cut_off.
3. Technical observations & OCR:
   - List concrete technical facts in observations.
   - Extract ONLY genuinely legible meter/fuse/nameplate text in ocrReadings. NEVER guess or hallucinate blurry digits; set legible=false or omit unreadable digits.
4. Direct checklist facts (itemFacts):
   - If a Visual Checklist Items catalog is provided AND this photo clearly answers any of those items (e.g., tile type, meter cabinet replacement needed, hot water storage tank visible, solar thermal collectors present, property type, legible meter number), emit an itemFact using its exact itemKey and optionKeys (or textValue for Freetext).
   - NEVER guess an itemFact that cannot be verified from this photo alone—omit it.
5. Canonical hazard tokens in hazardsDetected (use ONLY exact enum tokens, and only when clearly visible in THIS photo):
   - "outdated_meter_cabinet_screw_fuses": wooden board, ceramic screw-in (Diazed/Neozed) fuses, round analog Ferraris meter, tangled legacy wiring
   - "outdated_meter_cabinet_no_space": undersized meter cabinet, no free meter bay or reserve field, no room for an extra meter or APZ compartment
   - "possible_asbestos_roof": suspected corrugated fibre-cement roof panels (visual risk requiring verification)
   - "low_main_fuse_3x35a": house connection box (HAK) whose main fuse is legibly rated 35 A (or lower)
   - "narrow_access_passage": narrow doorway, steep or narrow stairs or low beam on the way to the boiler room
   - "no_hot_water_tank_new_tank_needed": wall-hung combi boiler or instantaneous heater, no hot water storage tank visible
   - "neighbor_too_close_noise_risk": planned outdoor heat pump spot within about 5 m of a neighbouring building or window
   - "possible_heritage_listed_building": historic facade or roof (half-timbered, ornate, protected look)
   - "scaffolding_obstructed": conservatory, glass roof, steep slope or facade obstacle that blocks standard scaffolding
   - "oil_tank_removal_needed": oil boiler with oil storage tanks that must be emptied, cleaned and removed
   - "damaged_roof_tiles": cracked, spalled or slipped roof tiles
   - "heavy_tree_shading": large trees or tall obstacles clearly shading the roof
   - "tight_boiler_room_space": cluttered or very narrow utility room where the indoor unit and tank must fit
   - "existing_solar_thermal": existing solar THERMAL collectors (flat panels with pipes, usually small, feeding a hot water tank). Photovoltaic panels (rows of dark cells) are NOT solar thermal.`;

function buildPhotoTriagePrompt(
  groups: VisualSlotGroup[],
  visualItems: FillableChecklistItem[],
): string {
  const sections: string[] = [];

  if (groups.length === 0) {
    sections.push("No Visual Slot Catalog provided (set slotKeys to []).");
  } else {
    sections.push("Visual Slot Catalog (for slotKeys):");
    sections.push(...groups.map((g) => `- ${g.slotKey}: ${g.title} (${g.description})`));
  }

  if (visualItems.length > 0) {
    sections.push("");
    sections.push("Visual Checklist Items (for itemFacts — emit ONLY items clearly visible here):");
    sections.push(formatItemsForPrompt(visualItems));
  }

  sections.push("", "Return the structured JSON analysis for this single photo.");
  return sections.join("\n");
}

/**
 * Step 1 (Person 1): Classify photo into checklist ImagePart(s), check photo quality,
 * extract visual observations, legible OCR readings, canonical hazards, and itemId-grounded Fact[].
 * Retries once on ZodError so malformed model output doesn't immediately dead-letter a job.
 */
export async function analyzePhoto(opts: {
  file: string;
  mimeType: string;
  base64Data: string;
  slotCandidates: ImageSlotCandidate[];
  visualItems?: FillableChecklistItem[];
  llm: LlmClient;
  signal?: AbortSignal;
}): Promise<PhotoTriageResult> {
  const groups = buildVisualSlotGroups(opts.slotCandidates);
  const groupByKey = new Map(groups.map((g) => [g.slotKey, g]));
  const visualItems = opts.visualItems ?? [];
  const itemByKey = new Map(visualItems.map((it) => [it.itemKey, it]));

  const prompt = buildPhotoTriagePrompt(groups, visualItems);
  const maxOptions = visualItems.reduce((m, it) => Math.max(m, it.options.length), 1);
  const responseJsonSchema = buildResponseJsonSchema(
    groups.map((g) => g.slotKey),
    visualItems.map((it) => it.itemKey),
    maxOptions,
  );

  let parsed: z.infer<typeof RawPhotoTriageResponseSchema> | undefined;
  let lastZodErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const rawUnknown = await opts.llm.generateJson<unknown>({
      systemInstruction: PHOTO_TRIAGE_SYSTEM_INSTRUCTION,
      prompt,
      imageBase64: { mimeType: opts.mimeType, data: opts.base64Data },
      responseJsonSchema,
      thinkingLevel: "low",
      temperature: 0.1,
      signal: opts.signal,
    });
    try {
      parsed = RawPhotoTriageResponseSchema.parse(rawUnknown);
      break;
    } catch (err) {
      if (err instanceof ZodError && attempt === 0) {
        lastZodErr = err;
        continue;
      }
      throw err;
    }
  }
  if (!parsed) throw lastZodErr;

  const rawMatches =
    parsed.slotMatches && parsed.slotMatches.length > 0
      ? parsed.slotMatches
      : parsed.slotKeys.map((slotKey) => ({ slotKey, confidence: parsed!.confidence }));

  const matchedEntries: Array<{ group: VisualSlotGroup; confidence: number }> = [];
  const seenKeys = new Set<string>();
  for (const m of rawMatches) {
    if (seenKeys.has(m.slotKey)) continue;
    const g = groupByKey.get(m.slotKey);
    if (g) {
      matchedEntries.push({ group: g, confidence: m.confidence });
      seenKeys.add(m.slotKey);
    }
  }
  matchedEntries.sort((a, b) => b.confidence - a.confidence);

  // Keep primary assignedPartId consistent with roof review routing ("not to cover" -> "to cover")
  const roofToCoverTarget = opts.slotCandidates.find((c) => {
    const low = c.title.toLowerCase();
    return (low.includes("roof surface") || low.includes("dachfläche")) && !low.includes("not to cover");
  });
  let primaryTarget = matchedEntries[0]?.group.targets[0];
  if (
    primaryTarget &&
    primaryTarget.title.toLowerCase().includes("not to cover") &&
    roofToCoverTarget
  ) {
    primaryTarget = roofToCoverTarget;
  }

  const analysis: PhotoAnalysis = PhotoAnalysisSchema.parse({
    file: opts.file,
    qualityOk: parsed.qualityOk,
    qualityIssues: parsed.qualityIssues,
    assignedItemId: primaryTarget?.itemId ?? null,
    assignedPartId: primaryTarget?.partId ?? null,
    detectedCategory: parsed.detectedCategory,
    observations: parsed.observations,
    hazardsDetected: [...new Set(parsed.hazardsDetected)],
    confidence: matchedEntries[0]?.confidence ?? parsed.confidence,
  });

  const evidence: EvidenceRef = {
    type: "photo",
    file: opts.file,
    ...(parsed.caption ? { caption: parsed.caption } : {}),
  };
  const evidenceRef: Record<string, unknown> = evidence as unknown as Record<string, unknown>;

  const facts: ExtractedFact[] = [];

  // 1. Image slot assignment facts (fanned out to all target parts with per-slot confidence)
  for (const { group, confidence } of matchedEntries) {
    for (const target of group.targets) {
      facts.push({
        itemId: target.itemId,
        fieldHint: `image_slot:${target.itemId}:${target.partId}`,
        value: opts.file,
        confidence,
        source: "photo",
        evidence,
        evidenceRef,
      });
    }
  }

  // 2. Direct itemId-grounded checklist facts (Radio / Checkbox / Freetext)
  for (const itFact of parsed.itemFacts) {
    const item = itemByKey.get(itFact.itemKey);
    if (!item) continue;

    if (item.itemType === "Radio") {
      const optByKey = new Map(item.options.map((o) => [o.optionKey, o]));
      const chosen = itFact.optionKeys.map((k) => optByKey.get(k)).find(Boolean);
      if (!chosen) continue;
      facts.push({
        itemId: item.itemId,
        fieldHint: `item:${item.itemId}`,
        value: chosen.partId,
        displayValue: chosen.text,
        confidence: itFact.confidence,
        source: "photo",
        evidence,
        evidenceRef,
      });
    } else if (item.itemType === "Checkbox") {
      const optByKey = new Map(item.options.map((o) => [o.optionKey, o]));
      const chosen = itFact.optionKeys
        .map((k) => optByKey.get(k))
        .filter((o): o is NonNullable<typeof o> => Boolean(o));
      if (chosen.length === 0) continue;
      facts.push({
        itemId: item.itemId,
        fieldHint: `item:${item.itemId}`,
        value: chosen.map((o) => o.partId),
        displayValue: chosen.map((o) => o.text),
        confidence: itFact.confidence,
        source: "photo",
        evidence,
        evidenceRef,
      });
    } else if (item.itemType === "Freetext") {
      const text = itFact.textValue?.trim();
      if (!text) continue;
      facts.push({
        itemId: item.itemId,
        fieldHint: `item:${item.itemId}`,
        value: text,
        displayValue: text,
        confidence: itFact.confidence,
        source: "photo",
        evidence,
        evidenceRef,
      });
    }
  }

  // 3. Visual observations, legible OCR, and canonical hazards
  for (const obs of parsed.observations) {
    facts.push({
      fieldHint: `visual_observation:${parsed.detectedCategory}`,
      value: obs,
      confidence: parsed.confidence,
      source: "photo",
      evidence,
      evidenceRef,
    });
  }

  for (const ocr of parsed.ocrReadings) {
    if (!ocr.legible || !ocr.value.trim()) continue;
    const labelPart = ocr.label ? `:${ocr.label}` : "";
    const valStr = ocr.unit ? `${ocr.value} ${ocr.unit}` : ocr.value;
    facts.push({
      fieldHint: `ocr:${ocr.kind}${labelPart}`,
      value: valStr,
      confidence: parsed.confidence,
      source: "photo",
      evidence,
      evidenceRef,
    });
  }

  for (const hazard of analysis.hazardsDetected) {
    facts.push({
      fieldHint: `hazard:${hazard}`,
      value: hazard,
      confidence: parsed.confidence,
      source: "photo",
      evidence,
      evidenceRef,
    });
  }

  return { analysis, facts };
}
