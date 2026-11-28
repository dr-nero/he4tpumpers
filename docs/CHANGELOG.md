# Knowledge Base & Decision Changelog

Chronological log of changes to project knowledge, contracts, architecture decisions, and planning documents.  
**Convention:** Whenever a document in `docs/` is created or materially updated, or a decision changes, prepend/append a dated entry here noting **what changed**, **why**, and **which files were updated**.

---

## 2026-11-28 — 16:52 · Hit 96.9% Overall / 100% Values / 100% High Flags on Live 5-Visit Eval
- **Trigger:** Addressed second dual-agent review (`bdad64d`).
- **Fixes Applied:**
  - **Strict verbatim transcript quotes (`src/pipeline/transcript_parser.ts`):** Removed 80% word-bag fallback; requires contiguous substring match after normalization (`verifyVerbatimQuote`) and stores exact verbatim segment text, preventing negation-dropping hallucinations.
  - **Eliminated false photo-vs-transcript conflicts (`src/pipeline/checklist_catalog.ts`, `src/pipeline/checklist_mapper.ts`):** Scoped `VISUAL_ITEM_PATTERNS` to photo-verifiable attributes and required photo confidence `>= 0.80` to trigger a Radio conflict.
  - **Prevented empty-visit quote readiness & preserved cancellation (`src/pipeline/orchestrator.ts`):** Required `photos.length > 0 && filledCount > 0` for `readyForQuote`, propagated `AbortSignal` instead of swallowing aborts, logged `transcript_failed` via `log.warn`, kept `processingStatus: "completed"` on partial failures with explicit `missing_info` processing flags.
  - **Strict segment-scoped Photo quality check (`src/pipeline/checklist_mapper.ts`):** Returns `missing` when the segment has no assigned photos instead of falling back to unrelated segments.
  - **Complete hazard & missing-HAK rules (`src/integrations/rules.ts`):** Added rules for all 5 remaining canonical hazard tokens (`electrical_capacity_issue` [HIGH], `existing_oil_heating_or_tank`, `existing_solar_thermal`, `shading_obstacles`, `access_clearance_issue`) plus missing service connection box / HAK [HIGH].
- **Live 5-Visit Eval Result (`docs/eval/live_scorecard_latest.json`):**
  - **Overall: 89.3% → 96.9%** · **Values: 95.5% → 100.0%** · **Anti-Hallucination: 100.0%** · **Quality: 100.0%** · **High Flags: 60.0% → 100.0%** · **Ready-for-Quote: 5/5 PASS**.

---

