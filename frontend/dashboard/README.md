# Reonic Post-Interview Planner Dashboard

Desktop office workspace for everything that happens **after** the on-site interview — focused on **citations, primary proof, bidirectional source navigation, and immutable override history**.

## Build & Run

```bash
# 1. Build the standalone bundle (dist/index.html + dist/img/)
cd frontend/dashboard
npm install
npm run build

# 2. Start the Express backend from the repo root
cd ../..
npm run dev
```

Open **http://localhost:3000/dashboard/** (optional query params: `?user=ben`, `?visit=<uuid>`).

## Views & Capabilities

- **Checklist & Evidence (Split Master-Detail):** Reonic block/segment checklist with inline clickable photo, transcript, voice-note, regulatory, and history citation pills alongside a sticky **Proof & History Inspector** (side-by-side Conflict Resolver, expandable `±2` transcript context, inline verification/override editor, and per-item history diffs).
- **Risk Flags & Conflicts:** Quote-readiness blocker board with estimated cost-surprise exposure, Tavily regulatory citations (`VDE-AR-N 4100`, `TRGS 519`, `§ 14a EnWG`), direct flag resolution/reopen, and Vonage SMS follow-ups.
- **Proof & Citations (Citing Hub):** Evidence grounding KPIs, searchable provenance matrix across all fields, and live Tavily regulatory lookup (`POST /api/research`).
- **Audit & History:** Unified chronological timeline with `before → after` diff chips, append-only human override ledger, immutable raw AI extractions, and ClickHouse/state version snapshots.
- **Photo Evidence Gallery & Lightbox:** Quality defect & hazard filtering, full-resolution zoomable lightbox, AI visual observations, and reverse-citations to every field and flag referencing a photo.
- **Transcript Explorer:** Full searchable verbatim interview transcript with "Cited Proof Only" toggle and reverse-citation pills linking every cited utterance back to checklist items and flags.
- **Follow-Up & Export:** Homeowner Vonage SMS composer (`POST /api/visits/:id/request-missing-info`), human signature compliance gate, Quote/BOM spec summary, JSON evidence dossier export, and print-ready PDF audit view.
