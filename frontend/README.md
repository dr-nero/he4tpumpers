# Frontend Workspace (Person 3)

Build the interactive **Site Visit Copilot** UI here (checklist tree, photo slot gallery with quality badges, evidence drawer linking photos & transcript quotes, and flag-resolution + field-override controls).

## Immediate Start (Against Locked Mock Contract)
You do **not** need to wait for the backend pipeline:
- Types: `../shared/contract.types.ts` (`SiteVisitCopilotResponse`, `ChecklistItemResult`, `PlannerFlag`, `PhotoAnalysis`)
- Mock API payload: `../shared/mock_response.json` (uses real UUIDs from `../fixtures/reonic/checklist/checklist.example.en.json` and real segments from `../fixtures/reonic/transcripts/transcript-1.json`)
- Checklist template structure: `../fixtures/reonic/checklist/checklist.example.en.json` & `../fixtures/reonic/checklist/checklist.types.ts`

## Suggested Setup
If using Vite + React + TypeScript + Tailwind inside `frontend/`:
```bash
npm create vite@latest . -- --template react-ts
```
Proxy `/api` requests in `vite.config.ts` to the Express backend on `http://localhost:3000` (send header `x-user-id: anna` or `admin` in dev, matching `src/auth.ts`).
