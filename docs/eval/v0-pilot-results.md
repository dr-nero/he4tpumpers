# MVP v0 Evaluation Results — Python Prototype Baseline

> **Note (2026-11-28):** These baseline metrics were measured on the **Python v0 prototype** prior to migrating into the team's TypeScript monorepo (`dr-nero/he4tpumpers`). File paths below (`outputs/…`, `input/images/…`) refer to that prototype run; the curated pilot labels are preserved at [v0_labels.csv](v0_labels.csv), and live TypeScript pipeline verification is tracked in [../CHANGELOG.md](../CHANGELOG.md).

Date: **2026-11-28** · Model: `gemini-4-hydrogen` (`thinking_level="low"`, `store=False`)

---

## 1. Curated 8-Photo Labeled Pilot (Acceptance Gate)

Source fixture: [../../eval/v0_labels.csv](../../eval/v0_labels.csv)  
Output JSON: [../../outputs/v0_curated_pilot_result.json](../../outputs/v0_curated_pilot_result.json) · Visual Report: [../../outputs/v0_curated_pilot_report.md](../../outputs/v0_curated_pilot_report.md)

| Photo ID | Scenario Tested | Model Slot(s) | Quality | Hazards Detected | Result |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `Gemini_Generated_Image_7fn4l17fn4l17fn4.jpeg` | Shared `Meter 1.8.0` + legible `1.8.0` reading (`48312.7 kWh`), no meter number | `S13` (fanned out to PV + HP) | `ok=True` | — | `needs_human` (missing meter number OCR) |
| `Gemini_Generated_Image_dojgfxdojgfxdojg.jpeg` | Illegible `Meter 1.8.0` with strong flash glare | `S13` | `ok=False` (`reflection_glare`, `blurry_unreadable`) | — | `needs_human` (OCR + glare) |
| `Gemini_Generated_Image_j2dsl7j2dsl7j2ds.jpeg` | Suspected asbestos corrugated fibre cement roof | `S02` (+ `S03` rerouted) | `ok=True` | `asbestos_risk` (HIGH), `roof_condition` (MED) | `needs_human` (ambiguous roof intent) |
| `Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg` | Outdated screw-fuse meter cabinet | `S05` | `ok=True` | `meter_cabinet` (HIGH), `electrical_capacity` (HIGH) | `filled` |
| `Gemini_Generated_Image_fyapcnfyapcnfyap.jpeg` | Blurry exterior roof/house photo with finger + sun glare | `S01`, `S02` | `ok=False` (`finger_shadow_obstruction`, `reflection_glare`, `blurry_unreadable`) | `shading_obstacles` (MED) | Rejected from `S02` (clean photo won); fallback `needs_human` on `S01` (sole candidate) |
| `Gemini_Generated_Image_lqvh9llqvh9llqvh.jpeg` | Unrelated photo (existing EV wallbox in garage) | `[]` | `ok=True` | `existing_systems` (MED) | No false slot fill |
| `Gemini_Generated_Image_jqbxgmjqbxgmjqbx.jpeg` | Open service connection box with `3 x 35 A` fuses | `S15` | `ok=True` | — | `filled` + OCR `fuse_rating=3 x 35 A` |
| `Gemini_Generated_Image_2lwd9u2lwd9u2lwd.jpeg` | Current oil-fired heating system + 2 oil tanks | `S07` | `ok=True` | `existing_systems` (MED) | `filled` |

### Quantitative Scores (`eval_v0.py`)
- **Evaluated:** `8/8` (`failed=0`, `absent=0`)
- **Slot Exact Match:** `7/8` (`87.5%`) — the 1 delta (`fyapcnfyapcnfyap.jpeg`) is intentional behavior: it was properly rejected from `S02` (`rejected_part_ids`) because a clean roof photo existed, while attached to `S01` under `needs_human` because it was the sole scaffolding candidate in this 8-photo subset.
- **Hazard Detection:** **`TP=7, FN=0, FP=0`** (100% precision & recall across `asbestos_risk`, `meter_cabinet`, `electrical_capacity`, `roof_condition`, `existing_systems`, and `shading_obstacles`).

---

## 2. Full 48-Photo Stress Run (`input/images/`)

Output JSON: [../../outputs/v0_all48_result.json](../../outputs/v0_all48_result.json) · Visual Report: [../../outputs/v0_all48_report.md](../../outputs/v0_all48_report.md)

- **Reliability:** `48/48` processed with `0` failures using 6 concurrent workers.
- **Flag Grouping:** Collapsed all multi-photo hazards into **10 clean category-grouped flags** (instead of 40+ per-photo duplicates):
  - `[HIGH] asbestos_risk` (1 photo), `[HIGH] meter_cabinet` (5 photos), `[HIGH] electrical_capacity` (5 photos)
  - `[MEDIUM] access_clearance` (10 photos), `[MEDIUM] existing_systems` (7 photos), `[MEDIUM] roof_condition` (8 photos), `[MEDIUM] shading_obstacles` (9 photos), `[MEDIUM] missing_required` (`Nameplate of the current heating system`)
  - `[LOW] photo_quality` (2 poor-quality candidate photos: `fyapcnfyapcnfyap.jpeg` and `dojgfxdojgfxdojg.jpeg`)
- **Bug Caught & Fixed from 48-Photo Run:** Parent `item_description` (*"current heating system and its nameplate"*) leaked `ocr_critical=True` onto the non-OCR `Current heating system` part. Scoped `_is_ocr_critical` strictly to `part_title + part_description` in `checklist_loader.py` and verified `S07` now marks `filled`.
- **Note for Demo:** The 48 provided hackathon images come from mixed fictional properties, so the 48-photo run serves as a coverage & resilience stress test; demo visits should use coherent per-property photo subsets paired with matching transcripts.
