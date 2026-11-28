# Synthetic Site Visits & Evaluation Suite (Person 4)

Five ground-truth site visits built from Reonic's starter photos (`fixtures/reonic/images/`) and realistic transcripts (`fixtures/reonic/transcripts/` + synthetic conversations). Every `itemId` and `partId` is verified against `fixtures/reonic/checklist/checklist.example.en.json`.

## Included Test Visits

| Visit Folder | Difficulty | What It Tests | Expected `readyForQuote` |
|---|---|---|---|
| `visit_01_old_cabinet_frankfurt` | `tricky` | Full PV + HP using Reonic `transcript-1.json`: old screw-fuse meter cabinet (`HIGH`), missing HAK photo (`HIGH`), homeowner "beaver tail" vs. Frankfurt pan tile photo (`CONFLICT`), flash glare on meter LCD (`LOW` quality), 2-meter merge, timeline revision (ASAP → 4–6 months), unmentioned heritage status (`missing`). | `false` |
| `visit_02_asbestos_roof_tank_conflict` | `tricky` | Weathered corrugated fibre-cement roof (`HIGH` suspected asbestos hazard), 1974 wooden screw-fuse cabinet (`HIGH`), homeowner claims "instantaneous heater under sink" vs. photo showing hot water tank (`CONFLICT`), blurry finger-in-frame + glare photo (`LOW` quality), 3×35 A HAK + wallbox, anti-hallucination on 3 unmentioned fields. | `false` |
| `visit_03_clean_ready_for_quote` | `clean_control` | **Negative control:** modern compliant meter cabinet with spare field, closed HAK photo, crisp glare-free 1.8.0 reading, clear scaffolding walkway, 25 m neighbor distance, zero conflicts. Catches false-positive high flags. | `true` |
| `visit_04_heritage_oil_close_neighbor` | `edge_case` | Listed half-timbered house (`heritage=Yes`), cracked red beaver tail tiles, glass conservatory blocking scaffolding (`No`), existing solar thermal (`Yes`), 2005 oil boiler + oil tanks, `< 5 m` narrow alley to neighbor, 71 cm door / 185 cm beam, old screw-fuse cabinet (`HIGH`), missing HAK + 1.8.0 photos. | `false` |
| `visit_05_combi_shading_existing_pv` | `edge_case` | Semi-detached house with kitchen gas combi boiler (no hot water tank), existing 3.2 kWp PV (2016, SMA), heavy tree shading on non-covered roof face, tiny hallway meter cabinet needing replacement (`HIGH`), cut-off meter 1.8.0 photo (`LOW` quality: `cut_off`), Relay contact control box, unmentioned roof pitch & DOB (`missing`). | `false` |

## Running the Eval Suite

```bash
# Verify ground truth & 100% oracle ceiling (no API keys needed)
npm run eval -- --mode=oracle

# Run live Gemini pipeline against all 5 visits (requires GEMINI_API_KEY in .env)
npm run eval -- --mode=live --out=evals/report_gemini.json

# Compare Cloud (Gemini) vs. Offline (Distil Labs) or baseline side-by-side
npm run eval -- --compare=evals/report_baseline.json,evals/report_gemini.json

# Test a single visit or output JSON
npm run eval -- --mode=live --visit=visit_02_asbestos_roof_tank_conflict
npm run eval -- --mode=fake --json
```

All 48 Reonic photos are also cataloged in `fixtures/reonic/image_catalog.json` for quick reference across the team.
