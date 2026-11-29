# Site Visit Copilot (Python, online + offline)

Turns a site-visit recording, photos and voice notes into Reonic's checklist, with evidence on every
answer, flags for the planner, and a "ready for quote" verdict. It works **online** (Gemini and the
partner tools) and **offline** (a small model distilled with distil labs, running on the laptop).

Built on branch `ani/offline-copilot` from the team's data: `fixtures/reonic` (checklist, 48 photos,
3 transcripts) and `fixtures/synthetic_visits` (5 ground-truth visits). The output follows the
team's contract in `shared/contract.types.ts`, so the TypeScript frontend and eval can read it.

## How it works

"The model extracts, plain code decides."

1. **Transcript → facts.** Windows of 12 segments go to the text model: Gemini online, the distilled
   Qwen3-1.7B offline. Each fact is `{field, value, segment, quote}`. Code drops any fact whose
   value isn't a real option or whose quote isn't in that segment.
2. **Photos → slot, quality, hazards** with Gemini vision. Offline the photo is saved and marked
   `pending`. It is analysed on **Sync**.
3. **Decide** (`app/pipeline/decide.py`) fills the checklist with plain code:
   - the latest answer wins;
   - a photo that disagrees with the conversation gives `conflict`, and the photo's value is used;
   - signatures are `needs_human`;
   - a user correction always wins.
4. **Rules** (`app/pipeline/rules.py`) raise flags with cost impact:
   - **high:** asbestos roof, old meter cabinet, no service connection box (HAK) photo;
   - **medium:** conflicts, no hot water tank, neighbour < 5 m, heritage, scaffolding, narrow passage;
   - **low:** photo quality, missing answers.

   **Ready for quote** means no open high flag and no unanalysed photo.

Steps 3 and 4 are the same code in both modes.

| Mode | Transcript and voice notes | Photos |
|---|---|---|
| online | Gemini | Gemini vision |
| offline | distilled model on `LOCAL_LLM_URL` (llama.cpp) | saved, `pending` until Sync |
| auto (default) | Gemini; if the network dies, the local model | Gemini when online |

| Partner | Used for | Without network |
|---|---|---|
| Gemini (AI Studio key) | transcript facts, photo analysis | local model / queue |
| distil labs | the offline transcript model (`distil/`) | it *is* the offline path |
| Gradium | voice notes: speech to text; "Read summary": text to speech | typed notes; the browser's own voice |
| Tavily | "Look up rules" on a flag (TA Lärm, TAB, Denkmalschutz…), cached on the visit | cached results |
| Vonage | "Ask homeowner": WhatsApp (SMS fallback); homeowner replies can arrive by WhatsApp | queued, sent on Sync |
| ClickHouse | events for every write request and pipeline run | skipped |
| Aikido | security scan of the repo: connect the GitHub repo in the Aikido dashboard | n/a |

## Run it on Windows

```powershell
cd copilot
python -m venv .venv; .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env          # add GEMINI_API_KEY etc. Never commit .env
python -m pytest -q             # 12 tests, no keys needed
.\start.ps1                     # http://127.0.0.1:8000
```

