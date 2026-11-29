# Reonic Site Visit Copilot — HTTP API Reference

## Authentication, Sessions & Error Format

- **Protected routes (`/api/*` except `/api/auth/*`)** require an authenticated user:
  - **2FA Session Bearer Token**: `Authorization: Bearer <token>` (or `x-session-token: <token>`) issued by `POST /api/auth/2fa/verify`. Required when `AUTH_REQUIRE_2FA=true`.
  - **Dev Header Login**: `x-user-id: anna` (available when `AUTH_REQUIRE_2FA=false`, e.g. `anna`, `ben`, `admin`).
- **Public routes (`/health`, `/public/upload/*`, `/onsite`, `/app`, `/dashboard`)** do not require user authentication; homeowner upload routes are scoped to cryptographic single-visit tokens.
- **Standard Error Envelope**:
  ```json
  { "error": { "code": "bad_input", "message": "Invalid input", "issues": [] } }
  ```
  - `400` invalid input (`bad_input`, `bad_json`, `bad_value`, etc.)
  - `401` unauthenticated or missing 2FA (`unauthenticated`, `two_factor_required`)
  - `403` insufficient role (`forbidden`)
  - `404` unknown or malformed resource UUID (`not_found`)
  - `409` state conflict (`duplicate_filename`, etc.)
  - `413` payload or file too large (`too_large`, `too_many_segments`)
  - `429` rate limit exceeded (`rate_limited`, accompanied by `Retry-After` seconds header)
- **Async Processing Model**: Write endpoints persist input and enqueue background jobs in one transaction, returning `202 Accepted`. Poll `GET /api/visits/:id` until `processingStatus` reaches `completed` or `failed`.

---

## Endpoint Overview

### Core Visit Endpoints (`/api/visits`)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/visits` | List visits with readiness, photo, transcript, and override counts |
| `POST` | `/api/visits` | Create a site visit (default or custom checklist template, plus optional customer metadata) |
| `PATCH` | `/api/visits/:id` | Update live visit metadata (customer name, address, phone, tags, consent, planner note, status) |
| `GET` | `/api/visits/:id/live` | Combined live on-site state (visit response, metadata, photos, signatures, jobs, active upload links) |
| `GET` | `/api/visits/:id/events` | Server-Sent Events (SSE) stream of live extraction, photo triage, and job progress updates |
| `POST` | `/api/visits/:id/transcript` | Replace full meeting transcript and enqueue extraction |
| `POST` | `/api/visits/:id/transcript/segments` | Append live transcript chunk and coalesce queued extraction |
| `POST` | `/api/visits/:id/photos` | Upload 1–20 JPEG/PNG site photos and enqueue vision triage |
| `DELETE` | `/api/visits/:id/photos/:photoId` | Delete an uploaded photo and clean up its analysis/jobs |
| `POST` | `/api/visits/:id/voice-notes` | Upload consultant voice note (Gradium STT + fact extraction) |
| `POST` | `/api/visits/:id/messages` | Submit homeowner/installer text note or Q&A message for extraction |
| `PATCH` | `/api/visits/:id/items/:itemId` | Human-in-the-loop item override and/or risk flag resolution |
| `POST` / `DELETE` | `/api/visits/:id/flags/:flagId/resolve` | Directly resolve or reopen any planner risk flag |
| `POST` / `GET` / `DELETE` | `/api/visits/:id/signatures` | Capture, list, or delete persisted customer/consultant signatures |
| `POST` | `/api/visits/:id/retry-failed-jobs` | Re-enqueue failed extraction or photo triage jobs for the visit |
| `GET` | `/api/visits/:id/audit` | Full provenance ledger (checklist tree, transcript, raw facts, append-only override diffs, flag resolutions, signatures, timeline) |
| `GET` | `/api/visits/:id/photos/:filename/file` | Stream stored photo bytes with verified MIME type |
| `GET` | `/api/visits/:id` | Compute live `SiteVisitCopilotResponse` (`< 10 ms`, zero LLM/HTTP calls) |
| `GET` | `/api/visits/:id/export` | Export planner handoff report (`?format=json` or `?format=markdown`) |

