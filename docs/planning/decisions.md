# Architecture & Engineering Decision Log

Lightweight log of key decisions made during the hackathon so context stays clear as the project grows.

---

## ADR-001: Contract-First Modular Engine Boundary
- **Date:** 2026-11-28
- **Status:** Proposed
- **Context:** Our sub-team owns data classification and checklist matching while other teammates own UI and app/server orchestration.
- **Decision:** Build the classification engine around a strict, versioned Pydantic/JSON contract (`SiteVisitInput` → `ChecklistMatchResult`) rather than coupling directly to UI or server internals.
- **Consequences:** Server/UI teammates can develop against mock outputs immediately, and we can iterate on prompts/models independently without breaking integration.

## ADR-002: Three-Stage Gemini 4 Pipeline (Hydrogen → Hydrogen → Neon)
- **Date:** 2026-11-28
- **Status:** Proposed
- **Context:** Sending 20–40 photos + a full transcript + a large checklist in one prompt is slow, expensive, hard to debug, and explicitly penalized under the judging criteria ("Technical depth").
- **Decision:** Split into:
  1. Parallel per-photo perception with `gemini-4-hydrogen` (`thinking_level="low"`).
  2. Transcript extraction with `gemini-4-hydrogen` (`thinking_level="medium"`).
  3. Text-only checklist reconciliation, conflict detection, and flagging with `gemini-4-neon` (`thinking_level="medium"`/`"high"`).
- **Consequences:** Faster iteration, clearer evidence provenance, lower cost, and easy targeted upgrades per stage.

## ADR-003: Composite Content-Hash Caching of Stage 1 Photo Analysis
- **Date:** 2026-11-28 *(updated after review)*
- **Status:** Accepted
- **Context:** Re-uploading 40+ photos on every prompt tweak or user refinement wastes latency and API quota, while keying a cache only on image bytes silently serves stale slot assignments whenever the prompt, model settings, or checklist slots change.
- **Decision:** Key the disk cache on `sha256(preprocessed_image_bytes + prompt_version + response_schema_hash + model + thinking_level + max_image_edge + slot_catalog_hash)`. Store `PhotoAnalysis` without `photo_id` and bind `photo_id` at assembly time so identical bytes under different filenames keep independent evidence references.
- **Consequences:** Safe, automatic invalidation on prompt/checklist changes, 0-call deterministic reruns on unchanged inputs, and ~2–3 second latency for user refinement loops.

## ADR-004: Key Checklist Outputs by Reonic `item.id` and `part.id` UUIDs
- **Date:** 2026-11-28
- **Status:** Accepted
- **Context:** Inspecting `checklist.types.ts` and `checklist.example.en.json` revealed that `Radio`, `Checkbox`, and `Image` items contain nested `parts[]` with UUIDs (including `Image` items with multiple distinct upload slots), and two separate blocks share the identical name `"Step 1 - Grid operator registration"`.
- **Decision:** Key all engine outputs and internal mappings by `item.id` and `part.id` UUIDs, while also returning human-readable `title`/`value`/`slot_title` strings for UI display and debugging.
- **Consequences:** Exact 1:1 round-trip compatibility with Reonic checklists and zero ambiguity on duplicate block/segment names or multi-slot `Image` items.

## ADR-005: Infer Speaker Roles in Stage 2 Transcript Extraction
- **Date:** 2026-11-28
- **Status:** Accepted
- **Context:** Official transcripts (`transcript-{1,2,3}.json`) use generic diarization labels (`"Speaker 1"`, `"Speaker 2"`, ...) rather than `"consultant"` / `"homeowner"`, and lack explicit segment IDs (only `timeSeconds`).
- **Decision:** Have Stage 2 infer a `speaker_roles` map (`consultant` vs. `homeowner` / `other`) alongside extracted facts, and cite evidence using `(segment_index, timeSeconds, speaker, quote)`.
- **Consequences:** Downstream conflict resolution knows when a claim came from a homeowner vs. a consultant, and the UI can jump directly to the exact transcript segment and timestamp.

## ADR-006: Short Enum Slot Keys (`S01`…`S16`) + Semantic Slot Deduplication
- **Date:** 2026-11-28
- **Status:** Accepted
- **Context:** Asking an LLM to reproduce 36-character UUIDs risks character errors, and two slots (`Meter 1.8.0`, `Power of attorney`) appear in both PV and Heat Pump grid-registration segments with separate `part_id`s.
- **Decision:** Deduplicate identical visual slots dynamically by normalized `(item_title, part_title)` into short enum keys (`S01`…`S16`), enforce those keys via a strict schema enum in the model response, and deterministically fan matches out to all linked `(item_id, part_id)` UUIDs in the assembler.
- **Consequences:** Zero invalid-UUID failures, deterministic multi-segment slot assignment, and cleaner prompts while staying 100% schema-driven for any Reonic checklist.

## ADR-007: Thin Interactions API Wrapper (`store=False`) with Smoke-Test Gate
- **Date:** 2026-11-28
- **Status:** Accepted
- **Context:** `google-genai >= 3.5.0` recommends the GA `v1` Interactions API (`client.interactions.create`), with `store=False` for stateless runs (note: Google documents abuse-monitoring retention and free vs. paid tier terms separately).
- **Decision:** Isolate all Gemini API calls behind `stages/gemini_client.py` and run a single-photo live smoke test first to verify image payload encoding, `store=False`, and `response_format` schema enforcement before building concurrency.
- **Consequences:** Fast failure detection on SDK/API quirks and a single-file swap path if fallback to `generate_content` is ever needed.

## ADR-008: Integrate Into Team Monorepo (`dr-nero/he4tpumpers`) as Person 1 (`src/pipeline/`)
- **Date:** 2026-11-28
- **Status:** Accepted
- **Context:** The rest of the team set up a shared TypeScript/Node.js monorepo (`https://github.com/dr-nero/he4tpumpers`) with a locked contract (`shared/contract.types.ts` + `shared/contract.schema.ts`), Express 5 + Postgres/PGlite jobs backend, and 4-person folder ownership where Person 1 owns `src/pipeline/`.
- **Decision:** Replace the standalone local Python prototype with the team's GitHub repo, preserve our `docs/` knowledge base and eval labels, upgrade `src/env.ts` + `src/pipeline/llm_client.ts` to Gemini 4 (`gemini-4-hydrogen` / `gemini-4-neon`) via `@google/genai` Interactions API (`store: false`), and port our battle-tested v0 photo triage (short `S01..SN` enum keys, canonical hazards for Person 2's `rules.ts`, OCR extraction) into `src/pipeline/photo_triage.ts` + `src/pipeline/orchestrator.ts`.
- **Consequences:** Zero cross-language glue overhead, 100% compatibility with `shared/contract.schema.ts`, `FakeLlmClient`, `vitest`, and Person 2's deterministic rule engine.

---

### Template for New Decisions
```markdown
## ADR-00X: <Short Title>
- **Date:** YYYY-MM-DD
- **Status:** Proposed | Accepted | Superseded
- **Context:** What problem or constraint forced a choice?
- **Decision:** What did we choose?
- **Consequences:** Trade-offs and follow-up impacts.
```
