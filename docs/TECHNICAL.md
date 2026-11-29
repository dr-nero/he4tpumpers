# Technical Overview

## Problem and Product

Reonic site visits produce long, unstructured conversations, phone photos, and consultant notes. Planners need a reliable checklist, verifiable evidence for each answer, and early warning of installation or cost risks. The Site Visit Copilot extracts checklist facts with their source evidence, applies deterministic rules, and lets people review and correct the result before quoting.

## Architecture

**LLM extracts; plain code decides.** Online and offline extractors share the checklist field contract. They return facts with field, value, segment, and verbatim quote; validators check allowed option values and evidence grounding. Deterministic TypeScript (`src/integrations/decide.ts`, `src/integrations/rules.ts`) or Python (`copilot/app/pipeline/decide.py`, `rules.py`) code combines conversation, photos, and user corrections into statuses (`filled`, `missing`, `conflict`, `needs_human`), hazard flags, EUR cost-at-risk bands, and quote readiness. Append-only human overrides remain authoritative.

| Runtime | Role |
|---|---|
| Node.js / TypeScript | Online application and Express 5 API, deployed to Cloud Run (`he4tpumpers-api`) with Neon Postgres. Upload-time `sharp` photo quality gate (`src/visits/quickCheck.ts`), `FOR UPDATE SKIP LOCKED` Postgres background jobs, modular Gemini 4 extraction, deterministic rules, partner integrations, and static hosting for `/`, `/onsite/`, `/app/`, `/dashboard/`, `/pitch/`, `/promo/`, and `/dev.html`. |
| Python copilot (`copilot/`) | Laptop/local FastAPI server and offline-first React prototype host (`/app/` and `/`). Shares the same checklist and decision concepts and runs in `online`, `offline`, or `auto` fallback mode with local `llama.cpp` + `whisper.cpp`. |
| Shared contract | `shared/contract.types.ts`, `shared/contract.schema.ts`, and `shared/mock_response.json` define the canonical visit shape shared between Node, frontends, and the Python copilot API. |

`LLM_MODE` selects `online`, `offline`, or `auto`. In the Python copilot, `auto` prefers Gemini when available and falls back to local `llama.cpp` when offline or unreachable. Offline photo analysis is queued as `pending` for later Sync; it is never guessed by the local text model. `LOCAL_LLM_URL`, `LOCAL_LLM_TIMEOUT`, and `LLM_CONCURRENCY` configure the local OpenAI-compatible `llama.cpp` server and concurrency behavior.

### Partner Services

| Service | Purpose |
|---|---|
| **Google DeepMind (Gemini)** | Online transcript/voice/message fact extraction and multimodal photo analysis via `@google/genai` Interactions API (`gemini-4-hydrogen`, `gemini-4-neon`), plus promo video generation (`media_demo/` via Nano Banana 2.1 and Omni 1.2 Flash). |
| **Distil Labs** | Teacher/student evaluation and LoRA fine-tuning workflow for the offline local transcript models (Qwen3-1.7B / Qwen3.5-4B), plus leak-free OpenAI-messages JSONL splits in `fixtures/distil_labs/`. |
| **Gradium** | Online speech-to-text for consultant voice notes and text-to-speech for read-aloud and demo audio synthesis. |
| **Vonage** | WhatsApp homeowner missing-info follow-up and inbound reply webhook (with SMS fallback), expiring magic-link photo uploads, and Verify v2/v1 2FA login in the Node API. |
| **Tavily** | Asynchronous background web research and regulatory guidance (**VDE-AR-N 4100**, **TRGS 519**, **§ 14a EnWG**, **TA Lärm**, **Denkmalschutz**) cached onto applicable planner flags. |
| **ClickHouse** | Real-time visit, pipeline, versioned checklist snapshot, and evaluation telemetry/analytics (`visit_runs`, `checklist_snapshots`, `eval_scores`). |
| **Aikido Security** | Automated repository SAST, SCA, and secret scanning alongside Express `helmet` hardening, magic-byte upload validation, and timing-safe webhook verification. |

