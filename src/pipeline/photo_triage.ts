import { z, ZodError } from "zod";
import { PhotoAnalysisSchema, PhotoQualityIssueSchema } from "../../shared/contract.schema.js";
import type { PhotoAnalysis } from "../../shared/contract.types.js";
import type { ExtractedFact, LlmClient } from "./llm_client.js";

export const CANONICAL_HAZARD_TOKENS = [
  "outdated_meter_cabinet_screw_fuses",
  "possible_asbestos_roof",
  "electrical_capacity_issue",
  "existing_oil_heating_or_tank",
  "existing_solar_thermal",
  "shading_obstacles",
  "access_clearance_issue",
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

const RawPhotoTriageResponseSchema = z.object({
  // Supports multi-slot matches (e.g. roof + solar thermal + scaffolding); first entry is primary.
  slotKeys: z.array(z.string()).default([]),
  detectedCategory: z.string().min(1),
  qualityOk: z.boolean(),
  qualityIssues: z.array(PhotoQualityIssueSchema).default([]),
  caption: z.string().default(""),
  observations: z.array(z.string()).default([]),
  ocrReadings: z.array(RawOcrSchema).default([]),
  hazardsDetected: z.array(CanonicalHazardTokenSchema).default([]),
  confidence: z.number().min(0).max(1),
});

function buildResponseJsonSchema(slotKeys: string[]): Record<string, unknown> {
  const slotItemSchema: Record<string, unknown> =
    slotKeys.length > 0 ? { type: "string", enum: slotKeys } : { type: "string" };

  return {
    type: "object",
    properties: {
      slotKeys: { type: "array", items: slotItemSchema },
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
      confidence: { type: "number", minimum: 0, maximum: 1 },
    },
    required: [
      "slotKeys",
      "detectedCategory",
      "qualityOk",
      "qualityIssues",
      "caption",
      "observations",
      "ocrReadings",
      "hazardsDetected",
      "confidence",
    ],
  };
}

const PHOTO_TRIAGE_SYSTEM_INSTRUCTION = `You are an expert technical site-visit inspector for residential solar PV, battery storage, and heat pump installations (Reonic site-visit copilot).

Analyze a SINGLE site-visit photo and return strictly valid JSON matching the requested schema.

Rules:
1. Slot matching (slotKeys):
   - Return zero, one, or multiple slotKeys from the provided Visual Slot Catalog (put the most primary slot first).
   - Return an empty array [] if the photo is unrelated to any checklist slot (e.g., an EV wallbox in a garage).
   - For electricity meters, inspect register 1.8.0 (consumption) vs 2.8.0 (feed-in) carefully before selecting.
   - For Service connection box, note in observations whether the box cover is closed (with PV sticker visible) or open (showing main fuses).
2. Photo quality:
   - Set qualityOk=false if the photo cannot reliably serve its primary technical purpose.
   - Only emit qualityIssues actually visible: blurry, glare_reflection, finger_or_obstruction, too_dark, overexposed, cut_off.
3. Technical observations & OCR:
   - List concrete technical facts in observations (roof tile profile, roof obstacles, meter cabinet age/fuses/free bays, boiler/hot water tank, outdoor space, existing PV/solar thermal/wallbox).
   - Extract ONLY genuinely legible meter/fuse/nameplate text in ocrReadings. NEVER guess or hallucinate blurry digits; set legible=false or omit unreadable digits.
4. Canonical hazard tokens in hazardsDetected (use ONLY exact enum tokens when present):
   - "outdated_meter_cabinet_screw_fuses": wooden board, ceramic screw-in fuses, or visibly outdated meter cabinet likely needing replacement
   - "possible_asbestos_roof": suspected corrugated fibre-cement roof panels (visual risk requiring verification)
   - "electrical_capacity_issue": no free meter bay, missing main switch, or cramped dated electrical panel
   - "existing_oil_heating_or_tank": existing oil boiler or oil storage tanks needing decommissioning
   - "existing_solar_thermal": existing solar thermal collectors occupying roof space
   - "shading_obstacles": trees, chimneys, dormers, or adjacent buildings causing roof shading
   - "access_clearance_issue": steep/uneven terrain, conservatory, narrow doors/stairs complicating access or scaffolding`;

function buildPhotoTriagePrompt(groups: VisualSlotGroup[]): string {
  if (groups.length === 0) {
    return "Analyze this site-visit photo, check quality, extract observations, OCR readings, and canonical hazards. Set slotKeys to [].";
  }
  const catalogLines = groups.map((g) => `- ${g.slotKey}: ${g.title} (${g.description})`);
  return [
    "Classify the attached site-visit photo against the following Visual Slot Catalog:",
    "",
    ...catalogLines,
    "",
    "Return the structured JSON analysis for this single photo.",
  ].join("\n");
}

/**
 * Step 1 (Person 1): Classify photo into checklist ImagePart(s), check photo quality,
 * and extract structured visual observations, legible OCR readings, and canonical hazards.
 * Retries once on ZodError so malformed model output doesn't immediately dead-letter a job.
 */
export async function analyzePhoto(opts: {
  file: string;
  mimeType: string;
  base64Data: string;
  slotCandidates: ImageSlotCandidate[];
  llm: LlmClient;
  signal?: AbortSignal;
}): Promise<PhotoTriageResult> {
  const groups = buildVisualSlotGroups(opts.slotCandidates);
  const groupByKey = new Map(groups.map((g) => [g.slotKey, g]));
  const prompt = buildPhotoTriagePrompt(groups);
  const responseJsonSchema = buildResponseJsonSchema(groups.map((g) => g.slotKey));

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

  // Deduplicate and resolve valid S-keys only (silently ignore any unknown key)
  const matchedGroups: VisualSlotGroup[] = [];
  const seenKeys = new Set<string>();
  for (const key of parsed.slotKeys) {
    if (seenKeys.has(key)) continue;
    const g = groupByKey.get(key);
    if (g) {
      matchedGroups.push(g);
      seenKeys.add(key);
    }
  }

  const primaryTarget = matchedGroups[0]?.targets[0];

  const analysis: PhotoAnalysis = PhotoAnalysisSchema.parse({
    file: opts.file,
    qualityOk: parsed.qualityOk,
    qualityIssues: parsed.qualityIssues,
    assignedItemId: primaryTarget?.itemId ?? null,
    assignedPartId: primaryTarget?.partId ?? null,
    detectedCategory: parsed.detectedCategory,
    observations: parsed.observations,
    hazardsDetected: [...new Set(parsed.hazardsDetected)],
    confidence: parsed.confidence,
  });

  const evidenceRef: Record<string, unknown> = {
    type: "photo",
    file: opts.file,
    ...(parsed.caption ? { caption: parsed.caption } : {}),
  };

  const facts: ExtractedFact[] = [];

  // Emit slot assignment facts for ALL matched groups & fanned-out target parts
  for (const group of matchedGroups) {
    for (const target of group.targets) {
      facts.push({
        fieldHint: `image_slot:${target.itemId}:${target.partId}`,
        value: opts.file,
        confidence: parsed.confidence,
        source: "photo",
        evidenceRef,
      });
    }
  }

  for (const obs of parsed.observations) {
    facts.push({
      fieldHint: `visual_observation:${parsed.detectedCategory}`,
      value: obs,
      confidence: parsed.confidence,
      source: "photo",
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
      evidenceRef,
    });
  }

  for (const hazard of analysis.hazardsDetected) {
    facts.push({
      fieldHint: `hazard:${hazard}`,
      value: hazard,
      confidence: parsed.confidence,
      source: "photo",
      evidenceRef,
    });
  }

  return { analysis, facts };
}