## 2026-11-28 — 16:42 · Rebased onto `origin/main` Eval Harness, Fixed `readyForQuote` & Logged Live Scorecard
- **Trigger:** Rebased `feat/pipeline-photo-triage` onto `origin/main` (`f12c313`, Person 4's 5-visit eval harness) and addressed dual-agent review feedback.
- **Fixes Applied:**
  - **`readyForQuote` & failure isolation (`src/pipeline/orchestrator.ts`):** Aligned `readyForQuote` to `notes.md` (`highFlagsCount === 0 && failedPhotosCount === 0 && !transcriptFailed && conflictCount === 0`), wrapped `parseTranscriptFacts` in `try/catch`, and set `processingStatus: "failed"` on step errors.
  - **Transcript evidence verification (`src/pipeline/transcript_parser.ts`):** Added `quoteMatchesSegment` verbatim verification (rejects fabricated quotes at in-range `segmentIndex`), required strictly 1 valid option for `Radio` items, and enum-constrained `optionKeys`.
  - **Photo triage & mapper hardening (`src/pipeline/photo_triage.ts`, `src/pipeline/checklist_mapper.ts`):** Added per-slot confidence (`slotMatches`), aligned roof `assignedPartId` to `"Roof surfaces to cover"`, restricted nameplate OCR to `ocr:nameplate`/`ocr:other`, scoped `Photo quality check` checkbox to segment-assigned photos and same-slot multi-angle checks, prevented `needs_human` from hiding missing required parts, and restricted disjoint-Checkbox conflicts to mutually-exclusive items (`hot water`).
- **Live 5-Visit Eval Scorecard (`docs/eval/live_scorecard_latest.json`):**
  - **Mean Overall: 89.3%** · **Values: 95.5%** · **Anti-Hallucination: 100.0%** · **Photo Slots: 79.9%** · **Quality: 100.0%** · **High Flags: 60.0%** *(remaining 3 missed flags are Person 2 `rules.ts` TODOs: missing HAK & electrical capacity)* · **Ready-for-Quote Match: 5/5 PASS**.
  - `visit_02_asbestos_roof_tank_conflict`: **100.0% across all metrics**; `visit_03_clean_ready_for_quote`: **97.0% overall, PASS**.

---

## 2026-11-28 — 16:25 · Implemented Unified `Fact` Contract, `parseTranscriptFacts`, and Conflict Detection
- **Trigger:** Teammate shared desired interface `parseTranscriptFacts(transcript) -> Fact[]`, `analyzePhoto(file) -> { slot, quality, hazards, facts: Fact[] }`, `Fact = { itemId, value, evidence, confidence }`.
- **Changes Made:**
  - Extended `ExtractedFact` (exported as `Fact`) in `src/pipeline/llm_client.ts` with `itemId`, `displayValue`, and typed `evidence: EvidenceRef` while remaining 100% backwards-compatible.
  - Added `src/pipeline/checklist_catalog.ts` assigning short deterministic keys (`I01..IN` + `O1..Ok`) to all 39 non-Image fillable items and flagging visually observable items for photo triage.
  - Implemented `src/pipeline/transcript_parser.ts` (`gemini-4-hydrogen`, `thinkingLevel: "medium"`, speaker-role inference, strict `segmentIndex` bounds validation, verbatim quotes, exact Reonic `itemId`/`partId` mapping).
  - Extended `src/pipeline/photo_triage.ts` to emit `itemId`-grounded `itemFacts` alongside slot assignments, OCR, and canonical hazards.
  - Extended `src/pipeline/checklist_mapper.ts` to deterministically merge `Radio`, `Checkbox`, `Freetext`, `Image`, `Signature`, and `Photo quality check` items, flagging cross-source photo-vs-transcript disagreements as `status: "conflict"` with dual evidence (automatically triggering Person 2's `conflict` flags in `rules.ts`).
  - Added `test/transcript_and_conflict.test.ts` and ran a live end-to-end smoke test on `transcript-1.json` + 2 real photos.

---

## 2026-11-28 — 16:00 · Restored Deterministic Image Assembler & Hardened TS Pipeline
- **Trigger:** Addressed dual-agent migration review (Agent X & Agent D) on the TypeScript integration.
- **Fixes Applied:**
  - **Deterministic Image & Signature assembly (`src/pipeline/checklist_mapper.ts`):** Ported all v0 deterministic rules into `mapImageAndSignatureItemsDeterministic` (confidence threshold `0.55`, positive OCR gate for `Meter 1.8.0`/`2.8.0`/`Nameplate`, bidirectional meter register conflict check, clean-over-poor preference + poor-only `needs_human` fallback, ambiguous roof `needs_human` policy, `maxAttachments`, `required` missing notes, `Signature` -> `needs_human`). `runVisitPipeline` now returns populated `items` validated by `SiteVisitCopilotResponseSchema`.
  - **Orchestrator hardening (`src/pipeline/orchestrator.ts`):** Added bounded photo concurrency (`maxPhotoConcurrency = 5`), per-photo error isolation (`processing_failed` instead of failing the whole visit), upfront duplicate `photo.file` rejection, and fixed `readyForQuote` so empty/incomplete/failed visits never report quote-ready.
  - **Photo triage & LLM client (`src/pipeline/photo_triage.ts`, `src/pipeline/llm_client.ts`, `.env.example`):** Multi-slot `slotKeys[]` classification, strict `CANONICAL_HAZARD_TOKENS` enum in `responseJsonSchema`, 1× `ZodError` retry inside `analyzePhoto`, `PermanentError` on 4xx in `GeminiLlmClient` with lighter internal retries (`maxRetries = 2`), aligned `.env.example` to `gemini-4-hydrogen` / `gemini-4-neon`.
  - **Tests & Docs:** Expanded `test/photo_triage.test.ts` (real 1.8.0 fan-out, positive vs illegible OCR, ambiguous roof, unrelated/unknown keys, mixed-success failure isolation, duplicate file rejection). Marked `docs/architecture/data-contracts.md` as superseded by `shared/contract.types.ts` and labeled `docs/eval/v0-pilot-results.md` as Python prototype baseline.
- **Coordination Notes for Teammates:**
  - **Person 2 (`src/integrations/rules.ts`):** `photo_triage.ts` now emits 7 strict canonical hazard tokens (`CANONICAL_HAZARD_TOKENS`); `rules.ts` currently handles 2 (`outdated_meter_cabinet_screw_fuses`, `possible_asbestos_roof`) — add rules for the remaining 5 tokens (`electrical_capacity_issue`, `existing_oil_heating_or_tank`, `existing_solar_thermal`, `shading_obstacles`, `access_clearance_issue`).
  - **Person 3 (`shared/contract.types.ts` / `frontend/`):** `PhotoAnalysis` holds a single `assignedItemId`/`assignedPartId` while multi-slot & shared meter fan-out populate `items[itemId].value[partId]`. Consider adding `assignedParts[]` + `caption` if the photo gallery UI needs multi-slot badges.

---

## 2026-11-28 — 15:42 · Integrated Into Team GitHub Repo (`dr-nero/he4tpumpers`)
- **Trigger:** Team published shared TypeScript/Node.js monorepo (`https://github.com/dr-nero/he4tpumpers`) with locked `shared/contract.types.ts` and 4-person folder ownership (our scope = Person 1: `src/pipeline/`).
- **Changes Made:**
  - Replaced local standalone Python git repo with `dr-nero/he4tpumpers` (`origin` set to team repo), preserving `docs/` (including `docs/eval/v0_labels.csv`) and `.env`.
  - Upgraded `src/env.ts` defaults from legacy `gemini-2.5-*` to `gemini-4-hydrogen` / `gemini-4-neon`.
  - Upgraded `src/pipeline/llm_client.ts` to `@google/genai` Interactions API (`store: false`, `thinking_level`, `response_format`, jittered retries) while preserving the `LlmClient` / `FakeLlmClient` contract.
  - Ported v0 photo triage + dynamic Reonic `ImagePart` extraction into `src/pipeline/photo_triage.ts` and wired `extractImageSlotCandidates` into `src/pipeline/orchestrator.ts`.
  - Added `test/photo_triage.test.ts` validating Reonic 18-slot extraction, `S01..SN` UUID mapping, OCR facts, and end-to-end Person 2 `evaluateOverlookedRules` triggering.
- **Decisions Added:**
  - **ADR-008:** Integrate into team TypeScript monorepo as Person 1 (`src/pipeline/`).
- **Files Updated:**
  - Updated `src/env.ts`, `src/pipeline/llm_client.ts`, `src/pipeline/photo_triage.ts`, `src/pipeline/orchestrator.ts`
  - Created `test/photo_triage.test.ts`
  - Updated [planning/decisions.md](planning/decisions.md), [CHANGELOG.md](CHANGELOG.md)

---

## 2026-11-28 — 15:34 · Hardened v0 After Implementation Review & Closed Acceptance Gate
- **Trigger:** Incorporated implementation review feedback from Agent X and Agent D; fixed all reproduced edge cases and completed both the 48-photo stress test and curated 8-photo labeled pilot.
- **Fixes Applied:**
  - **Positive OCR evidence (`assembler.py`):** OCR-critical slots (`Meter 1.8.0`, `Meter 2.8.0`, `Nameplate`) require positive legible OCR before marking `filled`; plausible but illegible photos stay `needs_human` while still allowed to fill non-OCR slots (`Open meter cabinet`).
  - **Photo identity & thread-safe cache (`cli.py`, `photo_triage.py`, `cache.py`):** Caller-supplied `PhotoInput` IDs supported; duplicate `photo_id`s rejected upfront; unique per-writer temp files eliminate concurrent `FileNotFoundError`; cache-write errors warn without discarding results; composite key now includes rendered prompt, `system_instruction`, `temperature`, and `jpeg_quality`; lossless raw-JPEG passthrough when no EXIF rotation/resize is needed.
  - **Consistent roof redirection & attachment validation (`assembler.py`, `eval_v0.py`):** Redirected roof photos update `candidate_matches` consistently; `allowedAttachmentType` enforced (JPEG cannot fill `Pdf`-only slots); `rejected_part_ids` logged on `PhotoSummary`; `eval_v0.py` separates `failed` and `absent` photos.
  - **Category-level flag grouping (`assembler.py`):** Grouped domain hazard flags by `category` (highest level + merged per-photo evidence details), scoped `photo_quality` flags to candidate photos, and capped single-photo `shading_obstacles` at `medium`.
  - **Resilient retries & CLI (`gemini_client.py`, `cli.py`, `checklist_loader.py`):** 5 retries with jitter + `Retry-After` + fast-fail on 400/401/403/404; added `--max-image-edge` and `--smoke`; scoped `ocr_critical` to `part_title + part_description` (fixing `Current heating system` false `needs_human`) with EN/DE `SLOT_ROLE_RULES`.
- **Verification & Acceptance:**
  - Offline regression suite (`tests/test_v0_offline.py`): **7/7 passing** (`0.03s`).
  - 48-photo stress run (`outputs/v0_all48_result.json`): **48/48 processed, 0 failures**, 10 clean grouped flags.
  - Curated 8-photo labeled pilot (`eval/v0_labels.csv`): **8/8 evaluated, hazards TP=7/FN=0/FP=0, slot_exact=7/8** (the 1 delta is intentional poor-quality fallback on sole `S01` candidate).
- **Files Created/Updated:**
  - Updated `src/he4t_classifier/*` and `tests/test_v0_offline.py`
  - Created `eval/v0_labels.csv` and [eval/v0-pilot-results.md](eval/v0-pilot-results.md)
  - Updated `outputs/v0_fixture.sample.json`, `outputs/v0_all48_*`, `outputs/v0_curated_pilot_*`
  - Updated [architecture/data-contracts.md](architecture/data-contracts.md), [planning/mvp-roadmap.md](planning/mvp-roadmap.md), [README.md](README.md), [CHANGELOG.md](CHANGELOG.md)

---

## 2026-11-28 — 15:16 · Implemented & Verified MVP v0 (Stage 1 Photo Triage)
- **Trigger:** Built the complete v0 Python package (`src/he4t_classifier/`), installed `google-genai==3.6.1`, `pydantic==2.14.4`, `pillow==13.0.0`, and `python-dotenv==1.2.4` in `.venv`, and ran verification gates.
- **Verification Passed:**
  - Offline unit tests (`tests/test_v0_offline.py`): 3/3 passed (loader 4/9/76/18→16 dedup, composite cache key invalidation, assembler fan-out/roof ambiguity/poor-quality fallback/failed-photo isolation).
  - Live single-photo smoke test (`gemini-4-hydrogen`, `thinking_level="low"`, `store=False`): succeeded on first call (`Open meter cabinet`, detected ceramic screw-in fuses & outdated board).
  - 8-photo pilot (`outputs/v0_pilot_result.json`, `outputs/v0_pilot_report.md`): 8/8 succeeded; rerun inside network-isolated sandbox verified 8/8 cache hits (0 live API calls).
  - Generated frozen server/UI integration fixture (`outputs/v0_fixture.sample.json`) with real Reonic UUIDs covering `filled`, `needs_human`, `missing`, and a simulated `failed` photo.
- **Files Created/Updated:**
  - Created `pyproject.toml`, `.gitignore`, `.env.example`, `src/he4t_classifier/*`, `tests/test_v0_offline.py`
  - Generated `outputs/v0_pilot_result.json`, `outputs/v0_pilot_report.md`, `outputs/v0_fixture.sample.json`
  - Updated [planning/mvp-roadmap.md](planning/mvp-roadmap.md)
  - Updated [CHANGELOG.md](CHANGELOG.md)

---

## 2026-11-28 — 15:00 · Revised v0 Plan & Froze Data Contract After Dual-Agent Review
- **Trigger:** Incorporated peer feedback from Agent D and Agent X on `v0-plan.md` and verified actual pixel dimensions of all 48 images in `input/images/` (`1408×768` × 44, `768×1376` × 3, `1376×768` × 1).
- **Key Changes Adopted:**
  - **Composite cache key & `photo_id` binding:** Cache key now hashes `(preprocessed_image_bytes, prompt_version, response_schema_hash, model, thinking_level, max_image_edge, slot_catalog_hash)` and excludes `photo_id` so identical bytes under different filenames keep distinct evidence references.
  - **Short enum slot keys + semantic deduplication:** Deduplicate 18 `ImagePart`s into 16 short enum keys (`S01`…`S16`) for LLM output (never asking the LLM to reproduce 36-char UUIDs), then fan out deterministically to all linked `(item_id, part_id)` UUIDs in the assembler.
  - **Unified contract (`ChecklistMatchResult`):** Resolved schema drift between `v0-plan.md` and `data-contracts.md`; separated `candidate_matches` from `assigned_part_ids`, added `processing_status: ok | failed`, typed `ocr_readings`, `observed_facts`, `required`, and `allowed_attachment_type`.
  - **Quality & hazard taxonomy cleanup:** Separated Reonic's 3 per-photo criteria from technical extras (`blurry_unreadable`, `cover_closed`), moved multi-angle evaluation to the assembler, removed duplicate `photo_quality` from LLM hazards, and added domain hazards (`electrical_capacity`, `roof_condition`, `shading_obstacles`, `existing_systems`).
  - **Ambiguous roof & required/optional handling:** Roof photos default to `needs_human` on both `to cover` and `not to cover` until transcript/human confirmation; optional (`required: false`) missing slots don't trigger high/medium missing-photo flags.
  - **Verification gates:** Added single-photo live smoke test first, labeled 6–8 photo pilot acceptance gate, `eval/v0_labels.csv` scorer, inline thumbnails in `v0_report.md`, and a committed `outputs/v0_fixture.sample.json` for server/UI teammates.
  - **Preprocessing:** Added `ImageOps.exif_transpose` + RGB conversion; set `max_image_edge=2048` (verified no-op on current ≤1408px images, skipping unnecessary 1536 vs 2048 benchmarking on this set).
- **Decisions Added/Updated:**
  - Updated **ADR-003** (composite cache key + `photo_id` binding).
  - Added **ADR-006** (short enum slot keys `S01`…`S16` + semantic deduplication).
  - Added **ADR-007** (thin Interactions API wrapper with `store=False` + single-photo smoke test).
- **Files Updated:**
  - Updated [planning/v0-plan.md](planning/v0-plan.md)
  - Updated [architecture/data-contracts.md](architecture/data-contracts.md)
  - Updated [planning/decisions.md](planning/decisions.md)
  - Updated [CHANGELOG.md](CHANGELOG.md)

---

## 2026-11-28 — 14:50 · Drafted Detailed MVP v0 Implementation Plan
- **Trigger:** Prepared reviewable v0 plan before starting implementation; inspected full `Image` item descriptions, Reonic's real `Photo quality check` checkbox parts, and `google-genai >= 3.5.0` Interactions API conventions.
- **Key Additions:**
  - Aligned Stage 1 `quality_issues` enum directly to Reonic's 4 `Photo quality check` checkbox criteria (reflections, brightness, fingers/shadows/obstructions, angles) plus blur and closed covers.
  - Specified Interactions API (`client.interactions.create`, `gemini-4-hydrogen`, `thinking_level="low"`, `store=False`) with SHA-256 disk cache and bounded concurrency.
  - Defined exact module layout (`src/he4t_classifier/`), `PhotoObservation` schema, slot assembler policy, 4-step verification plan, and 5 open knobs for user review.
- **Files Updated:**
  - Created [planning/v0-plan.md](planning/v0-plan.md)
  - Updated [README.md](README.md)
  - Updated [CHANGELOG.md](CHANGELOG.md)

---

## 2026-11-28 — 14:38 · Ingested Official Reonic Dataset & Updated Contracts
- **Trigger:** Added official hackathon data in `input/data_reonic_big_hack/` (`checklist.types.ts`, `checklist.example.en.json`, `transcript-1.json`, `transcript-2.json`, `transcript-3.json`).
- **Key Discoveries:**
  - `Radio`, `Checkbox`, and `Image` items all contain nested `parts[]` with UUIDs (`part.id`). Notably, 16 `Image` items expand to **18 distinct `ImagePart` upload slots** (e.g., *Photos of the roof surfaces* has both `Roof surfaces to cover` and `Roof surfaces not to cover`).
  - `checklist.example.en.json` has 4 blocks, 9 segments, 76 items (`Radio`: 20, `Freetext`: 16, `Image`: 16, `Signature`: 7, `Checkbox`: 3, `Title`: 12, `Description`: 2), and 0 `conditionalAction`s (though `checklist.types.ts` defines `show`/`hide` via `partFilled`).
  - Two blocks share the exact name `"Step 1 - Grid operator registration"` (differentiated by their child segment: `"PV system"` vs. `"Heat pump"`), so items must be keyed strictly by `item.id` / `part.id` UUIDs, never by block/segment name.
  - Transcripts use `{ meetingName, segments: [{ timeSeconds, speaker, text }] }` with ~292–334 segments (~29 min each) and generic diarized speaker labels (`"Speaker 1"`, `"Speaker 2"`, ...), requiring speaker-role inference in Stage 2.
- **Decisions Added:**
  - **ADR-004:** Key engine outputs by Reonic `item.id` and `part.id` UUIDs (with human-readable labels alongside for readability).
  - **ADR-005:** Infer speaker roles (`consultant` vs. `homeowner`) in Stage 2 transcript extraction.
- **Files Updated:**
  - Created [CHANGELOG.md](CHANGELOG.md)
  - Created [reference/reonic-data-schema.md](reference/reonic-data-schema.md)
  - Updated [architecture/data-contracts.md](architecture/data-contracts.md) (aligned to Reonic `Checklist`, `part.id`, and `timeSeconds` transcript shape)
  - Updated [context/challenge-summary.md](context/challenge-summary.md) (updated local dataset inventory)
  - Updated [planning/decisions.md](planning/decisions.md) (added ADR-004, ADR-005)
  - Updated [planning/mvp-roadmap.md](planning/mvp-roadmap.md) (marked Reonic dataset received; updated Phase 0/1 tasks)
  - Updated [README.md](README.md) (indexed new docs & changelog policy)

---

## 2026-11-28 — 14:29 · Initial Knowledge Base Created
- **Trigger:** Captured initial context from `input/context_reonic.md`, Gemini 4 model research, team role boundary (data classification engine), and incremental MVP strategy.
- **Decisions Added:**
  - **ADR-001:** Contract-first modular engine boundary.
  - **ADR-002:** Three-stage Gemini 4 pipeline (`gemini-4-hydrogen` → `gemini-4-hydrogen` → `gemini-4-neon`).
  - **ADR-003:** Content-hash (SHA-256) disk caching for Stage 1 photo observations.
- **Files Created:**
  - `docs/README.md`
  - `docs/context/challenge-summary.md`
  - `docs/architecture/pipeline-design.md`
  - `docs/architecture/data-contracts.md`
  - `docs/reference/gemini-4-models.md`
  - `docs/planning/mvp-roadmap.md`
  - `docs/planning/decisions.md`
  - `docs/eval/testing-strategy.md`
