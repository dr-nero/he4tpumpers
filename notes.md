# Site Visit Copilot (Reonic track): notes

## Task (from the brief)
Build an AI copilot that takes the photos and conversation from a home visit and fills out the
installer's checklist, with evidence for every answer, and flags what's missing, conflicting or
easy to overlook.

- In: unsorted site visit photos, a meeting transcript (voice notes skipped), the checklist schema
- Out: filled checklist, photos sorted into slots, evidence per answer, flags (missing / conflicting / overlooked)
- Minimum: fill the example checklist with evidence; flag missing photos and info, conflicts and overlooked issues;
  correct a field or add a photo → checklist updates
- Judged on: technical depth (a pipeline, not one giant prompt), user fit, business impact, demo ("visibly right?")
- Given: checklist schema + examples, ~40 photos, example transcripts (see CONTEXT.md)

## Clarifications
- Main business pain: the customer signs a contract after the first visit. If a second visit finds
  something (meter cabinet, asbestos, roof, cable route), the final cost changes → disagreement, lost customers.
- Goal: a correct quote on the first visit. Flag cost-changing gaps before the contract is signed.
- Photo vs homeowner disagree: "A photo usually beats a spoken guess, but a photo can also be misleading
  or show only part of the picture" (CONTEXT.md §8). The example output marks it status "conflict" with
  both the quote and the photo as evidence, plus a note.
- Must-have fields and photos: not in CONTEXT.md — ask expert. (It only lists typical photos: roofs, roof tiles,
  meter cabinets, meters, house connection boxes, heating systems, heat pump locations, wall openings.)
- Overlooked rules (CONTEXT.md §8, still confirm with experts):
  - Old meter cabinet (wooden board, screw-in fuses, no free meter space) → often must be replaced before PV / heat pump.
  - Old corrugated fibre cement roof → may contain asbestos. Always flag.
  - Heat pump + wallbox → high current; main fuse rating in the house connection box matters (often behind a closed cover).
  - No hot water tank (combi boiler, instantaneous heater) → heat pump usually needs a new tank.
  - Narrow doors or steep stairs → heat pump indoor unit may not fit through.

## Decisions
- LLM extracts, plain code decides. The LLM never sets a flag.
- Never invent an answer: no evidence → "missing".
- Every flag has a cost impact (high / medium / low); sort high first.
- "Ready for quote" = no open high-cost flags.
- A user correction is an override and always wins.
- Flags are calculated on read, not stored.
- Photo jobs are idempotent: re-running a photo replaces its facts.
- API and worker are separate processes: src/server.ts (API) and src/worker.ts (claim loop). Run 2–3 workers with `npm run worker`. Jobs table with FOR UPDATE SKIP LOCKED, retries, lease + sweep.
- analyzePhoto and parseTranscriptFacts are owned by the pipeline teammate. I call them from job handlers
  and save their output. Agreed output shape lives in shared/. Until they're ready, tests use fakes
  that return fixed facts.

## Stack
Express 5 + TypeScript (starter), Postgres on Neon via DATABASE_URL (PGlite only in tests),
zod, own jobs table instead of pg-boss (claimNext with FOR UPDATE SKIP LOCKED, attempts + retries
with backoff, lease + sweepExpired), multer (photo uploads), Gemini behind an LlmClient interface
with a FakeLlm for tests, vitest + supertest, plain HTML in public/ with polling.

Partner tech (min 4): Gemini, Aikido (security scan, side prize), ClickHouse (event log), Vonage Verify (2FA login).
Backup: Tavily.

## Deadlines
- 20:00 Sat: slices 1–3
- Sun 11:00: slices 4–6 + partner tech
- Sun 12:00: README + 2-min video
- Sun 13:00: stop adding features
- Sun 14:00: submit (public repo, README, API docs, video)

## Backend scope (my part)

Goal: the full backend flow works end to end and returns exactly `SiteVisitCopilotResponse` from `shared/contract.types.ts`.
Flow: create visit → upload photos + transcript → workers run the pipeline → GET returns checklist with evidence and flags → PATCH a field.

### Already works (reuse, don't rewrite)
- jobs queue, worker, retries, lease + sweep (tested, 3 workers)
- `LlmClient` (Gemini) + `FakeLlmClient`
- `decide.ts`: overrides, counts, Signature → needs_human
- `rules.ts`: meter cabinet, asbestos, photo quality, conflict

### Decisions
- No in-memory `orchestrator.ts` for the API flow. Each step is its own job; the worker saves results to the DB.
  Keep the pure step functions so `evals/run_eval.ts` can call them directly.
- Job kinds: `extract_transcript` (one per visit), `analyze_photo` (one per photo: slot + quality + hazards + facts).
- Idempotent: re-running a job deletes that source's old facts first (by `photo_id` or transcript), then inserts.
- GET builds the response on read: stored facts + overrides → `mapFactsToChecklist` → `decide` → `rules`. Flags are not stored.
- `processingStatus` comes from job states: any pending/running → processing; any failed (after retries) → failed; all done → completed; none yet → queued.
- Missing = a required item has no fact from any source. Never invent a value.
- Conflict = photo fact and transcript fact disagree on the same item → flag, both shown as evidence.
- Overrides always win and never delete raw facts. `resolveFlagIds` stored in a flag_resolutions table.
- Raise the JSON body limit to 2mb (transcripts).

### Data (new migration)
- visits (id, checklist_type, created_at)
- photos (id, visit_id, filename, path, slot, quality, hazards jsonb)
- facts (id, visit_id, item_id, value jsonb, source: photo|transcript, photo_id null, evidence jsonb, confidence)
- overrides (visit_id, item_id, value jsonb, note, created_at) — latest wins
- flag_resolutions (visit_id, flag_id, created_at)
- jobs: add visit_id, photo_id

### API
- POST /api/visits → 201 {visitId}
- POST /api/visits/:id/transcript (JSON) → 202, enqueues extract_transcript
- POST /api/visits/:id/photos (multer, multiple, jpeg/png only, size limit) → 202, one analyze_photo job per photo
- GET /api/visits/:id → SiteVisitCopilotResponse (validated with contract.schema.ts in tests)
- PATCH /api/visits/:id/items/:itemId → ItemOverrideRequest {value, note?, resolveFlagIds?}

### Slices (vertical, in order)
1. Transcript end to end: migration + POST visit + POST transcript → job → parseTranscriptFacts (fake in tests) → facts saved → GET shows items with quote evidence.
2. Photos end to end: upload → analyze_photo job per photo, calls analyzePhoto (fake in tests) → slot, quality, hazards, facts with photo evidence → GET shows photos + items.
3. Missing + conflict in decide.ts → flags, readyForQuote.
4. PATCH override + resolveFlagIds → GET updates.
5. Remaining rules: HAK, boiler-room passage, nameplate.
6. Route tests with FakeLlmClient; eval script scores the 3 Reonic transcripts.

### Tests
- decide/rules unit tests (missing, conflict, override wins)
- route test: full flow with FakeLlmClient, response passes contract.schema.ts
- job re-run doesn't duplicate facts