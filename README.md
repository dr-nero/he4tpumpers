# Site Visit Copilot

## Live demo and links

- **Live app (Cloud Run):** https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app
  - `/` launchpad, `/onsite/` live on-site interview, `/app/` guided field app, `/dashboard/` planner dashboard, `/pitch/` live slides
- **Pitch deck:** [docs/PITCH_DECK.md](docs/PITCH_DECK.md) and `/pitch/`
- **API reference:** [docs/API.md](docs/API.md)
- **Technical document and benchmarks:** [docs/TECHNICAL.md](docs/TECHNICAL.md)
- **2-minute demo script:** [fixtures/demo_pack/README.md](fixtures/demo_pack/README.md)
- **For reviewers and agents:** [AGENTS.md](AGENTS.md) has the folder layout and a 3-command check (`npm ci && npm run typecheck && npm test`, no keys needed)

Team HE4TPUMPERS, Big Berlin Hack 2026.
Challenges: Reonic Site Visit Copilot, distil labs "Going Offline", Gradium. Also using Vonage, Tavily, ClickHouse and Aikido.

When a consultant visits a house to plan solar and a heat pump, they talk, take a lot of photos and have to fill a long checklist. Things get missed, and a missed asbestos roof or an old meter cabinet changes the price of the quote.

Our copilot does the paperwork while the visit happens. It listens, files each photo and each spoken answer into the right checklist item, and shows the quote or photo behind every answer. It raises warnings for things that cost money, and tells you whether the visit is ready for a quote. If there's no internet in the basement, it keeps working.

## How it works in one picture

```mermaid
flowchart LR
    A[Voice and talk] --> B[Speech to text]
    P[Photos] --> V[Photo check]
    B --> L[Model reads out the facts]
    V --> D
    L --> D[Plain code decides:<br/>filled, missing, conflict]
    D --> R[Rules raise cost warnings<br/>and ready-for-quote]
    R --> U[Checklist with proof<br/>on phone or laptop]
```

The one rule we kept everywhere: **the model reads, plain code decides.** The model only pulls out facts with a quote. Code checks the quote is really in the conversation and decides every status and warning. So the model can't invent a "ready for quote".

## Two ways to run it

| | Online | Offline (no internet) |
|---|---|---|
| Runs on | Cloud Run + Neon (Node/TypeScript) | the consultant's laptop (Python) |
| Reads the talk | Gemini | our own small model, trained with distil labs (4B on the laptop, 1.7B for phones) |
| Speech to text | Gradium | whisper.cpp |
| Photos | Gemini vision | saved, checked when back online |

Both produce the same result format, so the same screen and the same scoring work for both.

## Numbers

| KPI | What it tells you | Result |
|---|---|---|
| Overall score (online, 9 visits) | How close the checklist is to the hand-written answer key | 93.5 % |
| Expensive warnings found | Asbestos roof, old meter cabinet and similar | 100 % of them |
| Invented answers | Answers filled in with nothing to back them | 0 |
| Ready-for-quote correct | Right verdict per visit | 9 of 9 |
| Offline 4B, no internet | Same checks, model on the laptop | 1.000, 1.000, 0.970 on three visits |
| Online Gemini on the same visits | The cloud model for comparison | 1.000, 1.000 |
| Offline 1.7B (phone size) | The smaller model | 0.935 |
| Speed of the 4B on a normal laptop | CPU only, no graphics card | about 7 tokens per second out |
| Speaking to checklist, offline | one sentence, Whisper plus 4B | about a minute (confirm in the offline test) |
| Photo quick check | Blurry or dark photo caught at upload | 0 good photos rejected, 69 % of bad ones caught |

Full tables, what each score means and how we measured are in [docs/TECHNICAL.md](docs/TECHNICAL.md).

## Try it

You need Windows, Python 3.11+ and Node.js. About 10 minutes.

```powershell
git clone https://github.com/dr-nero/he4tpumpers
cd he4tpumpers\copilot
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env          # put your keys in .env, never commit it
cd ..\frontend\prototype
npm ci
npm run build                   # builds the screen
cd ..\..\copilot
.\start.ps1                     # open http://127.0.0.1:8000/app/
```