Frontend entry points:
- `/` — Unified Reonic launchpad (links to Live On-Site Interview, Interactive Field Prototype, Post-Interview Dashboard, and live DB visits)
- `/onsite/` — Live on-site interview field webapp with real device camera, microphone STT, offline IndexedDB queue, live risks, and dual signatures
- `/app/` — Interactive on-site mobile field prototype with presenter demo controls (`/app/?mode=live` uses this API)
- `/dashboard/` — Post-interview planner & consultant dashboard focused on citing, proof, sources, and audit history

### Homeowner Follow-up & Magic-Link Upload

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/visits/:id/request-missing-info` | Send Vonage SMS follow-up summarizing open `missing_info` flags |
| `POST` | `/api/visits/:id/upload-links` | Mint expiring magic-link token (optionally SMS via Vonage) |
| `GET` / `DELETE` | `/api/visits/:id/upload-links` | List active/past magic-link tokens or revoke an upload link |
| `GET` | `/public/upload/:token` | Serve mobile-friendly homeowner photo upload page |
| `GET` | `/public/upload/:token/info` | Inspect magic-link validity, visit metadata, and requested items |
| `POST` | `/public/upload/:token/photos` | Homeowner unauthenticated photo upload bound to magic-link token |

### Auth, Partner Integrations & Analytics

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/auth/status` | Inspect `require2fa` policy and active Vonage Verify provider |
| `POST` | `/api/auth/2fa/start` | Start 2FA login challenge (rate-limited with `Retry-After`) |
| `POST` | `/api/auth/2fa/verify` | Verify 2FA code and mint session Bearer token |
| `POST` | `/api/auth/logout` | Revoke active session token |
| `GET` | `/api/me` | Return authenticated user profile |
| `POST` | `/api/research` | Grounded regulatory/technical lookup via Tavily (`external_rule` refs) |
| `GET` | `/api/analytics/summary` | ClickHouse KPI aggregates, recent visit runs, and eval summaries |
| `GET` | `/api/analytics/roi` | Live operational override stats, EUR risk prevented, + ClickHouse KPIs |
| `GET` | `/api/analytics/visits/:visitId/snapshots` | Versioned checklist snapshots from ClickHouse |
| `GET` | `/api/analytics/evals` | Recent evaluation score rows from ClickHouse |
| `POST` | `/api/integrations/vonage/missing-info` | Standalone Vonage SMS follow-up dispatch (or dry-run preview) |
| `POST` | `/api/integrations/gradium/transcribe` | Transcribe uploaded audio buffer via Gradium ASR WebSocket |
| `POST` | `/api/integrations/gradium/synthesize` | Synthesize consultant/homeowner audio via Gradium TTS WebSocket |

---

## Core Visit Endpoints

### `POST /api/visits`

Creates a new visit. With an empty body, uses the default Reonic heat-pump/PV checklist (`fixtures/reonic/checklist/checklist.example.en.json`). Optionally accepts a custom checklist template per visit:

```json
{
  "checklistType": "heat_pump_pv_v2",
  "checklist": {
    "name": "Custom Heat Pump Survey",
    "type": "heat_pump_pv_v2",
    "blocks": []
  }
}
```

- **Response**: `201 { "visitId": "<uuid>" }`

### `POST /api/visits/:id/transcript`

Replaces the full visit transcript in Reonic format and increments `transcript_version`, atomically enqueuing an `extract_transcript` job.

```json
{
  "meetingName": "optional, ≤200 chars",
  "segments": [
    { "timeSeconds": 3.2, "speaker": "Speaker 1", "text": "≤4000 chars" }
  ]
}
```

- **Limits**: 1–5000 segments, `speaker` 1–100 chars, `timeSeconds >= 0`, JSON body ≤ 2 MB.
- **Response**: `202 { "visitId": "<uuid>", "jobId": "<id>" }`
- **Errors**: `400` invalid input, `404` unknown visit, `413` body too large.

### `POST /api/visits/:id/transcript/segments`

Appends live transcript segments in a locked transaction, increments `transcript_version`, and updates any still-queued `extract_transcript` job in place (or enqueues a new job if none is queued).

```json
{
  "segments": [{ "timeSeconds": 12.0, "speaker": "Speaker 2", "text": "..." }],
  "final": true
}
```

