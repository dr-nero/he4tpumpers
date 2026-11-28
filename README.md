# HE4TPUMPERS — Reonic Site Visit Copilot

Big Berlin Hack 2026 submission (**dr-nero/he4tpumpers**, deadline Sunday 14:00).

An AI copilot that ingests unsorted site visit photos + meeting transcripts (and optional voice notes), fills out Reonic's nested checklist schema with photo/quote evidence, detects cross-source conflicts and cost-impacting hazards (old screw-fuse meter cabinets, suspected asbestos roofs, missing house connection boxes), and lets planners review and override answers.

## 4-Person Folder Ownership
- `shared/` — Locked Backend ↔ Frontend JSON contract (`contract.types.ts`, `contract.schema.ts`, `mock_response.json`).
- `src/pipeline/` (**Person 1**) — Modular Gemini pipeline (`llm_client.ts`, `photo_triage.ts`, `transcript_parser.ts`, `checklist_mapper.ts`, `orchestrator.ts`).
- `src/integrations/` (**Person 2**) — Deterministic conflict & cost-impact rule engine (`decide.ts`, `rules.ts`) + partner adapters (`gradium.ts`, `tavily.ts`, `clickhouse.ts`, `vonage.ts`).
- `frontend/` (**Person 3**) — Interactive checklist + evidence + flag-resolution UI (can develop immediately against `shared/mock_response.json`).
- `fixtures/` & `evals/` (**Person 4**) — Reonic reference inputs (`fixtures/reonic/`), synthetic ground-truth visits (`fixtures/synthetic_visits/`), and automated scorer (`evals/run_eval.ts`).

> Note: `./data/` is gitignored and reserved for the local PGlite database runtime.

## Quickstart
```bash
cp .env.example .env   # Add GEMINI_API_KEY (+ optional partner keys)
npm install
npm test               # Runs vitest + contract tests
npm run typecheck      # TypeScript strict check across src, test, shared, evals
npm run eval           # Validates contract & runs synthetic visit evals
npm run dev            # Starts Express 5 API + inline job worker on http://localhost:3000
```

## Architecture Principles
- **Multi-step pipeline, not one giant prompt:** photo quality/slot triage → transcript extraction → deterministic conflict & hazard decision (`decide.ts` + `rules.ts`) → schema-grounded checklist mapping.
- **LLM extracts, plain code decides:** deterministic code computes `filled` / `missing` / `conflict` / `needs_human`, cost-impact flags (`high` / `medium` / `low`), and `readyForQuote`.
- **Overrides always win:** human corrections in the UI supersede extracted facts without mutating raw evidence.
