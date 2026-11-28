# Real-Time Capture Plan (agentD)

Goal: turn the site visit copilot from a **post-visit batch upload** into a **live assistant** that fills the checklist *while* the consultant captures photos, video, audio and text on site — and tells them what is still missing before they leave.

Status: proposal. Nothing here is implemented yet.

---

## 1. Where we are today

| Area | Current behaviour |
|---|---|
| Pipeline | `src/pipeline/orchestrator.ts` `runVisitPipeline()` takes **all** photos + a **complete** transcript and returns one `SiteVisitCopilotResponse`. |
| Inputs | Photos (base64) and a finished `TranscriptInput { segments[] }`. No audio, video or free-text notes. |
| Backend flow | Planned in `notes.md` (visits, `extract_transcript`, `analyze_photo` jobs), not yet wired: `src/jobs/handlers.ts` only has `example.sleep`, no `/api/visits` routes. |
| UI | `public/index.html` + planned polling; frontend built against `shared/mock_response.json`. |
| Evals | `evals/run_eval.ts` scores a **finished** visit against ground truth. |

Pieces that already fit a live model and should be reused:
- `analyzePhoto` is per-photo and cache-keyed by content hash.
- Flags, `missing`, `conflict` and `readyForQuote` are **computed on read** (`decide.ts` + `rules.ts`), never stored.
- Overrides always win and never delete raw facts.
- Jobs queue with `FOR UPDATE SKIP LOCKED`, lease, retries, `dedupeKey`.

---

## 2. Target experience

1. Consultant opens a visit on their phone/tablet; the checklist is visible with all items `missing`.
2. They take a photo → within a few seconds it lands in its slot, gets a quality badge ("blurry — retake") and fills any visually observable items.
3. They talk with the homeowner (recording on) → items fill from quotes as the conversation goes; each shows the verbatim quote.
4. They type a quick note ("main fuse 35A per label") → item fills from the note.
5. A persistent **"Before you leave"** panel lists open high-cost flags and missing required photos/questions.
6. They tap **End visit** → a final, heavier reconciliation pass runs; the planner reviews.

---

## 3. Architecture

### 3.1 Visit = append-only evidence stream

A visit no longer has "one transcript". It accumulates **sources**, each processed independently:

| Source | Endpoint | Job kind | Dedupe key |
|---|---|---|---|
| Photo | `POST /api/visits/:id/photos` (one or many) | `analyze_photo` | `photo:<photoId>` |
| Audio chunk | `POST /api/visits/:id/audio-chunks` (seq, mime, bytes) | `transcribe_chunk` → `extract_segment_facts` | `audio:<visitId>:<seq>` |
| Text note | `POST /api/visits/:id/notes` | `extract_note_facts` | `note:<noteId>` |
| Video | `POST /api/visits/:id/videos` | `extract_video` → N × `analyze_photo` + audio path | `video:<videoId>` |
| Full transcript (legacy/batch) | `POST /api/visits/:id/transcript` | `extract_transcript` | `transcript:<visitId>` |

Each job deletes its own source's previous facts and re-inserts (idempotent, per CLAUDE.md), then emits a `visit_changed` event.

### 3.2 Data (new migration, e.g. `migrations/00N_live_sources.sql`)

- `visits` (id, checklist_type, status: `capturing | finalizing | done`, created_by, created_at)
- `photos` (id, visit_id, source: `camera | video_frame`, video_id null, frame_ts_ms null, path, sha256, slot, quality, hazards jsonb)
- `audio_chunks` (id, visit_id, seq, path, duration_ms, status)
- `transcript_segments` (id, visit_id, chunk_id null, seq, speaker, start_ms, end_ms, text)
- `notes` (id, visit_id, text, created_at)
- `facts` (id, visit_id, item_id, value jsonb, source: `photo | transcript | note`, source_id, evidence jsonb, confidence, created_at)
- `overrides`, `flag_resolutions` — as in `notes.md`
- `visit_events` (id bigserial, visit_id, kind, payload jsonb, created_at) — feed for SSE replay

Don't edit applied migrations; add a new one.

### 3.3 Audio path

1. Client records with `MediaRecorder` and uploads **15–30 s chunks** with a monotonic `seq`.
2. `transcribe_chunk`: Gemini audio (or Gradium adapter in `src/integrations/gradium.ts`) → `TranscriptSegment[]` with timestamps offset by chunk start; insert into `transcript_segments`. Pass `ctx.signal`.
3. `extract_segment_facts`: call `parseTranscriptFacts` on **only the new segments** plus a **context window** of the previous ~N segments (resolves "it", "that one"). Facts must quote only from the new segments (keeps the strict verbatim-quote check from `e38792f`).
4. Out-of-order chunks: process anyway; facts carry segment ids, so order only affects context quality. Optionally re-run extraction for chunk `n` when `n-1` arrives late.

### 3.4 Video path

- MVP: client-side keyframe sampling (1 frame / 2 s + scene-change) uploaded as photos with `source=video_frame`.
- Server-side alternative: `extract_video` job with ffmpeg → frames + audio track → reuse photo and audio paths.
- De-duplicate near-identical frames (perceptual hash) before `analyzePhoto` to control cost.

### 3.5 Text notes

- `extract_note_facts`: same extractor as transcripts with the note as a single `consultant` segment. Notes from the consultant get higher certainty than homeowner speech.

