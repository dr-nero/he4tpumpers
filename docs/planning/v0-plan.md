# MVP v0 Plan — Photo Classifier, Sorter & Hazard Scanner (Revised)

> **Status:** Revised after dual-agent review (ready for final sign-off & implementation)  
> **Target build time:** ~60–90 minutes  
> **Goal:** Ship a runnable, schema-driven Stage 1 engine that reads Reonic's native `checklist.example.en.json` and unsorted site-visit photos (`input/images/`), classifies & sorts them into Reonic's `ImagePart` upload slots, grades photo quality, extracts structured visual facts & OCR readings, and emits domain hazard flags—using the **exact same `ChecklistMatchResult` contract** that v1 will extend with transcripts and non-Image items.

---

## 1. Scope Boundary

### In Scope (v0)
- **Dynamic Reonic checklist parser:** Reads native Reonic `Checklist` JSON (`checklist.types.ts`), extracts all `ImageItem` → `ImagePart` upload slots (18 parts in `checklist.example.en.json`), and **deduplicates semantically identical visual slots** into short deterministic enum keys (`S01`…`S16`) for LLM prompting, fanning matches back out to all target `(item_id, part_id)` UUIDs in code.
- **Single-photo smoke test first:** Before building concurrency, verify 1 live request through `client.interactions.create` (image encoding, `store=False`, `response_format` enforcement, `thinking_level="low"`).
- **Concurrent per-photo analysis (`gemini-4-hydrogen`):** Classifies each photo into `S01`…`S16` enum keys, evaluates per-photo quality issues, extracts rich `observed_facts` (for v1 Radio/Checkbox items) + typed `ocr_readings`, and detects domain hazards.
- **Composite SHA-256 disk cache:** Keyed by every input affecting model output (image hash + prompt version + schema hash + model + thinking level + preprocessing config + slot catalog hash), with `photo_id` bound at assembly time.
- **Unified `ChecklistMatchResult` output + sample fixture:** Outputs `v0_result.json` matching [../architecture/data-contracts.md](../architecture/data-contracts.md) (including `filled`, `missing`, `needs_human`, and per-photo `processing_status: ok | failed`) plus a thumbnail-rich `v0_report.md` and an optional ground-truth scorer (`eval/v0_labels.csv`).
- **CLI runner + Python library:** `analyze_photos(...)` entrypoint and CLI (`--checklist`, `--images`, `--limit`, `--out`, `--labels`, `--no-cache`, `--model`, `--max-workers`).

### Explicitly Out of Scope (Deferred to v1+)
- Transcript extraction & speaker-role inference (Stage 2 → v1)
- Filling `Radio`, `Checkbox`, and `Freetext` checklist items & photo-vs-transcript conflict resolution (Stage 3 → v1; v0 populates rich `observed_facts` & `ocr_readings` so v1 plugs straight in)
- `conditionalAction` evaluation (0 instances in example checklist; add in v1/v2)
- FastAPI HTTP wrapper (add in v1 once server team confirms transport; v0 ships a committed sample JSON fixture so UI/server integration starts immediately)

---

## 2. Proposed File & Module Layout

```text
HE4T_PUMPERS/
  pyproject.toml                     # google-genai>=3.5.0, pydantic>=2, pillow
  .env.example                       # GEMINI_API_KEY=...
  .gitignore                         # .venv/, .env, cache/, __pycache__/
  src/
    he4t_classifier/
      __init__.py                    # Exports analyze_photos, load_checklist, models
      models.py                      # Unified Pydantic contracts (aligned 1:1 with data-contracts.md)
      checklist_loader.py            # Parses native Reonic JSON -> VisualSlotCatalog (S01..S16 -> 18 parts)
      cache.py                       # Composite-key SHA-256 disk cache (photo_id-agnostic)
      prompts/
        __init__.py
        photo_triage.py              # Versioned prompt builder generated dynamically from VisualSlotCatalog
      stages/
        __init__.py
        gemini_client.py             # Thin single-call wrapper around Interactions API (easy fallback/swap)
        photo_triage.py              # EXIF/RGB prep, cache lookup, bounded ThreadPoolExecutor + backoff
      assembler.py                   # Fan-out S-keys -> UUIDs, quality/roof/required rules, flags, report
      eval_v0.py                     # Optional accuracy scorer against eval/v0_labels.csv
      cli.py                         # CLI entrypoint (smoke-test, pilot, full run, eval)
  eval/
    v0_labels.csv                    # Hand-labeled ground truth for pilot/48 photos (slot keys + hazards)
  cache/                             # Local disk cache (gitignored)
  outputs/
    v0_fixture.sample.json           # Small frozen fixture with real Reonic UUIDs (filled/missing/needs_human/failed)
    v0_result.json                   # Real run output
    v0_report.md                     # Visual audit report with inline image thumbnails
```

---

## 3. Component Design Details

