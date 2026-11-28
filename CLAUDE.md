# Project conventions

Stack: Node + TypeScript (ESM), Express 5, Postgres via `src/db.ts` (PGlite when DATABASE_URL is empty), zod, vitest + supertest, plain HTML in `public/`.

- Start: `npm run dev` (http://localhost:3000). Tests: `npm test`. Types: `npm run typecheck`.
- New table: add `migrations/00N_name.sql` (applied once at startup). Never edit an applied migration.
- New feature: `src/routes/<feature>.ts` exporting `<feature>Routes(db)`, mounted in `src/app.ts` under `/api/<feature>`.
- Current user: always `req.user` (set by `requireUser`). Never take a user id from the body or URL.
- Admin-only routes: add `requireAdmin`.
- Validate every input with zod (`Schema.parse(req.body)`); a ZodError becomes 400 automatically.
- Errors: `throw notFound()` / `forbidden()` / `new HttpError(status, code)`. Others' data -> 404, not 403.
- SQL: always `$1` params. Multi-step writes: `db.transaction(async (tx) => ...)`.
- Logs: `log.info("event_name", { ids })`. Never log user content, tokens or secrets.
- Tests: `test/helpers.ts` -> `setup()` gives a fresh in-memory DB; `t.as("anna").get(...)`.
- Seed users: admin (admin), anna, ben (members).

## Background jobs
- API (`src/server.ts`) and workers (`src/worker.ts`, `npm run worker`, run 2–3) are separate processes sharing the `jobs` table. Workers need `DATABASE_URL`; without it the API runs one worker inline (PGlite is single-process).
- New job: add a handler to `src/jobs/handlers.ts` with `defineHandler(zodSchema, async (payload, ctx) => ...)`. Enqueue with `enqueue(tx, kind, payload, { dedupeKey })`, inside the same transaction as the write that needs it.
- Handlers must be idempotent (a job can run twice). Pass `ctx.signal` to fetch/LLM calls. Throw `PermanentError` for errors retrying won't fix.
- Claim = `FOR UPDATE SKIP LOCKED`, lease + heartbeat, retries with backoff, sweep re-queues jobs whose lease expired. Admin view: `/api/jobs`, `/api/jobs/stats`, `POST /api/jobs/:id/retry`.
- Run tests from `E:\` (uppercase drive); from `e:\` vitest fails with "failed to find the runner".

## Gemini API & Agent Skills
- Official `google-gemini/gemini-skills` are checked into `.agents/skills/` (discovered automatically by Antigravity and `agentskills.io`-compatible agents). Before editing Gemini API code, read `.agents/skills/gemini-api-dev/SKILL.md`.
- Always use `@google/genai` >= 3.5.0 with the GA `v1` Interactions API (`ai.interactions.create`) and `v1beta` Decisions API (`ai.decisions.create`), never legacy `generateContent` or deprecated `gemini-2.5-*` models.
- Current Gemini 4 models: `gemini-4-hydrogen` (fast/multimodal), `gemini-4-neon` / `gemini-4-argon` / `gemini-4-carbon` (reasoning), and `gemini-decision-1` (calibrated Decisions API on `v1beta`). Do not pass deprecated `temperature`/`top_p`/`top_k` params to Gemini 4 models.