- **Response**: `202 { "version": 3, "segmentCount": 42 }`
- **Errors**: `400` invalid input, `404` unknown visit, `413 too_many_segments` (> 5000 total).

### `POST /api/visits/:id/photos`

`multipart/form-data` with field `photos` (1–20 files, JPEG or PNG, ≤ 10 MB each). Validates both MIME type and magic file header bytes (`FFD8FF` / PNG signature). Enqueues one `analyze_photo` job per photo.

- **Response**: `202`, returned right away, before any LLM call:

```json
{
  "visitId": "<uuid>",
  "photoIds": ["<uuid>"],
  "photos": [
    { "photoId": "<uuid>", "filename": "meter.jpg",
      "quickCheck": { "ok": false, "problems": ["blurry"], "message": "Please retake: the photo is blurry (hold still, tap to focus)." } }
  ]
}
```

- **`quickCheck`** is a fast quality check that runs during the upload (plain code, about 30–50 ms per photo, see `src/visits/quickCheck.ts`).
  - It checks sharpness (blur), mean brightness (`too_dark` / `overexposed`) and the share of near-white pixels (`glare_reflection`).
  - It only advises: the photo is still stored and analysed. `message` is `""` when `ok` is true.
  - The homeowner magic-link upload runs the same check and stores it for `GET`.
- **Errors**: `400` (`bad_file_type`, `no_files`, `bad_upload`, `bad_filename`), `404`, `409 duplicate_filename`, `413 too_large`.

### `POST /api/visits/:id/voice-notes`

`multipart/form-data` with field `audio` (WAV/MP3/MP4/WebM/OGG/PCM, ≤ 10 MB) and optional `language`. Transcribes consultant voice notes via Gradium STT and enqueues grounded `voice_note` fact extraction.

- **Response**: `202 { "visitId": "<uuid>", "jobId": "<id>", ... }`

### `POST /api/visits/:id/messages`

Accepts structured follow-up text messages (e.g. homeowner SMS reply or installer note) and extracts grounded checklist facts without overwriting human overrides.

```json
{
  "sender": "homeowner",
  "text": "The narrowest basement door is 78 cm wide and 192 cm high."
}
```

- **Response**: `202` / `200` with queued extraction job or updated visit status.

### `PATCH /api/visits/:id/items/:itemId`

Applies an append-only human override to a checklist item (latest wins) while preserving raw extracted evidence, and optionally marks risk flags as resolved.

```json
{
  "value": "<partId> | [partIds] | \"text\" | { \"<partId>\": [\"file.jpg\"] } | null",
  "note": "Replacement included in initial customer offer (≤2000 chars)",
  "resolveFlagIds": ["flag-meter-cabinet-13_meter_cabinet_old.jpg"]
}
```

- **Value shapes by item type**:
  - `Radio`: option `partId` (`string`) or `null`
  - `Checkbox`: `string[]` of option `partId`s
  - `Freetext`: `string` (≤ 4000 chars) or `null`
  - `Image`: `Record<partId, filename[]>` (must reference photos uploaded to this visit)
  - `Signature`: not overridable (`400 not_overridable`)
- **Response**: `200` full `SiteVisitCopilotResponse` (also triggers a ClickHouse `override_applied` snapshot when configured).

### `GET /api/visits/:id/photos/:filename/file`

Streams raw image bytes with stored `Content-Type` (`image/jpeg` or `image/png`) and `X-Content-Type-Options: nosniff`. Looked up strictly by `(visit_id, filename)`.

### `GET /api/visits/:id`

Computes `SiteVisitCopilotResponse` (`shared/contract.types.ts`) deterministically on read from stored facts, photo analyses, overrides, flag resolutions, and cached regulatory citations (`visit_flag_citations`).