## Distillation and Local Models

The local student model is trained for the exact same fact extraction contract as the online transcript path. The Distil Labs configs identify `zai.glm-5.3-low-thinking` as the teacher/judge; the separate Gemini labeling utility creates candidate labels for the project's held-out transcript windows, which are validated against the app's own schema validator and reviewed before use.

Datasets and artifacts under `copilot/distil/` (alongside leak-free Node export utilities in `evals/export_distil_dataset.ts` → `fixtures/distil_labs/`):

| Artifact | Contents |
|---|---|
| `reonic-facts/train.jsonl` | 18 training rows: 3 hand-written and 15 fictional generated seeds (isolated from evaluation fixtures). |
| `reonic-facts/test_inputs.jsonl` | 113 held-out transcript windows before labels. |
| `reonic-facts/test.jsonl` | 113 teacher-labelled windows validated against checklist option IDs and quotes. |
| `reonic-facts/test_key.jsonl` | 72 windows with consensus/resolved labels from multi-annotator reconciliation (local generated artifact). |
| `reonic-facts/job_description.json` | Task specification, output contract, and fact-level F1 judge instructions. |
| `reonic-facts/config.yaml` | **Qwen3-1.7B** student recipe (phone-class & CPU target). |
| `reonic-facts/config_4b.yaml` | **Qwen3.5-4B** student comparison recipe (laptop target). |
| `labels_chatgpt.jsonl`, `labels_kiro.jsonl`, `labels_neon.jsonl` | Independent annotator labeling outputs used by the merge/review workflow (local generated artifacts). |
| `batches/`, `disagreements.md` | Generated 15-window labeling batches and unresolved annotator differences (local artifacts). |

The recipes configure two training epochs with LoRA tuning. The model delivery path merges the LoRA adapter into its base model, converts to GGUF with `llama.cpp`, and quantizes to `Q4_K_M`. The project targets the **4B** model for laptop use and the **1.7B** model for phone-class hardware. A target in a config is not itself proof of a completed training run; see the measured evaluation results below.

## Offline Stack

- **Text extraction:** `llama.cpp` `llama-server` exposing an OpenAI-compatible endpoint (`enable_thinking: false`). The local client constructs a JSON Schema constrained response directly from the active checklist fields and falls back to `json_object` mode if the server rejects schema constraints.
- **Malformed model output recovery:** Every completion logs its finish reason and output length. Invalid or length-truncated JSON triggers one automatic retry with a larger token budget and repeat penalty. If the retry is still partially truncated, complete fact objects are salvaged with a warning log while incomplete objects are discarded.
- **Voice input (`whisper.cpp` offline STT):** Browser audio is converted to **16 kHz mono PCM WAV**. Gradium is the online first choice; local **`whisper.cpp`** (`WHISPER_BIN`, `WHISPER_MODEL`, `WHISPER_THREADS`, `WHISPER_EXTRA_ARGS`) runs offline or whenever online STT is unavailable. Long WAV recordings are automatically split into chunks before transcription.
- **Photos:** The local text model never guesses visual facts from images. Offline photos are stored locally and marked `pending` for cloud vision analysis when connectivity returns and **Sync** is triggered.

## Web Experiences & UI Architecture

The Node/TypeScript deployment serves four tightly integrated web experiences over the shared contract, while the Python offline copilot serves the local `/app/` interface (plus its legacy interface at `/`):

