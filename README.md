# Starter

An empty, working backend so a timed build starts at the feature, not at setup.

## Use it
```powershell
Copy-Item -Recurse "E:\Nordwind\Claude outputs\starter" E:\<new-project>   # copy, never work in the original
cd E:\<new-project>
npm install
npm test            # 4 tests green
npm run dev         # http://localhost:3000
git init; git add .; git commit -m "chore: starter"
```

## What's inside
| File | What it does |
|---|---|
| `src/server.ts` | starts the app, graceful shutdown |
| `src/app.ts` | Express app: JSON body, request logs, routes, error handler, static `public/` |
| `src/db.ts` | one `query` / `transaction` API for PGlite or real Postgres; runs migrations |
| `src/auth.ts` | dev login via `x-user-id` header -> `req.user`; `requireAdmin` |
| `src/errors.ts` | `HttpError`, `notFound()`, `forbidden()`, zod -> 400, `{error:{code,message}}` |
| `src/env.ts` | config validated with zod |
| `src/log.ts` | JSON logs |
| `src/routes/health.ts` | `/health` and `/ready` (DB check) |
| `src/routes/me.ts` | example protected route |
| `migrations/001_users.sql` | users table + seed: admin, anna, ben |
| `public/index.html` | user picker + `api()` helper that sends the login header |
| `test/` | `setup()` helper with in-memory DB, 4 passing tests |
| `CLAUDE.md` | conventions Claude Code reads automatically |

## Database
- `DATABASE_URL` empty -> **PGlite**: real Postgres inside Node, data in `./data`, no install or Docker.
- `DATABASE_URL` set -> real Postgres (e.g. Neon), same SQL.
- Say in the debrief: "PGlite to start fast; the same SQL runs on managed Postgres in production."

## In the interview
Ask first: "Is it okay if I start from my own empty starter? It's just Express, a DB helper and tests, no feature code."
If you get an existing repo, don't use this.
