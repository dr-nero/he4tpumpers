# HE4T_PUMPERS — Knowledge Base

Living documentation and shared engineering context for the **Site Visit Copilot (Reonic Track · Big Berlin Hack 2026)** data classification & checklist-matching engine.

## Scope of This Workspace
- **Our team ownership:** The **data classification, multimodal extraction, and checklist-matching engine** (takes site-visit inputs from the server and returns structured checklist answers, sorted photos, evidence citations, conflicts, and risk flags).
- **Handled by other teammates:** Frontend UI and app/server orchestration.
- **Submission deadline:** Sunday, 29 November 2026 at 14:00 (finalist pitches at 15:30).

## Knowledge Base Map

| Folder / File | Purpose |
| :--- | :--- |
| [CHANGELOG.md](CHANGELOG.md) | Chronological log of all document updates, schema discoveries, and decision shifts. |
| [context/challenge-summary.md](context/challenge-summary.md) | Distilled requirements, judging criteria, domain rules, and current local inputs (sourced from [../input/context_reonic.md](../input/context_reonic.md)). |
| [architecture/pipeline-design.md](architecture/pipeline-design.md) | Multi-stage classification pipeline, model routing, caching strategy, and refinement flow. |
| [architecture/data-contracts.md](architecture/data-contracts.md) | Draft JSON/Pydantic contracts between the app server and our classification engine (aligned to Reonic's real schema). |
| [reference/reonic-data-schema.md](reference/reonic-data-schema.md) | Exact breakdown of Reonic's `checklist.types.ts`, `checklist.example.en.json` (76 items / 18 image slots), and `transcript-*.json`. |
| [reference/gemini-4-models.md](reference/gemini-4-models.md) | Gemini 4 model family comparison, pricing, `thinking_level` tuning, and `google-genai` structured output patterns. |
| [planning/mvp-roadmap.md](planning/mvp-roadmap.md) | Incremental MVP milestones (v0 → v3), open questions, and current status. |
| [planning/v0-plan.md](planning/v0-plan.md) | Detailed implementation plan for MVP v0 (Stage 1 photo classifier, sorter, quality & hazard scanner) awaiting review. |
| [planning/decisions.md](planning/decisions.md) | Lightweight Architecture Decision Record (ADR) log for tracking choices and trade-offs. |
| [eval/testing-strategy.md](eval/testing-strategy.md) | Synthetic site-visit evaluation plan, target edge cases, and scoring metrics. |
| [eval/v0-pilot-results.md](eval/v0-pilot-results.md) | Baseline v0 evaluation metrics (curated 8-photo labeled pilot + 48-photo stress run). |

## How to Grow This Knowledge Base
Add new Markdown files into the relevant folder as the project evolves—for example:
- `context/` — notes from Reonic mentors, domain edge cases.
- `architecture/` — prompt templates (`prompts.md`), error handling, latency/cost profiles.
- `reference/` — partner SDK notes (e.g., Gradium STT, Tavily), Reonic checklist schema quirks.
- `planning/` — updated milestones, integration checklists with the server/UI team.
- `eval/` — synthetic test fixtures, benchmark runs, failure analysis logs.

**Maintenance rule:** Whenever you update a doc, change a contract, or revise a decision, add a dated entry to [CHANGELOG.md](CHANGELOG.md) and update this index if you add new files.
