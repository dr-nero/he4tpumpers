# Real-Time Site Visit Copilot — Merged Plan

> Merged from [realtime-copilot-plan_agentG.md](realtime-copilot-plan_agentG.md) (base) and [realtime-capture-plan_agentD.md](realtime-capture-plan_agentD.md) (stability rules, replay metrics, field risks, guidance).
>
> **Goal:** Adapt the current batch pipeline (`photos + full transcript -> SiteVisitCopilotResponse`) into a **real-time, in-app copilot**. The installer captures photos, voice notes, text notes and (optionally) short videos during the visit and sees the checklist fill, quality warnings fire and missing/conflicting items update within seconds — before they leave the house.

Status: proposal. Nothing here is implemented yet.

---

## 0. Where we are today

| Area | Current state |
|---|---|
| Pipeline | [orchestrator.ts](../../src/pipeline/orchestrator.ts) `runVisitPipeline()` takes **all** photos + a **complete** transcript and returns one response. Kept for `evals/` and batch mode. |
| Mapper | [checklist_mapper.ts](../../src/pipeline/checklist_mapper.ts) `mapFactsToChecklist` is **already deterministic** (ignores `llm`), so rebuilding on every event is cheap. |
| Decide / rules | [decide.ts](../../src/integrations/decide.ts) + [rules.ts](../../src/integrations/rules.ts): pure, computed on read. |
| Audio | [gradium.ts](../../src/integrations/gradium.ts) `transcribeVoiceNote` exists as a stub (TODO). |
| Contract | [contract.schema.ts](../../shared/contract.schema.ts) already has `processingStatus`, `voice_note` evidence, photo quality issues, flags and `ItemOverrideRequestSchema`. |
| Backend flow | Not wired yet: [handlers.ts](../../src/jobs/handlers.ts) only has `example.sleep`; no `/api/visits` routes. |
| Evals | [run_eval.ts](../../evals/run_eval.ts) scores a **finished** visit. |

---

## 1. Core principles (unchanged)

- **LLM extracts, plain code decides.** Every input (photo, note, voice note, video keyframe, live tool call) only produces normalized `ExtractedFact`s and `PhotoAnalysis` records in Postgres. The model never sets a flag, a status or `readyForQuote`.
- **Deterministic state on read.** `mapFactsToChecklist` → `decideChecklist` → `evaluateOverlookedRules` builds the full `SiteVisitCopilotResponse` from all stored facts + overrides for that visit, after every finished job.
- **Overrides always win.** `PATCH /api/visits/:id/items/:itemId` stores an override that no later AI job overwrites, and raw facts are never deleted.
- **Idempotent jobs.** Each job deletes facts of its own `(source_type, source_id)` before inserting, with a `dedupeKey` per source.
- **Live checks vs. offline evals.** In-app: deterministic quality/conflict/missing/hazard rules run immediately. Offline: `evals/` benchmarks accuracy, extended with an incremental replay mode (§7).

---

## 2. Target user loop

```mermaid
sequenceDiagram
    participant U as Installer (Mobile/Web UI)
    participant API as Express API (src/server.ts)
    participant DB as Postgres (facts, photos, jobs)
    participant W as Workers (src/worker.ts)
    participant AI as Gemini 4 / Gradium STT

    U->>API: POST /api/visits (start visit)
    U->>API: GET /api/visits/:id/events (SSE stream)
    U->>API: POST /api/visits/:id/photos (snap meter cabinet)
    API->>DB: Save photo + enqueue analyze_photo job
    API-->>U: 202 Accepted { photoId, jobId }
    W->>DB: Claim job (FOR UPDATE SKIP LOCKED)
    W->>AI: analyzePhoto (gemini-4-hydrogen)
    AI-->>W: slot, quality, hazards, visual facts
    W->>DB: Replace this photo's facts, NOTIFY visit_updated
    API-->>U: SSE snapshot (rebuilt SiteVisitCopilotResponse)
    Note over U: Slot fills live; "Old screw-fuse cabinet (HIGH)"<br/>or "Blurry — retake now" appears within ~2–4 s
```

Experience:
1. Open a visit → checklist visible, all required items `missing`.
2. Snap a photo → slot + quality badge + visual items fill.
3. Hold-to-talk voice note or type a quick note → items fill with the verbatim quote.
4. A persistent **"Fix before leaving"** panel lists retakes, missing required photos, unanswered cost-impacting questions and open high flags.
5. Planner reviews and overrides later; nothing is lost.

---

## 3. Phase 1 — Incremental live copilot *(MVP, lowest risk)*

