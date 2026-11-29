import type { ChecklistItemValue, EvidenceRef, PhotoAnalysis } from "../../shared/contract.types.js";
import type { Db } from "../db.js";
import { buildVisitResponse, resolveVisitChecklist } from "./build.js";
import { exampleChecklistRaw, type Checklist, type ConditionalAction, type FillableItem, type RawChecklist } from "./checklist.js";
import type { Transcript } from "./schemas.js";

type Q = Pick<Db, "query">;

export interface SerializedChecklistPart {
  id: string;
  label: string;
  description: string;
  required: boolean;
}

export interface SerializedChecklistItem {
  id: string;
  type: string;
  title: string;
  description: string;
  required: boolean;
  signingPersonType?: string;
  locksSegment?: boolean;
  parts: SerializedChecklistPart[];
  conditionalAction?: ConditionalAction;
}

export interface SerializedChecklistSegment {
  name: string;
  conditionalAction?: ConditionalAction;
  items: SerializedChecklistItem[];
}

export interface SerializedChecklistBlock {
  name: string;
  backgroundColor?: string;
  textColor?: string;
  conditionalAction?: ConditionalAction;
  segments: SerializedChecklistSegment[];
}

export interface SerializedChecklist {
  name: string;
  type: string;
  blocks: SerializedChecklistBlock[];
}

export interface AuditFactEntry {
  id: number;
  itemId: string;
  itemTitle: string;
  itemType: string;
  value: unknown;
  displayValue: string;
  source: "photo" | "transcript" | "voice_note";
  photoFilename: string | null;
  evidence: EvidenceRef[];
  confidence: number;
  createdAt: string;
}

