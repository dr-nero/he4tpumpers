<<<<<<< HEAD
# Site Visit Copilot

Express 5 + TypeScript backend with a plain HTML page in `public/`.

## Setup
```powershell
Copy-Item .env.example .env   # then fill DATABASE_URL and GEMINI_API_KEY
npm install
npm run dev                   # http://localhost:3000
=======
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
>>>>>>> a806038961e9f88363a55f72108ab89b5afdd864
```
Tests: `npm test`. Types: `npm run typecheck`.

## Workers (coming in slice 2)
Run `npm run worker` in 2–3 extra terminals. They process photo and transcript jobs from the `jobs` table.

## Database
- Postgres via `DATABASE_URL` (we use Neon). Migrations in `migrations/` run once at startup.
- PGlite (in-memory Postgres) is only used in tests, so `npm test` needs no `DATABASE_URL`.

<<<<<<< HEAD
## What's inside
| File | What it does |
|---|---|
| `src/server.ts` | API process, graceful shutdown |
| `src/worker.ts` | worker process (job claim loop) |
| `src/app.ts` | Express app: JSON body, request logs, routes, error handler, static `public/` |
| `src/db.ts` | `query` / `transaction` API; runs migrations |
| `src/auth.ts` | dev login via `x-user-id` header -> `req.user`; `requireAdmin` |
| `src/errors.ts` | `HttpError`, `notFound()`, `forbidden()`, zod -> 400, `{error:{code,message}}` |
| `src/env.ts` | config validated with zod |
| `src/log.ts` | JSON logs |
| `src/routes/` | `/health`, `/ready`, `/api/me`, `/api/jobs` (admin) |
| `public/index.html` | user picker + `api()` helper that sends the login header |
| `test/` | `setup()` helper with an in-memory DB |
=======
## Architecture Principles
- **Multi-step pipeline, not one giant prompt:** photo quality/slot triage → transcript extraction → deterministic conflict & hazard decision (`decide.ts` + `rules.ts`) → schema-grounded checklist mapping.
- **LLM extracts, plain code decides:** deterministic code computes `filled` / `missing` / `conflict` / `needs_human`, cost-impact flags (`high` / `medium` / `low`), and `readyForQuote`.
- **Overrides always win:** human corrections in the UI supersede extracted facts without mutating raw evidence.
>>>>>>> a806038961e9f88363a55f72108ab89b5afdd864
