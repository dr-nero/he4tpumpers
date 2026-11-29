# Holdout visits

These visits are excluded from the default eval suite. Select them explicitly with
`python -m evals.run_eval --visits-dir evals/holdout`.

| Visit directory | Source | Notes |
|---|---|---|
| `scenario_a_baseline` | `origin/claude/copilot-test-scenarios` | Legacy flags had no categories. The categories and ready-for-quote expectation were inferred; four not-applicable items are omitted. |
| `scenario_b_hazards_conflicts` | `origin/claude/copilot-test-scenarios` | Legacy flags had no categories. The categories and ready-for-quote expectation were inferred; three not-applicable items are omitted. |
| `scenario_c_gaps_noise` | `origin/claude/copilot-test-scenarios` | Legacy flags had no categories. The categories and ready-for-quote expectation were inferred; 28 not-applicable items are omitted. |
| `visit_06_fischer_three_unit_dormers` | `origin/fix/aikido-security-sast-201990461-sdd2` | Uses the shared Reonic transcript and photo assets. |
| `visit_07_hoffmann_oil_hp_only` | `origin/fix/aikido-security-sast-201990461-sdd2` | Uses the shared Reonic transcript and photo assets. |
| `visit_08_conditional_pv_only` | `origin/fix/aikido-security-sast-201990461-sdd2` | Transcript is local; photos use the shared Reonic assets. |
| `visit_09_multisource_exposure_edge_cases` | `origin/fix/aikido-security-sast-201990461-sdd2` | Includes its transcript, email and voice-note source files, two source-branch photos, and shared Reonic photos. The eval runner currently consumes only the transcript and photos. |

The A–C source branch has photo manifests and generation prompts but no image
binaries. Their `sourcePath` entries point to `photos/<file>` and must be populated
with the corresponding images before running the eval runner. No images were
substituted. These holdouts were prepared but not evaluated.

The runner expects each visit directory to contain `expected_checklist.json` and
the transcript named by its `transcriptPath`. Photo entries in the checklist use
`sourcePath` relative to the visit directory; paths may reference shared assets
outside the holdout directory.
