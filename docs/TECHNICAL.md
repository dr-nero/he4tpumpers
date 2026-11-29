# Technical overview

## Problem and product

Reonic site visits produce long, unstructured conversations, phone photos, and
consultant notes. Planners need a reliable checklist, evidence for each answer, and
early warning of installation or cost risks. The Site Visit Copilot extracts checklist
facts with their source evidence, applies deterministic rules, and lets people review
and correct the result before quoting.

## Architecture

**LLM extracts; plain code decides.** Online and offline extractors share the checklist
field contract. They return facts with field, value, segment, and quote; validators
check allowed values and evidence. Deterministic Python or TypeScript code combines
conversation, photos, and user corrections into statuses, conflicts, hazard flags,
and quote readiness. Human overrides remain authoritative.

| Runtime | Role |
|---|---|
| Node.js / TypeScript | Online application and API, deployed to Cloud Run with Neon Postgres. Background jobs handle asynchronous work; deterministic rules and integrations produce planner-facing results. |
| Python copilot | Laptop/local API and React prototype host. Uses the same checklist concepts and can run an online, offline, or automatic fallback mode. |
| Shared contract | `shared/contract.types.ts` and related schema/mock artifacts define the Node-facing visit shape; the Python API returns the visit data consumed by the prototype. |

`LLM_MODE` selects `online`, `offline`, or `auto`. In the Python copilot, `auto`
prefers Gemini when available and falls back to local llama.cpp when needed. Offline
photo analysis is queued for later sync; it is not guessed by the local text model.
`LOCAL_LLM_URL`, `LOCAL_LLM_TIMEOUT`, and `LLM_CONCURRENCY` configure the local
OpenAI-compatible llama.cpp server and request behavior.

### Partner services

| Service | Purpose |
|---|---|
| Gemini | Online transcript fact extraction and multimodal photo analysis. |
| Gradium | Speech-to-text for consultant voice notes and text-to-speech for read-aloud. |
| Vonage | WhatsApp homeowner requests/replies, with SMS fallback; the Node app also supports Verify-based 2FA. |
| Tavily | Web research and regulatory guidance attached to applicable planner flags. |
| ClickHouse | Visit, pipeline, and evaluation telemetry/analytics. |
| Aikido | Repository security/dependency scanning and automated findings. |
| Distil Labs | Teacher/student evaluation and fine-tuning workflow for the local transcript model. |

## Distillation and local models

The local model is trained for the same fact contract as the online transcript path.
The Distil Labs configs identify `zai.glm-5.3-low-thinking` as the teacher/judge;
the separate Gemini labeling utility creates candidate labels for the project's
held-out transcript windows, which are validated and reviewed before use.

Datasets and artifacts currently under `copilot/distil/`:

| Artifact | Contents |
|---|---|
| `reonic-facts/train.jsonl` | 18 training rows: 3 hand-written and 15 fictional generated seeds. |
| `reonic-facts/test_inputs.jsonl` | 113 held-out transcript windows before labels. |
| `reonic-facts/test.jsonl` | 113 teacher-labelled windows. |
| `reonic-facts/test_key.jsonl` | 72 windows with consensus/resolved labels in the current worktree; generated and untracked. |
| `reonic-facts/job_description.json` | Task, output contract, and judge instructions. |
| `reonic-facts/config.yaml` | Qwen3-1.7B student recipe. |
| `reonic-facts/config_4b.yaml` | Qwen3.5-4B comparison recipe. |
| `labels_chatgpt.jsonl`, `labels_kiro.jsonl`, `labels_neon.jsonl` | Independent labeling outputs used by the merge/review workflow; local generated artifacts. |
| `batches/`, `disagreements.md` | Generated labeling batches and unresolved differences; local artifacts. |

The configs describe two training epochs with LoRA tuning. The documented model
delivery path is to merge the LoRA adapter into its base model, convert the result to
GGUF with llama.cpp, and quantize to `Q4_K_M`. The project targets the 4B model for
laptop use and the 1.7B model for phone-class use. A target in a config is not evidence
that a training run completed; use the checked-in evaluation artifacts below for
measured results.

## Offline stack

- **Text extraction:** llama.cpp `llama-server` with an OpenAI-compatible endpoint.
  The local client builds a JSON Schema constrained response from the checklist fields;
  it falls back to `json_object` if the server rejects schema mode.
- **Malformed model output:** each completion logs its finish reason and length. Invalid
  or length-truncated JSON gets one retry with a larger token budget and repeat penalty.
  If needed, complete fact objects are salvaged from the retry output and a warning is
  logged; incomplete objects are discarded.
- **Voice input:** browser audio is converted to 16 kHz mono PCM WAV. Gradium is the
  online first choice; whisper.cpp is used offline or when online STT is unavailable.
  Long WAVs are split into chunks before transcription.
