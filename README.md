# HE4TPUMPERS — Reonic Site Visit Copilot

Big Berlin Hack 2026 submission (**dr-nero/he4tpumpers**, deadline Sunday 14:00).

An AI copilot that ingests unsorted site visit photos + meeting transcripts (and optional voice notes), fills out Reonic's nested checklist schema with photo/quote evidence, detects cross-source conflicts and cost-impacting hazards (old screw-fuse meter cabinets, suspected asbestos roofs, missing house connection boxes), and lets planners review and override answers.

## 5-Person Folder Ownership
- `shared/` — Locked Backend ↔ Frontend JSON contract (`contract.types.ts`, `contract.schema.ts`, `mock_response.json`).
- `src/pipeline/` (**Person 1**) — Modular Gemini pipeline (`llm_client.ts`, `photo_triage.ts`, `transcript_parser.ts`, `checklist_mapper.ts`, `orchestrator.ts`).
- `src/integrations/` (**Person 2**) — Deterministic conflict & cost-impact rule engine (`decide.ts`, `rules.ts`) + partner adapters (`gradium.ts`, `tavily.ts`, `clickhouse.ts`, `vonage.ts`).
- `frontend/` (**Person 3**) — Interactive checklist + evidence + flag-resolution UI (can develop immediately against `shared/mock_response.json`).
- `fixtures/` & `evals/` (**Person 4**) — Reonic reference inputs (`fixtures/reonic/`, `image_catalog.json`, `hazard_taxonomy.json`), 9 synthetic ground-truth visits (`fixtures/synthetic_visits/` covering all 3 Reonic transcripts, a clean negative control, a custom `conditionalAction` checklist, all 6 photo-quality defect types, and multi-source email/voice-note inputs), Distil Labs JSONL training/eval dataset bundle (`fixtures/distil_labs/`), 2-minute demo pack (`fixtures/demo_pack/`), ClickHouse analytics DDL (`evals/clickhouse_schema.sql`), and automated eval/benchmark suite (`evals/run_eval.ts`, `evals/scorer.ts`, `evals/baseline.ts`, `evals/offline_client.ts`, `evals/export_distil_dataset.ts`).
- **Offline Model / Distil Labs (Person 5)** — Distilled local/offline model (`Distil Labs`) for running the copilot when a Reonic consultant has no internet connection on site (e.g., basement boiler rooms / rural areas), swappable behind the `LlmClient` interface and benchmarkable head-to-head against Cloud Gemini via `evals/run_eval.ts --compare`.

## Quickstart
```powershell
Copy-Item .env.example .env   # fill DATABASE_URL and GEMINI_API_KEY (+ optional partner keys)
npm install
npm test                      # vitest + contract + 9-visit eval integrity tests
npm run typecheck             # TypeScript strict check across src, test, shared, evals
npm run eval -- --mode=oracle # validates contract & 100% oracle ceiling across all 9 visits
npm run dev                   # Express 5 API on http://localhost:3000
```

## Evaluation Suite & 2-Minute Demo
- **9 ground-truth visits** (`fixtures/synthetic_visits/README.md`): covers Reonic `transcript-1.json`, `transcript-2.json`, and `transcript-3.json`, a zero-false-positive negative control (`visit_03`), a second custom checklist with `conditionalAction` show/hide rules (`visit_08`), and photographic `too_dark` / `overexposed` + multi-source email/voice-note fixtures (`visit_09`).
- **Benchmarking modular pipeline vs. single giant prompt (or Cloud Gemini vs. Offline Distil Labs):**
  ```bash
  npm run eval -- --mode=baseline --out=evals/report_baseline.json
  npm run eval -- --mode=live     --out=evals/report_modular.json
  npm run eval -- --mode=offline  --offline-url=http://localhost:11434/v1 --offline-model=reonic-distil --out=evals/report_offline.json
  npm run eval -- --compare=evals/report_baseline.json,evals/report_modular.json
  npm run eval -- --compare=evals/report_offline.json,evals/report_modular.json
  ```
- **Distil Labs offline dataset export (Person 4 → Person 5):** pre-generated OpenAI-messages `train.jsonl` / `test.jsonl` / `visits_full.jsonl` in `fixtures/distil_labs/` (zero visit leakage between splits); regenerate anytime with `npx tsx evals/export_distil_dataset.ts`.
- **End-to-end REST API + override check:**
  ```bash
  npm run eval -- --mode=api --api-url=http://localhost:3000 --user=anna --test-override
  ```
- **2-minute demo pack:** timed 120-second script and exact upload photo manifest in `fixtures/demo_pack/README.md` and `fixtures/demo_pack/demo_manifest.json`.
- **Analytics & cross-team taxonomy:** ClickHouse `visit_runs` DDL/queries in `evals/clickhouse_schema.sql`; shared hazard slugs in `fixtures/reonic/hazard_taxonomy.json`.

## Workers
Run `npm run worker` in 2–3 extra terminals. They process photo and transcript jobs from the `jobs` table (`FOR UPDATE SKIP LOCKED`, so two workers never take the same job).

## Database
- Postgres via `DATABASE_URL` (we use Neon). Migrations in `migrations/` run once at startup.
- PGlite (in-memory Postgres) is only used in tests, so `npm test` needs no `DATABASE_URL`.

