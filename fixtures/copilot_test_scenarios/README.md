# Site Visit Copilot test scenarios (A, B, C)

Three fictional German site visits for testing the Copilot end to end: live photo assignment, answer extraction from speech, status/evidence/confidence per item, and planner flags. All item and part IDs come from `fixtures/reonic/checklist` (the Reonic example checklist, `checklist.example.en.json`).

These files use their own ground-truth format (below). They are **not** in `fixtures/synthetic_visits/` and are not picked up by `evals/loader.ts`.

| Folder | Scope | Segments / duration | Photos | Focus |
|---|---|---|---|---|
| `scenario_a_baseline` | PV + battery + heat pump | 128 / ~18 min | 14 | Small traps: misnamed tile, reflection + retake, estimate vs paced distance, busy-but-fine cabinet |
| `scenario_b_hazards_conflicts` | PV + heat pump | 127 / ~16 min | 14 | Asbestos roof, wooden-board cabinet, hot water conflict, narrow door, < 5 m neighbour, non-owner speaker, disputed heritage status, broken solar thermal |
| `scenario_c_gaps_noise` | PV + battery only | 118 / ~17 min | 8 | Heat pump blocks n/a, missing and bad photos, dog photo, unmentioned photo, diarization error, crosstalk, off-topic stretch, vague timeline, metal garage roof (no asbestos) |

## Files per scenario

- `transcript.json`: `{"meetingName", "segments": [{"timeSeconds", "speaker", "text"}]}`. Speaker 1 is the consultant.
- `photos.json`: photo manifest. Per photo: `file`, `capturedAtSeconds`, `subject`, `expectedSlot` (`{itemId, partId}` or `null`), optional `additionalSlots`, `qualityIssues`, `overlayText` (text to add as a Figma layer), `figmaPrompt`.
- `photos/`: the photos named in `photos.json` (`IMG_xxxx.jpg`, 1024×768 JPEG). AI-generated in Figma from each photo's `figmaPrompt`, with its `overlayText` (meter numbers, nameplates, the folding rule) added to the image afterwards. The bad photos are bad on purpose (glare, darkness, blur, finger in frame, the dog).
- `expected_output.json`: ground truth. `items` keyed by item ID with `title`, `value`, `status`, `confidence`, `evidence`, `note`, plus `rejectedPhotos`, `unassignedPhotos`, `flags`.

## Conventions

- `confidence` is how sure the Copilot should be about the reported status, so a `missing` item can have high confidence.
- `additionalSlots`: one photo that serves duplicated slots (the 1.8.0 meter photo appears in both grid registration blocks).
- An Image item with an empty required part is `missing`; `value` keeps the parts that are filled.
- `conflict` items have `value: null` and name both candidates in `note`. Exception: a required Freetext may record both versions in its text.
- `needs_human` may carry a pre-selected closest option (scenario C timeline, confidence 0.4).
- Signatures are never derived: `needs_human`. In scenario C the heat pump block signatures are `not_applicable` because the whole block is out of scope.
- "Meter cabinet number" is read as the meter number in all three scenarios (no separate cabinet ID exists in the transcripts).
- Evidence quotes are verbatim, at most 15 words, and `segmentIndex` is 0-based.
- Drone photos (scenario A, IMG_4113/4114) use "Realistic drone photo ... aerial" instead of "smartphone ... handheld" in the Figma prompt.

## Validation done

Checked by script before commit: every item of the checklist present (62 per scenario, Title/Description skipped), every itemId/partId/option text valid, every quote a substring of its segment, timestamps strictly ascending, every `capturedAtSeconds` inside the transcript range, and every photo either assigned, rejected or unassigned consistently between manifest and expected output.

## Coverage matrix

| Edge case type | A | B | C |
|---|:-:|:-:|:-:|
| Misnamed component corrected by consultant/photo | ✓ | (✓) | |
| Later or measured value supersedes earlier | ✓ | | ✓ |
| False-positive trap | ✓ | (✓) | ✓ |
| Hazard with high flag | | ✓ | |
| Speech vs photo conflict | | ✓ | |
| Speakers disagree (needs_human) | | ✓ | |
| Speaker is not the owner | | ✓ | |
| Narrow access | (✓) | ✓ | |
| Neighbour distance / noise flag | ✓ | ✓ | |
| "Doesn't count" item still present | | ✓ | |
| Retake replaces rejected photo | ✓ | | |
| Bad photo quality | ✓ | | ✓ |
| Value from speech only, lower confidence | | | ✓ |
| Uncertain spoken digit | | | ✓ |
| Required photo missing, with request | (✓) | ✓ | ✓ |
| Irrelevant photo unassigned | | | ✓ |
| Relevant photo with no slot | | ✓ | ✓ |
| Photo with no verbal mention | | | ✓ |
| One photo for duplicated slots | ✓ | ✓ | |
| Diarization error | | | ✓ |
| Crosstalk / fragments | (✓) | (✓) | ✓ |
| Long off-topic stretch | | | ✓ |
| Vague or conditional timeline | | | ✓ |
| Hedged option ("Not sure") | | | ✓ |
| Never-discussed field stays missing | | ✓ | ✓ |
| Whole block not applicable | | | ✓ |
| Duplicated fields across grid blocks | ✓ | ✓ | ✓ |
| § 14a choice and consequences | ✓ | ✓ | ✓ |
| Existing PV / balcony solar | | | ✓ |
| Competing offer | | | ✓ |

Not covered yet: meter merging with two meters, Module 2 with relay contact, garage or carport as property type.