That already works online if `GEMINI_API_KEY` is set. The screen has a wide layout for a laptop and a narrow one for a phone, with the same features.

### Run the model on your own machine

Download `llama-server` (llama.cpp, Windows CPU build) and our GGUF files, then:

```powershell
llama-server.exe -m Qwen3.5-4B-SLM-Q4_K_M.gguf --jinja --port 8080 -c 4096 -np 1 -t 8
```

Keep that window open. In `copilot\.env` set:

```text
LLM_MODE=offline
LOCAL_LLM_URL=http://127.0.0.1:8080
LOCAL_LLM_TIMEOUT=600
LLM_CONCURRENCY=1
WHISPER_BIN=<path to whisper-cli.exe>
WHISPER_MODEL=<path to ggml-small-q5_1.bin>
```

Restart `.\start.ps1`, switch Wi-Fi off, record a sentence. The checklist fills on the laptop. `LLM_MODE=auto` uses Gemini when there is internet and falls back to the local model when there isn't.

### Use it on a phone

`.\start.ps1 -Phone`, then open `http://<laptop-ip>:8000/app/` on the phone, same Wi-Fi or the phone's hotspot. Chrome blocks the microphone on plain http, so add the laptop address under `chrome://flags/#unsafely-treat-insecure-origin-as-secure`.

### Reproduce our scores

```powershell
cd copilot; .\.venv\Scripts\Activate.ps1
python -m evals.run_eval --oracle                         # checks the scorer itself, should be 1.000
python -m pytest -q                                       # tests, no keys needed

$env:LLM_CONCURRENCY="10"                                 # online, needs GEMINI_API_KEY
python -m evals.run_eval --text gemini --vision gemini --visit visit_03_clean_ready_for_quote --label online-v03 --failures

$env:LOCAL_LLM_TIMEOUT="600"; $env:LLM_CONCURRENCY="1"    # offline, model server running
python -m evals.run_eval --text local --vision catalog --local-url http://127.0.0.1:8080 --visit visit_03_clean_ready_for_quote --label s4b-v03 --failures
```

Online TypeScript pipeline from the repo root: `npm install`, `npm test`, `npm run eval -- --mode=live` (needs `GEMINI_API_KEY`), `npm run dev`.

## The two-minute demo

1. **Online.** Record a voice note. The checklist fills and each answer links to its quote or photo. The asbestos roof and the old meter cabinet raise red warnings. Hot water shows a conflict because the homeowner said "instant heater" but the photo shows a tank.
2. Tap **Look up rules** (Tavily) and **Ask homeowner** (WhatsApp through Vonage). **Read summary** speaks the status.
3. **Switch the internet off.** Record another sentence on the local app. Whisper and our 4B model fill the checklist, nothing leaves the laptop.
4. Fix an answer by hand. Your fix wins from then on.

## What's where

| Folder | Contents |
|---|---|
| `src/` | online pipeline, rules, job queue, partner adapters (TypeScript) |
| `copilot/` | offline copilot (Python), local model client, Whisper, WhatsApp webhook |
| `copilot/distil/` | data and scoring for the model we trained with distil labs |
| `frontend/prototype/` | the screen (phone and laptop layout) |
| `shared/` | the result format both sides use |
| `fixtures/`, `evals/` | Reonic data, 9 hand-checked visits, scoring |
| `docs/` | technical document, evaluation report |

## Partners

| Partner | What it does here | No internet |
|---|---|---|
| Gemini | reads the talk and the photos | local model, photos wait |
| distil labs | trained the offline model | it is the offline path |
| Gradium | voice note to text, read-aloud summary | Whisper, browser voice |
| Tavily | looks up the rule behind a warning (VDE-AR-N 4100, TRGS 519, TA Lärm) | cached |
| Vonage | asks the homeowner for a missing photo on WhatsApp | queued until back online |
| ClickHouse | stores events and scores | skipped |
| Aikido | code and secret scanning | n/a |

## Safety

Keys live in `.env`, which git ignores. Uploads are size-limited and checked by content. Messages to homeowners stay drafts unless switched on. The model never sets a status or a warning.
