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
- Photo vs homeowner disagree: (fill in expert answer)
- Must-have fields and photos: (fill in from CONTEXT.md / experts)
- Overlooked rules from experts: (fill in, 3–5 concrete rules)

## Decisions
- LLM extracts, plain code decides. The LLM never sets a flag.
- Never invent an answer: no evidence → "missing".
- Every flag has a cost impact (high / medium / low); sort high first.
- "Ready for quote" = no open high-cost flags.
- A user correction is an override and always wins.
- Flags are calculated on read, not stored.
- Photo jobs are idempotent: re-running a photo replaces its facts.

## Pipeline
1. sortPhoto: Gemini vision → zod → slot + quality
2. extractFromPhoto: Gemini → zod → facts + photo id as evidence
3. extractFromTranscript: Gemini → zod → facts + quote as evidence
4. decide (plain code): per field → filled / conflict / missing; required slot empty → missing photo
5. rules (plain code): overlooked flags with cost impact
6. update: correction → override; new photo → rerun steps 1–2 for that photo, step 4 reruns on read

## Stack
Express 5 + TypeScript (starter), Postgres (PGlite locally), zod, pg-boss (jobs + retries), multer (uploads),
Gemini behind an `LlmClient` interface with a `FakeLlm` for tests, vitest + supertest, plain HTML + polling.

Partner tech (min 4): Gemini, Aikido (security scan, side prize), ClickHouse (event log), Vonage Verify (2FA login).
Backup: Tavily.

## Data
- visits (id, transcript, status)
- photos (id, visit_id, path, slot, quality)
- facts (visit_id, field, value, source: photo|transcript, evidence, confidence)
- overrides (visit_id, field, value, created_at)

## API
- POST /visits → 201
- POST /visits/:id/photos → 202 (one job per photo)
- GET /visits/:id → checklist + evidence + flags + processing status
- PATCH /visits/:id/fields/:field → override
- POST /auth/otp/start, POST /auth/otp/verify

## Slices (vertical, in order)
1. Transcript in → checklist with quotes on a simple page
2. Photos in → sorted into slots, facts with photo evidence
3. decide → missing + conflict flags
4. Overlooked rules with cost impact + "ready for quote"
5. Correct a field / add a photo → checklist updates
6. Eval script: run example visits, compare to expected, print a score
Then: Aikido, ClickHouse, Vonage 2FA.


## Deadlines
- 20:00 Sat: slices 1–3
- Sun 11:00: slices 4–6 + partner tech
- Sun 12:00: README + 2-min video
- Sun 13:00: stop adding features
- Sun 14:00: submit (public repo, README, API docs, video)