## Architecture Principles
- **Multi-step pipeline, not one giant prompt:** photo quality/slot triage → transcript extraction → deterministic conflict & hazard decision (`decide.ts` + `rules.ts`) → schema-grounded checklist mapping.
- **LLM extracts, plain code decides:** deterministic code computes `filled` / `missing` / `conflict` / `needs_human`, cost-impact flags (`high` / `medium` / `low`), and `readyForQuote`.
- **Overrides always win:** human corrections in the UI supersede extracted facts without mutating raw evidence.

## Gemini Skills (for AI Coding Agents)
Official [`google-gemini/gemini-skills`](https://github.com/google-gemini/gemini-skills) are checked into `.agents/skills/` so every teammate's coding agent (Antigravity, Claude Code, Cursor, Codex) automatically follows current `@google/genai` Interactions API, Decisions API, and Gemini 4 best practices. You can also install the bundled Antigravity plugin via **Settings > Customizations > Build with Google Plugins > Gemini API** (or `npx skills add google-gemini/gemini-skills`).

## What's inside
| File | What it does |
|---|---|
| `src/server.ts` | API process, graceful shutdown |
| `src/worker.ts` | worker process (job claim loop) |
| `src/jobs/` | job queue, runner, handlers (retries, lease) |
| `src/app.ts` | Express app: JSON body, request logs, routes, error handler, static `public/` |
| `src/db.ts` | `query` / `transaction` API; runs migrations |
| `src/auth.ts` | dev login via `x-user-id` header -> `req.user`; `requireAdmin` |
| `src/errors.ts` | `HttpError`, `notFound()`, `forbidden()`, zod -> 400, `{error:{code,message}}` |
| `src/env.ts` | config validated with zod |
| `src/log.ts` | JSON logs |
| `src/routes/` | `/health`, `/ready`, `/api/me`, `/api/jobs` (admin), `/api/visits`, `/api/auth` (Vonage 2FA), `/api/research` (Tavily), `/api/analytics` (ClickHouse), `/api/integrations` (Vonage SMS & Gradium STT/TTS) |
| `scripts/` | `init_clickhouse.ts` (`npm run clickhouse:init`), `generate_demo_audio.ts` (`npm run demo:audio`) |
| `public/index.html` | user picker, optional Vonage 2FA login, and `api()` helper that sends the login header |
| `fixtures/` | Reonic reference data, 9 synthetic ground-truth visits, conditional checklist, exposure edge-case photos, hazard taxonomy, and 2-minute demo pack |
| `evals/` | eval loader, scorer (`photoHazardRecall`, `conditionalVisibilityAccuracy`, `scoreOverrideTransition`), single-prompt baseline, multi-mode runner (`oracle`/`fake`/`live`/`baseline`/`api`), and ClickHouse schema |
| `test/` | `setup()` helper with an in-memory DB, contract tests, 9-visit eval integrity/regression tests, and partner integration tests |

## Partner Services (Person 2)
All partner adapters live in `src/integrations/` and degrade gracefully when API keys are unset (offline `npm test` requires zero external keys):

- **Google Gemini (`src/pipeline/llm_client.ts`):** Multimodal photo triage, transcript fact extraction, and checklist mapping.
- **ClickHouse (`src/integrations/clickhouse.ts`):** Persists `visit_runs`, versioned `checklist_snapshots`, and `eval_scores` (`npm run clickhouse:init`, exposed via `/api/analytics`).
- **Tavily (`src/integrations/tavily.ts`):** General backend web research (`POST /api/research`) and automatic regulatory citations (VDE-AR-N 4100, TRGS 519, § 14a EnWG) attached to high-impact flags.
- **Aikido:** Automated SAST, SCA, and secret scanning + Express security headers (`npm run security:audit`).
- **Vonage (`src/integrations/vonage.ts`, stretch):** Homeowner SMS requests for missing photos (e.g., house connection box / HAK via `POST /api/visits/:id/request-missing-info` or `POST /api/integrations/vonage/missing-info`) and Verify 2FA login (`POST /api/auth/2fa/start`, `POST /api/auth/2fa/verify`; enforce with `AUTH_REQUIRE_2FA=true`).
- **Gradium (`src/integrations/gradium.ts`, stretch):** Real-time WebSocket STT for consultant voice notes (`POST /api/integrations/gradium/transcribe`) and TTS to turn transcripts into demo audio (`npm run demo:audio`).

## Deployment & CI/CD (Google Cloud Run)
- **PR checks (`.github/workflows/ci.yml`):** Runs `npm run typecheck`, `npm test`, and the `frontend/prototype` build on every PR targeting `main`.
- **Automatic deploy on merge to `main` (`cloudbuild.yaml`):** Cloud Build runs `npm ci`, `npm run typecheck`, and `npm test`, builds and pushes the multi-stage `Dockerfile` image to Artifact Registry (`europe-west3`), deploys the new image to Cloud Run (`he4tpumpers-api`, preserving live env vars and Secret Manager bindings), and verifies `/health`.
- **One-time trigger setup:** Connect `dr-nero/he4tpumpers` in GCP Console (**Cloud Build → Triggers → Connect Repository** in `europe-west3`), then run `scripts/setup-cloudbuild-trigger.sh` (or create the trigger in Console pointing at `cloudbuild.yaml` for branch `^main$` with the Compute Engine default service account).
- **Manual deploy:** `scripts/deploy-cloudrun.sh`.