### 3.1 Checklist Loader & Visual Slot Catalog (`checklist_loader.py`)
- Walks Reonic's `blocks → segments → items → parts` in display order (handling duplicate block names like `"Step 1 - Grid operator registration"` via index + UUIDs).
- Extracts all 18 `ImagePart` targets (`item_id`, `part_id`, `block_name`, `segment_name`, `item_title`, `item_description`, `part_title`, `part_description`, `required`, `max_attachments`, `allowed_attachment_type`).
- **Semantic slot deduplication:** Groups identical visual slots dynamically by normalized `(item_title, part_title)` so repeated slots across PV and Heat Pump grid registration (`Meter 1.8.0`, `Power of attorney`) share **one** visual category key (`S01`…`S16`). Each `VisualSlot` holds `slot_key` (`S01`…`S16`), prompt description, and `target_parts: list[ImagePartRef]`.
- Computes a deterministic `slot_catalog_hash` (included in the cache key) so changing the checklist automatically invalidates cached slot assignments.
- Also indexes non-Image fillable items (`Radio`, `Checkbox`, `Freetext`, `Signature`) for seamless v1 expansion.

### 3.2 Image Preprocessing & Composite Disk Cache (`cache.py`, `stages/photo_triage.py`)
- **Preprocessing:** Open with Pillow → apply `ImageOps.exif_transpose(img).convert("RGB")`. Optional `max_image_edge: int | None = 2048` (verified that all 48 local images are `1408×768`, `768×1376`, or `1376×768`, so default `2048` is a lossless no-op on the hackathon set while protecting against huge smartphone photos later).
- **Cache key:** `sha256` over `(preprocessed_image_bytes, prompt_version, response_schema_hash, model, thinking_level, max_image_edge, slot_catalog_hash)`.
- **Photo ID binding:** Cache stores only the content-derived `PhotoAnalysis` (no `photo_id`). `photo_id` is bound when assembling the result, so duplicate image bytes under two filenames keep independent evidence references.

### 3.3 Gemini Client Wrapper & Structured Schema (`stages/gemini_client.py`, `models.py`)
- **Single-call wrapper:** Encapsulates `client.interactions.create` (`google-genai >= 3.5.0`, GA on `v1`):
  - `model="gemini-4-hydrogen"` (configurable via `--model`)
  - `generation_config={"thinking_level": "low", "temperature": 0.1}`
  - `store=False` *(stateless Interactions — note that abuse-monitoring retention and free vs. paid tier data terms are documented separately by Google; use a paid-tier key for any non-synthetic customer photos)*
  - `response_format` with a dynamically built JSON schema where `slot_key` is constrained to the exact enum `["S01", ..., "S16"]` (never asks the LLM to output raw 36-char UUIDs).
  - If the smoke test reveals any SDK/schema quirk with `interactions.create`, swapping to `generate_content` + `response_schema` is isolated to this single file.
- **Per-photo failure isolation:** If an image is corrupt or exhausts retries (exponential backoff on `429`/5xx), record `processing_status: "failed"` + `error` in `photo_summary[photo_id]` instead of crashing the batch—so the UI clearly distinguishes an incomplete run from a missing photo.
- **Concurrency:** Configurable `ThreadPoolExecutor(max_workers=5)`; writes each completed result to cache immediately.

### 3.4 `PhotoAnalysis` Structured Output Schema (Model Output)
- `matched_slot_keys: list[SlotKeyMatch]` — `{slot_key: Enum("S01".."S16"), confidence: float (uncalibrated 0..1), rationale: str}`.
  - Allows 0 matches (unrelated photo) or multiple matches when genuinely applicable (e.g., an open meter cabinet clearly showing a readable 1.8.0 meter).
