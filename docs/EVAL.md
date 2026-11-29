# Evaluation

**Overall score: 93.5% on 9 ground-truth site visits** (live Gemini, `gemini-4-hydrogen`, run 2026-11-29 on `main` @ `f63aa0c`).

The score compares the pipeline against hand-written ground truth (`fixtures/synthetic_visits/*/expected_checklist.json`). Here's what counts as correct:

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

| Visit | Overall | Answers | Status | Photo slots | Hazards | Flags (all) | Conflicts | Ready |
|---|---|---|---|---|---|---|---|---|
| 01 old cabinet, Frankfurt tiles | 97% | 100% | 95% | 82% | 100% | 75% | 0% | ✓ |
| 02 asbestos roof, tank conflict | 97% | 100% | 100% | 100% | 67% | 100% | 100% | ✓ |
| 03 clean, ready for quote | 97% | 100% | 95% | 80% | 100% | 100% | 100% | ✓ |
| 04 heritage, oil, close neighbour | 92% | 100% | 100% | 88% | 17% | 100% | 100% | ✓ |
| 05 combi boiler, shading, existing PV | 87% | 100% | 95% | 63% | 0% | 100% | 100% | ✓ |
| 06 three units, dormers | 90% | 100% | 100% | 83% | 0% | 100% | 100% | ✓ |
| 07 oil, heat pump only | 86% | 90% | 86% | 70% | 25% | 100% | 100% | ✓ |
| 08 custom conditional checklist | 99% | 100% | 86% | 100% | 100% | 100% | 100% | ✓ |
| 09 multi-source edge cases | 98% | 100% | 95% | 88% | 100% | 100% | 100% | ✓ |
| **Mean** | **93.5%** | **98.9%** | **95%** | **83.6%** | **56.5%** | **97%** | **89%** | **9/9** |

Across all visits:
- High-cost flag recall: 100%.
- Anti-hallucination: 100%. No item without evidence was filled.
- Evidence grounding: 99%.
- Photo quality: 98%.
- Hidden conditional items: 100%.
- Latency: 10–47 s per visit, with all photos and the transcript processed in one run.

## Edge cases

| Case | Result |
|---|---|
| Blurry / glare photo | Quality check 98% correct in the eval; 2 clean meter photos were wrongly marked `cut_off`. |
| Photo vs. transcript conflict | 8 of 9 visits correct (89%). Missed in visit 01 (tile type, see below). |
| Missing HAK photo | Always raised as a high flag (high-flag recall 100%); unit-tested in `decide.test`. |
| Unanswered required item | Stays `missing` with a low flag, never invented (anti-hallucination 100%). |
| Custom checklist | Visit 08 scores 99%; hidden conditional items stay empty. A test checks the visit's own ids reach the pipeline. |
| Job re-run (idempotency) | Tested: a re-run replaces facts instead of adding them; a stale transcript version or a lost lease saves nothing. |
| Photo upload checks | Tested in both storage modes (disk / Postgres):<br>• JPEG/PNG by content (magic bytes)<br>• 10 MB ok, 10 MB + 1 byte → 413<br>• 20 files ok, 21 → 400<br>• duplicate names → 409<br>• no files left behind on failure |

## Photo quality gate (upload-time quick check)

This is a plain-code check with no LLM, run during the upload (`src/visits/quickCheck.ts`, `npm run eval:quality`). It measures sharpness, brightness and glare. The thresholds were tuned so that none of the 45 good fixture photos fails. The blur, dark and overexposure strengths below were chosen before running the eval.

| Set | Photos | Caught |
|---|---|---|
| Good fixture photos (should pass) | 45 | **0 wrongly rejected** |
| Real bad photos (catalog + synthetic) | 5 | 3 (60%) |
| Good photos blurred (σ 4) | 45 | 44 (97.8%) |
| Good photos blurred mildly (σ 2) | 45 | 3 (6.7%) |
| Good photos darkened (×0.25) | 45 | 44 (97.8%) |
| Good photos overexposed (+110) | 45 | 34 (75.6%); 24 as overexposed, 10 as glare |
| **All bad photos** | **185** | **128 (69.2%)** |

