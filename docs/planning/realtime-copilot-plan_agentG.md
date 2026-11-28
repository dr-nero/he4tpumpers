# Real-Time Site Visit Copilot — Adaptation Plan

> **Goal:** Adapt the current batch-oriented pipeline (`photos + full transcript -> SiteVisitCopilotResponse`) into a **real-time, in-app copilot** where an installer captures photos, voice notes, text notes, and (optionally) short videos during a live home visit and sees the checklist fill, quality warnings fire, and missing/conflicting items update immediately.

---

## 1. Core Architectural Principle (Unchanged)

Keep the existing separation of concerns intact:

- **LLM extracts, plain code decides:** Every real-time input (photo, text note, voice note, video keyframe, or live tool call) only extracts normalized `ExtractedFact`s and `PhotoAnalysis` records into Postgres.
- **Deterministic state on read:** `mapFactsToChecklist` → `decideChecklist` ([src/integrations/decide.ts](../../src/integrations/decide.ts)) → `evaluateOverlookedRules` ([src/integrations/rules.ts](../../src/integrations/rules.ts)) computes the full `SiteVisitCopilotResponse` from all facts + overrides currently stored for that visit.
- **Overrides always win:** Human edits in the UI (`PATCH /api/visits/:id/items/:itemId`) are persisted in `overrides` and never overwritten by subsequent AI jobs.
- **Live checks vs. offline evals:**
  - **In-app (real-time for the user):** Deterministic quality, conflict, missing-item, and cost-hazard rules (`decide.ts` + `rules.ts`) run immediately after each artifact finishes.
  - **Offline (for developers):** [evals/run_eval.ts](../../evals/run_eval.ts) benchmarks accuracy against ground-truth visits; can be extended with an incremental replay mode (see Section 6).

---

## 2. Target User Loop (In-App Experience)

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
    W->>DB: Upsert photo analysis + facts, NOTIFY visit_updated
    API-->>U: SSE event: updated SiteVisitCopilotResponse
    Note over U: Slot fills live; "Old screw-fuse cabinet (HIGH)"<br/>or "Blurry — retake now" banner appears within ~2–4s
