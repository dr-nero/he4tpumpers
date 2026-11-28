import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ChecklistItemValue,
  EvidenceRef,
  PhotoAnalysis,
  PlannerFlag,
  SiteVisitCopilotResponse,
} from "../../shared/contract.types.js";
import type { Db } from "../db.js";
import { notFound } from "../errors.js";
import { decideChecklist } from "../integrations/decide.js";
import { evaluateOverlookedRules } from "../integrations/rules.js";
import { mapFactsToChecklist } from "../pipeline/checklist_mapper.js";
import type { ExtractedFact, LlmClient } from "../pipeline/llm_client.js";

const DEFAULT_CHECKLIST_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "reonic",
  "checklist",
  "checklist.example.en.json",
);

const USER_PHOTO_FAILURE_MESSAGE = "Could not analyze this photo. Tap Retry to try again.";

let cachedDefaultChecklist: Record<string, unknown> | null = null;

export async function loadDefaultChecklist(): Promise<Record<string, unknown>> {
  if (!cachedDefaultChecklist) {
    const raw = await readFile(DEFAULT_CHECKLIST_PATH, "utf8");
    cachedDefaultChecklist = JSON.parse(raw) as Record<string, unknown>;
  }
  return cachedDefaultChecklist;
}

const DETERMINISTIC_NOOP_LLM: LlmClient = {
  name: "deterministic",
  async generateJson() {
    throw new Error("Unexpected LLM call during deterministic checklist read");
  },
};

export interface VisitRow {
  id: string;
  checklist_type: string;
  checklist_name: string;
  checklist_json: Record<string, unknown>;
  created_by: string;
  created_at: string;
  [key: string]: unknown;
}

interface PhotoRow {
  id: string;
  capture_id: string | null;
  filename: string;
  mime_type: string;
  storage_path: string;
  analysis_json: PhotoAnalysis | null;
  status: "queued" | "processing" | "done" | "failed";
  created_at: string;
  [key: string]: unknown;
}

interface FactRow {
  source_type: "photo" | "transcript" | "note" | "voice_note";
  source_id: string;
  item_id: string | null;
  field_hint: string;
  value_json: string | string[];
  display_value_json: string | string[] | null;
  confidence: number;
  evidence_json: EvidenceRef;
  evidence_available_at: string | Date;
  [key: string]: unknown;
}

interface OverrideRow {
  item_id: string;
  value_json: ChecklistItemValue;
  note: string | null;
  updated_at: string | Date;
  [key: string]: unknown;
}

interface FlagResolutionRow {
  flag_id: string;
  note: string | null;
  [key: string]: unknown;
}

interface JobRow {
  id: string;
  source_id: string | null;
  status: "queued" | "running" | "done" | "failed";
  last_error: string | null;
  [key: string]: unknown;
}

export interface VisitPhotoStatus {
  photoId: string;
  captureId: string | null;
  filename: string;
  mimeType: string;
  status: "queued" | "running" | "done" | "failed";
  jobId: string | null;
  lastError: string | null;
  url: string;
  analysis: PhotoAnalysis | null;
}

/** Fetch a visit owned by userId; throws 404 for unknown or others' visits. */
export async function getOwnedVisit(db: Pick<Db, "query">, visitId: string, userId: string): Promise<VisitRow> {
  const { rows } = await db.query<VisitRow>(
    `SELECT id, checklist_type, checklist_name, checklist_json, created_by, created_at
     FROM visits
     WHERE id = $1 AND created_by = $2`,
    [visitId, userId],
  );
  if (!rows[0]) throw notFound("Visit not found");
  return rows[0];
}

function latestJobsBySource(jobs: JobRow[]): Map<string, JobRow> {
  // Jobs are ordered by id ASC; later rows overwrite earlier ones so we get the latest job per source_id.
  const map = new Map<string, JobRow>();
  for (const job of jobs) {
    if (job.source_id) map.set(job.source_id, job);
  }
  return map;
}

