# Synthetic Site Visits & Evaluation Suite (Person 4)

Nine ground-truth site visits built from Reonic's starter photos (`fixtures/reonic/images/`), derived exposure edge-case photos (`fixtures/synthetic_images/`), all **3 Reonic starter transcripts** (`transcript-1.json`, `transcript-2.json`, `transcript-3.json`), synthetic transcripts, and a second custom checklist with `conditionalAction` show/hide rules (`fixtures/synthetic_checklists/conditional_pv_hp_checklist.json`).

Every `itemId`, `partId`, and `hiddenItemId` is validated in `test/eval.test.ts` against its checklist template.

## Included Test Visits (9 Visits)

| Visit Folder | Checklist / Transcript | Difficulty | What It Tests | Expected `readyForQuote` |
|---|---|---|---|---|
| `visit_01_old_cabinet_frankfurt` | Reonic example / **`transcript-1.json`** | `tricky` | Old screw-fuse meter cabinet (`HIGH`), missing HAK photo (`HIGH`), homeowner "beaver tail" vs. Frankfurt pan tile photo (`CONFLICT`), flash glare (`glare_reflection`), 2-meter merge, timeline revision (`ASAP → 4–6 months`), unmentioned heritage status (`missing`). | `false` |
| `visit_02_asbestos_roof_tank_conflict` | Reonic example / synthetic | `tricky` | Suspected asbestos corrugated roof (`HIGH`), 1974 wooden screw-fuse cabinet (`HIGH`), homeowner "instantaneous heater" vs. boiler tank photo (`CONFLICT`), `blurry` + `finger_or_obstruction` + `glare_reflection`, 3×35 A HAK + wallbox, 3 anti-hallucination missing fields. | `false` |
| `visit_03_clean_ready_for_quote` | Reonic example / synthetic | `clean_control` | **Negative control:** modern compliant cabinet with spare field, closed HAK, crisp 1.8.0 reading, clear scaffolding, 25 m neighbor distance, `Photo quality check` checkbox passes, zero conflicts. Catches false-positive high flags. | `true` |
| `visit_04_heritage_oil_close_neighbor` | Reonic example / synthetic | `edge_case` | Listed half-timbered house (`heritage=Yes`), cracked beaver tail tiles, glass conservatory blocking scaffolding (`No`), solar thermal (`Yes`), oil boiler + tanks, `< 5 m` narrow alley, 71 cm / 185 cm passage, old brick cabinet (`HIGH`), missing HAK + 1.8.0 photos. | `false` |
| `visit_05_combi_shading_existing_pv` | Reonic example / synthetic | `edge_case` | Gas combi boiler (no tank), existing 3.2 kWp PV (2016, SMA), heavy tree shading, tiny hallway cabinet (`HIGH`), `cut_off` meter 1.8.0 photo, Relay contact control box, anti-hallucination on roof pitch & DOB. | `false` |
| `visit_06_fischer_three_unit_dormers` | Reonic example / **`transcript-2.json`** | `tricky` | Full PV + battery + HP: husband corrects wife on existing 800 W balcony solar kit (2024), timeline revised `ASAP → 2–3 months`, 7.40 m measured vs. 10–12 m guessed neighbor distance, 3-generation layout officially SFH on paper, 2-meter merge numbers + smart meter change, modern 2000 cabinet (no replacement), 76×185 cm passage. | `true` |
| `visit_07_hoffmann_oil_hp_only` | Reonic example / **`transcript-3.json`** | `tricky` | **Heat-pump-only** oil replacement: PV-only fields stay `missing`, covers entire `Step 1 - Grid operator registration > Heat pump` block (DOB, Module 1, EEBUS, meter `1ITR0057214869`, hallway location, `Apply for a meter = No`), late-transcript roof pitch correction (`40° → 35°` from invoice), 3.60 m measured neighbor (`< 5 m`), old Ferraris cabinet (`HIGH` overlooked where consultant was unsure), glare retake. | `false` |
| `visit_08_conditional_pv_only` | **`conditional_pv_hp_checklist.json`** / synthetic | `edge_case` | **"Any checklist" & `conditionalAction` stretch goal:** PV-only flat-roof visit proving checklist-agnosticism and `show`/`hide` visibility — hidden Heat Pump block, hidden Existing PV specs, and hidden Tile profile MUST stay omitted/empty (`hiddenItemIds`). | `true` |
| `visit_09_multisource_exposure_edge_cases` | Reonic example / synthetic + **email & voice note** | `edge_case` | Completes 100% coverage of all 6 `PhotoQualityIssue` values via `boiler_room_too_dark.jpeg` (`too_dark`) and `meter_overexposed.jpeg` (`overexposed`), missing heating nameplate slot (`02baa8c8-...`), plus companion `follow_up_email.json` and `voice_note.json` fixtures for multi-source stretch goals. | `true` |

## Companion Reference Assets
- `fixtures/reonic/image_catalog.json` — Visual catalog of all 48 starter images.
- `fixtures/reonic/hazard_taxonomy.json` — Canonical hazard slug list, severities, and cost impacts for Person 1 (`photo_triage.ts`) & Person 2 (`rules.ts`).
- `fixtures/distil_labs/` — Pre-generated Distil Labs OpenAI-messages JSONL bundle (`train.jsonl`, `test.jsonl`, `visits_full.jsonl`, `job_description.json`) exported via `evals/export_distil_dataset.ts` for Person 5's offline model.
- `fixtures/demo_pack/` — Timed 2-minute demo script and exact upload manifest (`demo_manifest.json`).
- `evals/clickhouse_schema.sql` — ClickHouse `visit_runs` table DDL and benchmark queries.

## Running the Eval Suite

```bash
# 1. Verify ground truth & 100% oracle ceiling across all 9 visits (no API keys needed)
npm run eval -- --mode=oracle

# 2. Run single-giant-prompt baseline vs. modular pipeline (proves Technical Depth criterion)
npm run eval -- --mode=baseline --out=evals/report_baseline.json
npm run eval -- --mode=live     --out=evals/report_modular.json
npm run eval -- --compare=evals/report_baseline.json,evals/report_modular.json

# 3. Benchmark Person 5's local Distil Labs offline model (Ollama/vLLM) vs. Cloud Gemini
npm run eval -- --mode=offline --offline-url=http://localhost:11434/v1 --offline-model=reonic-distil --out=evals/report_offline.json
npm run eval -- --compare=evals/report_offline.json,evals/report_modular.json

# 4. Regenerate Distil Labs train/test JSONL bundle from all 9 visits
npx tsx evals/export_distil_dataset.ts

# 5. Evaluate the live worker-backed REST API end-to-end (incl. PATCH override & flag resolution)
npm run eval -- --mode=api --api-url=http://localhost:3000 --user=anna --test-override

# 6. Run a single visit or output JSON
npm run eval -- --mode=live --visit=visit_07_hoffmann_oil_hp_only
npm run eval -- --mode=fake --json
```
