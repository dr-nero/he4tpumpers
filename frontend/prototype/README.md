# Site Visit Copilot: clickable UX prototype

A high-fidelity mobile prototype (390 × 844) of the **live** Site Visit Copilot for the consultant on site. While the consultant talks and takes photos, every photo and spoken answer is assigned to the right checklist item, with evidence, confidence and an undo.

Live version: https://claude.ai/artifact/8cmvaR6d6urNYx2rNGkbej (private to the owner unless shared).

## Run it

```bash
cd frontend/prototype
npm install
npm run build      # writes dist/index.html and dist/img/
npm run serve      # optional: builds and serves dist/ on a local port
```

Open `dist/index.html` in a browser. On a wide screen, the demo controls sit next to the phone. On a phone, open them with the round button at the top right. Press **Step**, Space or → to play the next scripted event.

## Flow

1. **Your visits:** today's three visits, one per Reonic transcript.
2. **Check camera and microphone:** live camera preview, live mic level, and homeowner consent. Consent starts unchecked; without it the visit runs with photos only.
3. **Live checklist:** a status panel (recording, audio level, connection, Finish), then the whole checklist with a Needs attention / All switch. The bottom bar has Timeline, Camera and Mute. A short bar confirms each filed item, with Undo and Move.
4. **Before you leave:** remaining gaps grouped by location, each tagged Required or Optional, answerable by voice or by typing.
5. **Handoff:** risk flags for the planner, a full report with photos, unresolved items highlighted, then one consultant signature and one homeowner signature.

States covered: empty, processing, low confidence / needs review, conflict, offline (captures queue on the phone), microphone blocked, blurry or glare photo.

## Data

- Checklist: `fixtures/reonic/checklist/checklist.example.en.json`, compacted in `src/data.js`.
- Script: the Becker visit, `fixtures/reonic/transcripts/transcript-1.json`. Quotes and timestamps are verbatim.
- Photos: downscaled copies of `fixtures/reonic/images/` in `assets/img/`. They aren't linked to this visit.
- Invented test events: the asbestos garage roof, the blurry photo with a finger, and the simulated voice answers. They're marked in the demo controls.
- Visit times and addresses are sample data. Only the Becker visit has a script; Fischer and Hoffmann open with an empty checklist.

## Code

| File | What it does |
|---|---|
| `src/data.js` | Checklist, photos, visits, and the scripted timeline (beats) |
| `src/engine.js` | Pure state logic: applying a beat, item status, photo slots |
| `src/app.jsx` | React screens, sheets and the demo controls |
| `src/icons.jsx` | Outline icons |
| `src/template.html` | Styles (Site Visit Copilot design system tokens) and the page shell |
| `build.mjs` | esbuild bundle into one HTML file |
| `src/api.js` | HTTP client for the backend (`/api/visits`), off unless configured |
| `src/remote.js` | Live mode: maps the backend contract to the prototype state and runs capture → process → poll |
| `serve.mjs` | Serves `dist/` in live mode and proxies `/api` to the backend |
| `dev/fixture-backend.ts` | Real backend with a fixture double in place of the two LLM steps, for testing |

## Live backend mode

By default the prototype plays its scripted results, so the published demo works without a server. In live mode the UI stays the same, but the checklist comes from the real backend:

```bash
# terminal 1, repo root: the backend
npm run dev                          # needs GEMINI_API_KEY for real extraction
# or, without a key: the real API with fixture answers (not AI)
npm --prefix frontend/prototype run fixture-backend

# terminal 2: the prototype, live
cd frontend/prototype
npm run live                         # http://localhost:5173, backend http://localhost:3000, user anna
# BACKEND=http://host:3000 USER_ID=ben PORT=8080 npm run live
```

`serve.mjs` puts the page and `/api` on one origin, so the backend needs no CORS. Opening the page with `?api=<origin>&user=<id>` also turns live mode on, but then the backend has to allow CORS.

What happens in live mode (`src/remote.js`):

| Prototype | Backend |
|---|---|
| First capture of a visit | `POST /api/visits` |
| Step on a photo event | `POST /visits/:id/photos` with the photo file (`<key>.jpg`) |
| Microphone on during an event | the transcript-1 segments of that stretch are added; `POST /visits/:id/transcript` sends everything heard so far |
| Card and checklist update | `GET /visits/:id` every second while something is processing |
| Answer, confirm, resolve a conflict, voice answer, add, move or remove a photo, Undo | `PATCH /visits/:id/items/:itemId` |

- **Mapping:** item and option ids come from walking `checklist.example.en.json` in the same order as `src/data.js` (checked by title on load). `filled` → filled, `missing` → open, `conflict` → conflict, `needs_human` → needs review. Confidence of 0.7 or more shows as Likely, below as Unsure. Speaker labels are matched to names through the script's verbatim quotes.
- **Cards:** a capture's card lists the items whose evidence comes from it (that photo, or transcript segments in that stretch of time). A photo with `qualityOk: false` shows as not filed. Speech that filed nothing gets no card.
- **Risk flags:** only `hazard`, `overlooked` and `regulation` flags show on site. Missing answers, conflicts and photo quality already show as item statuses and photo cards.
- **Offline toggle:** nothing is sent while it's on; captures and changes go out when it's off again.
- **Stays on the phone:** Not applicable / After the visit (the contract has no such state), the signatures and Send to planning (no endpoint yet). If the backend refuses a change, the phone keeps it and logs a warning in the console.
- **Script still used for:** which events happen, their times and quotes, and the location nudges. In live mode a nudge only shows if its item is still open. The scripted answers, flags and photo rejections are not used.

On `main`, `src/pipeline/photo_triage.ts` and `src/pipeline/transcript_parser.ts` call Gemini, so the real backend files photos into their slots and fills answers from speech. It needs `GEMINI_API_KEY`; without one, use the fixture backend above.
