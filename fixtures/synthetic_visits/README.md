# Synthetic Site Visits (Person 4)

Each subdirectory here is a complete synthetic site visit with known ground truth:

```text
fixtures/synthetic_visits/
  visit_01_old_cabinet_frankfurt/
    photos/
      01_meter_cabinet_old.jpeg
      02_roof_tile.jpeg
      ...
    transcript.json          # Same shape as fixtures/reonic/transcripts/transcript-1.json
    expected_checklist.json  # Expected itemId -> value/status + expected high-level flag categories
```

Run `npm run eval` (implemented in `evals/run_eval.ts`) to score the pipeline against every visit in this folder.
