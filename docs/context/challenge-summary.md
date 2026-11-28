# Challenge Summary — Reonic Site Visit Copilot

Source brief: [../../input/context_reonic.md](../../input/context_reonic.md)  
Event: **Big Berlin Hack 2026** · Build window: Sat 28 Nov 11:00 → Sun 29 Nov 14:00 (Finalist pitches: Sun 15:30).

---

## 1. Problem Statement
Before an installer can design a PV, battery, or heat pump system, a consultant visits the home, takes photos, and talks to the homeowner. Manually filling out Reonic's site-visit checklist afterward is slow and error-prone—missed details (e.g., an outdated meter cabinet or asbestos roof) cause costly surprises on installation day.

**Goal:** Automatically fill out a Reonic checklist from unsorted site-visit **photos** and a **conversation transcript**, showing **evidence** for every answer, sorting photos into the right slots, and flagging **gaps, conflicts, and domain risks**.

---

## 2. Checklist Data Model
Every Reonic checklist is a tree:
```text
Checklist
 └─ Block          (e.g., "PV", "Heat pump")
     └─ Segment    (e.g., "PV: Roof planning", "PV: Meter cabinet")
         └─ Item   (single question or field; may have conditional visibility)
```

### Supported Item Types
| Type | Meaning | Engine Behavior |
| :--- | :--- | :--- |
| `Title` | Section heading | Ignore (structural context only) |
| `Description` | Hint text for consultant | Use as extra prompt context; no output value |
| `Radio` | Single choice from fixed options | Select one valid option, or leave empty (`missing`) |
| `Checkbox` | Multiple choice from fixed options | Select all applicable options |
| `Freetext` | Short text field | Write concise grounded answer |
| `Image` | Photo upload slot | Assign matching `photo_id`s |
| `Signature` | Human signature | Always leave empty (`needs_human`) |

---

## 3. Core vs. Stretch Requirements

### Minimum (Must-Have)
1. Fill out checklist items from photos + transcript (`Radio`, `Checkbox`, `Freetext`, and `Image` sorting).
2. Attach verifiable **evidence** (photo file/ID or transcript segment + quote) to every answer.
3. Flag **gaps** (missing info/photos), **conflicts** (photo disagrees with homeowner statement), and **domain hazards** (old meter cabinet, asbestos).
4. Support **refinement**: user corrects a field or adds a photo and the checklist updates cleanly.

### Stretch (Nice-to-Have for Classification Engine)
- **Photo quality checks:** detect blurry images, glare/reflections, fingers in frame, closed covers.
- **Voice notes:** ingest consultant audio notes directly alongside transcript.
- **Additional text sources:** emails/messages from the homeowner as an extra evidence stream.
- **Schema generality:** work dynamically on *any* checklist built from Reonic's `schema.json` blocks, not just one hardcoded template.

---

## 4. Domain Rules of Thumb (Critical for Prompting & Flags)
- **Meter cabinet:** Wooden board, screw-in fuses, or no free meter space → flag **likely replacement needed** (highest surprise cost).
- **House connection box & main fuse:** Heat pump + wallbox draw heavy current; main fuse rating matters and is often behind a closed cover.
- **Roof tiles & asbestos:** Tile type determines mounting hardware/cost. **Old corrugated fibre cement roofs may contain asbestos → always flag high priority.**
- **Roof obstacles:** Chimneys, skylights, dormers, satellite dishes reduce usable area and cause shading.
- **Existing systems:** Existing PV, solar thermal collectors, or wallbox affect planning.
- **Heat pump outdoor unit:** Requires clearance and distance to neighbouring buildings (noise rules).
- **Hot water setup:** Combi boiler / instantaneous heater without a tank usually means a heat pump requires adding a new hot water tank.
- **Access:** Narrow doors or steep stairs can block bringing an indoor heat pump unit inside.
- **Source precedence:** Homeowner statements are often rough or mistaken; a clear photo usually beats a spoken guess, **but contradictions should be flagged as `conflict` with both sources cited** for human confirmation.

---

## 5. Judging Criteria
No hidden test set; judges evaluate what they see in the 5-minute demo and repo:
1. **Technical depth:** Multi-step architecture (photo sorting, fact extraction, cross-checking, evidence grounding) beats one giant prompt. Self-built synthetic test cases & evaluation stand out.
2. **User fit:** Transparent evidence, easy correction, trustworthy output for consultants and planners.
3. **Business impact:** Fewer hours on paperwork, fewer second visits, fewer installation-day surprises.
4. **Execution & demo:** Works end-to-end and visibly catches key hazards (asbestos roof, old meter cabinet, conflicts).

---

## 6. Local Inputs Currently Available
- `input/context_reonic.md` — full challenge brief.
- `input/images/` — 48 AI-generated site-visit JPEGs with non-descriptive hash filenames (`Gemini_Generated_Image_*.jpeg`).
- `input/data_reonic_big_hack/` — official Reonic hackathon data:
  - `checklist.types.ts` — full TypeScript schema for Reonic checklists (blocks, segments, items, parts, `conditionalAction`).
  - `checklist.example.en.json` — full `h360Offer` example checklist (4 blocks, 9 segments, 76 items, 18 `ImagePart` upload slots).
  - `transcript-1.json`, `transcript-2.json`, `transcript-3.json` — three ~29-minute diarized site-visit transcripts (~292–334 segments each).

See [../reference/reonic-data-schema.md](../reference/reonic-data-schema.md) for the detailed breakdown.
