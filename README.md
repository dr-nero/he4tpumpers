# Site Visit Copilot

Express 5 + TypeScript backend with a plain HTML page in `public/`.

## Setup
```powershell
Copy-Item .env.example .env   # then fill DATABASE_URL and GEMINI_API_KEY
npm install
npm run dev                   # http://localhost:3000
```
Tests: `npm test`. Types: `npm run typecheck`.

## Workers (coming in slice 2)
Run `npm run worker` in 2–3 extra terminals. They process photo and transcript jobs from the `jobs` table.

## Database
- Postgres via `DATABASE_URL` (we use Neon). Migrations in `migrations/` run once at startup.
- PGlite (in-memory Postgres) is only used in tests, so `npm test` needs no `DATABASE_URL`.

## What's inside
| File | What it does |
|---|---|
| `src/server.ts` | API process, graceful shutdown |
| `src/worker.ts` | worker process (job claim loop) |
| `src/app.ts` | Express app: JSON body, request logs, routes, error handler, static `public/` |
| `src/db.ts` | `query` / `transaction` API; runs migrations |
| `src/auth.ts` | dev login via `x-user-id` header -> `req.user`; `requireAdmin` |
| `src/errors.ts` | `HttpError`, `notFound()`, `forbidden()`, zod -> 400, `{error:{code,message}}` |
| `src/env.ts` | config validated with zod |
| `src/log.ts` | JSON logs |
| `src/routes/` | `/health`, `/ready`, `/api/me`, `/api/jobs` (admin) |
| `public/index.html` | user picker + `api()` helper that sends the login header |
| `test/` | `setup()` helper with an in-memory DB |