- **Fast Read Guarantee**: Zero inline LLM or Tavily HTTP calls happen on `GET`. If `TAVILY_API_KEY` is configured and high/medium regulatory flags lack cached citations, a background `enrich_visit_flags` job is enqueued asynchronously without modifying `processingStatus`.
- **Response fields**:
  - `processingStatus`: `"queued" | "processing" | "completed" | "failed"`
  - `summary`: `{ readyForQuote, completionRate, filledCount, missingCount, conflictCount, needsHumanCount, highFlagsCount }`
  - `photos`: `Record<filename, PhotoAnalysis>`. Each photo has `retake: { needed, reasons, message }`.
    - `needed` is true if the upload-time quick check or Gemini's analysis (`qualityOk` / `qualityIssues`) says the photo should be retaken.
    - `reasons` combines both, without duplicates. `message` is a ready-to-show sentence, or `""` when no retake is needed.
  - `items`: `Record<itemId, ChecklistItemResult>`
  - `flags`: sorted `high` → `medium` → `low`, including `external_rule` regulatory citations once enriched
  - `metadata`: `{ pipelineVersion, latencyMs, modelsUsed, partnerServicesUsed }`

### `GET /api/visits/:id/export`

Generates a complete planner handoff and quote-readiness package combining the current `SiteVisitCopilotResponse`, estimated EUR risk exposure/savings, and full chronological human audit history.

- **Query parameters**:
  - `format`: `"json"` (default) or `"markdown"`
- **`?format=json` Response** (`200 application/json`):
  ```json
  {
    "visit": { "...SiteVisitCopilotResponse..." },
    "estimatedRiskEur": {
      "openMinEur": 1000,
      "openMaxEur": 3000,
      "preventedMinEur": 2500,
      "preventedMaxEur": 4500
    },
    "overrideHistory": [
      {
        "itemId": "9e18fc3f-02f8-4064-bc94-9179ee9393de",
        "title": "Meter cabinet replacement",
        "value": "yes-part-id",
        "note": "Included VDE-AR-N 4100 cabinet in offer",
        "createdBy": "anna",
        "createdAt": "2026-11-28T22:00:00.000Z"
      }
    ],
    "flagResolutionHistory": [
      {
        "flagId": "flag-meter-cabinet-13_meter_cabinet_old.jpg",
        "note": "Included VDE-AR-N 4100 cabinet in offer",
        "createdBy": "anna",
        "createdAt": "2026-11-28T22:00:00.000Z"
      }
    ],
    "exportedAt": "2026-11-28T22:05:00.000Z"
  }
  ```
- **`?format=markdown` Response** (`200 text/markdown; charset=utf-8`): Formatted executive quote-readiness summary, open/resolved risk flags with grounded citations, filled/overridden checklist items, and chronological human override audit log.

---

## Homeowner Follow-up & Magic-Link Upload

### `POST /api/visits/:id/request-missing-info`

Dispatches an SMS follow-up to the homeowner via Vonage (or returns a dry-run preview when Vonage credentials are unconfigured) summarizing open `missing_info` flags on the visit.

```json
{
  "toPhoneNumber": "+491701234567",
  "missingSummary": "optional custom summary (defaults to open missing_info flag titles)",
  "uploadUrl": "https://example.com/public/upload/<token>"
}
```

- **Response**: `201` when sent via Vonage SMS (`sent: true`), `200` in unconfigured dry-run mode (`sent: false`, `previewText`).

### `POST /api/visits/:id/upload-links`

Creates a time-limited magic-link upload token scoped to the visit (optionally targeting specific missing checklist items and dispatching the link via Vonage SMS).

```json
{
  "toPhoneNumber": "+491701234567",
  "requestedItems": ["Service connection box (HAK) photo"],
  "expiresInHours": 48
}
```

- **Response**: `201 { "token": "<token>", "uploadUrl": ".../public/upload/<token>", "expiresAt": "..." }`

### `GET /public/upload/:token` & `GET /public/upload/:token/info`

- `GET /public/upload/:token`: Serves the mobile-friendly homeowner upload page (`text/html`).
- `GET /public/upload/:token/info`: Returns JSON metadata (`visitId`, `requestedItems`, `expiresAt`, remaining upload allowance) or `404`/`410` if invalid/expired.

### `POST /public/upload/:token/photos`

Unauthenticated `multipart/form-data` (`photos` field, JPEG/PNG) allowing a homeowner to upload missing site photos directly into the linked visit and automatically enqueue `analyze_photo` jobs.

---

## Partner Integrations, Analytics & Auth

### `GET /api/auth/status`

Returns `{ "require2fa": boolean, "vonageVerifyProvider": "vonage_verify_v2" | "vonage_verify_v1" | "unconfigured" }`.

