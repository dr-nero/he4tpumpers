import { z } from "zod";

export const ItemStatusSchema = z.enum(["filled", "missing", "conflict", "needs_human"]);
export const FlagLevelSchema = z.enum(["high", "medium", "low"]);
export const FlagCategorySchema = z.enum([
  "hazard",
  "conflict",
  "missing_info",
  "photo_quality",
  "overlooked",
  "regulation",
]);

export const PhotoQualityIssueSchema = z.enum([
  "blurry",
  "glare_reflection",
  "finger_or_obstruction",
  "too_dark",
  "overexposed",
  "cut_off",
]);

export const EvidenceRefSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("photo"),
    file: z.string().min(1),
    caption: z.string().optional(),
  }),
  z.object({
    type: z.literal("transcript"),
    segmentIndex: z.number().int().min(0),
    timeSeconds: z.number().min(0),
    speaker: z.string().min(1),
    quote: z.string().min(1),
  }),
  z.object({
    type: z.literal("voice_note"),
    file: z.string().min(1),
    timeSeconds: z.number().min(0).optional(),
    quote: z.string().min(1),
  }),
  z.object({
    type: z.literal("external_rule"),
    title: z.string().min(1),
    url: z.string().url(),
    snippet: z.string().min(1),
  }),
]);

export const PhotoAnalysisSchema = z.object({
  file: z.string().min(1),
  qualityOk: z.boolean(),
  qualityIssues: z.array(PhotoQualityIssueSchema),
  assignedItemId: z.string().nullable(),
  assignedPartId: z.string().nullable(),
  detectedCategory: z.string().min(1),
  observations: z.array(z.string()),
  hazardsDetected: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  retake: z
    .object({ needed: z.boolean(), reasons: z.array(PhotoQualityIssueSchema), message: z.string() })
    .optional(),
});

export const ChecklistItemValueSchema = z.union([
  z.string(),
  z.array(z.string()),
  z.record(z.string(), z.array(z.string())),
  z.null(),
]);

export const ChecklistItemResultSchema = z.object({
  itemId: z.string().min(1),
  itemType: z.enum(["Radio", "Checkbox", "Image", "Freetext", "Signature"]),
  title: z.string(),
  value: ChecklistItemValueSchema,
  displayValue: ChecklistItemValueSchema.optional(),
  status: ItemStatusSchema,
  confidence: z.number().min(0).max(1),
  evidence: z.array(EvidenceRefSchema),
  note: z.string().optional(),
  userOverridden: z.boolean().optional(),
});

export const PlannerFlagSchema = z.object({
  id: z.string().min(1),
  level: FlagLevelSchema,
  category: FlagCategorySchema,
  title: z.string().min(1),
  text: z.string().min(1),
  relatedItemIds: z.array(z.string()),
  evidence: z.array(EvidenceRefSchema),
  recommendedAction: z.string().optional(),
  resolved: z.boolean(),
  resolutionNote: z.string().optional(),
});

export const SiteVisitCopilotResponseSchema = z.object({
  visitId: z.string().min(1),
  checklistName: z.string(),
  checklistType: z.string(),
  processingStatus: z.enum(["queued", "processing", "completed", "failed"]),
  summary: z.object({
    readyForQuote: z.boolean(),
    completionRate: z.number().min(0).max(1),
    filledCount: z.number().int().min(0),
    missingCount: z.number().int().min(0),
    conflictCount: z.number().int().min(0),
    needsHumanCount: z.number().int().min(0),
    highFlagsCount: z.number().int().min(0),
  }),
  photos: z.record(z.string(), PhotoAnalysisSchema),
  items: z.record(z.string(), ChecklistItemResultSchema),
  flags: z.array(PlannerFlagSchema),
  metadata: z.object({
    pipelineVersion: z.string(),
    latencyMs: z.number().min(0),
    modelsUsed: z.array(z.string()),
    partnerServicesUsed: z.array(z.string()),
  }),
});

export const ItemOverrideRequestSchema = z.object({
  value: ChecklistItemValueSchema,
  note: z.string().max(2000).optional(),
  resolveFlagIds: z.array(z.string()).optional(),
});
