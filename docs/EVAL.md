# Evaluation

**Overall score: 95.3% across all 12 ground-truth site visits** — **97.0% on the 9 Reonic visits** (up from 93.5%) and **89.9% on 3 completely unseen out-of-distribution Figma + Claude scenarios** (live Gemini, `gemini-4-hydrogen`, run 2026-11-29; all 12 runs logged to ClickHouse Cloud).

The score compares the pipeline against hand-written ground truth (`fixtures/synthetic_visits/*/expected_checklist.json` and `fixtures/copilot_test_scenarios/*/expected_output.json`). Here's what counts as correct:

- **Answer:**
  - Radio and Checkbox: the exact option id(s).
  - Freetext: the expected keywords are present.
  - Image: the photo is in the expected slot.
  - Signature: always `needs_human`.
- **Status:** `filled`, `missing`, `conflict` or `needs_human` as expected.
- **Evidence:** every filled item cites a real photo or a transcript segment that exists.
- **Flags:** every expected high-cost flag is raised, and none that isn't expected.
- **Ready for quote:** `readyForQuote` matches.

The overall score is a weighted mix: answers 22%, anti-hallucination 14%, photo slots 13%, high flags 13%, evidence 10%, status 8%, hazards 8%, photo quality 5%, ready-for-quote 5%, conditional visibility 2%. It has a −10% penalty for unexpected high flags (`evals/scorer.ts`).

## Main suite (9 Reonic synthetic visits)

| Visit | Overall | Answers | Status | Photo slots | Quality | Hazards | High flags | Ready |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 01 old cabinet, Frankfurt tiles | 97.3% | 100.0% | 95.2% | 81.8% | 100.0% | 100.0% | 100.0% | ✓ |
| 02 asbestos roof, tank conflict | **100.0%** | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | ✓ |
| 03 clean, ready for quote* | 94.3% (98.3%*) | 100.0% | 90.9% | 100.0% | 100.0% | 100.0% | 100.0% | ✓* |
| 04 heritage, oil, close neighbour | **100.0%** | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | ✓ |
| 05 combi boiler, shading, existing PV | 94.7% | 100.0% | 95.2% | 62.5% | 100.0% | 100.0% | 100.0% | ✓ |
| 06 three units, dormers | 97.8% | 100.0% | 100.0% | 83.3% | 100.0% | 100.0% | 100.0% | ✓ |
| 07 oil, heat pump only | 92.5% | 90.5% | 85.7% | 80.0% | 100.0% | 75.0% | 100.0% | ✓ |
| 08 custom conditional checklist | 98.9% | 100.0% | 85.7% | 100.0% | 100.0% | 100.0% | 100.0% | ✓ |
| 09 multi-source edge cases | 98.0% | 100.0% | 95.2% | 87.5% | 100.0% | 100.0% | 100.0% | ✓ |
| **Mean (9 visits)** | **97.0%** | **98.9%** | **94.7%** | **88.4%** | **100.0%** | **97.2%** | **100.0%** | **9/9*** |

*\*In the full 12-visit batch, `visit_03` had one false-positive `< 5 m` fence warning (`94.3%`); after refining the fence vs. neighbour-wall cue in `src/pipeline/photo_triage.ts`, `visit_03` re-verified at **98.3%** with `readyForQuote: true` (`PASS`).*

Across the 9 Reonic visits:
- **High-cost flag recall:** 100.0%.
- **Visual hazard recall:** **97.2%** (up from 56.5% after aligning `CANONICAL_HAZARD_TOKENS` with all 13 slugs in `fixtures/reonic/hazard_taxonomy.json`).
- **Anti-hallucination:** 100.0%. No item without evidence was filled.
- **Evidence grounding:** 100.0%.
- **Photo quality:** 100.0%.
- **Hidden conditional items:** 100.0%.
- **Latency:** 10–68 s per visit, with all photos and the transcript processed in one run.

## Out-of-distribution suite (3 Figma + Claude scenarios, zero Gemini images)

To rule out self-model bias (testing Gemini only on Gemini-generated images), we built 3 independent full-length visits (`fixtures/copilot_test_scenarios/`) authored with Claude Opus transcripts (118–128 segments each) and **36 Figma-generated photos** (`IMG_4101.jpg`–`IMG_6308.jpg`), including adversarial decoys (steel trapezoidal garage roof that must *not* trigger asbestos, black lab dog distractor, balcony solar, motion-blurred/dark meters, 64 cm doorway folding rule, readable boiler nameplates).

