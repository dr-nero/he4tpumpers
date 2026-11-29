# Partner evidence

One section per partner, limited to what the code in this repository shows. Curl examples use the endpoints in [API.md](API.md), run against `npm run dev` on port 3000; background jobs also need a worker (`npm run worker`, or `RUN_INLINE_WORKER=true` on the API). Without partner keys they return the keyless fallback. Create a visit first and use its `visitId` as `$VISIT`:

```bash
curl -X POST http://localhost:3000/api/visits -H "x-user-id: anna" -H "content-type: application/json" -d '{}'
```

## Gradium — voice notes to cited checklist facts
**User problem:** A Reonic consultant on a roof or in a cellar cannot type. Spoken details are lost unless they reach the checklist with their source.
**How we use it:** In `/onsite/` the consultant records a 24 kHz WAV note; `/app/?mode=live` can also post one. A background job streams it to Gradium speech-to-text with domain keywords (HAK, screw fuses, 14a). Gemini then extracts facts, stored with timestamped `voice_note` evidence that `/dashboard/` shows. Gradium TTS creates demo audio (`npm run demo:audio`).
**Where in the code:** `src/integrations/gradium.ts`, `src/pipeline/audio_transcribe.ts`, `src/routes/visit_sources.ts`, `src/visits/jobs.ts`, `src/routes/integrations.ts`, `copilot/app/integrations/gradium_voice.py`.
Endpoints: `POST /api/visits/:id/voice-notes`, `POST /api/integrations/gradium/transcribe`, `POST /api/integrations/gradium/synthesize`.
**Why it's core:** It is the first-choice speech-to-text for audio notes. Without its key, audio goes to Gemini; with neither key, an audio-only note yields no facts.
**Verify:** `test/gradium.test.ts`, `test/multisource.test.ts` (both use a local mock Gradium WebSocket server), `copilot/tests/test_copilot.py`.
```bash
curl -X POST http://localhost:3000/api/visits/$VISIT/voice-notes -H "x-user-id: anna" -F "audio=@note.wav;type=audio/wav"
```
**Limits:** No test calls the live Gradium API; the Node adapter sends audio as PCM without resampling or decoding compressed formats, and a Gradium error is retried by the job rather than falling back to Gemini.

## Google Gemini — reads photos, transcripts, voice notes and messages
**User problem:** After a visit, the planner must turn photos and a long conversation into Reonic's checklist and prove where each answer came from.
**How we use it:** Background jobs send each photo and transcript to Gemini through the `@google/genai` Interactions API (`store: false`, JSON schema output, default `gemini-4-hydrogen`). Transcript quotes are checked against the source text. Plain code, not Gemini, then fills the checklist and decides flags. Results appear in `/onsite/`, `/app/?mode=live` and `/dashboard/`.
**Where in the code:** `src/pipeline/llm_client.ts`, `src/pipeline/photo_triage.ts`, `src/pipeline/transcript_parser.ts`, `src/pipeline/audio_transcribe.ts` (fallback speech-to-text), `src/jobs/pipeline.ts`. Demo video: `media_demo/generate_refs.py`, `media_demo/generate_scenes.py`.
Endpoints: `POST /api/visits/:id/photos`, `/transcript`, `/transcript/segments`, `/voice-notes`, `/messages`.
**Why it's core:** It is the only fact extractor in the Node pipeline. Without its key, extraction jobs fail and planners fill items by hand.
**Verify:** `test/llm_client_gemini4.test.ts` (request shape), `test/photo_triage.test.ts`, `test/transcript_and_conflict.test.ts`. Live eval results: [EVAL.md](EVAL.md).
```bash
curl -X POST http://localhost:3000/api/visits/$VISIT/transcript -H "x-user-id: anna" -H "content-type: application/json" \
  -d '{"segments":[{"timeSeconds":3.2,"speaker":"Speaker 1","text":"The meter cabinet still has screw fuses."}]}'
```
**Limits:** Tests use fake model answers; `GEMINI_MODEL_REASONING` (`gemini-4-neon`) is configurable, but no pipeline step calls it today.

## Aikido — security scanning that led to hardening
**User problem:** Planners handle homeowners' addresses, phone numbers and house photos, and homeowners upload through a public link. That data must be protected.
**How we use it:** Aikido flagged that Express sent no security headers: commit `c90e822` is by `aikido-autofix[bot]` (branch `fix/aikido-security-sast-201990461-sdd2`), and the `helmet` fix on `main` is `9f90cf0`. The headers cover `/onsite/`, `/app/`, `/dashboard/` and the API. The code also labels the 2FA rate limiter as Aikido hardening.
**Where in the code:** `src/app.ts` (headers, limiter mount), `src/routes/rate_limit.ts`. Related hardening, not attributed to an Aikido finding: `src/routes/vonage_webhooks.ts` (timing-safe token), `src/routes/public_upload.ts` (hashed expiring tokens, quotas, magic bytes).
Endpoints: all responses; rate limit on `/api/auth/2fa/*`.
**Why it's core:** Without this work, responses would lack the security headers and 2FA endpoints could be called without limit.
**Verify:** `test/polish_partner_export.test.ts` (429 with `Retry-After`), `test/magic_upload.test.ts`. There is no test for the Aikido scan or the headers; check them with:
```bash
curl -si http://localhost:3000/health   # X-Content-Type-Options, X-Frame-Options, Strict-Transport-Security
```
**Limits:** Scans are connected outside the repo, so it contains no Aikido config, report or CI step; CSP is off because `/app/` and the upload page use inline scripts.

