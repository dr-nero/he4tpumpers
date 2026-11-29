# HE4TPUMPERS — Reonic Site Visit Copilot

Big Berlin Hack 2026 submission (**[dr-nero/he4tpumpers](https://github.com/dr-nero/he4tpumpers)**) for the **Reonic Site Visit Copilot** track.

An end-to-end multimodal copilot that turns unsorted site-visit photos, meeting transcripts, consultant voice notes, and homeowner replies into Reonic's nested checklist schema — citing primary photo/quote evidence for every filled field, detecting cross-source conflicts and cost-impacting hazards (outdated screw-fuse meter cabinets, suspected asbestos roofs, missing house connection boxes / HAK), and giving planners an auditable human-in-the-loop review and override workflow.

**Problem:** On a site visit, consultants miss checklist items or take unusable photos. Planners only notice later in the office, so they call the homeowner back or book a second visit before they can quote.

**Solution & impact:** The copilot fills the checklist during the visit with evidence for every answer, and flags what is missing, conflicting or cost-relevant before the consultant leaves. Fewer callbacks and second visits, and faster, safer quotes.

**For reviewers and agents:** see [AGENTS.md](AGENTS.md) for the folder layout, conventions and a 3-command check (`npm ci && npm run typecheck && npm test`, no keys needed).

### Live Demo & Links

- **Live Cloud Run App:** [https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app) — Launchpad (`/`), Live On-Site Interview (`/onsite/`), Guided Field Prototype (`/app/`), Planner Dashboard (`/dashboard/`), and Live Pitch Slides (`/pitch/`)
- **Interactive Pitch Deck:** [docs/PITCH_DECK.md](docs/PITCH_DECK.md) & live interactive slides at [`/pitch/`](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/pitch/)
- **Technical Overview:** [docs/TECHNICAL.md](docs/TECHNICAL.md) — architecture, offline `llama.cpp` + `whisper.cpp` stack, Distil Labs recipes, benchmarks, and git contributions
- **Evaluation Report:** [docs/EVAL.md](docs/EVAL.md) — 12-visit ground-truth benchmark (95.3% combined, 97.0% Reonic synthetic, 89.9% unseen OOD Figma + Claude)
- **HTTP API Reference:** [docs/API.md](docs/API.md) — REST endpoints, auth/2FA, magic-link uploads, webhooks, and export payloads

### Field-to-Office Workflow (+ Live On-Site Interview & Offline Basement Mode)
- **`/`** (`public/index.html`) — Unified entry overview & launchpad linking all web experiences, live Postgres visits, session identity / Vonage Verify 2FA controls, `/pitch/`, and `/promo/` demo cuts.
- **`/onsite/`** (`frontend/onsite`) — **Live On-Site Interview Webapp.** Real-time camera, live audio recording & transcription, proactive field guidance, offline capture queue, and persisted consultant/homeowner signatures wired straight to Postgres & SSE visit updates.
- **`/app/`** (`frontend/prototype`) — **Guided On-Site Field App & Demo.** Interactive mobile companion for consultants with scripted presenter demo controls, live photo & voice-note capture, glare/blur feedback, and live backend mode (`/app/?mode=live`).
- **`/dashboard/`** (`frontend/dashboard`) — **Post-Interview Planner & Audit Dashboard.** Office workspace for verifying primary photo proofs, verbatim transcript citations, and VDE/TRGS norms; settling conflicts and high-cost risk gates; recording immutable override diffs; sending Vonage homeowner SMS & magic upload links; and exporting JSON/Markdown quote-readiness packages.
- **`/pitch/`** — Interactive slide deck paired with [docs/PITCH_DECK.md](docs/PITCH_DECK.md) for live walkthroughs.
- **`/dev.html`** (`public/dev.html`) — Interactive HTTP API inspector for testing endpoints and background jobs.
- **`copilot/`** — **Offline Basement Copilot (Python FastAPI + Distil Labs).** Runs locally on a laptop or phone hotspot with zero internet connectivity via distilled local **Qwen3-1.7B / Qwen3.5-4B** models (`llama.cpp`) and offline **`whisper.cpp`** speech-to-text (16 kHz mono WAV), queuing photos as `pending` until Sync restores cloud vision analysis.

---

## Pipeline & Architecture Design

> **Core principle: "LLM extracts, plain code decides — and human overrides always win."**
> Instead of one monolithic prompt that invents values or silently misclassifies quote readiness, extraction is decomposed into narrow schema-constrained steps while deterministic TypeScript code (`decide.ts` + `rules.ts`) owns every status, conflict, hazard deduplication, EUR cost-at-risk band, and `readyForQuote` gate.

```text
  Photos / Transcript / Voice Note / Homeowner SMS-WhatsApp
                            │
                            ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 1. Upload-Time Photo Gate (plain code, zero LLM)                    │
  │    src/visits/quickCheck.ts (sharp: sharpness, brightness, glare)   │
  │    • 11–32 ms median, 0/78 false rejections, magic-byte JPEG/PNG    │
  │    • Non-blocking retake advisory returned synchronously (202)      │
  └─────────────────────────┬───────────────────────────────────────────┘
                            │ Atomic DB persist + enqueue
                            ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 2. Async Postgres / PGlite Job Queue (FOR UPDATE SKIP LOCKED)       │
  │    src/jobs/ + src/worker.ts (leases, retries, coalesced chunks)    │
  │    • analyze_photo · extract_transcript · extract_voice_note        │
  │    • extract_message · enrich_visit_flags (background Tavily)       │
  └─────────────────────────┬───────────────────────────────────────────┘
                            │
                            ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 3. Modular Gemini 4 Extraction (@google/genai Interactions API)     │
  │    src/pipeline/: llm_client.ts, photo_triage.ts,                   │
  │    transcript_parser.ts, checklist_mapper.ts, orchestrator.ts       │
  │    • Vision triage: slots, qualityOk, 13 canonical hazard slugs     │
  │    • Text/voice/message extraction: verbatim quotes + option IDs    │
  │    • Any checklist template supported dynamically via checklist IDs │
  └─────────────────────────┬───────────────────────────────────────────┘
                            │ Grounded facts + photo analyses
                            ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 4. Deterministic Decision & Risk Engine (plain code)                │
  │    src/integrations/decide.ts + src/integrations/rules.ts           │
  │    • Resolves filled / missing / conflict / needs_human             │
  │    • Photo vs. speech conflict detection (photo beats guess)        │
  │    • Multi-photo hazard dedup + EUR cost-at-risk bands              │
  │    • conditionalAction visibility + Signature -> needs_human        │
  │    • Append-only human overrides win without mutating raw evidence  │
  └─────────────────────────┬───────────────────────────────────────────┘
                            │
                            ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 5. Fast Read-Time Synthesis & Telemetry (< 10 ms on GET)            │
  │    GET /api/visits/:id · /audit · /export                           │
  │    • Zero inline LLM or HTTP calls on read                          │
  │    • Cached Tavily regulatory citations (visit_flag_citations)      │
  │    • ClickHouse visit_runs, checklist_snapshots, eval_scores        │
  └─────────────────────────────────────────────────────────────────────┘
```

See [docs/API.md](docs/API.md) for the full HTTP API contract, auth/2FA flows, magic-link uploads, and export payloads.

---

## Quickstart & Setup

Requires **Node.js 22+** (for the TypeScript backend and React frontends) and optionally **Python 3.11+** (for the offline `copilot/` backend).

### 1. Install dependencies & build frontends

**Linux / macOS (bash):**
```bash
cp .env.example .env                # fill DATABASE_URL and GEMINI_API_KEY (+ optional partner keys)
npm ci
npm ci --prefix frontend/prototype && npm run build --prefix frontend/prototype
npm ci --prefix frontend/dashboard && npm run build --prefix frontend/dashboard
npm ci --prefix frontend/onsite    && npm run build --prefix frontend/onsite
```

**Windows (PowerShell):**
```powershell
Copy-Item .env.example .env         # fill DATABASE_URL and GEMINI_API_KEY (+ optional partner keys)
npm ci
npm ci --prefix frontend/prototype
npm run build --prefix frontend/prototype
npm ci --prefix frontend/dashboard
npm run build --prefix frontend/dashboard
npm ci --prefix frontend/onsite
npm run build --prefix frontend/onsite
```

### 2. Run API, workers, tests & evaluations

```bash
# Verification (hermetic: uses in-memory PGlite, needs NO DATABASE_URL or API keys)
npm run typecheck                   # strict TypeScript check across src, test, shared, evals
npm test                            # 28 hermetic Vitest files (150+ tests; in-memory PGlite + mocks)

# Local development (Express 5 API serves /, /onsite/, /app/, /dashboard/, /pitch/, /dev.html on http://localhost:3000)
npm run dev                         # set RUN_INLINE_WORKER=true for single-terminal dev, or:
npm run worker                      # run in 2-3 extra terminals (FOR UPDATE SKIP LOCKED)

# Evaluation suite
npm run eval:quality                                                    # upload-time sharp quickCheck (no LLM)
npm run eval -- --suite=all --mode=oracle                               # 12-visit ground-truth & scorer check (100% ceiling)
npm run eval -- --suite=all --mode=live --out=evals/report_all_12.json  # live Gemini across all 12 visits (needs GEMINI_API_KEY)
npm run eval -- --suite=copilot --mode=live --out=evals/report_ood.json # 3 unseen OOD Figma + Claude scenarios only
npm run eval -- --mode=api --api-url=http://localhost:3000 --user=anna --test-override
```

**Database notes:**
- Postgres via `DATABASE_URL` (tested with Neon); SQL migrations in `migrations/` run automatically at startup.
- In-memory PGlite (`@electric-sql/pglite`) is used automatically during `npm test`, so tests run offline with zero external services.

### 3. Run the Python Offline Copilot (`copilot/`)

For zero-connectivity basement visits using distilled local **Qwen3-1.7B / Qwen3.5-4B** models (`llama.cpp`) and offline **`whisper.cpp`** speech-to-text (16 kHz mono PCM WAV):

**Linux / macOS:**
```bash
cd copilot
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python -m pytest -q                 # 12 tests, no keys needed
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

**Windows (PowerShell):**
```powershell
cd copilot
python -m venv .venv; .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
python -m pytest -q                 # 12 tests, no keys needed
.\start.ps1                         # starts FastAPI on http://127.0.0.1:8000 (+ local llama-server on :8080)
# .\start.ps1 -Phone                # bind to LAN / phone hotspot for offline mobile capture
```

Place `llama-server` and `reonic-facts-1.7b.gguf` (or `reonic-facts-4b.gguf` for laptop evaluation) in `copilot/llama/` and `copilot/models/` for offline extraction, and configure `WHISPER_BIN` + `WHISPER_MODEL` in `copilot/.env` for offline `whisper.cpp` voice transcription (long WAVs are automatically chunked). For mobile microphone capture over plain LAN HTTP (`-Phone`), enable Chrome's local-dev origin flag (`chrome://flags/#unsafely-treat-insecure-origins-as-secure` for `http://<laptop-ip>:8000`; deployed Cloud Run runs over HTTPS). See [docs/TECHNICAL.md](docs/TECHNICAL.md), [copilot/README.md](copilot/README.md), and [copilot/distil/README.md](copilot/distil/README.md) for the offline stack, distillation recipes, and head-to-head benchmarks.

---

## Evaluation & Benchmarks

Evaluated end-to-end against **12 hand-verified ground-truth site visits** using live Gemini (`gemini-4-hydrogen`, logged to ClickHouse Cloud). Full per-visit tables, rubric weights, and reproduction commands live in **[docs/EVAL.md](docs/EVAL.md)**.

| Benchmark Suite | Visits | Overall Score | Answers | High-Cost Flag Recall | Anti-Hallucination | Evidence Grounding | Photo Quality |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Reonic Synthetic Suite** (`fixtures/synthetic_visits/`) | 9 | **97.0%** | 98.9% | **100.0%** | **100.0%** | **100.0%** | **100.0%** |
| **Unseen OOD Suite** (`fixtures/copilot_test_scenarios/`, Figma + Claude, zero Gemini images) | 3 | **89.9%** | 94.7% | **100.0%** | **100.0%** | **100.0%** | 97.6% |
| **Combined Total** | **12** | **95.3%** | **97.9%** | **100.0%** | **100.0%** | **100.0%** | **99.4%** |

**Highlights:**
- **Zero self-model bias:** The 3 OOD scenarios (`scenario_a_baseline` 95.9%, `scenario_b_hazards_conflicts` 96.5%, `scenario_c_gaps_noise` 77.1%) were authored independently with 118–128 segment Claude Opus transcripts and **36 Figma-generated photos**, including adversarial decoys (clean trapezoidal steel garage roof triggering **0 false asbestos flags**, dog photo left unassigned, narrow 64 cm doorway folding rule, readable boiler nameplates).
- **Upload-time photo quality gate (`npm run eval:quality`):** **0 / 78 false photo rejections** across 45 good Reonic photos and 33 good OOD Figma photos (median 11–32 ms per photo, plain code via `sharp`).
- **Modular vs. baseline & Cloud vs. Offline comparison:**
  ```bash
  npm run eval -- --mode=baseline --out=evals/report_baseline.json
  npm run eval -- --mode=live     --out=evals/report_modular.json
  npm run eval -- --mode=offline  --offline-url=http://localhost:11434/v1 --offline-model=reonic-distil --out=evals/report_offline.json
  npm run eval -- --compare=evals/report_baseline.json,evals/report_modular.json
  npm run eval -- --compare=evals/report_offline.json,evals/report_modular.json
  ```
- **2-minute demo script:** Timed walkthrough and upload manifest in [fixtures/demo_pack/README.md](fixtures/demo_pack/README.md).
- **API reference:** Complete endpoint documentation in [docs/API.md](docs/API.md).

---

## Known Limitations

In line with Reonic's submission guidelines (`fixtures/reonic/CONTEXT.md` §11), the current known limitations observed in our 12-visit benchmark and offline testing are:

1. **Neighboring photo slot ambiguity (84.7% slot accuracy across 12 visits):** Unlabeled drone or yard shots lacking compass or room context can still be swapped between adjacent slots (e.g., *"Roof surfaces to cover"* vs. *"not to cover"*, or *"Scaffolding area"* vs. *"Heat pump location outdoors"*). Ambiguous *"not to cover"* roof shots are intentionally routed to *"to cover"* (`needs_human`) so planners explicitly confirm them.
2. **Immediate consultant correction in Visit 01:** When the homeowner guesses *"beaver tails, I think"* and the consultant immediately corrects it to Frankfurt pan tiles, the pipeline records `filled` (`Frankfurt pan tile`) rather than surfacing a `conflict` flag.
3. **Subtle localized glare (`IMG_4101.jpg`, OOD Scenario A):** A small localized ceiling-lamp reflection on a meter cover looks normal in whole-image statistics and currently passes both `quickCheck` and Gemini's `qualityOk` check.
4. **Occasional solar-thermal vs. existing PV edge angles (Visit 05):** Certain rooftop angles of existing PV arrays can still trigger a solar-thermal photo fact and create a false conflict on *"Is there a solar thermal system?"*.
5. **Out-of-scope blocks without `conditionalAction` (OOD Scenario C):** Because `checklist.example.en.json` does not define a `conditionalAction` hiding Heat Pump registration blocks on PV-only visits, a blurry meter photo (`IMG_6303.jpg`) fans out to both PV and Heat Pump `Meter 1.8.0` slots (and missing HAK consistently escalates to `high` across all visits).
6. **Offline `copilot/` photo deferral:** When running fully offline in `copilot/` (e.g., no cell reception in a basement), transcripts and voice notes are handled on-device via distilled local **Qwen3-1.7B / Qwen3.5-4B** models (`llama.cpp`) and offline **`whisper.cpp`** STT, while captured photos are saved as `pending` until network connectivity returns and **Sync** runs cloud vision analysis.

---

## Data & Image Provenance

In accordance with Reonic's challenge rules (`fixtures/reonic/CONTEXT.md` §12):

- **Official Reonic challenge fixtures (`fixtures/reonic/`):** The example checklist schema/template, 48 AI-generated starter site-visit images, and 3 fictional meeting transcripts provided by Reonic are used **strictly for Big Berlin Hack 2026** and contain no real customer or GDPR personal data.
- **Non-Reonic synthetic test images & data created for this project:**
  - **36 Figma-generated OOD site-visit photos** (`fixtures/copilot_test_scenarios/scenario_*/photos/IMG_4101.jpg`–`IMG_6308.jpg`, 1024×768 JPEG) with synthetic meter/nameplate overlays and 3 Claude Opus transcripts ([fixtures/copilot_test_scenarios/README.md](fixtures/copilot_test_scenarios/README.md)) — generated to evaluate out-of-distribution generalization without Gemini self-model bias.
  - **2 Gemini-derived exposure edge-case photos** (`fixtures/synthetic_images/boiler_room_too_dark.jpeg`, `meter_overexposed.jpeg`; see [fixtures/synthetic_images/PROMPTS.md](fixtures/synthetic_images/PROMPTS.md)) derived from starter fixtures to cover `too_dark` and `overexposed` quality checks.
  - **Synthetic demo video assets** (`media_demo/`): original non-copyrighted characters and clips generated with Gemini Nano Banana 2.1 and Gemini Omni 1.2 Flash.
- No scraped, stock, or real homeowner photographs are included anywhere in this repository.

---

## Partner Tech & Side Challenges

All partner integrations live in `src/integrations/` (plus `copilot/` and `media_demo/`) and degrade gracefully when optional API keys are unset so `npm test` runs 100% offline.

| Partner / Track | Integration & Side-Challenge Highlights |
|---|---|
| **Google DeepMind (Gemini)** | Multimodal vision triage, transcript/voice/message extraction, and checklist mapping via **`@google/genai` Interactions API** (`store: false`, structured JSON schema output) running **Gemini 4 Hydrogen** (`gemini-4-hydrogen`) and **Gemini 4 Neon** (`gemini-4-neon`) in `src/pipeline/llm_client.ts`. Automated 60-second demo video pipeline in `media_demo/` using **Gemini Nano Banana 2.1** (`gemini-nano-banana-2.1`) for character references and **Gemini Omni 1.2 Flash** (`gemini-omni-1.2-flash`) for synchronized scene generation. |
| **Distil Labs ("Going Offline")** | Full offline basement copilot in `copilot/` + `copilot/distil/` powered by distilled **Qwen3-1.7B / Qwen3.5-4B** GGUF models running locally on CPU via `llama.cpp` (with JSON Schema enforcement, retry, and salvage) paired with offline **`whisper.cpp`** STT (16 kHz mono WAV) and zero internet dependency, plus leak-free OpenAI-messages JSONL training/eval exports in `fixtures/distil_labs/` (`evals/export_distil_dataset.ts`) and head-to-head offline vs. cloud benchmarking ([docs/TECHNICAL.md](docs/TECHNICAL.md)). |
| **Aikido Security** | Automated SAST, SCA, and secret scanning; Express hardening with `helmet` + `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, and `npm run security:audit` (`npm audit --audit-level=high`); timing-safe webhook verification (`crypto.timingSafeEqual` on `/webhooks/vonage/inbound`); hashed expiring magic-link tokens with upload quotas and JPEG/PNG magic-byte checks; sliding-window IP rate limiting on 2FA endpoints. |
| **ClickHouse** | Real-time analytics and audit telemetry (`src/integrations/clickhouse.ts`, `evals/clickhouse_schema.sql`, `npm run clickhouse:init`) persisting `visit_runs`, versioned `checklist_snapshots` (including human overrides), and `eval_scores`, served via `GET /api/analytics/summary`, `/api/analytics/roi`, `/api/analytics/visits/:visitId/snapshots`, and `/api/analytics/evals`. |
| **Tavily** | Asynchronous background regulatory enrichment (`src/integrations/tavily.ts`, `src/visits/research_cache.ts`) attaching cached `external_rule` citations (**VDE-AR-N 4100**, **TRGS 519**, **§ 14a EnWG**, **TA Lärm**, **Denkmalschutz**) to high/medium risk flags without slowing down `GET /api/visits/:id`, plus direct `POST /api/research`. |
| **Vonage** | Homeowner SMS/WhatsApp missing-info follow-up (`POST /api/visits/:id/request-missing-info`, `POST /api/integrations/vonage/missing-info`), expiring magic-link photo upload (`POST /api/visits/:id/upload-links`, `/public/upload/:token`), inbound SMS/WhatsApp reply webhook (`/webhooks/vonage/inbound` → automatic fact extraction), and Verify v2/v1 2FA login (`POST /api/auth/2fa/start`, `/api/auth/2fa/verify`; enforce via `AUTH_REQUIRE_2FA=true`). |
| **Gradium** | Real-time WebSocket STT for on-site consultant voice notes (`POST /api/visits/:id/voice-notes`, `POST /api/integrations/gradium/transcribe`; offline `whisper.cpp` STT fallback in `copilot/`) and TTS for synthesizing consultant/homeowner demo audio (`POST /api/integrations/gradium/synthesize`, `npm run demo:audio`). |

---

## Repository Structure

| Path | Description |
|---|---|
| `shared/` | Locked Backend ↔ Frontend TypeScript contract (`contract.types.ts`, `contract.schema.ts`, `mock_response.json`) |
| `src/server.ts`, `src/worker.ts`, `src/app.ts` | Express 5 API server, `helmet` security middleware, static frontend mounting, and background worker process |
| `src/pipeline/` | Modular Gemini 4 pipeline (`llm_client.ts`, `photo_triage.ts`, `transcript_parser.ts`, `checklist_mapper.ts`, `checklist_catalog.ts`, `orchestrator.ts`) |
| `src/integrations/` | Deterministic conflict/hazard/EUR-risk engine (`decide.ts`, `rules.ts`) + partner adapters (`clickhouse.ts`, `tavily.ts`, `vonage.ts`, `gradium.ts`) |
| `src/visits/` | Upload-time `sharp` `quickCheck.ts`, photo storage (`disk`/`db`), job handlers, read-time builder, audit ledger, and Tavily citation cache |
| `src/jobs/` | Postgres/PGlite `FOR UPDATE SKIP LOCKED` job queue, leases, retries, and runner |
| `src/routes/` | REST routes (`/api/visits`, `/api/auth`, `/api/research`, `/api/analytics`, `/api/integrations`, `/public/upload`, `/webhooks/vonage`, `/health`) |
| `frontend/onsite/` | Live on-site interview React webapp (camera, audio, guidance, offline queue, signatures) served at `/onsite/` |
| `frontend/prototype/` | Guided on-site mobile companion & demo React app served at `/app/` |
| `frontend/dashboard/` | Post-interview planner, evidence citation, conflict-resolution & audit React dashboard served at `/dashboard/` |
| `public/` | Unified launchpad (`index.html` at `/`), API inspector (`dev.html`), interactive slides (`/pitch/`), and `/promo/` video review page |
| `copilot/` | Python FastAPI online + offline copilot, local `llama.cpp` + `whisper.cpp` runners, and `distil/` training/scoring scripts |
| `fixtures/` | Reonic reference data (`fixtures/reonic/`), 9 synthetic ground-truth visits (`synthetic_visits/`), 3 unseen OOD Figma + Claude scenarios (`copilot_test_scenarios/`), custom conditional checklist (`synthetic_checklists/`), exposure edge-case photos (`synthetic_images/`), Distil Labs JSONL splits (`distil_labs/`), and 2-minute demo pack (`demo_pack/`) |
| `evals/` | Automated 12-visit evaluator (`run_eval.ts`, `scorer.ts`, `quality_gate.ts`, `baseline.ts`, `offline_client.ts`, `export_distil_dataset.ts`, `clickhouse_schema.sql`) |
| `media_demo/` | Automated 60-second demo video generator using Gemini Nano Banana 2.1, Gemini Omni 1.2 Flash, Playwright, and `ffmpeg` |
| `docs/` | [Technical Overview](docs/TECHNICAL.md), [Interactive Pitch Deck](docs/PITCH_DECK.md), [Evaluation Report](docs/EVAL.md), and [HTTP API Reference](docs/API.md) |
| `migrations/` & `scripts/` | PostgreSQL migrations, ClickHouse table initializer, demo audio generator, and Cloud Run deploy scripts |
| `test/` | **28 hermetic Vitest files (150+ tests)** using in-memory PGlite and service mocks |

---

## Deployment & CI/CD (Google Cloud Run)

- **GitHub Actions CI (`.github/workflows/ci.yml`):** Runs `npm ci`, `npm run typecheck`, `npm test`, and builds `frontend/prototype`, `frontend/dashboard`, and `frontend/onsite` on every PR and push targeting `main`.
- **Automatic deploy on merge to `main` (`cloudbuild.yaml`):** Cloud Build runs `npm ci`, `npm run typecheck`, and `npm test`, builds and pushes the multi-stage `Dockerfile` image (including all three built frontends) to Artifact Registry (`europe-west3`), deploys to Cloud Run (`he4tpumpers-api`, preserving live env vars and Secret Manager bindings), and verifies `/health`.
- **Trigger & manual deploy:** Connect `dr-nero/he4tpumpers` in GCP Console (**Cloud Build → Triggers** in `europe-west3`) and run `scripts/setup-cloudbuild-trigger.sh`, or deploy manually via `scripts/deploy-cloudrun.sh`.

## Gemini Skills (for AI Coding Agents)

Official [`google-gemini/gemini-skills`](https://github.com/google-gemini/gemini-skills) are checked into `.agents/skills/` so coding agents (Antigravity, Claude Code, Cursor, Codex) automatically follow current `@google/genai` Interactions API, Decisions API, Gemini 4, and Omni 1.2 Flash best practices.
