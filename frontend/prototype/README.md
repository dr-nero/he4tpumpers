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

The prototype runs fully in the browser and doesn't call the API yet. A natural integration point is `resolveBeat` in `src/engine.js`, which maps onto `ChecklistItemResult` in `shared/contract.types.ts`.
