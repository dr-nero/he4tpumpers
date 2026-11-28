# Distil Labs Offline Model Dataset Bundle (Person 4 → Person 5)

Ready-to-upload **OpenAI-messages JSONL** dataset generated directly from the 9 synthetic ground-truth visits in `fixtures/synthetic_visits/` and visual summaries in `fixtures/reonic/image_catalog.json`.

Designed for **Person 5's Distil Labs offline model**, so Reonic consultants can still fill checklists locally when they have no cell/internet reception (e.g., basement boiler rooms or rural homes).

## Included Files
- `train.jsonl` — Per-item grounded extraction examples from **7 training visits** (`visit_01`, `visit_04`, `visit_05`, `visit_06`, `visit_07`, `visit_08`, `visit_09`), including filled fields, anti-hallucination `missing` examples, `Signature -> needs_human`, and photo-vs-transcript conflicts.
- `test.jsonl` — Held-out evaluation split from **2 unseen visits** (`visit_02_asbestos_roof_tank_conflict` + `visit_03_clean_ready_for_quote`) with **zero visit/transcript leakage** from `train.jsonl`.
- `visits_full.jsonl` — Full-visit extraction examples (1 row per visit, including `readyForQuote` and flags) if distilling a single-call offline extractor.
- `job_description.json` — Distil Labs task description and split metadata.

## Regenerate Dataset
```bash
# Works with either tsx or Node 22+/25 native TS execution
npx tsx evals/export_distil_dataset.ts

# Optional flags: customize output folder, transcript truncation, or held-out test visits
npx tsx evals/export_distil_dataset.ts --out-dir=fixtures/distil_labs --max-chars=12000 --test-visits=visit_02_asbestos_roof_tank_conflict,visit_03_clean_ready_for_quote
```

## Benchmark Offline Distil Model vs. Cloud Gemini
Once Person 5 serves the distilled model locally via Ollama (`http://localhost:11434/v1`) or vLLM (`http://localhost:8000/v1`):

```bash
# Run offline distilled model through the exact same 9-visit eval suite
npm run eval -- --mode=offline --offline-url=http://localhost:11434/v1 --offline-model=reonic-distil --out=evals/report_offline.json

# Compare Offline (Distil Labs) vs. Cloud (Gemini) side-by-side
npm run eval -- --compare=evals/report_offline.json,evals/report_modular.json
```
