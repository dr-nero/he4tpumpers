# AGENTS.md

Guide for AI agents and reviewers reading this repository. Start with [README.md](README.md), then use this file to find your way around.

## What this is
Reonic Site Visit Copilot. It turns site-visit photos, a meeting transcript, voice notes and homeowner replies into Reonic's installation checklist. Every answer comes with photo or quote evidence. It flags missing, conflicting and cost-relevant items, and a correction or new photo updates the checklist.

Core rule: **the LLM extracts, plain code decides, and human overrides always win.**

## Verify in 3 commands (no keys, no database needed)
```bash
npm ci
npm run typecheck   # strict TypeScript
npm test            # vitest, in-memory PGlite + fake LLM, fully offline
```
Evaluation results: [docs/EVAL.md](docs/EVAL.md). HTTP API: [docs/API.md](docs/API.md). Architecture: [docs/TECHNICAL.md](docs/TECHNICAL.md). Partner evidence: [docs/PARTNERS.md](docs/PARTNERS.md).

## Folder layout
| Path | What it holds |
|---|---|
| `src/server.ts`, `src/app.ts` | Express 5 API, security headers, serves the built frontends |
| `src/worker.ts`, `src/jobs/` | Postgres job queue: `FOR UPDATE SKIP LOCKED`, leases, retries with backoff, permanent vs temporary errors |
| `src/routes/` | HTTP routes (`visits.ts` is the main one), zod-validated |
| `src/visits/` | Visit logic: building the response, photo quality gate (`quickCheck.ts`), photo storage, audit trail, guidance |
| `src/pipeline/` | Gemini extraction steps: photo triage, transcript parser, checklist mapper, orchestrator |
| `src/integrations/` | Deterministic rules (`decide.ts`, `rules.ts`) and partner adapters (Tavily, ClickHouse, Vonage, Gradium) |
| `src/db.ts`, `migrations/` | Postgres access and SQL migrations, applied in order at startup |
| `shared/` | The backend-frontend JSON contract (`contract.types.ts`, `contract.schema.ts`) |
| `frontend/onsite`, `frontend/prototype`, `frontend/dashboard` | Field app, guided demo app, planner dashboard |
| `copilot/` | Python offline copilot: distilled local model (llama.cpp) and whisper.cpp for no-signal sites |
| `evals/`, `fixtures/` | Ground-truth visits, scorer, benchmark runner |
| `test/` | Vitest suites for routes, jobs, pipeline, rules, contract and evals |

## Who owns what
| Area | Owner role |
|---|---|
| Backend API, job queue, database, photo quality gate (`src/routes`, `src/jobs`, `src/visits`, `migrations/`) | Backend |
| Extraction pipeline (`src/pipeline/`) | Pipeline |
| Rules, partner integrations, Cloud Run deploy (`src/integrations/`, `scripts/`, `cloudbuild.yaml`) | Integrations & infra |
| Frontends (`frontend/`) | Frontend |
| Evals and fixtures (`evals/`, `fixtures/`) | Evaluation |
| Offline model (`copilot/`, `copilot/distil/`) | Offline model |

## Conventions
- Validate every input with zod. A validation error returns 400.
- SQL uses `$1` parameters only. Multi-step writes run in one transaction.
- LLM calls never run inside a database transaction: call the model first, then write.
- Flags and `readyForQuote` are computed by plain code on read; there is no LLM call on GET.
- Overrides are append-only; the latest one wins and raw evidence is never changed.
- Tests never call real APIs: `FakeLlmClient` and in-memory PGlite.
- Secrets live only in `.env` (gitignored); see `.env.example`.