- **What it misses:** mild blur; a small reflection (`dojgfx`); a cut-off subject (`7fn4l1`). Those look normal in whole-image statistics, so Gemini's `qualityOk` still catches them. `photos[*].retake` combines both checks.
- **Speed:** median 32 ms, p95 53 ms per photo.

## Automated tests

21 test files, **128 tests**, all passing (`npm test`):
- **Jobs:** queue, leases, retries, sweep, concurrent workers.
- **Visits:** transcript end to end, chunked live transcript, custom checklists.
- **Photos:** upload, analysis, storage modes.
- **Overrides:** overrides and flag resolution.
- **Decision and rules:** pure-function unit tests, plus deep cross-checks.
- **Pipeline:** photo triage and transcript parsing with a fake LLM.
- **Contract and ground truth:** the shared contract, and the integrity of the ground truth and scorer.
- **Partner integrations:** Vonage, Gradium, Tavily and ClickHouse, against mocks.
- **Other:** homeowner magic-link upload, auth, health, and the `/app` frontend.

## Known failures (this run)

1. **Hazard recall 56.5%: vocabulary mismatch, not vision.**
   - The photo step may only output 7 hazard tags (`CANONICAL_HAZARD_TOKENS` in `src/pipeline/photo_triage.ts`), but the ground truth uses the 13 slugs in `fixtures/reonic/hazard_taxonomy.json`, and only 2 are shared.
   - So `oil_tank_removal_needed`, `neighbor_too_close_noise_risk`, `heavy_tree_shading` and others can't be produced. Gemini often saw the right thing under the older tag, e.g. `existing_oil_heating_or_tank`, `shading_obstacles`, `electrical_capacity_issue`.
   - Fix: give the photo step the 13-slug taxonomy, or map the old tags to the new ones.
2. **Photo slots 83.6%: neighbouring slots are confused.**
   - "Heat pump location outdoors" vs. "Scaffolding area" (garden photos).
   - "Indoor unit location" vs. "Current heating system" (boiler room).
   - "Roof surfaces to cover" vs. "not to cover".
   - The two "Photo of meter 1.8.0" items (PV and heat pump grid registration) have the same title.
   - Fix: send the slot descriptions and the visit's scope (PV / heat pump) to the photo step, and break ties between duplicate titles by block.
3. **Missed conflict in visit 01 (tile type).**
   - The photo shows Frankfurt pan tiles and the homeowner guesses beaver tails, but no transcript fact came back for the guess, so the item is `filled` instead of `conflict`, and the medium conflict flag is missing.
   - Fix: prompt the transcript step to also extract uncertain homeowner statements ("I think…").
4. **False conflicts in visit 07 (tile type, meter cabinet replacement) and visit 05 ("Is there a solar thermal system?").**
   - A photo-derived answer disagreed with the ground-truth answer. In visit 05, the existing PV panels were probably read as solar thermal; the report doesn't record the cause, so this is unconfirmed.
   - Fix: only let photo facts create conflicts above a confidence threshold, and teach the photo step the difference between PV and solar thermal.
5. **Visit 07, "Competing offer received?" left `missing`.** The transcript answers it, but no fact was extracted. That's an extraction miss.

## How to rerun

```bash
npm install
npm test                                     # 128 tests; on Windows run from E:\ (uppercase drive)
npm run eval:quality                         # photo quick check: bad photos caught vs good ones rejected (no LLM)
npm run eval -- --mode=oracle                # no LLM: checks the ground truth and scorer (100% ceiling)
npm run eval -- --mode=live --out=evals/report_live.json      # this report; needs GEMINI_API_KEY in .env
npm run dev                                  # then, in a second terminal, the full API + jobs path:
npm run eval -- --mode=api --api-url=http://localhost:3000 --user=anna --test-override
```

`--mode=live` runs the pipeline in memory (`src/pipeline/orchestrator.ts`). `--mode=api` sends each visit through the real HTTP API, database and job queue, and polls `GET /api/visits/:id`. Each live run calls Gemini and its results vary slightly from run to run.
