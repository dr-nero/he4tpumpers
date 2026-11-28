# Incremental MVP Roadmap

Goal: ship a small, runnable classification engine within the first 1–2 hours and layer capabilities cleanly without breaking the server/UI contract.

---

## Milestones

### Phase 0 — Contract & Project Skeleton *(~20 mins)*
- [x] Ingest official Reonic `checklist.types.ts`, `checklist.example.en.json`, and `transcript-{1,2,3}.json` into `input/data_reonic_big_hack/`.
- [x] Align draft data contract to Reonic's real `item.id` / `part.id` UUIDs and transcript format ([../architecture/data-contracts.md](../architecture/data-contracts.md)).
- [ ] Confirm transport with server team (Python import vs. FastAPI HTTP vs. CLI).
- [x] Create minimal Python package layout (`src/he4t_classifier/` + `pyproject.toml`).

### Phase 1 — MVP v0: Photo Classifier, Sorter & Hazard Scanner *(Done)*
- [x] Implement Reonic checklist loader extracting all `ImagePart` slots (18 slots deduplicated to 16 `S01`…`S16` keys) and fillable items dynamically.
- [x] Implement thread-safe composite SHA-256 disk cache (full prompt/temperature/schema fingerprint + lossless raw-JPEG passthrough).
- [x] Implement concurrent `gemini-4-hydrogen` (`thinking_level="low"`, `store=False`) photo analyzer returning `PhotoAnalysis` mapped to `part.id`s.
- [x] Run 1-photo smoke test + 48-photo stress test (48/48, 0 failures) + curated 8-photo labeled pilot (`eval/v0_labels.csv`: 7/8 exact + intentional poor-quality fallback, hazards TP=7/FN=0/FP=0).
- [x] Generate frozen `outputs/v0_fixture.sample.json` for server/UI teammates and log results in [../eval/v0-pilot-results.md](../eval/v0-pilot-results.md).

### Phase 2 — MVP v1: Full Checklist Matching + Transcript Reconciliation *(~1.5 hrs)*
- [ ] Implement Reonic checklist schema loader (`schema.json` + example checklist template).
- [ ] Implement Stage 2 transcript extractor (`gemini-4-hydrogen`, `thinking_level="medium"`) with verbatim quotes & segment IDs.
- [ ] Implement Stage 3 reconciler (`gemini-4-neon`, `thinking_level="medium"`) producing `ChecklistMatchResult`:
  - Strict validation of `Radio` / `Checkbox` / `Freetext` / `Image` / `Signature`
  - Missing item detection with actionable follow-up notes
  - Photo-vs-transcript `conflict` detection
  - Prioritized domain risk `flags`
- [ ] Expose via the agreed interface (`analyze_visit` + optional FastAPI endpoint).

### Phase 3 — MVP v2: Refinement Loop + Evaluation Harness *(~2 hrs)*
- [ ] Implement `refine_visit` (incremental photo addition + locked `user_overrides` + fast cached Stage 3 re-run).
- [ ] Support conditional checklist visibility rules from `schema.json`.
- [ ] Build 3–5 synthetic end-to-end test site visits with ground-truth JSON and an automated scorer (`eval/run_eval.py`).
- [ ] Tune prompts and `thinking_level` based on eval failures; log findings in `docs/eval/`.

### Phase 4 — Stretch Upgrades *(if time permits)*
- [ ] Native audio voice-note ingestion (consultant on-site recordings).
- [ ] Additional text sources (homeowner email/SMS).
- [ ] Stage 3b visual zoom-in with `gemini-4-neon` for low-confidence visual items.
- [ ] Auto-generated homeowner follow-up message listing missing photos/questions.

---

## Open Questions to Clarify with Team
1. **Integration boundary:** Will the server import our Python package directly, call a local FastAPI service, or invoke a CLI?
2. **Image payload format:** Local file paths, URLs, or base64/multipart uploads?
3. **API keys & quotas:** Which `GEMINI_API_KEY` / billing tier are we using for dev vs. demo?
