# HE4TPUMPERS — Reonic Site Visit Copilot

Big Berlin Hack 2026 · **Reonic Site Visit Copilot** track · [Live app](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app) · [Pitch](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/pitch/)

**Problem:** On a site visit, consultants miss checklist items or take unusable photos. Planners only notice later in the office, so they call the homeowner back or book a second visit before they can quote.

**Solution:** The copilot turns photos, the visit conversation, voice notes and homeowner replies into Reonic's checklist **during the visit**. Every answer has photo or quote evidence. It flags what is missing, conflicting or cost-relevant (old screw-fuse meter cabinet, suspected asbestos roof, missing house connection box) before the consultant leaves, and a correction or new photo updates the checklist right away.

**Impact:** fewer callbacks and second visits, faster and safer quotes.

> **Core rule:** the LLM extracts, plain code decides, and human overrides always win.

**For reviewers and agents:** [AGENTS.md](AGENTS.md) (layout, conventions) · [docs/PARTNERS.md](docs/PARTNERS.md) (evidence per partner) · [docs/EVAL.md](docs/EVAL.md) · [docs/API.md](docs/API.md) · [docs/TECHNICAL.md](docs/TECHNICAL.md) · [full README](docs/README_FULL.md)

## What you can try
| Where | What it is |
|---|---|
| [/onsite/](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/onsite/) | Live on-site interview: camera, audio transcription, field guidance, offline capture queue, signatures |
| [/app/](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/app/) | Guided field app: photo and voice capture, retake feedback, checklist with evidence |
| [/dashboard/](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/dashboard/) | Planner review: evidence, conflicts, overrides, homeowner SMS, export |
| [/remote/](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/remote/) | Beta remote video call with live mobile camera and photo snaps |
| [/pitch/](https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/pitch/) | Pitch slides |
| `copilot/` | Offline copilot for sites with no signal: local distilled model + whisper.cpp on a laptop |

---

## Results

| | Score |
|---|---:|
| Overall, 12 ground-truth visits (9 Reonic synthetic + 3 unseen) | **95.3%** |
| Checklist answers correct | **97.9%** |
| High-cost flag recall | **100%** |
| Anti-hallucination (no invented answers) | **100%** |
| Evidence grounding (every answer has a source) | **100%** |
| Photo quality gate: false rejections | **0 / 78** |

Details and how to reproduce: [docs/EVAL.md](docs/EVAL.md).

---

## How it works

```mermaid
flowchart LR
    A["Photos<br/>Transcript<br/>Voice notes<br/>Homeowner SMS"] --> B["1. Photo quality gate<br/>plain code, ~20 ms<br/>blur / dark / glare → retake"]
    B --> C["2. Job queue<br/>Postgres SKIP LOCKED<br/>retries, leases"]
    C --> D["3. Gemini extraction<br/>photo triage<br/>transcript facts with quotes"]
    D --> E["4. Decision engine<br/>plain code rules<br/>missing / conflict / hazard"]
    E --> F["5. Checklist + flags<br/>readyForQuote<br/>no LLM on read"]
    G["Human override"] --> E
```

- **A pipeline, not one prompt:** narrow, schema-constrained steps. Plain TypeScript (`decide.ts`, `rules.ts`) owns every status, conflict, hazard and the `readyForQuote` gate.
- **Evidence for every answer:** each filled answer points to a photo or a verbatim quote from the conversation.
- **Fast reads:** `GET /api/visits/:id` never calls an LLM; flags are computed from stored facts.
- **Corrections win:** overrides are append-only and never change raw evidence.

## Architecture