- `quality_ok: bool` — overall photo usability for its primary visual purpose.
- `quality_issues: list[QualityIssue]` — separated clearly by source:
  - *Reonic per-photo criteria:* `reflection_glare`, `brightness_exposure`, `finger_shadow_obstruction`
  - *Additional technical defects:* `blurry_unreadable`, `cover_closed`
  - *(Note: Reonic's 4th checkbox item, "Important areas photographed from different angles", is evaluated per-slot in the assembler across all photos in that slot, not per single photo.)*
- `scene_summary: str` — 1–2 sentence UI caption.
- `observed_facts: list[str]` — rich technical facts (roof tile profile, chimney/skylight/dormer/satellite dish, meter cabinet board/fuses/free bays, boiler/hot-water tank, outdoor clearance, existing PV/solar thermal/wallbox).
- `ocr_readings: list[OcrReading]` — structured `{kind: "meter_register" | "meter_number" | "fuse_rating" | "nameplate" | "other", label: str | null, value: str, unit: str | null, legible: bool}`. Prompt instructs strictly: **never guess or fabricate digits**; if unreadable or garbled, omit or set `legible=False`.
- `hazard_signals: list[HazardSignal]` — `{category, level ("high"|"medium"|"low"), detail}` using real domain categories (no duplicate `photo_quality` category—quality flags are generated deterministically by the assembler):
  - `meter_cabinet` (wooden board, screw-in fuses, outdated panel)
  - `electrical_capacity` (no free meter bay, missing main switch, closed/undersized service box)
  - `asbestos_risk` (suspected corrugated fibre cement roof — always worded as visual risk requiring human verification)
  - `roof_condition` (visible tile damage, heavy moss, structural wear)
  - `shading_obstacles` (trees, chimneys, dormers, neighbouring buildings)
  - `existing_systems` (old oil tank, solar thermal collectors, existing PV/wallbox)
  - `access_clearance` (narrow stairs/doors, tight outdoor heat pump space)
  - `other`

### 3.5 Deterministic Assembler (`assembler.py`)
Maps `PhotoAnalysis[]` → unified `ChecklistMatchResult`:
1. **Fan-out & OCR disambiguation:** Maps each `slot_key` (`S01`…`S16`) back to all linked `(item_id, part_id)` UUIDs. For bidirectional meters, uses `ocr_readings` register labels (`1.8.0` vs `2.8.0`) to avoid cross-assigning the wrong meter slot.
2. **Candidate vs. final attachments:**
   - Stores *all* matched parts in `photo_summary[photo_id].candidate_matches`.
   - Filters final slot attachments by configurable confidence knob (default `0.55`, treated as uncalibrated), sorts by `(quality_ok desc, confidence desc)`, and enforces `part.max_attachments`.
3. **Slot-relative quality & poor-quality fallback policy:**
   - For OCR-critical slots (`Meter 1.8.0`, `Meter 2.8.0`, `Nameplate`), a photo flagged `blurry_unreadable` counts as poor quality for *that* slot even if it's usable for `Open meter cabinet`.
   - If clean photos exist for a slot, attach only clean photos (log rejected ones in `photo_summary` + `flags`).
   - If *only* poor-quality photo(s) match a slot, attach them with `status: "needs_human"` and an explanatory `note` (retake recommended).
4. **Ambiguous roof surfaces policy (no transcript in v0):**
   - Roof surface photos cannot determine homeowner intent ("to cover" vs. "not to cover") from pixels alone.
   - Attach roof surface photos as candidates under `"Roof surfaces to cover"` with `status: "needs_human"` (not `filled`), and mark `"Roof surfaces not to cover"` as `status: "needs_human"` (not `missing`) with a note: *"Roof photos detected; confirm via transcript or consultant which surfaces to cover vs. exclude."*
5. **Required vs. optional missing slots & multi-angle check:**
   - Every slot carries `required: bool` and `allowed_attachment_type`.
   - Empty `required: true` slots get `status: "missing"` + a `medium` missing-photo flag; empty `required: false` slots (e.g., Grid-operator `Power of attorney`, `Meter 2.8.0`) get `status: "missing"` with an informational note but do **not** spam high/medium missing-photo flags.
   - Evaluates multi-angle coverage at the slot level for key spatial slots (roof, scaffolding, outdoor HP location) and records a gentle `low` note if only 1 angle is present.
6. **Flags aggregation:** Combines visual `hazard_signals` + deterministic `photo_quality` flags + `required_missing` flags + `processing_error` flags, deduplicated and sorted (`high` → `medium` → `low`) with exact `photo_id` evidence.
7. **Visual audit report (`outputs/v0_report.md`):** Renders inline thumbnails (`![](../input/images/...)`), slot assignments, quality notes, OCR readings, and flags for fast human inspection.

---

## 4. Verification & Acceptance Gate

1. **Offline unit tests (0 API calls):**
   - `checklist_loader.py` against `checklist.example.en.json`: asserts 4 blocks, 9 segments, 76 items, 18 `ImagePart`s deduplicated to 16 `VisualSlot` keys (`S01`…`S16`).
   - Cache key unit test: confirms identical bytes under two `photo_id`s preserve distinct evidence IDs, and changing `prompt_version` or checklist triggers a cache miss.
2. **Step 1 — Single-photo live smoke test:** Run 1 photo through `gemini_client.py` to confirm Interactions API image input, `store=False`, `thinking_level="low"`, and strict schema compliance.
3. **Step 2 — Labeled pilot acceptance gate (6–8 curated photos):**
   - Hand-pick 6–8 photos from `input/images/` covering: shared `Meter 1.8.0`, legible/illegible OCR, ambiguous roof surface, outdated meter cabinet, suspected asbestos roof, poor-quality photo, and an unrelated/edge photo.
   - Check: 100% valid UUIDs, no confident `filled` on ambiguous roof slots, no guessed OCR digits, suspected hazards flagged with evidence, and 0-call rerun via cache + cache miss on prompt change.
4. **Step 3 — Full 48-photo stress test + lightweight ground-truth eval:**
   - Run all 48 photos as a coverage & resilience test (remembering the 48 photos come from mixed fictional properties, so site-level flags on all 48 are a stress test, whereas demo runs use curated coherent visit subsets).
   - Hand-label `eval/v0_labels.csv` and run `eval_v0.py` to record baseline slot accuracy, missed slots, and false-positive hazards in `docs/eval/`.
5. **Step 4 — Publish integration fixture:** Save `outputs/v0_fixture.sample.json` (real Reonic UUIDs covering `filled`, `missing`, `needs_human`, and a simulated `failed` photo) for the server/UI team.