```

---

## 3. Phased Adaptation Plan

### Phase 1 — Incremental Live Copilot *(Recommended MVP · Lowest Risk)*

Builds directly on the existing job queue, `analyzePhoto`, `parseTranscriptFacts`, `decideChecklist`, and `rules.ts`.

#### 1.1 Database Schema (`migrations/003_visits.sql`)
Add persistent tables so visits accumulate evidence incrementally across many requests:
- `visits (id, checklist_type, checklist_json, created_by, created_at)`
- `photos (id, visit_id, filename, mime_type, storage_path, analysis_json, status, created_at)`
- `transcript_chunks (id, visit_id, source_type, filename, raw_text, segments_json, status, created_at)` — supports full transcripts, incremental typed notes, and transcribed voice notes uniformly.
- `facts (id, visit_id, source_type, source_id, item_id, field_hint, value_json, display_value_json, confidence, evidence_json, created_at)` — indexed by `(visit_id, source_type, source_id)` so re-running any job idempotently replaces only that source's facts.
- `overrides (visit_id, item_id, value_json, note, updated_by, updated_at)` — primary key `(visit_id, item_id)`.
- `flag_resolutions (visit_id, flag_id, note, resolved_by, resolved_at)` — primary key `(visit_id, flag_id)`.
- Extend `jobs` with nullable `visit_id` and `source_id` columns for fast per-visit status queries.

#### 1.2 Incremental API Endpoints (`src/routes/visits.ts`)
Mount under `/api/visits` in [src/app.ts](../../src/app.ts) (raise JSON body limit to `2mb` for transcripts):
- `POST /api/visits` → creates a visit, returns `201 { visitId }`.
- `POST /api/visits/:id/photos` (`multer`, JPEG/PNG) → accepts 1 or more photos as the user snaps them; saves files and enqueues one `analyze_photo` job per photo (`202 Accepted`).
- `POST /api/visits/:id/notes` (JSON: `{ text, speaker?, timestampSeconds? }` or `{ segments }`) → appends a live text note or transcript chunk and enqueues `extract_transcript_chunk` (`202 Accepted`).
- `POST /api/visits/:id/audio` (`multer`, WebM/MP4/WAV/M4A voice note) → enqueues `transcribe_and_extract_audio`:
  1. Calls `transcribeVoiceNote` in [src/integrations/gradium.ts](../../src/integrations/gradium.ts) (wire Gradium STT API; fallback to Gemini audio transcription if `GRADIUM_API_KEY` is unset).
  2. Saves the resulting text into `transcript_chunks` with `source_type = 'voice_note'`.
  3. Runs `parseTranscriptFacts` on that chunk, tagging evidence as `{ type: "voice_note", file, quote }` (already supported in [shared/contract.schema.ts](../../shared/contract.schema.ts)).
- `GET /api/visits/:id` → loads stored `photos`, `facts`, `overrides`, `flag_resolutions`, and job states; runs `mapFactsToChecklist` → `decideChecklist` → `evaluateOverlookedRules`; applies `flag_resolutions`; returns `SiteVisitCopilotResponse`.
- `PATCH /api/visits/:id/items/:itemId` → validates with `ItemOverrideRequestSchema`, upserts `overrides` + `flag_resolutions`, emits update event, returns updated `SiteVisitCopilotResponse`.

#### 1.3 Real-Time Push via Server-Sent Events (SSE)
Replace polling with a lightweight SSE endpoint:
- `GET /api/visits/:id/events` (`Content-Type: text/event-stream`, heartbeat ping every 15s).
- When any worker finishes `analyze_photo`, `extract_transcript_chunk`, or `transcribe_and_extract_audio` (or on `PATCH`), publish a notification:
  - **Postgres (`DATABASE_URL` set):** `SELECT pg_notify('visit_updated', $1)` with `visitId`.
  - **PGlite (in-memory tests / single-process dev):** in-process Node `EventEmitter`.
- On notification, the API pushes:
  - `event: visit_update` with the fresh `SiteVisitCopilotResponse` (or a compact delta + summary).
  - `event: alert` for immediate actionable notifications (e.g., blurry photo retake, new `high` flag, new conflict).

#### 1.4 Frontend Live Copilot UX (`frontend/`)
- **Capture bar (always accessible):**
  - **Camera / Photo button** (`<input type="file" accept="image/*" capture="environment">`) — uploads immediately on capture and shows a per-photo spinner until SSE returns the slot & quality badge.
  - **Hold-to-talk / Voice note button** (`MediaRecorder` → `POST /api/visits/:id/audio`) — shows live transcript snippet once processed.
  - **Quick text note input** (`POST /api/visits/:id/notes`) — for jotting down homeowner answers on the fly.
- **Live Feedback Surfaces:**
  - **Actionable banner ("Fix before leaving"):** surfaces `photo_quality` issues (*"Meter photo has glare — retake"*) and `high` flags (*"Old screw-fuse cabinet detected"*, *"Missing HAK photo"*) in real time.
  - **Live checklist tree:** items animate from `missing` → `filled` / `conflict` as SSE updates arrive, with clickable photo/quote evidence and inline override controls.

---

### Phase 2 — Short Video Walkthroughs *(Medium Lift · Stretch)*

Allow installers to record 10–30s clips (e.g., walking through the boiler room or panning the roof/yard):
- `POST /api/visits/:id/videos` (`multer`, MP4/WebM, size-capped).
- **Recommended approach (reuses existing pipeline):**
  1. Extract keyframes every ~2 seconds (client-side `<canvas>` frames or server-side `ffmpeg`) and deduplicate near-identical frames.
  2. Extract audio track → run through the Phase 1 audio/STT job.
  3. Feed selected keyframes into existing `analyze_photo` jobs so all visual slot assignment, quality checks, and hazard rules work unchanged.
- **Alternative (single multimodal call):** Pass short clips directly to Gemini multimodal to extract both visual and spoken facts in one request, writing normalized `Fact`s into the same `facts` table.

---

### Phase 3 — Continuous Live Audio + Video Streaming *(High Lift · Post-MVP)*

For a hands-free "walk around while talking to the copilot" experience:
- **Transport:** Bidirectional WebSocket using the **Gemini Live API** (ephemeral auth token minted by Express so `GEMINI_API_KEY` never touches the browser).
- **Inputs:** Continuous microphone audio + sampled camera frames (~1 fps).
- **Outputs:**
  - **Spoken guidance:** Copilot proactively asks for missing evidence (*"Can you step back and show the full roof slope?"* or *"Open the HAK cover if safe so I can read the main fuse"*).
  - **Structured tool calls:** Declare function tools (`record_checklist_fact`, `flag_visual_hazard`, `save_keyframe_for_slot`) that write directly into Postgres `facts` / `photos` and trigger the same `visit_updated` SSE event.
- **Safety guarantee:** Even in live streaming mode, the model never sets `readyForQuote` or mutates human overrides — `decide.ts` and `rules.ts` remain the single deterministic source of truth.

---

## 4. Contract Compatibility & Minor Extensions

[shared/contract.schema.ts](../../shared/contract.schema.ts) already covers almost everything needed (`processingStatus`, `voice_note` evidence, `PhotoQualityIssueSchema`, `PlannerFlagSchema`, `ItemOverrideRequestSchema`). Only two optional, backwards-compatible additions are useful for live UX:

1. **Per-photo processing status (optional):** Allow UI to render in-flight uploads before `analyzePhoto` finishes (either tracked client-side from the `202` response or via an optional `pendingPhotosCount` in `summary`).
2. **SSE event envelope:**
   ```ts
   type VisitStreamEvent =
     | { type: "snapshot"; data: SiteVisitCopilotResponse }
     | { type: "job_failed"; jobId: string; kind: string; error: string };
   ```

---

## 5. Latency Budget (Target)

| User Action | Target Time to UI Update | Model / Service |
|---|---|---|
| Snap & upload 1 photo | **2–4 s** | `gemini-4-hydrogen` (`thinking_level: "low"`) |
| Type a quick text note | **1–2 s** | `gemini-4-hydrogen` (`thinking_level: "medium"`) |
| 15s voice note | **2–5 s** | Gradium STT + `parseTranscriptFacts` |
| Human override (`PATCH`) | **< 150 ms** | Pure Postgres + deterministic `decide.ts` / `rules.ts` |

---

## 6. Testing & Evaluation Strategy

1. **Unit & route tests (`test/` with PGlite + `FakeLlmClient`):**
   - Incremental photo upload → job runs → `GET /api/visits/:id` validates against `SiteVisitCopilotResponseSchema`.
   - Uploading a second photo or text note adds facts without wiping earlier facts; re-running a job is idempotent (no duplicate facts).
   - `PATCH` override persists across subsequent photo/note uploads.
   - SSE stream emits a `snapshot` event when a worker completes a job.
2. **Incremental eval replay (`evals/`):**
   - Add a `--incremental` mode to [evals/run_eval.ts](../../evals/run_eval.ts) that feeds a synthetic visit's photos one by one and transcript chunks incrementally, verifying:
     - Final score matches batch mode.
     - No premature `readyForQuote: true` while high flags or conflicts are still unresolved.
     - Per-step latency stays within the real-time budget.

---

## 7. Suggested Execution Order

1. **Slice A:** `migrations/003_visits.sql` + `POST /api/visits`, `POST /api/visits/:id/photos`, `GET /api/visits/:id`, `PATCH /api/visits/:id/items/:itemId` + `analyze_photo` job handler.
2. **Slice B:** `POST /api/visits/:id/notes` + `extract_transcript_chunk` job handler + `GET /api/visits/:id/events` (SSE).
3. **Slice C:** Wire [src/integrations/gradium.ts](../../src/integrations/gradium.ts) + `POST /api/visits/:id/audio` for live voice notes.
4. **Slice D:** Build live capture bar + SSE listener + instant retake/hazard banners in `frontend/`.
5. **Slice E (stretch):** Short video keyframe extraction (`Phase 2`) or Gemini Live API prototype (`Phase 3`).
