# Live site-visit checklist plan

## Product goal

The consultant opens a Reonic checklist at the start of a site visit. As they take photos, type notes, record voice notes, or capture short videos, the same checklist updates with suggested answers, supporting evidence, and follow-up prompts. They can continue collecting evidence and editing the checklist while analysis runs. By the time they leave, they can see which answers still need confirmation and which evidence they should collect on site.

## Starting point

The [backend notes](../../notes.md) already describe visit routes, per-photo jobs, and polling. In the checkout reviewed at `e38792f`, the app has a queue and a starter UI. The [batch orchestrator](../../src/pipeline/orchestrator.ts) runs the extraction, mapping, and rules against supplied photos and a segmented transcript, then returns one result. The [app](../../src/app.ts) and [worker registry](../../src/jobs/handlers.ts) still need the visit routes and evidence handlers. The [Gradium adapter](../../src/integrations/gradium.ts) is a stub.

## Implementation order

### 1. Ship the photo capture loop

- Add visit creation and retrieval plus a multipart photo upload route. Create a visit against a specific checklist template version. Use the existing auth layer and scope visits, evidence, and media retrieval to the visit owner.
- On capture or file selection, show a local preview with upload status. Once the server accepts the upload, show it as queued or processing. Keep the checklist editable throughout.
- Persist the original photo or an authorized media reference, along with a stable evidence ID. Enqueue one job per photo using the existing queue. Commit the evidence row and job together once the media is available. Use a client-generated capture ID to deduplicate upload retries.
- Run `analyzePhoto` in the worker and persist its analysis and facts. Use stable evidence IDs for references even when two uploads share a filename. Treat a poor-quality photo as a completed analysis with actionable feedback. Show an analysis failure separately and let the consultant retry that capture.
- Assemble the current checklist from stored facts with `mapFactsToChecklist`, `decideChecklist`, and `evaluateOverlookedRules`. Keep the existing [checklist result schema](../../shared/contract.schema.ts) and agree on an additive visit/evidence status shape with the frontend. A completed photo should update the checklist while other jobs are still processing.
- Poll the visit while work is pending and refresh after upload, edit, retry, and return to the app. Start with polling and measure the delay it adds before choosing a push transport.

### 2. Add text and consultant review

- Add typed notes and imported transcripts as evidence. Reuse `parseTranscriptFacts` on each submitted note or transcript. Preserve a stable source reference and the exact text span or transcript segment so the consultant can verify the suggestion.
- Add field editing and confirmation. Store user overrides separately from extracted facts and keep them authoritative when later jobs finish. If later evidence contradicts an answer, keep the saved value and show both sources for review.
- For evidence replacements and retries, write facts atomically per source revision. Ignore obsolete results that finish after a newer revision. Merge checklist updates without discarding unsaved edits.
- Keep quote readiness provisional while evidence is pending. Surface failed captures and unresolved blockers, and provide a final review of outstanding items before the consultant leaves.

### 3. Add voice notes and short video

| Input | When processing starts | Evidence shown in the checklist |
| --- | --- | --- |
| Voice note | After the consultant stops recording | Transcribe through the speech-to-text adapter. Extract facts from completed segments and link the original recording, timestamp, and verbatim quote. |
| Short video | After the consultant stops recording | Analyze representative frames through the photo path and transcribe the audio when present. Link findings to the original clip and timestamps. |

Keep these inputs on the same visit and show their processing state in the capture list. Set clip duration and upload limits before enabling video. Continuous transcription or camera streaming is a later improvement if the stop-to-result experience is too slow for the visit workflow.

## Acceptance criteria

- On a phone, take a meter-cabinet photo during an open visit. The preview appears immediately. With the visit still open, the checklist assigns it to the correct slot and shows an evidence-backed finding or a specific retake prompt.
- Add a second capture while the first is processing. Each successful result appears independently. If one fails, the other result remains visible and the failed capture can be retried.
- Add a note that contradicts a photo observation. The checklist shows both sources. A manual correction survives later processing, polling, and reload.
- Duplicate uploads, job retries, and out-of-order completions produce one current set of facts per source. A user can reopen the visit and recover its latest checklist and evidence statuses.
- Once voice and video ship, record each in the same visit and verify that its checklist evidence opens the relevant recording or clip position.

## Evaluation and demo

Keep the existing batch eval for model quality. Add a replay that submits labeled fixture evidence one source at a time through the visit API and checks intermediate checklist states, evidence links, conflicts, and override preservation. Use the fake model to verify queue and API behavior, then run a real-model phone smoke test for each shipped capture type.

Measure capture-to-preview and capture-to-visible-checklist-update separately. Record upload, queue wait, model processing, and UI refresh time so the team can see where the delay comes from. The [existing scorecard](../eval/live_scorecard_latest.json) measures full-visit runtime, so establish the per-capture baseline with the first photo demo.

The first demo is complete when someone can open a visit, take a real photo, and see the evidence-backed checklist update in that same session.