export interface AuditOverrideEntry {
  id: number;
  itemId: string;
  itemTitle: string;
  itemType: string;
  value: unknown;
  displayValue: string;
  previousValue: unknown;
  previousDisplayValue: string | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AuditFlagResolutionEntry {
  flagId: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AuditPhotoEntry {
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
  analyzed: boolean;
}

export interface AuditJobEntry {
  id: string;
  kind: string;
  status: string;
  attempts: number;
  lastError: string | null;
  photoId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditTimelineEvent {
  id: string;
  at: string;
  kind:
    | "visit_created"
    | "photo_uploaded"
    | "job_completed"
    | "job_failed"
    | "fact_extracted"
    | "item_overridden"
    | "flag_resolved";
  actor: string;
  actorKind: "human" | "ai" | "system";
  title: string;
  detail?: string;
  itemId?: string;
  flagId?: string;
  photoFilename?: string;
  beforeDisplay?: string | null;
  afterDisplay?: string | null;
  evidence?: EvidenceRef[];
}

export interface VisitAuditResponse {
  visit: {
    visitId: string;
    checklistName: string;
    checklistType: string;
    createdBy: string;
    createdAt: string;
    transcriptVersion: number;
  };
  checklist: SerializedChecklist;
  transcript: {
    meetingName?: string;
    segments: Array<{ segmentIndex: number; timeSeconds: number; speaker: string; text: string }>;
  } | null;
  facts: AuditFactEntry[];
  overrides: AuditOverrideEntry[];
  flagResolutions: AuditFlagResolutionEntry[];
  photos: AuditPhotoEntry[];
  jobs: AuditJobEntry[];
  timeline: AuditTimelineEvent[];
}

export interface VisitListItem {
  visitId: string;
  checklistName: string;
  checklistType: string;
  createdBy: string;
  createdAt: string;
  transcriptVersion: number;
  processingStatus: "queued" | "processing" | "completed" | "failed";
  photoCount: number;
  segmentCount: number;
  overrideCount: number;
  resolvedFlagsCount: number;
  summary: {
    readyForQuote: boolean;
    completionRate: number;
    filledCount: number;
    missingCount: number;
    conflictCount: number;
    needsHumanCount: number;
    highFlagsCount: number;
  };
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return typeof v === "string" ? v : new Date().toISOString();
}

export function formatValueDisplay(item: FillableItem | undefined, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (!item) return typeof value === "string" ? value : JSON.stringify(value);
  const label = (id: string) => item.parts.find((p) => p.id === id)?.label ?? id;
  if (item.type === "Radio" && typeof value === "string") return label(value);
  if (item.type === "Checkbox" && Array.isArray(value)) {
    return value.length ? value.map((v) => label(String(v))).join(", ") : "—";
  }
  if (item.type === "Image" && typeof value === "object" && !Array.isArray(value)) {
    const files = Object.values(value as Record<string, string[]>).flat();
    return files.length ? `${files.length} photo${files.length === 1 ? "" : "s"} (${files.join(", ")})` : "No photos";
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

type RawItemExt = {
  id: string;
  type: string;
  title?: string;
  description?: string;
  required?: boolean;
  signingPersonType?: string;
  locksSegment?: boolean;
  parts?: Array<{ id: string; text?: string; title?: string; description?: string; required?: boolean }>;
  conditionalAction?: ConditionalAction;
};
type RawSegmentExt = { name?: string; conditionalAction?: ConditionalAction; items: RawItemExt[] };
type RawBlockExt = {
  name?: string;
  backgroundColor?: string;
  textColor?: string;
  conditionalAction?: ConditionalAction;
  segments: RawSegmentExt[];
};

export function serializeChecklist(raw: RawChecklist): SerializedChecklist {
  const blocks = (raw.blocks as unknown as RawBlockExt[]).map((b) => ({
    name: b.name ?? "Checklist",
    ...(b.backgroundColor ? { backgroundColor: b.backgroundColor } : {}),
    ...(b.textColor ? { textColor: b.textColor } : {}),
    ...(b.conditionalAction ? { conditionalAction: b.conditionalAction } : {}),
    segments: b.segments.map((s) => ({
      name: s.name ?? "Section",
      ...(s.conditionalAction ? { conditionalAction: s.conditionalAction } : {}),
      items: s.items.map((it) => ({
        id: it.id,
        type: it.type,
        title: it.title ?? "",
        description: it.description ?? "",
        required:
          it.type === "Checkbox" || it.type === "Image"
            ? (it.parts ?? []).some((p) => Boolean(p.required))
            : Boolean(it.required),
        ...(it.signingPersonType ? { signingPersonType: it.signingPersonType } : {}),
        ...(typeof it.locksSegment === "boolean" ? { locksSegment: it.locksSegment } : {}),
        parts: (it.parts ?? []).map((p) => ({
          id: p.id,
          label: p.text ?? p.title ?? p.id,
          description: p.description ?? "",
          required: Boolean(p.required),
        })),
        ...(it.conditionalAction ? { conditionalAction: it.conditionalAction } : {}),
      })),
    })),
  }));
  return {
    name: raw.name ?? "Site Visit Checklist",
    type: raw.type,
    blocks,
  };
}

export async function listVisits(q: Q, defaultChecklist: Checklist, models: string[], limit = 50): Promise<VisitListItem[]> {
  const { rows } = await q.query<{
    id: string;
    checklist_type: string;
    transcript: Transcript | null;
    transcript_version: number;
    created_by: string;
    created_at: Date | string;
    photo_count: number;
    override_count: number;
    resolved_flags_count: number;
  }>(
    `SELECT v.id, v.checklist_type, v.transcript, v.transcript_version, v.created_by, v.created_at,
            (SELECT count(*)::int FROM photos p WHERE p.visit_id = v.id) AS photo_count,
            (SELECT count(*)::int FROM overrides o WHERE o.visit_id = v.id) AS override_count,
            (SELECT count(*)::int FROM flag_resolutions fr WHERE fr.visit_id = v.id) AS resolved_flags_count
     FROM visits v
     ORDER BY v.created_at DESC
     LIMIT $1`,
    [Math.min(Math.max(limit, 1), 100)],
  );

  const built = await Promise.all(
    rows.map(async (row) => {
      const resp = await buildVisitResponse(q, row.id, defaultChecklist, models, { enqueueResearch: false });
      if (!resp) return null;
      return {
        visitId: row.id,
        checklistName: resp.checklistName,
        checklistType: row.checklist_type,
        createdBy: row.created_by,
        createdAt: iso(row.created_at),
        transcriptVersion: row.transcript_version,
        processingStatus: resp.processingStatus,
        photoCount: Number(row.photo_count ?? 0),
        segmentCount: row.transcript?.segments?.length ?? 0,
        overrideCount: Number(row.override_count ?? 0),
        resolvedFlagsCount: Number(row.resolved_flags_count ?? 0),
        summary: resp.summary,
      } satisfies VisitListItem;
    }),
  );
  return built.filter((x): x is VisitListItem => x !== null);
}

export async function buildVisitAudit(q: Q, visitId: string, defaultChecklist: Checklist): Promise<VisitAuditResponse | null> {
  const v = await q.query<{
    id: string;
    checklist_type: string;
    checklist: RawChecklist | null;
    transcript: Transcript | null;
    transcript_version: number;
    created_by: string;
    created_at: Date | string;
  }>(
    "SELECT id, checklist_type, checklist, transcript, transcript_version, created_by, created_at FROM visits WHERE id = $1",
    [visitId],
  );
  const visit = v.rows[0];
  if (!visit) return null;

  const rawChecklist = visit.checklist && Array.isArray(visit.checklist.blocks) ? visit.checklist : exampleChecklistRaw;
  const checklist = resolveVisitChecklist(visit.checklist, defaultChecklist);

  const [factRows, overrideRows, resRows, photoRows, jobRows] = await Promise.all([
    q.query<{
      id: number | string;
      item_id: string;
      value: unknown;
      source: "photo" | "transcript" | "voice_note";
      evidence: EvidenceRef[];
      confidence: number;
      created_at: Date | string;
      photo_filename: string | null;
    }>(
      `SELECT f.id, f.item_id, f.value, f.source, f.evidence, f.confidence, f.created_at, p.filename AS photo_filename
       FROM facts f
       LEFT JOIN photos p ON p.id = f.photo_id
       WHERE f.visit_id = $1
       ORDER BY f.created_at ASC, f.id ASC`,
      [visitId],
    ),
    q.query<{
      id: number | string;
      item_id: string;
      value: unknown;
      note: string | null;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT id, item_id, value, note, created_by, created_at
       FROM overrides
       WHERE visit_id = $1
       ORDER BY created_at ASC, id ASC`,
      [visitId],
    ),
    q.query<{
      flag_id: string;
      note: string | null;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT flag_id, note, created_by, created_at
       FROM flag_resolutions
       WHERE visit_id = $1
       ORDER BY created_at ASC`,
      [visitId],
    ),
    q.query<{
      id: string;
      filename: string;
      mime: string;
      size_bytes: number;
      created_at: Date | string;
      analysis: PhotoAnalysis | null;
    }>(
      `SELECT id, filename, mime, size_bytes, created_at, analysis
       FROM photos
       WHERE visit_id = $1
       ORDER BY created_at ASC, filename ASC`,
      [visitId],
    ),
    q.query<{
      id: string | number;
      kind: string;
      status: string;
      attempts: number;
      last_error: string | null;
      photo_id: string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT id, kind, status, attempts, last_error, photo_id, created_at, updated_at
       FROM jobs
       WHERE visit_id = $1
       ORDER BY created_at ASC, id ASC`,
      [visitId],
    ),
  ]);

  // Build baseline extracted value per item (for before -> after diff on first override)
  const baselineByItem = new Map<string, { value: ChecklistItemValue; display: string }>();
  for (const p of photoRows.rows) {
    const a = p.analysis;
    if (a?.assignedItemId && a.assignedPartId) {
      const item = checklist.byId.get(a.assignedItemId);
      if (item?.type === "Image") {
        const cur = (baselineByItem.get(item.id)?.value as Record<string, string[]> | undefined) ?? {};
        const next: Record<string, string[]> = { ...cur, [a.assignedPartId]: [...(cur[a.assignedPartId] ?? []), p.filename] };
        baselineByItem.set(item.id, { value: next, display: formatValueDisplay(item, next) });
      }
    }
  }
  const bestFactConf = new Map<string, number>();
  for (const f of factRows.rows) {
    const item = checklist.byId.get(f.item_id);
    const prevConf = bestFactConf.get(f.item_id) ?? -1;
    if (f.confidence >= prevConf) {
      bestFactConf.set(f.item_id, f.confidence);
      baselineByItem.set(f.item_id, {
        value: f.value as ChecklistItemValue,
        display: formatValueDisplay(item, f.value),
      });
    }
  }

  const facts: AuditFactEntry[] = factRows.rows.map((f) => {
    const item = checklist.byId.get(f.item_id);
    return {
      id: Number(f.id),
      itemId: f.item_id,
      itemTitle: item?.title ?? f.item_id,
      itemType: item?.type ?? "Freetext",
      value: f.value,
      displayValue: formatValueDisplay(item, f.value),
      source: f.source,
      photoFilename: f.photo_filename,
      evidence: Array.isArray(f.evidence) ? f.evidence : [],
      confidence: Number(f.confidence),
      createdAt: iso(f.created_at),
    };
  });

  const lastValueByItem = new Map<string, { value: unknown; display: string }>(
    [...baselineByItem.entries()].map(([k, v]) => [k, { value: v.value, display: v.display }]),
  );

  const overrides: AuditOverrideEntry[] = overrideRows.rows.map((o) => {
    const item = checklist.byId.get(o.item_id);
    const prev = lastValueByItem.get(o.item_id);
    const displayValue = formatValueDisplay(item, o.value);
    const entry: AuditOverrideEntry = {
      id: Number(o.id),
      itemId: o.item_id,
      itemTitle: item?.title ?? o.item_id,
      itemType: item?.type ?? "Freetext",
      value: o.value,
      displayValue,
      previousValue: prev?.value ?? null,
      previousDisplayValue: prev?.display ?? null,
      note: o.note,
      createdBy: o.created_by,
      createdAt: iso(o.created_at),
    };
    lastValueByItem.set(o.item_id, { value: o.value, display: displayValue });
    return entry;
  });

  const flagResolutions: AuditFlagResolutionEntry[] = resRows.rows.map((r) => ({
    flagId: r.flag_id,
    note: r.note,
    createdBy: r.created_by,
    createdAt: iso(r.created_at),
  }));

  const photos: AuditPhotoEntry[] = photoRows.rows.map((p) => ({
    id: p.id,
    filename: p.filename,
    mime: p.mime,
    sizeBytes: Number(p.size_bytes),
    createdAt: iso(p.created_at),
    analyzed: p.analysis !== null,
  }));

  const jobs: AuditJobEntry[] = jobRows.rows.map((j) => ({
    id: String(j.id),
    kind: j.kind,
    status: j.status,
    attempts: Number(j.attempts),
    lastError: j.last_error,
    photoId: j.photo_id,
    createdAt: iso(j.created_at),
    updatedAt: iso(j.updated_at),
  }));

  // Unified audit timeline (newest first)
  const timeline: AuditTimelineEvent[] = [];
  timeline.push({
    id: `visit-${visit.id}`,
    at: iso(visit.created_at),
    kind: "visit_created",
    actor: visit.created_by,
    actorKind: "human",
    title: "Site visit dossier created",
    detail: `Template: ${rawChecklist.name ?? visit.checklist_type}`,
  });

  for (const p of photos) {
    timeline.push({
      id: `photo-${p.id}`,
      at: p.createdAt,
      kind: "photo_uploaded",
      actor: visit.created_by,
      actorKind: "human",
      title: `Photo uploaded: ${p.filename}`,
      detail: p.analyzed ? "Triaged and indexed by Gemini Vision" : "Queued for photo triage",
      photoFilename: p.filename,
    });
  }

  for (const f of facts) {
    timeline.push({
      id: `fact-${f.id}`,
      at: f.createdAt,
      kind: "fact_extracted",
      actor: f.source === "photo" ? "Gemini Vision" : f.source === "voice_note" ? "Gradium Voice AI" : "Gemini Transcript",
      actorKind: "ai",
      title: `Extracted "${f.itemTitle}"`,
      detail: `Confidence ${Math.round(f.confidence * 100)}% · Source: ${f.source.replace("_", " ")}`,
      itemId: f.itemId,
      ...(f.photoFilename ? { photoFilename: f.photoFilename } : {}),
      afterDisplay: f.displayValue,
      evidence: f.evidence,
    });
  }

  for (const o of overrides) {
    timeline.push({
      id: `override-${o.id}`,
      at: o.createdAt,
      kind: "item_overridden",
      actor: o.createdBy,
      actorKind: "human",
      title: `Updated "${o.itemTitle}"`,
      ...(o.note ? { detail: o.note } : {}),
      itemId: o.itemId,
      beforeDisplay: o.previousDisplayValue,
      afterDisplay: o.displayValue,
    });
  }

  for (const fr of flagResolutions) {
    timeline.push({
      id: `flag-${fr.flagId}`,
      at: fr.createdAt,
      kind: "flag_resolved",
      actor: fr.createdBy,
      actorKind: "human",
      title: `Resolved flag "${fr.flagId}"`,
      ...(fr.note ? { detail: fr.note } : {}),
      flagId: fr.flagId,
    });
  }

  for (const j of jobs) {
    if (j.status === "done" || j.status === "failed") {
      timeline.push({
        id: `job-${j.id}`,
        at: j.updatedAt,
        kind: j.status === "done" ? "job_completed" : "job_failed",
        actor: "Copilot Pipeline",
        actorKind: "system",
        title: `${j.kind === "analyze_photo" ? "Photo triage" : "Transcript extraction"} ${j.status}`,
        ...(j.lastError ? { detail: j.lastError } : {}),
      });
    }
  }

  timeline.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  return {
    visit: {
      visitId: visit.id,
      checklistName: visit.transcript?.meetingName ?? checklist.name ?? "Site Visit",
      checklistType: visit.checklist_type,
      createdBy: visit.created_by,
      createdAt: iso(visit.created_at),
      transcriptVersion: visit.transcript_version,
    },
    checklist: serializeChecklist(rawChecklist),
    transcript: visit.transcript
      ? {
          ...(visit.transcript.meetingName ? { meetingName: visit.transcript.meetingName } : {}),
          segments: visit.transcript.segments.map((s, segmentIndex) => ({
            segmentIndex,
            timeSeconds: s.timeSeconds,
            speaker: s.speaker,
            text: s.text,
          })),
        }
      : null,
    facts,
    overrides,
    flagResolutions,
    photos,
    jobs,
    timeline,
  };
}
