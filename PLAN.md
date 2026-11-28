# PLAN: backend flow for Site Visit Copilot

## Data (migration `003_visits.sql`)
- **visits**: id uuid PK, checklist_type text NOT NULL, transcript jsonb NULL, transcript_version int NOT NULL DEFAULT 0,
  created_by text FK users, created_at. The transcript lives here so jobs only carry ids, not 2 MB payloads.
  The version makes a stale transcript job detectable.
- **photos**: id uuid PK, visit_id FK CASCADE, filename, path, mime CHECK (jpeg|png), size_bytes, analysis jsonb NULL
  (PhotoAnalysis: slot, quality, hazards), created_at. UNIQUE (visit_id, filename), because the contract keys
  photos and evidence by filename.
- **facts**: id bigserial, visit_id FK CASCADE, item_id text NOT NULL, value jsonb, source CHECK (photo|transcript),
  photo_id FK CASCADE NULL, evidence jsonb, confidence real CHECK 0–1, plus a CHECK that photo_id is set exactly when
  source = photo. INDEX (visit_id), because every GET reads all facts of a visit.
- **overrides**: id bigserial, visit_id FK, item_id, value jsonb, note text (≤1000), created_by, created_at.
  INDEX (visit_id, item_id, created_at DESC), because "latest wins" is `DISTINCT ON`. Rows are append-only,
  so history is kept.
- **flag_resolutions**: visit_id FK, flag_id text, note, created_by, created_at. PK (visit_id, flag_id), because
  resolving twice must stay one row.
- **jobs**: add visit_id uuid FK CASCADE and photo_id uuid FK CASCADE. INDEX (visit_id), because GET derives
  processingStatus from them.
- Photo files go to `./uploads/<visitId>/<photoId>.<ext>` (gitignored), because workers run on the same machine.

## Core logic
1. POST visit → row; checklist = `fixtures/reonic/checklist/checklist.example.en.json` (loaded once at startup).
2. POST transcript → one tx: save transcript, transcript_version + 1, enqueue `extract_transcript {visitId, version}`.
3. POST photos → multer writes the files → one tx: photo rows + one `analyze_photo {photoId}` job each.
   If the tx fails, the written files are deleted.
4. Worker `extract_transcript`: load visit → parseTranscriptFacts (Gemini; fake in tests) → map hints to item ids
   → one tx: `SELECT … FOR UPDATE` the visit; if the version is no longer current, drop the result (a newer
   transcript is in flight). Otherwise delete transcript facts and insert the new ones.
5. Worker `analyze_photo`: read file → analyzePhoto → one tx: save photos.analysis, delete this photo's facts,
   insert the new ones.
6. Failures: the LLM call happens before any delete, so a failed or timed-out attempt changes nothing. The queue
   retries with backoff (5 attempts), then marks the job `failed`. Zod-invalid LLM output or a missing file →
   PermanentError. Retries and swept re-runs are safe because step 4/5 replaces the facts. Each save also checks
   that the job's attempt still owns the lease, so a swept zombie can't write.
7. GET (no LLM): checklist template → one item per fillable item, then facts, then decide, then rules, then resolutions.
   - decide: no facts → missing (required ones also get a missing_info flag); photo and transcript values differ →
     conflict with both as evidence; the same source disagreeing → highest confidence wins; Signature → needs_human;
     the latest override wins.
   - processingStatus: no jobs → queued; any queued/running → processing; any failed → failed; else completed.
   - readyForQuote = no unresolved high flags.
8. New rules in rules.ts: HAK photo/info missing → high; "no hot water tank" fact → medium; boiler-room passage
   narrow → medium. Fact and hazard names are agreed in `shared/`.

## API (all behind `requireUser`; any signed-in user may use any visit, per TASK defaults)
- `POST /api/visits` {} → 201 {visitId}.
- `POST /api/visits/:id/transcript` {meetingName? ≤200, segments[1..5000] {timeSeconds ≥0, speaker ≤100, text ≤4000}}
  → 202. Body limit 2 MB → 413. Unknown visit → 404.
- `POST /api/visits/:id/photos` multipart `photos[]`, ≤20 files, ≤10 MB each, jpeg/png → 202 {photoIds}.
  Wrong type → 400, too big → 413, duplicate filename → 409, unknown visit → 404.
- `GET /api/visits/:id` → SiteVisitCopilotResponse; 404. The id is a zod uuid (a bad id → 404, not 500).
- `PATCH /api/visits/:id/items/:itemId` ItemOverrideRequest → 200 + full response. Unknown item → 404. A value that
  doesn't fit the item type or isn't a valid partId → 400. resolveFlagIds ≤50, each ≤200 chars.
- Logs: event + visitId/photoId/jobId only, never transcript text or image data.

## UI
None in this scope: the frontend belongs to Person 3 (README). I'll check by hand with curl and with tests.

## Tests
- Happy path: full flow with FakeLlmClient, and GET passes `SiteVisitCopilotResponseSchema`.
- Status: queued → processing → completed; a job that keeps failing → `failed`, and earlier facts are still there (failure test).
- Re-running a photo or transcript job leaves the same number of facts; an old transcript version is ignored.
- decide: missing, photo-vs-transcript conflict, override wins, raw facts kept; resolve → readyForQuote true.
- Access: anon → 401; ben can read anna's visit (shared by decision); unknown or bad visit id → 404.
- Forbidden role: a member on `/api/jobs` → 403 (the only role-gated route).
- Bad input: gif upload → 400, Radio value with an unknown partId → 400, empty segments → 400.
- Limit edges: exactly 10 MB → 202, 10 MB + 1 byte → 413; 20 files ok, 21 → 400.

## Slices
1. **Transcript end to end**: migration, POST visit/transcript, extract_transcript, GET with template items and quote
   evidence. Verify: route test. Covers: processingStatus rules, transcript re-run has no duplicates.
2. **Photos end to end**: multer, analyze_photo, GET photos and items. Verify: upload test + limit edges.
   Covers: non-jpeg/png → 400, photo re-run has no duplicates.
3. **decide + rules**: missing, conflict, the 3 new rules, readyForQuote. Verify: unit tests.
   Covers: missing never invented; conflict + flag with both as evidence.
4. **PATCH**: overrides + resolveFlagIds. Verify: route test of the TASK.md example (meter cabinet → ready).
   Covers: override wins and raw facts kept; resolveFlagIds → readyForQuote.
5. **Hardening + eval**: failure test, full-flow contract test, eval over the 3 transcripts. Verify: `npm test` and
   `npm run eval`. Covers: full-flow route test passes contract.schema.ts.

## Considered and rejected
- Calling mapFactsToChecklist (LLM) on GET — rejected: slow, costly and not repeatable on every poll. Mapping runs in the worker.
- In-memory orchestrator — rejected per TASK.md: each step is its own job.
- Photos as bytea in Postgres — rejected: 40 × 10 MB per visit is too much for Neon free tier. Disk is enough on one machine.
- Storing flags — rejected per TASK.md: computed on read.
- Allowing duplicate filenames — rejected: the contract keys photos by filename.

## Scope cuts (drop first)
1. Eval scoring: the Reonic transcripts have no expected answers, so the eval reports fill rate and flags only.
2. The boiler-room passage rule.
3. Validating PATCH values against partIds (keep the type check only).