### 3.1 Database (`migrations/003_visits.sql`)
- `visits (id, checklist_type, checklist_json, created_by, created_at)`
- `photos (id, visit_id, filename, mime_type, storage_path, sha256, source: camera|video_frame, video_id null, frame_ts_ms null, analysis_json, status, created_at)`
- `transcript_chunks (id, visit_id, source_type: transcript|note|voice_note, filename, raw_text, segments_json, status, created_at)` — one table for full transcripts, typed notes and transcribed voice notes.
- `facts (id, visit_id, source_type, source_id, item_id, field_hint, value_json, display_value_json, confidence, evidence_json, created_at)` — index `(visit_id, source_type, source_id)`.
- `overrides (visit_id, item_id, value_json, note, updated_by, updated_at)` — PK `(visit_id, item_id)`.
- `flag_resolutions (visit_id, flag_id, note, resolved_by, resolved_at)` — PK `(visit_id, flag_id)`.
- `jobs`: add nullable `visit_id`, `source_id` for per-visit status.

Never edit an applied migration; later changes go in `004_…`.

### 3.2 API (`src/routes/visits.ts`, mounted at `/api/visits`)
Raise the JSON body limit to `2mb`. All routes use `requireUser`; another user's visit → 404.
- `POST /api/visits` → `201 { visitId }`.
- `POST /api/visits/:id/photos` (multer, JPEG/PNG, size-capped, 1..n) → one `analyze_photo` job per photo, `202 { photoIds, jobIds }`.
- `POST /api/visits/:id/notes` (`{ text, speaker?, timestampSeconds? }` or `{ segments }`) → `extract_transcript_chunk`, `202`.
- `POST /api/visits/:id/audio` (multer, WebM/MP4/WAV/M4A) → `transcribe_and_extract_audio`:
  1. `transcribeVoiceNote` (Gradium); fall back to Gemini audio if `GRADIUM_API_KEY` is unset.
  2. Save text in `transcript_chunks` with `source_type = 'voice_note'`.
  3. `parseTranscriptFacts` on that chunk; evidence `{ type: "voice_note", file, quote }`. Keep the strict verbatim-quote check.
- `GET /api/visits/:id` → load photos, facts, overrides, resolutions, job states → mapper → decide → rules → stability rules (§3.5) → response.
- `PATCH /api/visits/:id/items/:itemId` → `ItemOverrideRequestSchema`, upsert override + resolutions, emit update, return response.

All inputs validated with zod. Logs carry ids only — never transcript text, notes or audio.

### 3.3 Real-time push (SSE)
- `GET /api/visits/:id/events` (`text/event-stream`, heartbeat every 15 s).
- On job completion or `PATCH`: Postgres → `pg_notify('visit_updated', visitId)`; PGlite → in-process `EventEmitter`.
- Events:
  - `snapshot` — full rebuilt `SiteVisitCopilotResponse` (simple; a reconnecting client just gets the latest snapshot, so no event-replay table is needed for the MVP).
  - `alert` — immediate actionable items: retake, new high flag, new (settled) conflict.
  - `job_failed` — `{ jobId, kind, error }`.
- Fallback for the demo if SSE misbehaves: poll `GET /api/visits/:id` every 2 s.

### 3.4 Frontend (`frontend/`)
- **Capture bar:** camera (`<input type="file" accept="image/*" capture="environment">`, uploads on capture, spinner until the snapshot arrives), hold-to-talk voice note (`MediaRecorder`), quick text note.
- **"Fix before leaving" panel** (derived from existing flags, no extra LLM call), high first:
  - Retake: *"Meter photo has glare — retake"*.
  - Missing required photo: *"Take a photo of the HAK (house connection box)"*.
  - Unanswered cost question: *"Ask: main fuse rating?"*, *"Ask: is there a hot water tank?"*.
  - Open high flags: *"Old screw-fuse cabinet"*, *"Possible asbestos roof"*.
- **Live checklist tree:** items animate `missing` → `filled` / `conflict`; evidence (photo / quote) is clickable; inline override.
- **Recording consent:** explicit homeowner consent toggle before the first voice note in a visit.
- **Offline queue:** basements and attics have poor signal. Queue uploads in IndexedDB and retry; the server is safe to retry thanks to dedupe keys.

### 3.5 Stability rules for partial evidence
Live evidence is incomplete, so the rebuilt view must not flicker. Apply these deterministically on read:
- **Conflict settling:** a conflict is surfaced live (and as an `alert`) only when both sides have confidence ≥ threshold, or it has survived the next 2 evidence events. It is always shown in the final/planner view.
- **No flip-flop:** a later, lower-confidence fact does not replace an earlier higher-confidence value; it's attached as extra evidence instead.
- **Overrides lock** the item for the rest of the visit.
- **No premature `readyForQuote`:** stays false while any job for the visit is pending/running, on top of the existing rules.

---

## 4. Phase 2 — Short video walkthroughs *(stretch)*

10–30 s clips (boiler room walk, roof/yard pan):
- `POST /api/visits/:id/videos` (multer, MP4/WebM, size-capped).
- Recommended: keyframes every ~2 s (client-side `<canvas>` first, server-side `ffmpeg` later), dedupe near-identical frames (perceptual hash) → existing `analyze_photo` jobs with `source = video_frame`; audio track → Phase 1 audio job.
- Alternative: one Gemini multimodal call per clip writing normalized facts into the same `facts` table.

