import type {
  ChecklistItemValue,
  EvidenceRef,
  PhotoAnalysis,
  PhotoQualityIssue,
  PhotoRetake,
  SiteVisitCopilotResponse,
} from "../../shared/contract.types.js";
import type { Db } from "../db.js";
import { buildVisitResponse, resolveVisitChecklist } from "./build.js";
import { exampleChecklistRaw, type Checklist, type ConditionalAction, type FillableItem, type RawChecklist } from "./checklist.js";
import { computeLiveGuidance, type LiveGuidance } from "./guidance.js";
import { publicQuickCheck, retakeFor, type QuickCheck } from "./quickCheck.js";
import type { Transcript } from "./schemas.js";

type Q = Pick<Db, "query">;

export type VisitStatus = "capturing" | "review" | "finalized";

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

export interface AuditSignatureEntry {
  id: string;
  itemId: string;
  itemTitle: string;
  signerRole: "User" | "Customer";
  signerName: string;
  signatureData: string;
  signedBy: string;
  signedAt: string;
}

export interface AuditVoiceNoteEntry {
  id: string;
  filename: string;
  mime: string | null;
  transcriptText: string | null;
  segments: Array<{ timeSeconds: number; text: string }> | null;
  createdBy: string;
  createdAt: string;
}

export interface AuditMessageEntry {
  id: string;
  sourceType: "email" | "sms" | "whatsapp" | "note";
  sender: string | null;
  subject: string | null;
  body: string;
  createdBy: string;
  createdAt: string;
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
    | "flag_resolved"
    | "signed"
    | "voice_note_added"
    | "message_added";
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

export interface VisitLiveMetadata {
  visitId: string;
  checklistName: string;
  checklistType: string;
  customerName: string | null;
  siteAddress: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  projectTags: string[];
  status: VisitStatus;
  recordingConsent: boolean;
  consentRecordedAt: string | null;
  plannerNote: string | null;
  finalizedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  transcriptVersion: number;
}

export interface LivePendingPhoto {
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
  analyzed: boolean;
  quickCheck: { ok: boolean; problems: PhotoQualityIssue[]; message: string } | null;
  analysis: PhotoAnalysis | null;
  retake: PhotoRetake;
}

export interface LiveUploadLink {
  id: string;
  requestedInfo: string;
  maxFiles: number;
  filesUploaded: number;
  remainingFiles: number;
  expiresAt: string;
  toPhone: string | null;
  createdAt: string;
}

export interface LiveJobsSummary {
  queued: number;
  running: number;
  done: number;
  failed: number;
  recentFailed: Array<{
    id: string;
    kind: string;
    lastError: string | null;
    photoId: string | null;
    updatedAt: string;
  }>;
}

export interface LiveVisitSnapshot {
  visit: SiteVisitCopilotResponse;
  meta: VisitLiveMetadata;
  checklist: SerializedChecklist;
  pendingPhotos: LivePendingPhoto[];
  transcript: {
    meetingName?: string;
    segments: Array<{ segmentIndex: number; timeSeconds: number; speaker: string; text: string }>;
  } | null;
  voiceNotes: AuditVoiceNoteEntry[];
  messages: AuditMessageEntry[];
  signatures: AuditSignatureEntry[];
  uploadLinks: LiveUploadLink[];
  jobs: LiveJobsSummary;
  guidance: LiveGuidance;
}

export interface VisitAuditResponse {
  visit: VisitLiveMetadata;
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
  signatures: AuditSignatureEntry[];
  voiceNotes: AuditVoiceNoteEntry[];
  messages: AuditMessageEntry[];
  timeline: AuditTimelineEvent[];
}

export interface VisitListItem {
  visitId: string;
  checklistName: string;
  checklistType: string;
  customerName: string | null;
  siteAddress: string | null;
  customerPhone: string | null;
  projectTags: string[];
  status: VisitStatus;
  recordingConsent: boolean;
  plannerNote: string | null;
  signatureCount: number;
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

function isoOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return iso(v);
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}

function normalizeStatus(raw: unknown): VisitStatus {
  if (raw === "review" || raw === "finalized") return raw;
  return "capturing";
}

function normalizeVoiceSegments(raw: unknown): Array<{ timeSeconds: number; text: string }> | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((s): s is { timeSeconds?: unknown; text?: unknown } => Boolean(s && typeof s === "object" && typeof (s as { text?: unknown }).text === "string"))
    .map((s) => ({
      timeSeconds: Math.max(0, Number(s.timeSeconds ?? 0)),
      text: String(s.text),
    }));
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
    customer_name: string | null;
    site_address: string | null;
    customer_phone: string | null;
    project_tags: unknown;
    status: string | null;
    recording_consent: boolean | null;
    planner_note: string | null;
    photo_count: number;
    override_count: number;
    resolved_flags_count: number;
    signature_count: number;
  }>(
    `SELECT v.id, v.checklist_type, v.transcript, v.transcript_version, v.created_by, v.created_at,
            v.customer_name, v.site_address, v.customer_phone, v.project_tags, v.status,
            v.recording_consent, v.planner_note,
            (SELECT count(*)::int FROM photos p WHERE p.visit_id = v.id) AS photo_count,
            (SELECT count(*)::int FROM overrides o WHERE o.visit_id = v.id) AS override_count,
            (SELECT count(*)::int FROM flag_resolutions fr WHERE fr.visit_id = v.id) AS resolved_flags_count,
            (SELECT count(*)::int FROM visit_signatures s WHERE s.visit_id = v.id) AS signature_count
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
        customerName: row.customer_name ?? null,
        siteAddress: row.site_address ?? null,
        customerPhone: row.customer_phone ?? null,
        projectTags: normalizeTags(row.project_tags),
        status: normalizeStatus(row.status),
        recordingConsent: Boolean(row.recording_consent),
        plannerNote: row.planner_note ?? null,
        signatureCount: Number(row.signature_count ?? 0),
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

type FullVisitRow = {
  id: string;
  checklist_type: string;
  checklist: RawChecklist | null;
  transcript: Transcript | null;
  transcript_version: number;
  created_by: string;
  created_at: Date | string;
  customer_name: string | null;
  site_address: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  project_tags: unknown;
  status: string | null;
  recording_consent: boolean | null;
  consent_recorded_at: Date | string | null;
  planner_note: string | null;
  finalized_at: Date | string | null;
  updated_at: Date | string | null;
};

function buildVisitMetadata(visit: FullVisitRow, checklist: Checklist): VisitLiveMetadata {
  return {
    visitId: visit.id,
    checklistName: visit.customer_name?.trim() || (visit.transcript?.meetingName ?? checklist.name ?? "Site Visit"),
    checklistType: visit.checklist_type,
    customerName: visit.customer_name ?? null,
    siteAddress: visit.site_address ?? null,
    customerPhone: visit.customer_phone ?? null,
    customerEmail: visit.customer_email ?? null,
    projectTags: normalizeTags(visit.project_tags),
    status: normalizeStatus(visit.status),
    recordingConsent: Boolean(visit.recording_consent),
    consentRecordedAt: isoOrNull(visit.consent_recorded_at),
    plannerNote: visit.planner_note ?? null,
    finalizedAt: isoOrNull(visit.finalized_at),
    createdBy: visit.created_by,
    createdAt: iso(visit.created_at),
    updatedAt: iso(visit.updated_at ?? visit.created_at),
    transcriptVersion: visit.transcript_version,
  };
}

function serializeTranscript(transcript: Transcript | null): VisitAuditResponse["transcript"] {
  if (!transcript || !Array.isArray(transcript.segments)) return null;
  return {
    ...(transcript.meetingName ? { meetingName: transcript.meetingName } : {}),
    segments: transcript.segments.map((s, segmentIndex) => ({
      segmentIndex,
      timeSeconds: s.timeSeconds,
      speaker: s.speaker,
      text: s.text,
    })),
  };
}

function jobLabel(kind: string): string {
  switch (kind) {
    case "analyze_photo":
      return "Photo triage";
    case "extract_transcript":
      return "Transcript extraction";
    case "process_voice_note":
      return "Voice note processing";
    case "extract_message":
      return "Message extraction";
    default:
      return kind.replace(/_/g, " ");
  }
}

export async function buildVisitAudit(q: Q, visitId: string, defaultChecklist: Checklist): Promise<VisitAuditResponse | null> {
  const v = await q.query<FullVisitRow>(
    `SELECT id, checklist_type, checklist, transcript, transcript_version, created_by, created_at,
            customer_name, site_address, customer_phone, customer_email, project_tags, status,
            recording_consent, consent_recorded_at, planner_note, finalized_at, updated_at
     FROM visits WHERE id = $1`,
    [visitId],
  );
  const visit = v.rows[0];
  if (!visit) return null;

  const rawChecklist = visit.checklist && Array.isArray(visit.checklist.blocks) ? visit.checklist : exampleChecklistRaw;
  const checklist = resolveVisitChecklist(visit.checklist, defaultChecklist);

  const [factRows, overrideRows, resRows, photoRows, jobRows, sigRows, voiceRows, msgRows] = await Promise.all([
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
    q.query<{
      id: string;
      item_id: string;
      signer_role: "User" | "Customer";
      signer_name: string;
      signature_data: string;
      signed_by: string;
      signed_at: Date | string;
    }>(
      `SELECT id, item_id, signer_role, signer_name, signature_data, signed_by, signed_at
       FROM visit_signatures
       WHERE visit_id = $1
       ORDER BY signed_at ASC`,
      [visitId],
    ),
    q.query<{
      id: string;
      filename: string;
      mime: string | null;
      transcript_text: string | null;
      segments: unknown;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT id, filename, mime, transcript_text, segments, created_by, created_at
       FROM visit_voice_notes
       WHERE visit_id = $1
       ORDER BY created_at ASC`,
      [visitId],
    ),
    q.query<{
      id: string;
      source_type: "email" | "sms" | "whatsapp" | "note";
      sender: string | null;
      subject: string | null;
      body: string;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT id, source_type, sender, subject, body, created_by, created_at
       FROM visit_messages
       WHERE visit_id = $1
       ORDER BY created_at ASC`,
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

  const signatures: AuditSignatureEntry[] = sigRows.rows.map((s) => ({
    id: s.id,
    itemId: s.item_id,
    itemTitle: checklist.byId.get(s.item_id)?.title ?? "Signature",
    signerRole: s.signer_role,
    signerName: s.signer_name,
    signatureData: s.signature_data,
    signedBy: s.signed_by,
    signedAt: iso(s.signed_at),
  }));

  const voiceNotes: AuditVoiceNoteEntry[] = voiceRows.rows.map((vn) => ({
    id: vn.id,
    filename: vn.filename,
    mime: vn.mime,
    transcriptText: vn.transcript_text,
    segments: normalizeVoiceSegments(vn.segments),
    createdBy: vn.created_by,
    createdAt: iso(vn.created_at),
  }));

  const messages: AuditMessageEntry[] = msgRows.rows.map((m) => ({
    id: m.id,
    sourceType: m.source_type,
    sender: m.sender,
    subject: m.subject,
    body: m.body,
    createdBy: m.created_by,
    createdAt: iso(m.created_at),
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

  for (const vn of voiceNotes) {
    timeline.push({
      id: `voice-${vn.id}`,
      at: vn.createdAt,
      kind: "voice_note_added",
      actor: vn.createdBy,
      actorKind: "human",
      title: `Voice note recorded: ${vn.filename}`,
      ...(vn.transcriptText ? { detail: vn.transcriptText.slice(0, 200) } : {}),
    });
  }

  for (const m of messages) {
    timeline.push({
      id: `msg-${m.id}`,
      at: m.createdAt,
      kind: "message_added",
      actor: m.sender || m.createdBy,
      actorKind: "human",
      title: m.subject ? `${m.sourceType.toUpperCase()}: ${m.subject}` : `Follow-up ${m.sourceType}`,
      detail: m.body.slice(0, 200),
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

  for (const s of signatures) {
    timeline.push({
      id: `sig-${s.id}`,
      at: s.signedAt,
      kind: "signed",
      actor: s.signedBy,
      actorKind: "human",
      title: `Signed (${s.signerRole === "Customer" ? "Homeowner" : "Consultant"}): ${s.signerName}`,
      detail: s.itemTitle,
      itemId: s.itemId,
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
        title: `${jobLabel(j.kind)} ${j.status}`,
        ...(j.lastError ? { detail: j.lastError } : {}),
      });
    }
  }

  timeline.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  return {
    visit: buildVisitMetadata(visit, checklist),
    checklist: serializeChecklist(rawChecklist),
    transcript: serializeTranscript(visit.transcript),
    facts,
    overrides,
    flagResolutions,
    photos,
    jobs,
    signatures,
    voiceNotes,
    messages,
    timeline,
  };
}

export async function buildLiveVisitSnapshot(
  q: Q,
  visitId: string,
  defaultChecklist: Checklist,
  models: string[],
): Promise<LiveVisitSnapshot | null> {
  const v = await q.query<FullVisitRow>(
    `SELECT id, checklist_type, checklist, transcript, transcript_version, created_by, created_at,
            customer_name, site_address, customer_phone, customer_email, project_tags, status,
            recording_consent, consent_recorded_at, planner_note, finalized_at, updated_at
     FROM visits WHERE id = $1`,
    [visitId],
  );
  const visitRow = v.rows[0];
  if (!visitRow) return null;

  const rawChecklist = visitRow.checklist && Array.isArray(visitRow.checklist.blocks) ? visitRow.checklist : exampleChecklistRaw;
  const checklist = resolveVisitChecklist(visitRow.checklist, defaultChecklist);
  const serializedChecklist = serializeChecklist(rawChecklist);

  const [visitResp, photoRows, voiceRows, msgRows, sigRows, uploadLinkRows, jobRows] = await Promise.all([
    buildVisitResponse(q, visitId, defaultChecklist, models, { enqueueResearch: false }),
    q.query<{
      id: string;
      filename: string;
      mime: string;
      size_bytes: number;
      created_at: Date | string;
      quick_check: QuickCheck | null;
      analysis: PhotoAnalysis | null;
    }>(
      `SELECT id, filename, mime, size_bytes, created_at, quick_check, analysis
       FROM photos
       WHERE visit_id = $1
       ORDER BY created_at ASC, filename ASC`,
      [visitId],
    ),
    q.query<{
      id: string;
      filename: string;
      mime: string | null;
      transcript_text: string | null;
      segments: unknown;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT id, filename, mime, transcript_text, segments, created_by, created_at
       FROM visit_voice_notes
       WHERE visit_id = $1
       ORDER BY created_at ASC`,
      [visitId],
    ),
    q.query<{
      id: string;
      source_type: "email" | "sms" | "whatsapp" | "note";
      sender: string | null;
      subject: string | null;
      body: string;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT id, source_type, sender, subject, body, created_by, created_at
       FROM visit_messages
       WHERE visit_id = $1
       ORDER BY created_at ASC`,
      [visitId],
    ),
    q.query<{
      id: string;
      item_id: string;
      signer_role: "User" | "Customer";
      signer_name: string;
      signature_data: string;
      signed_by: string;
      signed_at: Date | string;
    }>(
      `SELECT id, item_id, signer_role, signer_name, signature_data, signed_by, signed_at
       FROM visit_signatures
       WHERE visit_id = $1
       ORDER BY signed_at ASC`,
      [visitId],
    ),
    q.query<{
      id: string;
      requested_info: string;
      max_files: number;
      files_uploaded: number;
      expires_at: Date | string;
      to_phone: string | null;
      created_at: Date | string;
    }>(
      `SELECT id, requested_info, max_files, files_uploaded, expires_at, to_phone, created_at
       FROM visit_upload_tokens
       WHERE visit_id = $1 AND revoked = false AND expires_at > now()
       ORDER BY created_at DESC`,
      [visitId],
    ),
    q.query<{
      id: string | number;
      kind: string;
      status: string;
      last_error: string | null;
      photo_id: string | null;
      updated_at: Date | string;
    }>(
      `SELECT id, kind, status, last_error, photo_id, updated_at
       FROM jobs
       WHERE visit_id = $1
       ORDER BY updated_at DESC, id DESC`,
      [visitId],
    ),
  ]);

  if (!visitResp) return null;

  const pendingPhotos: LivePendingPhoto[] = photoRows.rows.map((row) => ({
    id: row.id,
    filename: row.filename,
    mime: row.mime,
    sizeBytes: Number(row.size_bytes),
    createdAt: iso(row.created_at),
    analyzed: row.analysis !== null,
    quickCheck: row.quick_check ? publicQuickCheck(row.quick_check) : null,
    analysis: row.analysis,
    retake: row.analysis
      ? retakeFor(row.analysis, row.quick_check)
      : row.quick_check
        ? { needed: !row.quick_check.ok, reasons: row.quick_check.problems, message: row.quick_check.message }
        : { needed: false, reasons: [], message: "" },
  }));

  const voiceNotes: AuditVoiceNoteEntry[] = voiceRows.rows.map((vn) => ({
    id: vn.id,
    filename: vn.filename,
    mime: vn.mime,
    transcriptText: vn.transcript_text,
    segments: normalizeVoiceSegments(vn.segments),
    createdBy: vn.created_by,
    createdAt: iso(vn.created_at),
  }));

  const messages: AuditMessageEntry[] = msgRows.rows.map((m) => ({
    id: m.id,
    sourceType: m.source_type,
    sender: m.sender,
    subject: m.subject,
    body: m.body,
    createdBy: m.created_by,
    createdAt: iso(m.created_at),
  }));

  const signatures: AuditSignatureEntry[] = sigRows.rows.map((s) => ({
    id: s.id,
    itemId: s.item_id,
    itemTitle: checklist.byId.get(s.item_id)?.title ?? "Signature",
    signerRole: s.signer_role,
    signerName: s.signer_name,
    signatureData: s.signature_data,
    signedBy: s.signed_by,
    signedAt: iso(s.signed_at),
  }));

  const uploadLinks: LiveUploadLink[] = uploadLinkRows.rows.map((row) => ({
    id: row.id,
    requestedInfo: row.requested_info,
    maxFiles: Number(row.max_files),
    filesUploaded: Number(row.files_uploaded),
    remainingFiles: Math.max(0, Number(row.max_files) - Number(row.files_uploaded)),
    expiresAt: iso(row.expires_at),
    toPhone: row.to_phone,
    createdAt: iso(row.created_at),
  }));

  let queued = 0;
  let running = 0;
  let done = 0;
  let failed = 0;
  const recentFailed: LiveJobsSummary["recentFailed"] = [];
  for (const j of jobRows.rows) {
    if (j.status === "queued") queued += 1;
    else if (j.status === "running") running += 1;
    else if (j.status === "done") done += 1;
    else if (j.status === "failed") {
      failed += 1;
      if (recentFailed.length < 10) {
        recentFailed.push({
          id: String(j.id),
          kind: j.kind,
          lastError: j.last_error,
          photoId: j.photo_id,
          updatedAt: iso(j.updated_at),
        });
      }
    }
  }

  const jobs: LiveJobsSummary = { queued, running, done, failed, recentFailed };
  const meta = buildVisitMetadata(visitRow, checklist);
  const guidance = computeLiveGuidance({
    checklist: serializedChecklist,
    response: visitResp,
    pendingPhotos,
    signatures,
  });

  return {
    visit: visitResp,
    meta,
    checklist: serializedChecklist,
    pendingPhotos,
    transcript: serializeTranscript(visitRow.transcript),
    voiceNotes,
    messages,
    signatures,
    uploadLinks,
    jobs,
    guidance,
  };
}
