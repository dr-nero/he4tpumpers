# Visits API

All endpoints are under `/api/visits` and need a signed-in user (dev login: header `x-user-id: anna`). Any signed-in user can open any visit.

Errors are always `{ "error": { "code", "message" } }`; invalid input also has `issues`. An unknown or malformed visit id is `404`; without a user it's `401`.

Processing is asynchronous. A write returns `202` and enqueues a background job; poll `GET /api/visits/:id` until `processingStatus` is `completed` or `failed`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/visits` | List visits with readiness & provenance counts |
| POST | `/api/visits` | Create a visit |
| POST | `/api/visits/:id/transcript` | Replace the whole transcript |
| POST | `/api/visits/:id/transcript/segments` | Append a chunk of segments (live replay) |
| POST | `/api/visits/:id/photos` | Upload photos |
| PATCH | `/api/visits/:id/items/:itemId` | Override an item, optionally resolve flags |
| POST / DELETE | `/api/visits/:id/flags/:flagId/resolve` | Directly resolve or reopen any planner flag |
| GET | `/api/visits/:id/audit` | Full provenance ledger (checklist tree, transcript, raw facts, append-only override diffs, flag resolutions, timeline) |
| GET | `/api/visits/:id/photos/:filename/file` | The photo's image bytes |
| GET | `/api/visits/:id` | The visit result (checklist items, photos, flags, summary) |

The Post-Interview Planner Dashboard is served at `/dashboard` once built (`cd frontend/dashboard && npm install && npm run build`).
The frontend prototype is served at `/app` once it is built (`cd frontend/prototype && npm install && npm run build`). Plain `/app` plays the scripted demo. `/app?mode=live` (optionally `&user=ben`) talks to this API on the same origin, so no CORS is needed. If `dist/` doesn't exist, `/app` is a 404.

## POST /api/visits

No body. `201 { "visitId": "<uuid>" }`. Uses the example checklist (`fixtures/reonic/checklist/checklist.example.en.json`).

## POST /api/visits/:id/transcript

Body: the Reonic transcript format.

```json
{ "meetingName": "optional, ≤200", "segments": [{ "timeSeconds": 3.2, "speaker": "Speaker 1", "text": "≤4000 chars" }] }
```

Limits: 1–5000 segments, speaker 1–100 chars, `timeSeconds ≥ 0`, JSON body ≤ 2 MB.

The transcript is replaced and `transcript_version` goes up by 1. An `extract_transcript` job is then enqueued in the same transaction. A job for an older version still runs, but its save is skipped.

`202 { "visitId", "jobId" }`. Errors: `400` invalid input, `404`, `413` body too large.

## POST /api/visits/:id/transcript/segments

Live demo: replay a transcript in chunks.

```json
{ "segments": [{ "timeSeconds": 12, "speaker": "Speaker 2", "text": "..." }], "final": true }
```

The segments are appended to the stored transcript (or start a new one). The same validation and limits as the full transcript apply, and the combined transcript can have at most 5000 segments. `final` is optional and marks the last chunk; it is only logged for now.

The following happens in one transaction, with the visit row locked:

1. `transcript_version` goes up by 1.
2. If the visit has an `extract_transcript` job that hasn't started yet (`queued`), its payload is pointed at the new version, so no second job is added.
3. Otherwise a new `extract_transcript` job is enqueued for the new version.

A job that is already running for an older version is left alone. Its save is skipped by the version check, and the queued job covers the latest transcript. Facts are replaced on each run, never duplicated.

`202 { "version": 3, "segmentCount": 42 }`. Errors: `400` invalid input (e.g. empty `segments`), `404`, `413` too many segments in total (`too_many_segments`) or body too large.

## POST /api/visits/:id/photos

`multipart/form-data`, field `photos`, 1–20 files, each a JPEG or PNG of at most 10 MB. The file type is checked by both the declared type and the file content. The original filename is the photo's id within the visit.

Each photo gets its own `analyze_photo` job. `202 { "visitId", "photoIds": [...] }`.

Errors:
- `400`: `bad_file_type`, `no_files`, `bad_upload`, `bad_filename`
- `404`
- `409 duplicate_filename`: the same name twice in one upload, or already uploaded to this visit
- `413 too_large`

## PATCH /api/visits/:id/items/:itemId

```json
{ "value": "<partId> | [partIds] | \"text\" | { \"<partId>\": [\"file.jpg\"] } | null", "note": "≤2000", "resolveFlagIds": ["flag-…"] }
```

The value must fit the item's type:
- Radio: one option id
- Checkbox: a list of option ids
- Freetext: text
- Image: slot id → filenames of photos uploaded to this visit

Overrides are append-only and the latest one wins. The extracted evidence stays visible, and the response has `userOverridden: true`. An empty value (`null`, `""`, `[]`, or an image value without files) means the item is `missing`. `resolveFlagIds` marks those flags `resolved`, with the note as `resolutionNote`.

`200` with the full visit response (as `GET`).

Errors:
- `400`: `bad_value`, `not_overridable` (signatures), `unknown_photo`, invalid input
- `404`: unknown visit or item

## GET /api/visits/:id/photos/:filename/file

The image bytes, with `content-type` set to the stored type. The file is looked up by visit and filename in the database, never by a client-supplied path. `404` if the visit or photo doesn't exist.

## GET /api/visits/:id

The `SiteVisitCopilotResponse` (`shared/contract.types.ts`), computed on every read from the stored facts, photos and overrides. No LLM call happens here.

- `processingStatus`, from the visit's jobs:
  - `queued`: no jobs yet
  - `processing`: some job is queued or running
  - `failed`: some job failed
  - `completed`: otherwise
- `items[itemId]`: `value`, `displayValue` (option labels), `status`, `confidence`, `evidence` (transcript quotes / photos), `note`, `userOverridden`.
  - `status` is `filled`, `missing`, `conflict` or `needs_human` (signatures).
  - A conflict arises when a photo and the conversation disagree, or a photo hazard contradicts the answer.
- `photos[filename]`: the photo analysis (slot, category, quality, hazards).
- `flags`: high → medium → low, each with `resolved`.
- `summary`: completion counts, `highFlagsCount`, and `readyForQuote` (no unresolved high flags).