Offline model: put `llama-server.exe` (from llama.cpp's Windows CPU zip) in `copilot\llama\` and the
GGUF in `copilot\models\reonic-facts-1.7b.gguf`. `start.ps1` starts it on port 8080. How to train
and convert the model: see `distil/README.md`.

Phone: `.\start.ps1 -Phone`, then open `http://<laptop-ip>:8000` on the phone. Use the same Wi-Fi or
the phone's hotspot; this works without internet. The page has a camera button for photos.

The React field prototype is available at `http://127.0.0.1:8000/app` and uses this FastAPI
backend in live mode. Build it once with Node.js/npm:

```powershell
npm ci --prefix ..\frontend\prototype
npm run build --prefix ..\frontend\prototype
```

The original Python interface remains available at `/`.

The live adapter uses these endpoints:

| Request | Request body | Response consumed by the prototype |
|---|---|---|
| `POST /api/visits` | JSON `{}` | `{ "visitId": string }` |
| `POST /api/visits/{id}/transcript` | `{ "meetingName": string, "segments": [{ "speaker": string, "text": string, "timeSeconds": number? }] }` | Shared visit result; ignored by the current UI |
| `POST /api/visits/{id}/photos` | multipart `photos` files, named `<photo-key>.jpg` | Shared visit result; ignored by the current UI |
| `GET /api/visits/{id}` | no body | Shared visit result used to update checklist, evidence, photos and flags |
| `PATCH /api/visits/{id}/items/{itemId}` | `{ "value": ... }` — an option ID, array of option IDs, text, or null | Shared visit result used to update the edited checklist |

The shared visit result includes `visitId`, `processingStatus`, `summary`, `photos`, `items` and `flags`.
The prototype does not currently call the existing `POST /api/visits/{id}/run` or
`POST /api/visits/{id}/flags/{flagId}/resolve` endpoints; transcript upload runs extraction, and item
corrections use the override endpoint.

## Demo (2 minutes)

1. Switch to **Offline** and load *Wagner Home* (visit 02).
   - Transcript facts come from the local model on the laptop.
   - The 7 photos show "pending".
   - The flags already include "no hot water tank", because the homeowner said "instantaneous heater".
2. Switch to **Online** and press **Sync**.
   - The photos are analysed.
   - The asbestos roof and wooden meter cabinet become high flags.
   - Hot water becomes a **conflict**: the photo shows a storage tank.
   - Click the evidence chips to see the quote with its segment and the photo.
3. **Edit** the hot water answer. The conflict flag disappears, and the correction is kept through later runs.
4. **Look up rules** on the asbestos flag (Tavily).
5. **Ask homeowner** (Vonage) and **Read summary** (Gradium).
6. **Show eval reports**: the tuned vs base vs Gemini numbers.

## Evaluation

```powershell
python -m evals.run_eval --oracle                          # scorer check: 1.000
python -m evals.run_eval --text keyword --vision catalog    # no keys: tests decide + rules
python -m evals.run_eval --text gemini --vision gemini --label online
python -m evals.run_eval --text local --vision catalog --label tuned
python -m evals.run_eval --compare evals/report_online.json evals/report_tuned.json
```

`evals/score.py` is a port of the team's `evals/scorer.ts`, with the same metrics and weights. It
adds `transcriptFieldAccuracy`, which scores only the items that the conversation alone can answer.

With a keyword stand-in for the text model and the team's photo labels, the rules already reach:
- high-flag recall 1.0;
- 5/5 ready-for-quote verdicts;
- no false high flags.

The transcript score of that stand-in is low (0.37) on purpose. It is the floor the real models must
beat. The held-out comparison for the distil track is `distil/score_facts.py` (see `distil/README.md`).

## API (all under `/api`)

**Status and setup**
- `GET health`
- `POST mode {mode}`
- `GET checklist`

**Visits**
- `GET demo` and `POST demo/{fixture}`
- `GET|POST visits`
- `GET|DELETE visits/{id}`
- `POST visits/{id}/run?recheck=`
- `POST visits/{id}/sync`
- `GET visits/{id}/transcript`

**Corrections and flags**
- `PATCH visits/{id}/items/{itemId} {value, note, resolveFlagIds}`
- `POST visits/{id}/flags/{flagId}/resolve`
- `GET visits/{id}/flags/{flagId}/rules`

**Photos and voice**
- `POST visits/{id}/photos`
- `GET visits/{id}/photos/{file}`
- `POST visits/{id}/voice-notes` (text or audio)
- `POST visits/{id}/speak`

**Homeowner**
- `PATCH visits/{id}/homeowner`
- `POST visits/{id}/ask-homeowner`
- `POST webhooks/vonage/inbound`
- `POST webhooks/vonage/status`

**Reports**
- `GET evals`
- `GET events`

## Safety

- Keys are only read from `.env`, which is gitignored. Visits and photos live in `copilot/data/`, which is also gitignored.
- Uploads are size-limited, and photo files are served only from the visit's own records, so no path tricks work.
- SMS stays a draft unless `VONAGE_SMS_ENABLED=true`.
- The model never decides a status or a flag: code does, so a hallucinated value can't make a visit "ready".

### Vonage WhatsApp sandbox webhooks

Start the app on port 8000, then expose it to Vonage from a separate terminal:

```powershell
cloudflared tunnel --url http://localhost:8000
```

Set a long random `WEBHOOK_TOKEN` in `copilot/.env` before exposing the app. In the Vonage Messages
sandbox configuration, set the inbound webhook URL to
`https://<your-tunnel-host>/api/webhooks/vonage/inbound?token=<WEBHOOK_TOKEN>` and the status webhook
URL to `https://<your-tunnel-host>/api/webhooks/vonage/status?token=<WEBHOOK_TOKEN>`. Replace the host
with the HTTPS URL printed by cloudflared and URL-encode the token if needed. Requests are rejected
with 401 if the token is missing, incorrect, or `WEBHOOK_TOKEN` is unset. Keep
`VONAGE_MESSAGES_SANDBOX=true`, set `VONAGE_CHANNEL=whatsapp`, and configure
`VONAGE_WHATSAPP_FROM` with the sandbox sender number. The inbound handler matches the sender to the
most recently created visit with the same normalized homeowner phone number. Text replies are recorded
as homeowner notes; supported image replies are downloaded from the Vonage media API and analyzed.