function effectivePhotoStatus(
  photo: Pick<PhotoRow, "status">,
  latestJob: JobRow | undefined,
): "queued" | "running" | "done" | "failed" {
  if (latestJob) return latestJob.status;
  // Fallback only for photos without an associated job row.
  return photo.status === "processing" ? "running" : photo.status;
}

function deriveProcessingStatus(
  latestStatuses: Array<"queued" | "running" | "done" | "failed">,
): SiteVisitCopilotResponse["processingStatus"] {
  if (latestStatuses.some((s) => s === "queued" || s === "running")) {
    return "processing";
  }
  if (latestStatuses.some((s) => s === "failed")) {
    return "failed";
  }
  if (latestStatuses.length > 0) {
    return "completed";
  }
  return "queued";
}

function toTimestampMs(val: string | Date): number {
  return val instanceof Date ? val.getTime() : Date.parse(val);
}

function normalizeValueForComparison(val: ChecklistItemValue): unknown {
  if (Array.isArray(val)) {
    return [...new Set(val.map((v) => v.trim()))].sort();
  }
  if (typeof val === "string") {
    return val.trim();
  }
  return val;
}

function valuesDiffer(a: ChecklistItemValue, b: ChecklistItemValue): boolean {
  return (
    JSON.stringify(normalizeValueForComparison(a)) !==
    JSON.stringify(normalizeValueForComparison(b))
  );
}

/** List all photos for an owned visit with live per-photo job status and owner-scoped file URL. */
export async function listVisitPhotos(
  db: Pick<Db, "query">,
  visitId: string,
  userId: string,
): Promise<VisitPhotoStatus[]> {
  await getOwnedVisit(db, visitId, userId);

  const [photoRes, jobRes] = await Promise.all([
    db.query<PhotoRow>(
      `SELECT id, capture_id, filename, mime_type, storage_path, analysis_json, status, created_at
       FROM photos
       WHERE visit_id = $1
       ORDER BY created_at, id`,
      [visitId],
    ),
    db.query<JobRow>(
      `SELECT id::text AS id, source_id, status, last_error
       FROM jobs
       WHERE visit_id = $1
       ORDER BY id ASC`,
      [visitId],
    ),
  ]);

  const bySource = latestJobsBySource(jobRes.rows);
  return photoRes.rows.map((p) => {
    const job = bySource.get(p.id);
    const status = effectivePhotoStatus(p, job);
    return {
      photoId: p.id,
      captureId: p.capture_id,
      filename: p.filename,
      mimeType: p.mime_type,
      status,
      jobId: job?.id ?? null,
      lastError: status === "failed" ? USER_PHOTO_FAILURE_MESSAGE : null,
      url: `/api/visits/${visitId}/photos/${p.id}/file`,
      analysis: status === "done" ? p.analysis_json : null,
    };
  });
}

/**
 * Rebuilds SiteVisitCopilotResponse deterministically on read from stored photos,
 * facts, overrides, flag resolutions, and job states (jobs are the source of truth).
 */