### 3.6 Live vs. final reconciliation

| Pass | When | What runs | Budget |
|---|---|---|---|
| **Live** | After every job | stored facts + overrides → deterministic `mapFactsToChecklist` (no LLM) → `decide` → `rules` | < 200 ms, no LLM |
| **Final** | "End visit" or idle > 60 s | Full mapper incl. LLM reconciliation, optional low-confidence visual zoom-in | seconds |

Action: split `mapFactsToChecklist` into a deterministic core (used live) and an LLM-assisted pass (used at finalize). Results of the final pass are stored as facts with `source=reconcile` so the live view stays consistent afterwards.

### 3.7 Pushing updates to the client

- `GET /api/visits/:id/stream` — Server-Sent Events, `requireUser`, 404 for others' visits.
- Events: `photo_analyzed`, `item_changed {itemId, status, value, evidence}`, `flag_raised`, `flag_cleared`, `job_failed`, `processing {pending}`.
- Implementation: after each job commits, compute the response, diff against the last snapshot for that visit, write diffs to `visit_events`, `NOTIFY visit_<id>`. API process `LISTEN`s and fans out. With PGlite (single process / inline worker) use an in-process `EventEmitter` instead.
- Client reconnects with `Last-Event-ID` → replay from `visit_events`.
- Fallback for the demo: poll `GET /api/visits/:id` every 2 s.

### 3.8 Live guidance ("Before you leave")

Derived on read from existing flags, no new LLM calls:
- Missing **required photos** (HAK, meter cabinet, nameplate, roof) → "Take a photo of …".
- Poor-quality photos → "Retake: glare on meter cabinet".
- Missing cost-impacting questions → "Ask: main fuse rating?", "Ask: is there a hot water tank?".
- Open high flags (asbestos, screw-fuse cabinet) → shown first.

### 3.9 Stability rules for partial evidence

Live data is incomplete, so avoid noise:
- **Conflict settling:** a conflict is only *shown* live once both sides have confidence ≥ threshold or it has persisted across 2 subsequent events; always shown at finalize.
- **No flip-flop:** an item filled at high confidence isn't replaced by a lower-confidence later fact; the newer one is added as extra evidence.
- **Overrides lock** an item for the rest of the visit.

---

## 4. Evals for the real-time mode

Extend `evals/` with a **replay harness**:
- Convert each ground-truth visit in `fixtures/synthetic_visits/` into a timed event script (photos + transcript segments in chunks + optional notes).
- Feed events one by one through the job handlers (FakeLlm for CI, live Gemini for scorecards) and snapshot the checklist after each.
- New metrics, alongside current accuracy:
  - **Final accuracy** — must match batch mode (regression guard vs. the 96.9% live eval).
  - **Time-to-correct-fill** per item (in events and seconds).
  - **Flip-flop count** — value changes after first correct fill.
  - **Premature conflicts** — conflicts shown live that are gone at finalize.
  - **Guidance recall** — share of truly missing required photos/questions surfaced before the last event.
  - **Latency** — p50/p95 from upload to `item_changed` event.

---

## 5. Delivery slices (vertical, in order)

1. **Photo-at-a-time + polling.** Wire `/api/visits`, `analyze_photo` handler, GET-on-read. Upload one photo → checklist updates. *(Mostly the existing notes.md plan.)*
2. **SSE stream.** `visit_events`, diffing, `/stream`, EventEmitter for PGlite, LISTEN/NOTIFY for Postgres.
3. **Text notes.** `/notes` + `extract_note_facts`.
4. **Deterministic live mapper + "End visit" final pass.**
5. **Live guidance panel** in the UI.
6. **Audio chunks.** Client recorder, `transcribe_chunk`, incremental `extract_segment_facts` with context window.
7. **Replay eval harness** + new metrics in the scorecard.
8. **Video keyframes** (client-side sampling first).

Each slice ships with route tests using `setup()` / FakeLlm and keeps the response valid against `shared/contract.schema.ts`.

---

## 6. Contract changes (`shared/`)

- `processingStatus`: add `"capturing"` (visit open, evidence still arriving) alongside `queued | processing | completed | failed`.
- `Evidence`: add `type: "note"` and, for transcript evidence from audio, `startMs` / `endMs`.
- `PhotoAnalysis`: optional `source`, `videoId`, `frameTsMs`.
- New `LiveEvent` union type for the SSE payloads.
- Optional `guidance: GuidanceItem[]` on the response (or derive client-side from flags).

Coordinate with the frontend owner before changing — the contract is shared.

---

## 7. Risks & open questions

- **Cost/latency:** every photo and audio chunk is an LLM call. Mitigate with hash cache, frame dedupe, cheap model for live, bigger model only at finalize.
- **Connectivity on site:** basements/attics have poor signal. Client should queue uploads locally (IndexedDB) and retry; server is already idempotent via dedupe keys.
- **Consent/privacy:** recording homeowners needs explicit consent in the UI; never log transcript content (CLAUDE.md logging rule).
- **Speaker attribution** from raw audio is weaker than in the provided transcripts — homeowner vs. consultant matters for certainty.
- **Open:** Gemini audio vs. Gradium for transcription? Client vs. server keyframe extraction? SSE vs. polling for the hackathon demo?
