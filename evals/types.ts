import { z } from "zod";
import {
  ChecklistItemValueSchema,
  FlagCategorySchema,
  FlagLevelSchema,
  ItemStatusSchema,
  PhotoQualityIssueSchema,
} from "../shared/contract.schema.js";

/**
 * Ground-truth specification for a synthetic site visit in fixtures/synthetic_visits/<visitId>/expected_checklist.json.
 * Every expected item references a real ChecklistItem.id UUID from the checklist template.
 */
export const ExpectedPhotoSchema = z.object({
  /** Filename as seen by the pipeline (matches basename of photoPath). */
  file: z.string().min(1),
  /** Relative path from the visit folder to the image file (e.g. "../../reonic/images/..." or "../../synthetic_images/..."). */
  sourcePath: z.string().min(1),
  expectedItemId: z.string().nullable(),
  expectedPartId: z.string().nullable(),
  expectedQualityOk: z.boolean(),
  expectedQualityIssues: z.array(PhotoQualityIssueSchema).default([]),
  expectedHazards: z.array(z.string()).default([]),
});

export const ExpectedItemSchema = z.object({
  itemId: z.string().min(1),
  itemType: z.enum(["Radio", "Checkbox", "Image", "Freetext", "Signature"]),
  title: z.string().min(1),
  expectedStatus: ItemStatusSchema,
  /** Exact expected value for Radio/Checkbox/Image, or null if missing/needs_human. */
  expectedValue: ChecklistItemValueSchema.optional(),
  /** Optional list of alternative acceptable values when domain context genuinely allows >1 answer. */
  acceptableValues: z.array(ChecklistItemValueSchema).optional(),
  /** For Freetext items: case-insensitive substrings that must appear in the answer. */
  expectedKeywords: z.array(z.string()).optional(),
  /** Whether evidence must contain at least one valid photo or transcript reference. */
  requireEvidence: z.boolean().default(true),
  /** Optional specific evidence types expected (e.g. ["photo", "transcript"] for conflicts). */
  requiredEvidenceTypes: z.array(z.enum(["photo", "transcript", "voice_note", "external_rule"])).optional(),
  notes: z.string().optional(),
});

export const ExpectedFlagSchema = z.object({
  id: z.string().min(1),
  level: FlagLevelSchema,
  category: FlagCategorySchema,
  /** At least one of these keywords (case-insensitive) should appear in flag title or text. */
  keywordsAny: z.array(z.string().min(1)).min(1),
  relatedItemId: z.string().optional(),
  description: z.string().optional(),
});

export const ExpectedVisitSchema = z.object({
  visitId: z.string().min(1),
  title: z.string().min(1),
  scenario: z.string().min(1),
  difficulty: z.enum(["standard", "tricky", "clean_control", "edge_case"]),
  checklistPath: z.string().default("../../reonic/checklist/checklist.example.en.json"),
  transcriptPath: z.string().default("transcript.json"),
  expectedReadyForQuote: z.boolean(),
  /** Maximum allowed false-positive high flags when none are expected (0 for clean control). */
  maxUnexpectedHighFlags: z.number().int().min(0).default(0),
  /** Item IDs hidden by conditionalAction rules that MUST NOT be filled or flagged as present. */
  hiddenItemIds: z.array(z.string().min(1)).default([]),
  photos: z.array(ExpectedPhotoSchema),
  items: z.array(ExpectedItemSchema).min(1),
  expectedFlags: z.array(ExpectedFlagSchema),
});

export type ExpectedPhoto = z.infer<typeof ExpectedPhotoSchema>;
export type ExpectedItem = z.infer<typeof ExpectedItemSchema>;
export type ExpectedFlag = z.infer<typeof ExpectedFlagSchema>;
export type ExpectedVisit = z.infer<typeof ExpectedVisitSchema>;