- **Photos:** the local text model does not analyze images. Offline photos remain queued
  for online analysis after connectivity returns.

## UI

The React prototype is served by the Python copilot at `/app/`. Below 900px it uses the
phone capture layout; at 900px and above it uses the desk layout. Both layouts use the
same visit state and support checklist review, voice/photo capture, evidence, flags,
EN/DE selection, summary read-aloud, and report/export. The original Python interface
is available at `/`.

## Benchmarks

The table summarizes the `copilot/evals/report_*.md` snapshots present in the current
worktree. Only `report_floor-keyword.md` is tracked; the other report snapshots are
generated files and are intentionally not included in this documentation change.
Scores and elapsed time come from the reports. Window totals are derived from the accompanying
report JSON segment counts using the code's 12-segment window and 9-segment stride.
Reports measure end-to-end elapsed time, not isolated per-window inference time, so
seconds per window is marked `TODO` rather than estimated from unrelated work.

| Report/model label | Visit(s) | Overall score | Windows | Total eval seconds | Seconds/window |
|---|---:|---:|---:|---:|---:|
| floor-keyword | 5-visit synthetic suite | 0.763 | 43 | 0.0 | TODO |
| keyword+catalog | 5-visit synthetic suite | 0.763 | 43 | 0.0 | TODO |
| online-argon-neon | 5-visit synthetic suite | 0.967 | 43 | 438.0 | TODO |
| online-flash-v2 | 5-visit synthetic suite | 0.889 | 43 | 486.2 | TODO |
| online-flash-v3 | 5-visit synthetic suite | 0.956 | 43 | 416.7 | TODO |
| online-flash | 5-visit synthetic suite | 0.939 | 43 | 439.8 | TODO |
| s17b-v04 | visit 04 | 0.838 | 1 | 137.5 | TODO |
| s17b-v04b | visit 04 | 0.935 | 1 | 132.2 | TODO |
| s4b-v04 | visit 04 | 1.000 | 1 | 99.9 | TODO |
| smoke-4b | visit 04 | 0.838 | 1 | 120.5 | TODO |
| try-v02 | visit 02 | 0.950 | 3 | 72.2 | TODO |
| tuned-4b | 9-visit suite | 0.648 | 115 | 348.4 | TODO |
| v01-gemini-3.8-flash | visit 01 | 0.945 | 36 | 203.6 | TODO |
| v01-gemini-4-argon | visit 01 | 0.951 | 36 | 89.7 | TODO |
| v01-gemini-4-carbon | visit 01 | 0.982 | 36 | 559.2 | TODO |
| v01-gemini-4-hydrogen | visit 01 | 0.968 | 36 | 121.7 | TODO |
| v01-gemini-4-neon | visit 01 | 0.982 | 36 | 340.1 | TODO |

The reports do not contain prompt/generation throughput measurements for either local
model, or a Whisper timing run. Record reproducible measurements before publishing:

| Measurement | Result |
|---|---|
| 4B laptop prompt / generation tokens per second | TODO — not present in the checked-in reports or distil metrics. |
| 1.7B laptop prompt / generation tokens per second | TODO — not present in the checked-in reports or distil metrics. |
| Whisper time by recording duration/model | TODO — no timing artifact found. |
| Distil Labs teacher/student score report | TODO — no platform score export is present in `copilot/distil/`. |

## Contributions in Git history

This is a concise area summary from commit authorship and changed paths, not a complete
role roster:

- **Anirudh:** Python copilot/offline path, distillation tools, voice/Whisper, and
  prototype/dashboard work.
- **dr-nero:** Node API and integrations, Cloud Run deployment, dashboard and product
  presentation flow.
- **sanju1v4:** visit APIs/jobs, photo-quality handling, storage/deployment, and UI
  integration.
- **nonelse:** pipeline/fact extraction, deterministic rules, and evaluation fixes.
- **Claude:** scenario/photo fixtures and prototype/live-backend integration.
- **Denys Babenko:** initial clickable prototype; **Niels Carstensen:** integration
  review and deployment/security hardening.

## Limitations and next steps

- The 1.7B local model is more constrained than online models; current report scores
  show substantial quality variation, especially on broader suites. Local latency also
  depends on device, quantization, and concurrency.
- Offline image analysis is not available; photos wait for sync. Whisper requires a
  local model and executable, and phone microphone access over HTTP needs the browser
  secure-origin workaround described in the root README.
- Add reproducible benchmark artifacts for per-window latency, prompt/generation
  tokens per second, Whisper duration/latency, and Distil Labs teacher/student scores.
- Expand the independently labeled consensus set, evaluate more holdout visits, and
  profile the 1.7B model on actual phone hardware before making mobile performance
  claims.
