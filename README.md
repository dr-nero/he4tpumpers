# Reonic Site Visit Copilot

The copilot turns a site-visit conversation, voice notes, and photos into a Reonic
installation checklist with quoted/photo evidence, deterministic conflict and hazard
checks, and a planner-ready report. The online product is the Node/TypeScript app;
the Python copilot and local models provide the same core workflow when connectivity
is limited.

## Quick commands

Run these from the repository root in PowerShell. Node.js/npm and Python must be
installed. The Python venv belongs in `copilot\.venv`.

### Setup

```powershell
Set-Location C:\hack\he4tpumpers
py -m venv copilot\.venv
copilot\.venv\Scripts\python.exe -m pip install -r copilot\requirements.txt
if (-not (Test-Path copilot\.env)) { Copy-Item copilot\.env.example copilot\.env }
npm ci
npm ci --prefix frontend\prototype
npm run build --prefix frontend\prototype
```

Add credentials locally to `copilot\.env` only when needed. Never commit that file.

### Run the laptop app

```powershell
Set-Location C:\hack\he4tpumpers
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
& .\copilot\.venv\Scripts\Activate.ps1
.\copilot\start.ps1
```

Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/) for the Python interface or
[http://127.0.0.1:8000/app/](http://127.0.0.1:8000/app/) for the React prototype.
At widths below 900px the prototype uses the phone capture layout; at 900px and
above it uses the desk layout.

### Start local models

Place the model GGUFs at the paths you choose. Start each server in its own PowerShell
window; the app sends OpenAI-compatible requests to the configured URL.

```powershell
$llama = (Resolve-Path .\copilot\llama\llama-server.exe).Path
$model4b = (Resolve-Path .\copilot\models\reonic-facts-4b.gguf).Path
Start-Process $llama -WorkingDirectory (Get-Location).Path -ArgumentList @(
  "-m", $model4b, "--jinja", "--port", "8080", "-c", "4096", "-np", "1", "-t", "8"
)

$model17b = (Resolve-Path .\copilot\models\reonic-facts-1.7b.gguf).Path
Start-Process $llama -WorkingDirectory (Get-Location).Path -ArgumentList @(
  "-m", $model17b, "--jinja", "--port", "8081", "-c", "4096", "-np", "1", "-t", "8"
)
```

Choose the server through the local settings (or environment before starting the
app): `LLM_MODE=online|auto|offline`, `LOCAL_LLM_URL`, `LOCAL_LLM_TIMEOUT`
(default 300 seconds), and `LLM_CONCURRENCY` (use `1` for a laptop CPU). For example:

```powershell
$env:LLM_MODE = "offline"                 # online, auto, or offline
$env:LOCAL_LLM_URL = "http://127.0.0.1:8081"
$env:LOCAL_LLM_TIMEOUT = "300"
$env:LLM_CONCURRENCY = "1"
.\copilot\start.ps1 -Llama ""             # use the manually started server
```

`auto` prefers the online model when available and falls back to the local model.
`offline` uses the local model directly. `online` uses the configured online services.

### Voice and tests

Gradium is used for speech-to-text and read-aloud when configured and online.
Offline speech-to-text uses whisper.cpp on a 16 kHz mono PCM WAV. Configure the local
binary/model with `WHISPER_BIN` and `WHISPER_MODEL`; `WHISPER_THREADS` and
`WHISPER_EXTRA_ARGS` tune the CLI. `GRADIUM_API_KEY` enables Gradium; optional
`GRADIUM_VOICE_ID_DE` selects the German TTS voice.

```powershell
Set-Location C:\hack\he4tpumpers\copilot
.venv\Scripts\python.exe -m pytest -q
.venv\Scripts\python.exe -m evals.run_eval --oracle
.venv\Scripts\python.exe -m evals.run_eval --text keyword --vision catalog
```

The eval runner accepts `--oracle`, `--text {gemini,local,keyword}`,
`--vision {gemini,catalog,none}`, `--local-url`, `--model`, `--visit`,
`--visits-dir`, `--label`, `--out`, `--compare` (one or more report paths), and
`--failures`. Examples:

```powershell
.venv\Scripts\python.exe -m evals.run_eval --text gemini --vision gemini --label online
.venv\Scripts\python.exe -m evals.run_eval --text local --vision catalog --local-url http://127.0.0.1:8081 --label local
.venv\Scripts\python.exe -m evals.run_eval --visits-dir evals\holdout --text keyword --vision catalog --failures
.venv\Scripts\python.exe -m evals.run_eval --compare evals\report_online.json evals\report_local.json
```

At the repository root, `npm test` and `npm run typecheck` cover the Node/TypeScript
application. The prototype can be rebuilt with `npm run build --prefix frontend\prototype`.

### Use a phone on the same LAN

```powershell
Set-Location C:\hack\he4tpumpers
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
& .\copilot\.venv\Scripts\Activate.ps1
.\copilot\start.ps1 -Phone
ipconfig
```

On the phone, open `http://<laptop-ip>:8000/app/` using the laptop's Wi-Fi IPv4
address. For microphone access over plain HTTP, Chrome requires a secure-context
exception: on Android Chrome open `chrome://flags/#unsafely-treat-insecure-origins-as-secure`,
add `http://<laptop-ip>:8000`, and relaunch Chrome. This is a local-development
workaround; use HTTPS for a deployed site.

## Demo script

1. Start online, open a visit, and capture a voice note and photos. Show the checklist,
   evidence, flags, and report.
2. Turn off Wi-Fi while keeping the same visit open. Continue with a voice note and
   checklist capture; the local model and Whisper handle supported offline work, while
   photos can be queued for later analysis.
3. Reconnect and sync. The same visit and its saved evidence remain available.

## Deploy the online app

The Node/TypeScript service runs on Cloud Run and uses Neon Postgres. The configured
Cloud Build trigger runs checks, builds the container, and deploys on merges to
`main` (see [`cloudbuild.yaml`](./cloudbuild.yaml)). Configure the Cloud Build
repository trigger and provision secrets in Google Secret Manager before the first
deployment.

Required secret environment-variable names: `DATABASE_URL`, `GEMINI_API_KEY`.
Optional integrations use `GRADIUM_API_KEY`, `TAVILY_API_KEY`, `VONAGE_API_KEY`,
`VONAGE_API_SECRET`, `VONAGE_FROM_NUMBER`, `CLICKHOUSE_HOST`, and
`CLICKHOUSE_PASSWORD`. Cloud Run's non-secret settings are specified in
`cloudbuild.yaml`; never put credential values in this document or source control.

## More detail

- [`docs/TECHNICAL.md`](./docs/TECHNICAL.md) — architecture, distillation, benchmarks,
  contributions, and limitations.
- [`copilot/README.md`](./copilot/README.md) — Python copilot API, interfaces, and
  local operation.
- [`copilot/distil/README.md`](./copilot/distil/README.md) — dataset and model workflow.
- [`docs/EVAL.md`](./docs/EVAL.md) — online Node pipeline evaluation notes.