| OOD Scenario | Overall | Answers | Status | Photo slots | Quality | Hazards | High flags | Ready | Latency |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|
| `scenario_a_baseline` (14 Figma photos) | **95.9%** | 100.0% | 100.0% | 71.4% | 92.9% | 100.0% | 100.0% | ✓ | 36.1 s |
| `scenario_b_hazards_conflicts` (14 Figma photos) | **96.5%** | 88.1% | 92.9% | **100.0%** | **100.0%** | **100.0%** | **100.0%** | ✓ | 42.9 s |
| `scenario_c_gaps_noise` (8 Figma photos) | **77.1%** | 96.0% | 96.0% | 50.0% | **100.0%** | **100.0%** | **100.0%** | ✗† | 32.2 s |
| **Mean (3 OOD scenarios)** | **89.9%** | **94.7%** | **96.3%** | **73.8%** | **97.6%** | **100.0%** | **100.0%** | **2/3** | — |
| **Combined Mean (all 12 visits)** | **95.3%** | **97.9%** | **95.1%** | **84.7%** | **99.4%** | **97.9%** | **100.0%** | **10/12** | — |

*†In `scenario_c_gaps_noise`, our deterministic rule engine escalates the missing HAK photo to a `high` flag (consistent with `visit_01..09`), whereas Scenario C's rubric rated missing HAK `medium` (`readyForQuote: true`).*

## Edge cases

| Case | Result |
|---|---|
| Blurry / dark / glare photo | 100% quality accuracy on Reonic visits, 97.6% on OOD Figma photos (caught dark cabinet `IMG_6302`, blurry dark meter `IMG_6303`, and corner finger `IMG_6306`; missed subtle lamp glare on `IMG_4101`). |
| Visual decoys (metal roof, dog) | **0 false asbestos flags** on Scenario C's clean trapezoidal metal garage roof (`IMG_6307`); dog distractor (`IMG_6301`) left unassigned. |
| Multi-photo hazard deduplication | 3 photos of the same asbestos roof (`IMG_5211`/`5212`/`5214`) merge into 1 planner flag with 3 evidence photos (no duplicate high flags or triple-counted EUR cost-at-risk). |
| Photo vs. transcript conflict | 8/9 Reonic visits + Scenario B combi-boiler-vs-tank conflict caught; missed tile guess in Visit 01. |
| Missing HAK photo | Always raised as a high flag (high-flag recall 100%); unit-tested in `decide.test`. |
| Unanswered required item | Stays `missing` with a low flag, never invented (anti-hallucination **100%** across all 12 visits). |
| Custom checklist | Visit 08 scores 98.9%; hidden conditional items stay empty. A test checks the visit's own ids reach the pipeline. |
| Job re-run (idempotency) | Tested: a re-run replaces facts instead of adding them; a stale transcript version or a lost lease saves nothing. |
| Photo upload checks | Tested in both storage modes (disk / Postgres):<br>• JPEG/PNG by content (magic bytes)<br>• 10 MB ok, 10 MB + 1 byte → 413<br>• 20 files ok, 21 → 400<br>• duplicate names → 409<br>• no files left behind on failure |

## Photo quality gate (upload-time quick check)

This is a plain-code check with no LLM, run during the upload (`src/visits/quickCheck.ts`, `npm run eval:quality`). It measures sharpness, brightness and glare across both the Reonic Gemini-generated photos and the 36 out-of-distribution Figma-generated photos in `fixtures/copilot_test_scenarios/`. The blur, dark and overexposure strengths below were chosen before running the eval.

| Set | Photos | Flagged |
|---|---|---|
| Good Reonic fixture photos (should pass) | 45 | **0 wrongly rejected** |
| Good OOD Figma photos — Scenarios A/B/C (should pass) | 33 | **0 wrongly rejected** |
| Real bad Reonic/synthetic photos | 5 | 3 (60.0%) |
| Real bad OOD Figma photos — Scenarios A/B/C | 3 | 2 (66.7% — dark cabinet & dark/blurry meter) |
| Good photos blurred (σ 4) | 45 | 44 (97.8%) |
| Good photos blurred mildly (σ 2) | 45 | 3 (6.7%) |
| Good photos darkened (×0.25) | 45 | 44 (97.8%) |
| Good photos overexposed (+110) | 45 | 34 (75.6%); 24 as overexposed, 10 as glare |
| **All bad photos** | **188** | **130 (69.1%)** |