---

## 5. Phase 3 — Continuous live audio + video *(post-MVP)*

Hands-free "walk around talking to the copilot":
- **Transport:** WebSocket via the Gemini Live API, with an ephemeral token minted by Express (`GEMINI_API_KEY` never reaches the browser).
- **Inputs:** continuous mic audio + camera frames at ~1 fps.
- **Outputs:** spoken guidance (*"Step back and show the full roof slope"*, *"Open the HAK cover if safe so I can read the main fuse"*) and tool calls (`record_checklist_fact`, `flag_visual_hazard`, `save_keyframe_for_slot`) that write facts/photos and trigger `visit_updated`.
- **Guarantee:** the model still never sets `readyForQuote` or touches overrides; decide + rules + §3.5 remain the single source of truth.

---

## 6. Contract changes (small, backward-compatible)

The contract already covers almost everything. Additions:
1. Optional `summary.pendingSourcesCount` (or track in-flight uploads client-side from the `202`).
2. Optional `PhotoAnalysis.source`, `videoId`, `frameTsMs` (Phase 2).
3. SSE envelope:
   ```ts
   type VisitStreamEvent =
     | { type: "snapshot"; data: SiteVisitCopilotResponse }
     | { type: "alert"; level: "high" | "medium" | "low"; text: string; relatedItemIds: string[] }
     | { type: "job_failed"; jobId: string; kind: string; error: string };
   ```
Agree these with the frontend owner before building against them.

---

## 7. Testing & evaluation

### 7.1 Route & unit tests (`test/`, PGlite + `FakeLlmClient`)
- Incremental photo upload → job runs → `GET` passes `SiteVisitCopilotResponseSchema`.
- A second photo or note adds facts without wiping earlier ones; re-running a job doesn't duplicate facts.
- An override survives later uploads.
- SSE emits a `snapshot` when a worker completes a job.
- Stability rules: an unsettled conflict isn't alerted; a low-confidence later fact doesn't replace a high-confidence value.
- Another user's visit → 404 on every route.

### 7.2 Incremental replay eval (`evals/run_eval.ts --incremental`)
Turn each ground-truth visit in `fixtures/synthetic_visits/` into a timed event script (photos one by one, transcript in chunks, optional notes). Feed events through the job handlers and snapshot after each. Report:

| Metric | Meaning |
|---|---|
| Final accuracy | Must match batch mode (guard against regression from the current 96.9% live eval). |
| Time-to-correct-fill | Events / seconds until each item first holds the correct value. |
| Flip-flops | Value changes after the first correct fill. |
| Premature conflicts | Conflicts alerted live that are gone at the end. |
| Premature `readyForQuote` | Any step where it's true while high flags or conflicts are open. |
| Guidance recall | Share of truly missing required photos/questions surfaced before the last event. |
| Latency p50/p95 | Upload → snapshot, per source type, against §8. |

---

## 8. Latency budget (targets)

| User action | Time to UI update | Model / service |
|---|---|---|
| Snap & upload 1 photo | **2–4 s** | `gemini-4-hydrogen` (`thinking_level: "low"`) |
| Type a quick note | **1–2 s** | `gemini-4-hydrogen` (`thinking_level: "medium"`) |
| 15 s voice note | **2–5 s** | Gradium STT + `parseTranscriptFacts` |
| Override (`PATCH`) | **< 150 ms** | Postgres + deterministic decide/rules |

Cost controls: SHA-256 photo cache, frame dedupe, cheap model for live extraction.

---

## 9. Execution order

1. **Slice A:** `003_visits.sql` + `POST /api/visits`, `/photos`, `GET`, `PATCH` + `analyze_photo` handler. Polling UI is enough to demo.
2. **Slice B:** `/notes` + `extract_transcript_chunk` + SSE `/events` + stability rules (§3.5).
3. **Slice C:** wire Gradium (Gemini fallback) + `/audio` voice notes + consent toggle.
4. **Slice D:** frontend capture bar, SSE listener, "Fix before leaving" panel, offline upload queue.
5. **Slice E:** `--incremental` replay eval with the §7.2 metrics.
6. **Slice F (stretch):** video keyframes (Phase 2) or Gemini Live prototype (Phase 3).

---

## 10. Risks & open questions

- **Cost/latency** — one LLM call per photo / note / voice note; see cost controls in §8.
- **Connectivity on site** — offline queue (§3.4).
- **Consent & privacy** — recording consent in UI; never log user content.
- **Speaker attribution** — voice notes are usually the consultant; homeowner speech in live audio is less reliable, which affects certainty.
- **Open:** Gradium vs. Gemini for STT? Conflict-settling threshold value? Client vs. server keyframes?