## ClickHouse — analytics history of visits and evals
**User problem:** A planner or team lead needs to see how a checklist changed over time and how visits perform overall, not only its current state.
**How we use it:** When a visit finishes processing, we write a `visit_runs` row and a `checklist_snapshots` version. Each human override or flag resolution adds a snapshot, and eval runs write `eval_scores`. The `/dashboard/` history view reads ROI and snapshots.
**Where in the code:** `src/integrations/clickhouse.ts`, `src/routes/analytics.ts`, `src/visits/jobs.ts`, `src/routes/visits.ts`, `evals/run_eval.ts`, `evals/clickhouse_schema.sql`, `scripts/init_clickhouse.ts`, `frontend/dashboard/src/components/HistoryView.jsx`, `copilot/app/integrations/clickhouse_store.py`.
Endpoints: `GET /api/analytics/summary`, `/roi`, `/visits/:visitId/snapshots`, `/evals`.
**Why it's core:** Without it, run history, checklist snapshots and eval history are unavailable. The audit ledger and override counts remain, because they live in Postgres.
**Verify:** `test/clickhouse.test.ts`, `test/polish_partner_export.test.ts` (both use a fake client).
```bash
curl http://localhost:3000/api/analytics/roi -H "x-user-id: anna"
```
**Limits:** Writes are best effort (a failed insert is logged, not retried), the EUR figures are fixed estimate bands from Postgres data, and no test uses a live ClickHouse server.

## Tavily — regulation sources behind planner flags
**User problem:** A planner who sees "old meter cabinet" or "possible asbestos roof" must check the German rule before quoting, and needs a source to show.
**How we use it:** After flags are computed, the `enrich_visit_flags` job searches for high and medium flags about meter cabinets (VDE-AR-N 4100), asbestos (TRGS 519) or the house connection (§ 14a EnWG). Results are cached in Postgres and attached as `external_rule` evidence, so `GET /api/visits/:id` never waits for Tavily. Users can also search from `/onsite/` ("Research norm") and `/dashboard/`.
**Where in the code:** `src/integrations/tavily.ts`, `src/visits/research_cache.ts`, `src/visits/build.ts`, `src/routes/research.ts`, `frontend/onsite/src/components/GuidancePanel.jsx`, `frontend/dashboard/src/components/CitationsMatrixView.jsx`, `copilot/app/integrations/tavily_search.py`.
Endpoints: `POST /api/research`, `GET /api/visits/:id` (cached citations).
**Why it's core:** Flags still fire without it, but without web sources; the planner has to look up the regulation.
**Verify:** `test/tavily.test.ts`, `test/polish_partner_export.test.ts` (both use a mocked `fetch`).
```bash
curl -X POST http://localhost:3000/api/research -H "x-user-id: anna" -H "content-type: application/json" \
  -d '{"query":"VDE-AR-N 4100 meter cabinet","maxResults":3,"includeAnswer":true}'
```
**Limits:** Automatic lookup covers only those three topics, and results are web search hits, not legal advice; no test calls the live API.

## Vonage — homeowner follow-up and 2FA login
**User problem:** Back in the office, the planner finds a photo missing (such as the house connection box) and would otherwise need another site visit.
**How we use it:** From `/onsite/` or `/dashboard/` the user sends an SMS or WhatsApp message with an expiring upload link. Uploaded photos go through photo analysis; a text reply is matched by phone number, stored as a visit message and queued for fact extraction. Vonage Verify provides 2FA login in `/onsite/`.
**Where in the code:** `src/integrations/vonage.ts`, `src/routes/public_upload.ts`, `src/routes/vonage_webhooks.ts`, `src/routes/auth.ts`, `src/routes/visits.ts`, `frontend/onsite/src/components/FollowUpSheet.jsx`, `frontend/dashboard/src/components/HandoffView.jsx`, `copilot/app/integrations/vonage_sms.py`.
Endpoints: `POST /api/visits/:id/request-missing-info`, `POST /api/visits/:id/upload-links`, `POST /api/integrations/vonage/missing-info`, `POST /webhooks/vonage/inbound`, `POST /api/auth/2fa/start`, `POST /api/auth/2fa/verify`.
**Why it's core:** Without it, staff must deliver the link and collect replies by hand, and 2FA falls back to a development mock (disabled in production).
**Verify:** `test/vonage.test.ts`, `test/whatsapp_reply.test.ts`, `test/magic_upload.test.ts` (closed loop from missing photo to ready for quote; Vonage is mocked).
```bash
curl -X POST http://localhost:3000/api/visits/$VISIT/request-missing-info -H "x-user-id: anna" -H "content-type: application/json" \
  -d '{"toPhoneNumber":"+491701234567"}'   # without Vonage keys: dry-run preview, nothing is sent
```
**Limits:** WhatsApp defaults to the Vonage sandbox (only numbers that joined it), the Node webhook takes text replies only, and no test calls the live API.