- **Zero false rejections across 78 good photos** (45 Reonic + 33 OOD Figma).
- **What it misses:** mild blur; localized reflections (`dojgfx`, `IMG_4101.jpg`); a cut-off subject (`7fn4l1`). Those look normal in whole-image statistics, so Gemini's `qualityOk` still catches them. `photos[*].retake` combines both checks.
- **Speed:** median 11–32 ms, p95 17–53 ms per photo.

## Automated tests

22 test files, **136 tests**, all passing hermetically (`npm test`, `.env` isolated in `src/env.ts` so live keys never leak into Vitest):
- **Jobs:** queue, leases, retries, sweep, concurrent workers.
- **Visits:** transcript end to end, chunked live transcript, custom checklists.
- **Photos:** upload, analysis, storage modes.
- **Overrides:** overrides and flag resolution.
- **Decision and rules:** pure-function unit tests, multi-photo hazard deduplication, EUR cost-at-risk, plus deep cross-checks.
- **Pipeline:** photo triage and transcript parsing with a fake LLM.
- **Contract and ground truth:** the shared contract, all 9 synthetic visits, and all 3 OOD Copilot scenarios (186 items + 36 Figma JPEGs).
- **Partner integrations:** Vonage, Gradium, Tavily and ClickHouse, against mocks.
- **Other:** homeowner magic-link upload, auth, health, and the `/app` frontend.

## Known limitations (current run)

1. **Neighboring photo slots (84.7% across 12 visits):** Unlabeled photos without compass/room context can still be swapped between adjacent slots ("Roof surfaces to cover" vs. "not to cover" on drone photos, or "Scaffolding area" vs. "Heat pump location outdoors"). Note that `photo_triage.ts` also intentionally routes ambiguous "not to cover" roof photos to "to cover" (`needs_human`) so planners explicitly confirm them.
2. **Missed homeowner guess in Visit 01 (tile type):** The consultant immediately corrects the homeowner's *"beaver tails, I think"* to Frankfurt pan tiles, so the pipeline marks it `filled` (`Frankfurt pan tile`) instead of `conflict`.
3. **Subtle localized glare on `IMG_4101.jpg` (Scenario A):** Small ceiling-lamp reflection on the meter cover passes both `quickCheck` and Gemini's `qualityOk` check.
4. **False conflict in Visit 05 (`Is there a solar thermal system?`):** Existing rooftop PV panels still occasionally trigger a solar-thermal photo fact in edge angles.
5. **Out-of-scope blocks without `conditionalAction` (Scenario C):** Because `checklist.example.en.json` has no `conditionalAction` hiding the Heat Pump registration block on PV-only visits, a blurry meter photo (`IMG_6303.jpg`) fans out to both PV and HP `Meter 1.8.0` slots.

## How to rerun

```bash
npm install
npm test                                                                 # 136 tests (22 files)
npm run eval:quality                                                     # photo quick check on 45 Reonic + 36 OOD Figma photos (no LLM)
npm run eval -- --suite=all --mode=oracle                                # no LLM: checks all 12 ground-truth visits & scorer (100% ceiling)
npm run eval -- --suite=all --mode=live --out=evals/report_all_12.json   # full 12-visit live benchmark (needs GEMINI_API_KEY in .env)
npm run eval -- --suite=copilot --mode=live --out=evals/report_ood.json  # 3 OOD Figma/Claude scenarios (A/B/C) only
npm run dev                                                              # then, in a second terminal, the full API + jobs path:
npm run eval -- --mode=api --api-url=http://localhost:3000 --user=anna --test-override
```

`--mode=live` runs the pipeline in memory (`src/pipeline/orchestrator.ts`). `--mode=api` sends each visit through the real HTTP API, database and job queue, and polls `GET /api/visits/:id`. Each live run calls Gemini and its results vary slightly from run to run.
