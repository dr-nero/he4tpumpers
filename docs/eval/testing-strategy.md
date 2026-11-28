# Evaluation & Synthetic Testing Strategy

Because real site-visit data cannot be shared (GDPR) and the provided example photos and transcripts are not paired into complete visits, **creating our own synthetic end-to-end test visits with known ground truth** is both how we verify accuracy and a highlighted judging criterion ([../../input/context_reonic.md](../../input/context_reonic.md#L60-L62)).

---

## 1. Planned Synthetic Test Visits

Each test visit consists of:
- A curated subset of photos from `input/images/` (plus any newly generated edge-case images)
- A matching fictional consultant ↔ homeowner transcript
- A hand-verified `expected.json` ground-truth checklist + expected flags

| Case ID | Scenario | What It Tests |
| :--- | :--- | :--- |
| `visit_01_clean_pv` | Straightforward PV-only visit with clear photos and consistent transcript | Baseline accuracy across `Radio`, `Checkbox`, `Freetext`, `Image` sorting; Heat Pump block skipped/not applicable |
| `visit_02_hazards_and_gaps` | Visit containing old screw-fuse meter cabinet, corrugated fibre cement (asbestos risk) roof, one blurry photo, and missing house connection box photo | High-priority hazard flag recall, photo quality rejection, `missing` status + helpful follow-up notes |
| `visit_03_conflicts_hp_pv` | Combined PV + Heat Pump visit where homeowner claims instantaneous water heater & spacious access, while photos show a hot water storage tank and narrow stairwell | Cross-modal `conflict` detection with dual evidence citations (`photo` + `transcript`) |
| `visit_04_refinement` | Starts from `visit_02`, then user adds the missing house connection box photo and manually overrides one field | Incremental refinement: missing slot transitions to `filled`, override is preserved, unchanged photos hit cache |

---

## 2. Core Metrics to Track
- **Option Exact Match (`Radio` / `Checkbox`):** % of filled choice items matching ground truth.
- **Image Slot Precision & Recall:** % of photos assigned to the right checklist `Image` slot(s).
- **Conflict Recall:** % of planted photo-vs-transcript contradictions flagged as `conflict` with both sources cited.
- **Critical Hazard Recall:** Must be **100%** on high-cost surprises (outdated meter cabinet, possible asbestos roof).
- **Hallucination / False-Fill Rate:** % of intentionally missing items wrongly filled instead of marked `missing`.
- **Evidence Validity:** Every `filled` / `conflict` item references an existing `photo_id` or valid `segment_id` from the input.

---

## 3. Future Artifacts in This Folder
As evals run, store results here:
- `docs/eval/cases/` — synthetic visit definitions & expected ground truth (or in `tests/fixtures/` linked from here)
- `docs/eval/run-log.md` — accuracy & latency comparisons across prompt versions and `thinking_level` settings
- `docs/eval/known-limitations.md` — honest failure modes to present during the 5-minute demo
