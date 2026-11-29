/**
 * Locked Backend <-> Frontend JSON Contract for Reonic Site Visit Copilot.
 * All item keys match ChecklistItem.id UUIDs from the input checklist template.
 */

export type ItemStatus = "filled" | "missing" | "conflict" | "needs_human";
export type FlagLevel = "high" | "medium" | "low";
export type FlagCategory =
  | "hazard"
  | "conflict"
  | "missing_info"
  | "photo_quality"
  | "overlooked"
  | "regulation";

export type PhotoQualityIssue =
  | "blurry"
  | "glare_reflection"
  | "finger_or_obstruction"
  | "too_dark"
  | "overexposed"
  | "cut_off";

export type EvidenceRef =
  | {
      type: "photo";
      file: string;
      caption?: string;
    }
  | {
      type: "transcript";
      segmentIndex: number;
      timeSeconds: number;
      speaker: string;
      quote: string;
    }
  | {
      type: "voice_note";
      file: string;
      timeSeconds?: number;
      quote: string;
    }
  | {
      type: "external_rule";
      title: string;
      url: string;
      snippet: string;
    };

/** Should the consultant retake this photo? Combines the upload-time quick check with Gemini's verdict. */
export interface PhotoRetake {
  needed: boolean;
  reasons: PhotoQualityIssue[];
  /** Ready-to-show sentence, e.g. "Please retake: the photo is blurry (hold still, tap to focus)."; "" when not needed. */
  message: string;
}

export interface PhotoAnalysis {
  file: string;
  qualityOk: boolean;
  qualityIssues: PhotoQualityIssue[];
  /** Added by GET /api/visits/:id (optional; absent in pipeline-only output). */
  retake?: PhotoRetake;
  assignedItemId: string | null;
  assignedPartId: string | null;
  detectedCategory: string;
  observations: string[];
  hazardsDetected: string[];
  confidence: number;
}

export type ChecklistItemValue =
  | string
  | string[]
  | Record<string, string[]>
  | null;

export interface ChecklistItemResult {
  itemId: string;
  itemType: "Radio" | "Checkbox" | "Image" | "Freetext" | "Signature";
  title: string;
  /**
   * - Radio: selected partId (string) or null
   * - Checkbox: selected partIds (string[])
   * - Freetext: string or null
   * - Image: Record<partId, photoFilename[]>
   * - Signature: null (always needs_human)
   */
  value: ChecklistItemValue;
  displayValue?: ChecklistItemValue;
  status: ItemStatus;
  confidence: number;
  evidence: EvidenceRef[];
  note?: string;
  userOverridden?: boolean;
}

export interface PlannerFlag {
  id: string;
  level: FlagLevel;
  category: FlagCategory;
  title: string;
  text: string;
  relatedItemIds: string[];
  evidence: EvidenceRef[];
  recommendedAction?: string;
  resolved: boolean;
  resolutionNote?: string;
}

export interface SiteVisitSummary {
  readyForQuote: boolean;
  completionRate: number;
  filledCount: number;
  missingCount: number;
  conflictCount: number;
  needsHumanCount: number;
  highFlagsCount: number;
}

export interface SiteVisitCopilotResponse {
  visitId: string;
  checklistName: string;
  checklistType: string;
  processingStatus: "queued" | "processing" | "completed" | "failed";
  summary: SiteVisitSummary;
  photos: Record<string, PhotoAnalysis>;
  items: Record<string, ChecklistItemResult>;
  flags: PlannerFlag[];
  metadata: {
    pipelineVersion: string;
    latencyMs: number;
    modelsUsed: string[];
    partnerServicesUsed: string[];
  };
}

export interface ItemOverrideRequest {
  value: ChecklistItemValue;
  note?: string;
  resolveFlagIds?: string[];
}