```mermaid
flowchart TB
    subgraph Field["On site (phone)"]
        ON["/onsite/ live interview<br/>camera, audio, guidance"]
        APP["/app/ guided field app"]
    end
    subgraph Office["Office"]
        DASH["/dashboard/ planner review<br/>evidence, conflicts, overrides"]
    end
    subgraph Cloud["Google Cloud Run"]
        API["Express 5 API + zod"]
        W["Workers"]
    end
    DB[("Postgres (Neon)<br/>visits, facts, jobs")]
    GEM["Gemini 4"]
    P["Gradium · Vonage · Tavily · ClickHouse"]
    OFF["Offline copilot (laptop)<br/>local distilled model + whisper.cpp"]

    ON --> API
    APP --> API
    DASH --> API
    API --> DB
    W --> DB
    W --> GEM
    API --> P
    W --> P
    OFF -. "sync when online" .-> API
```

---

## Quickstart

Requires Node.js 22+. Tests need **no keys and no database** (in-memory PGlite, fake LLM).

```bash
npm ci
npm run typecheck     # strict TypeScript
npm test              # 28 Vitest files, 150+ tests, fully offline
```

Run it locally:

```bash
cp .env.example .env  # DATABASE_URL, GEMINI_API_KEY (+ optional partner keys)
npm ci --prefix frontend/onsite    && npm run build --prefix frontend/onsite
npm ci --prefix frontend/prototype && npm run build --prefix frontend/prototype
npm ci --prefix frontend/dashboard && npm run build --prefix frontend/dashboard
RUN_INLINE_WORKER=true npm run dev   # http://localhost:3000  ( / , /onsite/ , /app/ , /dashboard/ )
```

Evaluation: `npm run eval -- --suite=all --mode=oracle` (scorer check) or `--mode=live` (needs `GEMINI_API_KEY`).
Offline copilot (Python): see [copilot/README.md](copilot/README.md).

---

## Partner tech

| Partner | What it does for the consultant or planner |
|---|---|
| **Google Gemini** | Photo triage and transcript/voice fact extraction with structured JSON output |
| **Gradium** | Speech-to-text for voice notes and the live on-site interview; text-to-speech for demo audio |
| **Vonage** | SMS/WhatsApp to the homeowner for a missing photo, magic upload link, reply webhook, 2FA login |
| **Tavily** | Regulation citations (VDE-AR-N 4100, TRGS 519, § 14a EnWG) attached to high-risk flags |
| **ClickHouse** | Visit runs, checklist snapshots and eval scores for analytics |
| **Aikido** | Security scanning; helmet headers, timing-safe webhook check, magic-byte upload check, rate limits |

Files, endpoints, tests and limits for each partner: [docs/PARTNERS.md](docs/PARTNERS.md).

---

## Repository

| Path | What it holds |
|---|---|
| `src/` | Express API, job queue (`jobs/`), routes, visit logic, Gemini pipeline (`pipeline/`), rules and partner adapters (`integrations/`) |
| `shared/` | Backend–frontend JSON contract |
| `frontend/` | `onsite`, `prototype`, `dashboard` React apps |
| `copilot/` | Python offline copilot (local model + whisper.cpp) |
| `evals/`, `fixtures/` | Ground-truth visits, scorer, benchmark runner |
| `migrations/`, `test/` | SQL migrations, Vitest suites |

## Team
| Area | What we built |
|---|---|
| Backend & data | Express API, Postgres job queue, photo quality gate, visit model, overrides |
| AI pipeline | Gemini photo triage, transcript and voice extraction, checklist mapping |
| Integrations & infra | Rules engine, Vonage, Tavily, ClickHouse, Gradium, Cloud Run deploy, dashboard, onsite and remote apps |
| Frontend | Guided field app (/app/) and UX |
| Evaluation | 12 ground-truth visits, scorer, benchmarks |
| Offline | Local distilled model, whisper.cpp, offline copilot |

## Known limitations

- Similar photo slots can be swapped (84.7% slot accuracy), for example roof "to cover" vs "not to cover"; ambiguous ones go to a human.
- A small local glare spot can pass the photo quality gate.
- Offline mode handles text and voice; photos wait as `pending` until the app is online again.

Full list: [docs/README_FULL.md](docs/README_FULL.md#known-limitations).

## Deployment

Every merge to `main` runs typecheck and tests in Cloud Build, then deploys to Cloud Run (`europe-west3`). Secrets live in Secret Manager, never in the repo.
