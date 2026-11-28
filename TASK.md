# TASK

## Goal
Make the backend flow work end to end for the planner: create visit → upload photos + transcript → workers run
the pipeline → GET returns exactly `SiteVisitCopilotResponse` (checklist, evidence, flags) → PATCH a field.

## Example
Anna creates a visit (201 {visitId}), posts `transcript-1.json` and uploads 3 photos, including
`13_meter_cabinet_old.jpg` (202 each). GET shows `processingStatus: "processing"`, then `"completed"`.
Items have quote/photo evidence. A high flag "Old meter cabinet" makes `readyForQuote: false`.
Anna PATCHes "Meter cabinet replacement needed?" and resolves the flag. The next GET shows `userOverridden: true`
and `readyForQuote: true`.

## Clarifications
- Main pain: the customer signs after the first visit; a second visit finding something (meter cabinet,
  asbestos, roof, cable route) changes the cost → disagreement, lost customers.
- Goal: a correct quote on the first visit. Flag cost-changing gaps before the contract is signed.
- Photo vs homeowner (from CONTEXT.md): "a photo usually beats a spoken guess, but a photo
  can also be misleading" → status "conflict", both shown as evidence.

## In scope
- Migration: visits, photos, facts, overrides (latest wins), flag_resolutions; jobs gets visit_id, photo_id.
- Routes: POST /api/visits, POST /:id/transcript (JSON, 2mb limit), POST /:id/photos (multer, jpeg/png, size limit),
  GET /:id, PATCH /:id/items/:itemId with {value, note?, resolveFlagIds?}.
- Job handlers: `extract_transcript` (one per visit) and `analyze_photo` (one per photo). Both save results to the DB.
- Re-running a job deletes that source's old facts first, then inserts them again.
- GET on read: facts + overrides → mapFactsToChecklist → decide → rules. processingStatus comes from job states.
- decide: missing = a required item has no fact; conflict = photo and transcript facts disagree.
- Rules still to add: HAK, boiler-room passage, no hot water tank → new tank.
- Tests with FakeLlmClient; eval script scores the 3 Reonic transcripts.

## Out of scope (decided not to do)
- In-memory `orchestrator.ts` for the API flow — reason: "Each step is its own job; the worker saves results to the DB."
- Storing flags — reason: "Flags are calculated on read, not stored."
- Writing analyzePhoto / parseTranscriptFacts — reason: "owned by the pipeline teammate"; tests use fakes.
- Rewriting jobs queue, LlmClient, decide.ts, rules.ts — reason: "Already works (reuse, don't rewrite)."

## Done when
- The full-flow route test passes with FakeLlmClient, and the GET response passes `contract.schema.ts`.
- processingStatus: no jobs → queued; any pending/running → processing; any failed after retries → failed; all done → completed.
- A required item with no fact is "missing" with no invented value.
- Photo and transcript disagreeing on one item → "conflict" + a flag with both as evidence.
- A PATCH override wins on the next GET; raw facts are still in the DB.
- resolveFlagIds marks those flags resolved; readyForQuote = no open high flags.
- Re-running a photo or transcript job doesn't duplicate facts.
- Uploading a non-jpeg/png file → 400.

## Open questions
- Confirm the required items list with a Reonic expert.

## My defaults (say out loud: "I'll assume X, okay?")
- Required items: use the checklist schema's required markers; if none, required = meter cabinet, roof, heating,
  heat pump location, HAK.
- Access: any signed-in user can see and edit any visit (no owner column).
- Rules: HAK = high, "no hot water tank → new tank" (from CONTEXT.md) = medium, boiler-room passage = medium.
  Nameplate is dropped.
- Checklist: one checklist, the example one in `fixtures/reonic/checklist/`.
- Transcript input: Reonic transcript JSON (segments with speaker + timestamp).
- Photo size limit: 10 MB per photo (the notes say "size limit" but give no number).
- Photo storage: local disk, path saved in photos.path.
- Auth: the existing dev `x-user-id` login.
- Flag ids are deterministic (e.g. `flag-meter-cabinet-<file>`), so a resolution still matches on the next GET.
- Uploading a new photo enqueues a new analyze_photo job; existing photos aren't reprocessed.