- **`/` (`public/index.html`) — Unified Launchpad:** Entry overview linking all workspaces, live Postgres visits, session identity / Vonage Verify 2FA controls, interactive [Pitch Deck](/pitch/), API Inspector (`/dev.html`), and `/promo/` video review studio.
- **`/onsite/` (`frontend/onsite`) — Live On-Site Interview Webapp:** Smartphone-first field capture app wired to Postgres & SSE live updates — real device camera with upload-time glare/blur checks, live microphone recording & transcription, proactive "Before You Leave" field guidance, offline IndexedDB capture queue, and persisted consultant/homeowner dual signatures.
- **`/app/` (`frontend/prototype`) — Guided Field Prototype & Offline UI:** Responsive React app served by both the Node backend (`/app/?mode=live`) and the Python offline copilot (`http://127.0.0.1:8000/app/`). Below 900px it uses the phone capture layout; at 900px and above it switches to the desk layout. Both layouts share visit state and support checklist review, voice/photo capture, primary evidence inspection, flags, EN/DE language selection, summary read-aloud, and report/export.
- **`/dashboard/` (`frontend/dashboard`) — Post-Interview Planner & Audit Dashboard:** Office workspace for clicking any filled answer to inspect primary photo proof, verbatim transcript segment, or cached VDE/TRGS/EnWG norm; resolving cross-source conflicts and high-cost risk gates; recording append-only human override diffs; triggering Vonage homeowner SMS/WhatsApp & magic upload links; and exporting JSON/Markdown quote-readiness packages.

## Benchmarks

### 1. Online End-to-End Evaluation (12 Ground-Truth Visits, Node/TypeScript Pipeline)

Full per-visit tables, rubric weights, edge-case checks, and reproduction commands live in **[docs/EVAL.md](EVAL.md)** (live `gemini-4-hydrogen`, run 2026-11-29, logged to ClickHouse Cloud):

| Benchmark Suite | Visits | Overall Score | Answers | High-Cost Flag Recall | Anti-Hallucination | Evidence Grounding | Photo Quality |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Reonic Synthetic Suite** (`fixtures/synthetic_visits/`) | 9 | **97.0%** | 98.9% | **100.0%** | **100.0%** | **100.0%** | **100.0%** |
| **Unseen OOD Suite** (`fixtures/copilot_test_scenarios/`, 36 Figma photos + Claude transcripts) | 3 | **89.9%** | 94.7% | **100.0%** | **100.0%** | **100.0%** | 97.6% |
| **Combined Total** | **12** | **95.3%** | **97.9%** | **100.0%** | **100.0%** | **100.0%** | **99.4%** |

- **Upload-time `sharp` photo quality gate (`npm run eval:quality`):** **0 / 78 false rejections** across 45 good Reonic photos and 33 good OOD Figma photos (median 11–32 ms, p95 17–53 ms per photo, plain code with zero LLM calls).
- **Automated verification:** 27+ hermetic Vitest files (160+ tests) running offline against in-memory PGlite and service mocks (`npm test`), plus 12 offline Python copilot pytest checks (`pytest -q`).

### 2. Python Copilot Local / Offline & Model-Comparison Snapshots

The table below summarizes `copilot/evals/report_*.md` snapshots recorded during local/offline and online model experiments. Only `report_floor-keyword.md` is tracked in git; the other snapshots were local generated run outputs. Scores and total elapsed seconds come directly from each report, and window totals are derived from the accompanying JSON segment counts using the copilot's 12-segment window and 9-segment stride. Because these reports capture end-to-end wall-clock runtime (including setup and non-inference steps) rather than isolated per-window model latency, per-window latency is explicitly marked as not isolated rather than extrapolated.