export async function buildVisitResponse(
  db: Pick<Db, "query">,
  visitId: string,
  userId: string,
): Promise<SiteVisitCopilotResponse> {
  const started = Date.now();
  const visit = await getOwnedVisit(db, visitId, userId);

  const [photoRes, factRes, overrideRes, resolutionRes, jobRes] = await Promise.all([
    db.query<PhotoRow>(
      `SELECT id, capture_id, filename, mime_type, storage_path, analysis_json, status, created_at
       FROM photos
       WHERE visit_id = $1
       ORDER BY created_at, id`,
      [visitId],
    ),
    db.query<FactRow>(
      `SELECT f.source_type, f.source_id, f.item_id, f.field_hint, f.value_json,
              f.display_value_json, f.confidence, f.evidence_json,
              COALESCE(p.analyzed_at, tc.created_at, f.created_at) AS evidence_available_at
       FROM facts f
       LEFT JOIN photos p ON f.source_type = 'photo' AND p.id = f.source_id
       LEFT JOIN transcript_chunks tc ON f.source_type IN ('transcript', 'note', 'voice_note') AND tc.id = f.source_id
       WHERE f.visit_id = $1
       ORDER BY f.id`,
      [visitId],
    ),
    db.query<OverrideRow>(
      `SELECT item_id, value_json, note, updated_at FROM overrides WHERE visit_id = $1`,
      [visitId],
    ),
    db.query<FlagResolutionRow>(
      `SELECT flag_id, note FROM flag_resolutions WHERE visit_id = $1`,
      [visitId],
    ),
    db.query<JobRow>(
      `SELECT id::text AS id, source_id, status, last_error
       FROM jobs
       WHERE visit_id = $1
       ORDER BY id ASC`,
      [visitId],
    ),
  ]);

  const bySource = latestJobsBySource(jobRes.rows);
  const photosByFile: Record<string, PhotoAnalysis> = {};
  const failedPhotos: Array<{ id: string; filename: string }> = [];
  const effectiveStatuses: Array<"queued" | "running" | "done" | "failed"> = [];

  for (const row of photoRes.rows) {
    const job = bySource.get(row.id);
    const status = effectivePhotoStatus(row, job);
    effectiveStatuses.push(status);

    if (status === "done" && row.analysis_json) {
      photosByFile[row.filename] = row.analysis_json;
    } else if (status === "failed") {
      failedPhotos.push({ id: row.id, filename: row.filename });
      photosByFile[row.filename] = {
        file: row.filename,
        qualityOk: false,
        qualityIssues: [],
        assignedItemId: null,
        assignedPartId: null,
        detectedCategory: "processing_failed",
        observations: [USER_PHOTO_FAILURE_MESSAGE],
        hazardsDetected: [],
        confidence: 0,
      };
    }
  }

  // Include non-photo visit jobs (e.g. transcript/note jobs) in overall processingStatus.
  const photoIds = new Set(photoRes.rows.map((p) => p.id));
  for (const [sourceId, job] of bySource) {
    if (!photoIds.has(sourceId)) {
      effectiveStatuses.push(job.status);
    }
  }
  for (const job of jobRes.rows) {
    if (!job.source_id) {
      effectiveStatuses.push(job.status);
    }
  }

  const facts: ExtractedFact[] = factRes.rows.map((r) => ({
    itemId: r.item_id ?? undefined,
    fieldHint: r.field_hint,
    value: r.value_json,
    displayValue: r.display_value_json ?? undefined,
    confidence: r.confidence,
    source: r.source_type === "note" ? "transcript" : r.source_type,
    evidence: r.evidence_json,
    evidenceRef: r.evidence_json as unknown as Record<string, unknown>,
  }));

  const overrides: Record<string, ChecklistItemValue> = {};
  const overrideNotes = new Map<string, string>();
  const overrideUpdatedAtMs = new Map<string, number>();
  for (const ov of overrideRes.rows) {
    overrides[ov.item_id] = ov.value_json;
    overrideUpdatedAtMs.set(ov.item_id, toTimestampMs(ov.updated_at));
    if (ov.note) overrideNotes.set(ov.item_id, ov.note);
  }

  const mappedItems = await mapFactsToChecklist({
    checklist: visit.checklist_json,
    facts,
    photos: photosByFile,
    llm: DETERMINISTIC_NOOP_LLM,
  });

  const decided = decideChecklist({
    items: mappedItems,
    photos: photosByFile,
    overrides,
  });

  for (const [itemId, note] of overrideNotes) {
    const item = decided.items[itemId];
    if (item) {
      decided.items[itemId] = { ...item, note };
    }
  }

  const rawFlags: PlannerFlag[] = evaluateOverlookedRules({
    items: decided.items,
    photos: photosByFile,
    facts,
  });

  // Only flag AI facts whose first analysis became visible AFTER the manual override
  // and disagrees with it:
  // - An in-flight photo captured before Save whose first analysis finishes after Save has
  //   analyzed_at > overrides.updated_at, so the unseen contradiction surfaces.
  // - Re-running an already-analyzed photo preserves its original analyzed_at via COALESCE,
  //   so re-runs never raise false contradictions.
  // - Keying the flag ID on the conflicting evidence fingerprint ensures new contradictions
  //   reopen review even if an earlier contradiction was resolved.
  for (const [itemId, overrideVal] of Object.entries(overrides)) {
    if (overrideVal === null) continue;
    const overrideTs = overrideUpdatedAtMs.get(itemId) ?? Number.POSITIVE_INFINITY;
    const newerConflictingFacts = factRes.rows.filter(
      (f) =>
        f.item_id === itemId &&
        toTimestampMs(f.evidence_available_at) > overrideTs &&
        valuesDiffer(f.value_json, overrideVal),
    );
    if (newerConflictingFacts.length === 0) continue;

    const itemTitle = decided.items[itemId]?.title ?? mappedItems[itemId]?.title ?? itemId;
    const latest = newerConflictingFacts[newerConflictingFacts.length - 1]!;
    const suggested = latest.display_value_json ?? latest.value_json;
    const suggestedText = Array.isArray(suggested) ? suggested.join(", ") : String(suggested);

    const fingerprintInput = newerConflictingFacts
      .map((f) => `${f.source_type}:${f.source_id}:${JSON.stringify(normalizeValueForComparison(f.value_json))}`)
      .sort()
      .join("|");
    const evidenceHash = createHash("sha256").update(fingerprintInput).digest("hex").slice(0, 8);

    rawFlags.push({
      id: `flag-override-contradiction-${itemId}-${evidenceHash}`,
      level: "medium",
      category: "conflict",
      title: `Newer AI evidence contradicts manual answer on "${itemTitle}"`,
      text: `Manual answer is locked, but newer evidence suggests "${suggestedText}".`,
      relatedItemIds: [itemId],
      evidence: newerConflictingFacts.map((f) => f.evidence_json),
      recommendedAction: "Review the newer evidence and confirm or update the manual answer.",
      resolved: false,
    });
  }

  for (const failed of failedPhotos) {
    rawFlags.push({
      id: `flag-processing-photo-${failed.id}`,
      level: "medium",
      category: "missing_info",
      title: `Photo "${failed.filename}" failed processing`,
      text: USER_PHOTO_FAILURE_MESSAGE,
      relatedItemIds: [],
      evidence: [{ type: "photo", file: failed.filename }],
      recommendedAction: "Tap Retry on the photo to analyze it again.",
      resolved: false,
    });
  }

  const resolutionsById = new Map(resolutionRes.rows.map((r) => [r.flag_id, r]));
  const flags: PlannerFlag[] = rawFlags.map((flag) => {
    const res = resolutionsById.get(flag.id);
    if (!res) return flag;
    return {
      ...flag,
      resolved: true,
      resolutionNote: res.note ?? flag.resolutionNote,
    };
  });

  const processingStatus = deriveProcessingStatus(effectiveStatuses);

  const highFlagsCount = flags.filter((f) => f.level === "high" && !f.resolved).length;
  const openConflictFlagsCount = flags.filter((f) => f.category === "conflict" && !f.resolved).length;
  const readyForQuote =
    processingStatus === "completed" &&
    highFlagsCount === 0 &&
    openConflictFlagsCount === 0 &&
    failedPhotos.length === 0 &&
    decided.summary.conflictCount === 0 &&
    Object.keys(photosByFile).length > 0 &&
    decided.summary.filledCount > 0;

  return {
    visitId: visit.id,
    checklistName: visit.checklist_name,
    checklistType: visit.checklist_type,
    processingStatus,
    summary: {
      ...decided.summary,
      highFlagsCount,
      readyForQuote,
    },
    photos: photosByFile,
    items: decided.items,
    flags,
    metadata: {
      pipelineVersion: "0.3.0-live",
      latencyMs: Date.now() - started,
      modelsUsed: [],
      partnerServicesUsed: [],
    },
  };
}
