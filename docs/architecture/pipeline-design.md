# Pipeline Architecture — Data Classification Engine

## Design Principles
1. **Multi-stage over single-prompt:** Separate perception (photo understanding), text extraction (transcript claims), and reasoning (cross-checking & checklist matching). This improves reliability, debuggability, and directly aligns with the judging rubric.
2. **Schema-driven:** Never hardcode checklist field names into pipeline code. Generate prompts and output validation constraints dynamically from the incoming checklist definition.
3. **Cache per media artifact:** Cache Stage 1 photo observations by SHA-256 content hash so prompt tweaks, reconciliation experiments, and incremental user refinements never re-process unchanged images.
4. **Strict structured outputs:** Use Pydantic schemas + enums with Gemini Structured Outputs so downstream server/UI consumers never face malformed JSON or hallucinated option labels.
5. **Explicit uncertainty:** Always allow `missing` / `unclear` / `conflict` states so the model refuses to guess when evidence is absent or contradictory.

---

## End-to-End Stage Flow

```mermaid
flowchart LR
    Photos["Unsorted Photos"] --> S1["Stage 1: Photo Triage & Extraction\n(gemini-4-hydrogen, low/med)\n[Parallel + SHA-256 Cache]"]
    Transcript["Meeting Transcript\n(+ optional Voice/Email)"] --> S2["Stage 2: Transcript Extraction\n(gemini-4-hydrogen, med)"]
    Checklist["Checklist Schema\n(Blocks → Segments → Items)"] --> S1
    Checklist --> S2
    S1 -->|"PhotoObservation[]"| S3["Stage 3: Reconciliation,\nConflict & Flag Engine\n(gemini-4-neon, med/high)"]
    S2 -->|"TranscriptFact[]"| S3
    Checklist --> S3
    Overrides["Optional Human Overrides"] --> S3
    S3 --> Output["ChecklistMatchResult JSON\n(items, photo_summary, flags)"]
```

---

## Stage Details

### Stage 1 — Photo Triage & Visual Fact Extraction *(Parallel per photo)*
- **Model:** `gemini-4-hydrogen`, `thinking_level="low"` (bump to `"medium"` if subtle visual details are missed).
- **Input:** Single image + list of checklist `Image` slot IDs/labels + domain visual cues to watch for.
- **Output (`PhotoObservation`):**
  - `photo_id` (stable ID/filename from server)
  - `matched_image_slots`: candidate checklist `Image` item IDs + relevance confidence
  - `quality`: `ok` / `poor` + specific issues (`blurry`, `glare`, `finger_in_frame`, `too_dark`, `cover_closed`, `partial_view`)
  - `scene_summary`: concise 1–2 sentence visual description
  - `observed_facts`: structured list of visual observations (e.g., roof tile type, roof obstacles, meter cabinet age/fuses, heating unit/tank, outdoor clearance)
  - `hazard_signals`: explicit flags for high-risk visual findings (e.g., corrugated fibre cement / possible asbestos, wooden meter board / screw-in fuses)
- **Caching:** Keyed by `(sha256(image_bytes), prompt_version, slot_schema_hash)`.

### Stage 2 — Transcript Fact Extraction *(Text)*
- **Model:** `gemini-4-hydrogen`, `thinking_level="medium"`.
- **Input:** Timestamped/segmented transcript (`segment_id`, `speaker`, `text`) + compact summary of checklist items & allowed options.
- **Output (`TranscriptFact[]`):**
  - `candidate_item_ids`: which checklist lines the statement relates to
  - `claim`: normalized factual summary
  - `segment_id`, `speaker`, `quote` (verbatim excerpt for UI citation)
  - `certainty`: whether homeowner stated it firmly or as a rough guess

### Stage 3 — Checklist Reconciliation, Conflict Detection & Flagging
- **Model:** `gemini-4-neon`, `thinking_level="medium"` (or `"high"` for final demo/complex visits).
- **Input:** Full checklist tree + all `PhotoObservation[]` + all `TranscriptFact[]` + any locked `user_overrides`.
- **Responsibilities:**
  1. **Populate every applicable item** respecting exact item types (`Radio`, `Checkbox`, `Freetext`, `Image`, `Signature`).
  2. **Respect conditional visibility** (skip inactive blocks/items once `schema.json` conditions are loaded).
  3. **Detect conflicts:** When photo evidence and transcript evidence disagree (e.g., homeowner claims instantaneous heater, photo shows hot water tank), mark `status: "conflict"`, attach both evidence entries, and write an explanatory `note`.
  4. **Detect gaps:** Mark unanswered items as `status: "missing"` with an actionable `note` telling the consultant what photo or question to ask next.
  5. **Emit site-level `flags`:** Aggregate critical risks (`high` / `medium` / `low`) across meter cabinet, asbestos, photo quality, access, and missing required photos.
  6. **Respect `user_overrides`:** Never overwrite human-confirmed answers during refinement; instead, re-evaluate dependent flags/conflicts cleanly.

### Optional Stage 3b — Targeted Visual Zoom-In *(v3 Stretch)*
- If Stage 3 flags low confidence (`< 0.65`) on a critical visual item (e.g., roof tile type or meter cabinet replacement), invoke `gemini-4-neon` (`thinking_level="high"`) with **only the 1–2 relevant photos** to double-check before finalizing.

---

## Incremental Refinement Flow
When a user edits a field or uploads a new photo in the UI:
1. Run **Stage 1** *only* on newly added photos (existing photos hit cache).
2. Merge new `PhotoObservation`s + `user_overrides`.
3. Re-run **Stage 3** (text-only reconciliation, ~2–3 seconds) and return the updated `ChecklistMatchResult`.

---

## Integration Options for the Server Team
The core engine will live as a pure Python package (`engine/`) with clean typed entry points:
- `analyze_visit(request: SiteVisitInput) -> ChecklistMatchResult`
- `refine_visit(request: RefineVisitInput) -> ChecklistMatchResult`

Depending on what the server team uses, we can expose it via:
1. **Direct Python import** (if backend is Python/FastAPI), or
2. **Thin FastAPI microservice** (`POST /v1/analyze`, `POST /v1/refine`) if backend is Node/TypeScript/Go, or
3. **JSON CLI** (`stdin` / file path → `stdout` JSON) for rapid testing.