### `POST /api/auth/2fa/start`

Starts a 2FA verification challenge via Vonage Verify v2/v1 (or `dev_mock` in non-production when Vonage is unconfigured). Protected by sliding-window IP rate limiting (`20 req / 60s` default); exceeding the limit returns `429 { "error": { "code": "rate_limited", "message": "..." } }` with a `Retry-After` header.

```json
{ "userId": "anna", "phoneNumber": "+491701234567" }
```

- **Response**: `201 { "challengeId": "<uuid>", "provider": "vonage_verify_v2" | "dev_mock", "expiresAt": "...", "devCode"?: "123456" }`

### `POST /api/auth/2fa/verify`

Verifies a 4–8 digit 2FA code against `challengeId` and issues a session Bearer token.

```json
{ "challengeId": "<uuid>", "code": "123456" }
```

- **Response**: `200 { "token": "<bearer>", "user": { "id": "anna", "name": "Anna", "role": "member" }, "twoFactorVerified": true, "expiresAt": "..." }`

### `POST /api/auth/logout`

Invalidates the caller's Bearer / `x-session-token` session. Returns `200 { "ok": true }`.

### `POST /api/research`

Runs a grounded regulatory/technical web search via Tavily with TTL caching and returns schema-validated `external_rule` citations.

```json
{
  "query": "§ 14a EnWG heat pump grid fees",
  "topic": "general",
  "searchDepth": "basic",
  "maxResults": 3,
  "includeAnswer": true
}
```

- **Response**: `200 { "provider": "tavily" | "unconfigured", "query": "...", "answer"?: "...", "sources": [{ "type": "external_rule", "title": "...", "url": "...", "snippet": "..." }], "cached": boolean }`

### `GET /api/analytics/summary`

Queries ClickHouse (`?limit=20`) for aggregate `visitRuns`, `recentRuns`, and `recentEvals`. Degrades cleanly (`configured: false`) when `CLICKHOUSE_HOST` is unset.

### `GET /api/analytics/roi`

Combines live operational ROI metrics from PostgreSQL with ClickHouse `getAnalyticsSummary` telemetry:

```json
{
  "configured": true,
  "visitRuns": {
    "totalRuns": 12,
    "readyForQuoteRuns": 9,
    "avgCompletionRate": 0.88,
    "avgLatencyMs": 410,
    "totalHighFlags": 6
  },
  "recentRuns": [],
  "recentEvals": [],
  "totalVisits": 8,
  "completedVisits": 7,
  "totalOverridesCount": 5,
  "topOverriddenItems": [
    {
      "itemId": "9e18fc3f-02f8-4064-bc94-9179ee9393de",
      "title": "Meter cabinet replacement",
      "overrideCount": 3
    }
  ],
  "resolvedFlagsCount": 4,
  "surpriseCostPreventedEur": {
    "minEur": 8500,
    "maxEur": 22500
  }
}
```

- **Cost prevention bands**:
  - Asbestos roof (`asbestos` / `fibre-cement`): €5,000–€15,000
  - Meter cabinet / electrical capacity: €2,500–€4,500
  - Missing HAK / main fuse: €1,000–€3,000
  - Other planning/installation flags: €500–€2,000

### `GET /api/analytics/visits/:visitId/snapshots` & `GET /api/analytics/evals`

- `GET /api/analytics/visits/:visitId/snapshots?limit=20`: Returns `{ visitId, configured, snapshots }` from ClickHouse `checklist_snapshots`.
- `GET /api/analytics/evals?limit=50`: Returns `{ configured, evals }` from ClickHouse `eval_scores`.

### `POST /api/integrations/vonage/missing-info`

Direct Vonage SMS endpoint accepting `{ toPhoneNumber, missingSummary, visitId?, uploadUrl? }`.

### `POST /api/integrations/gradium/transcribe` & `POST /api/integrations/gradium/synthesize`

- `POST /api/integrations/gradium/transcribe`: `multipart/form-data` with field `audio` (and optional `language`), returning `{ filename, provider, transcript, durationMs }`.
- `POST /api/integrations/gradium/synthesize`: JSON `{ text, speaker?: "consultant" | "homeowner", voiceId? }`, returning `{ provider, mimeType, byteLength, base64Audio }`.