| Report / Model Label | Visit(s) | Overall Score | Windows | Total Eval Seconds | Seconds / Window |
|---|---:|---:|---:|---:|---|
| `floor-keyword` | 5-visit synthetic suite | 0.763 | 43 | 0.0 | Not isolated in end-to-end report |
| `keyword+catalog` | 5-visit synthetic suite | 0.763 | 43 | 0.0 | Not isolated in end-to-end report |
| `online-argon-neon` | 5-visit synthetic suite | 0.967 | 43 | 438.0 | Not isolated in end-to-end report |
| `online-flash-v2` | 5-visit synthetic suite | 0.889 | 43 | 486.2 | Not isolated in end-to-end report |
| `online-flash-v3` | 5-visit synthetic suite | 0.956 | 43 | 416.7 | Not isolated in end-to-end report |
| `online-flash` | 5-visit synthetic suite | 0.939 | 43 | 439.8 | Not isolated in end-to-end report |
| `s17b-v04` | visit 04 | 0.838 | 1 | 137.5 | Not isolated in end-to-end report |
| `s17b-v04b` | visit 04 | 0.935 | 1 | 132.2 | Not isolated in end-to-end report |
| `s4b-v04` | visit 04 | 1.000 | 1 | 99.9 | Not isolated in end-to-end report |
| `smoke-4b` | visit 04 | 0.838 | 1 | 120.5 | Not isolated in end-to-end report |
| `try-v02` | visit 02 | 0.950 | 3 | 72.2 | Not isolated in end-to-end report |
| `tuned-4b` | 9-visit suite | 0.648 | 115 | 348.4 | Not isolated in end-to-end report |
| `v01-gemini-3.8-flash` | visit 01 | 0.945 | 36 | 203.6 | Not isolated in end-to-end report |
| `v01-gemini-4-argon` | visit 01 | 0.951 | 36 | 89.7 | Not isolated in end-to-end report |
| `v01-gemini-4-carbon` | visit 01 | 0.982 | 36 | 559.2 | Not isolated in end-to-end report |
| `v01-gemini-4-hydrogen` | visit 01 | 0.968 | 36 | 121.7 | Not isolated in end-to-end report |
| `v01-gemini-4-neon` | visit 01 | 0.982 | 36 | 340.1 | Not isolated in end-to-end report |

### 3. Additional Local Telemetry Status

The end-to-end eval snapshots above do not isolate raw token throughput or standalone Whisper timing. Status of pending local benchmark exports:

| Measurement | Status |
|---|---|
| 4B laptop prompt / generation tokens per second | Pending local laptop benchmark export (not isolated in end-to-end report). |
| 1.7B laptop prompt / generation tokens per second | Pending local laptop benchmark export (not isolated in end-to-end report). |
| Whisper transcription time by recording duration / model | Pending dedicated local `whisper.cpp` timing run (not isolated in end-to-end report). |
| Distil Labs platform teacher/student score report | Pending platform score export into `copilot/distil/`. |

## Contributions in Git History

Concise area summary derived from commit authorship and changed paths (not an exhaustive role roster):

- **Anirudh:** Python copilot/offline path, Distil Labs tooling, local `llama.cpp` + `whisper.cpp` voice pipeline, and prototype/dashboard integration.
- **dr-nero:** Node API and partner integrations, Cloud Run deployment, live on-site webapp, dashboard, and product presentation flow.
- **sanju1v4:** Visit APIs/jobs, upload-time photo quality gate, storage/deployment, and UI integration.
- **nonelse:** Modular extraction pipeline, deterministic decision/rule engine, and evaluation harness/fixes.
- **Claude:** Unseen OOD scenario/photo fixtures and prototype/live-backend integration.
- **Denys Babenko:** Initial clickable prototype; **Niels Carstensen:** integration review and deployment/security hardening.

## Limitations and Next Steps

- **Local model capacity & latency:** The 1.7B local model is more constrained than cloud Gemini 4 models, and local evaluation scores show higher variance across broader multi-visit suites. Local runtime depends heavily on CPU/GPU hardware, quantization (`Q4_K_M`), and `LLM_CONCURRENCY`.
- **Offline photos & local microphone setup:** Offline image analysis is deferred until Sync; local `whisper.cpp` requires a compiled binary and model file; and mobile microphone capture over plain LAN HTTP requires the Chrome secure-origin local-dev flag documented in the root [README.md](../README.md) (Cloud Run uses HTTPS).
- **Online pipeline edge cases:** Neighboring photo slot ambiguity (84.7% slot accuracy across 12 visits), localized lamp glare on meter glass (`IMG_4101.jpg`), and immediate consultant tile corrections are detailed in [docs/EVAL.md](EVAL.md).
- **Next steps:** Export reproducible per-window latency, `llama.cpp` prompt/generation tokens-per-second, standalone `whisper.cpp` duration/latency profiles, and Distil Labs teacher/student scorecards; expand the multi-annotator consensus test key; evaluate additional holdout visits; and benchmark the 1.7B model directly on phone hardware.
