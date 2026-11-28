# Data Contracts (Superseded Python v0 Draft — See `shared/contract.types.ts`)

> **Status: SUPERSEDED (2026-11-28).** The authoritative, locked Backend ↔ Frontend contract for the team monorepo (`dr-nero/he4tpumpers`) is **[../../shared/contract.types.ts](../../shared/contract.types.ts)** and **[../../shared/contract.schema.ts](../../shared/contract.schema.ts)** (`SiteVisitCopilotResponse`, camelCase).  
> Keep this file only as historical reference for the Python v0 prototype; do **not** implement frontend or server consumers against the snake_case schema below.

See [../reference/reonic-data-schema.md](../reference/reonic-data-schema.md) for the full official Reonic types.  
**Key rule:** Both v0 (photos only) and v1+ (photos + transcript + reconciliation) emit the **same top-level `ChecklistMatchResult` schema** so the server/UI team integrates once with zero breaking changes.

---

## 1. Engine Input (`SiteVisitInput`)

Accepts Reonic's native `Checklist` JSON and `transcript-*.json` directly:

```json
{
  "visit_id": "visit_001",
  "checklist": {
    "type": "h360Offer",
    "blocks": [ "..." ]
  },
  "photos": [
    {
      "photo_id": "Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg",
      "path": "input/images/Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg"
    }
  ],
  "transcript": null,
  "overrides": {}
}
```

---

## 2. Internal Intermediate Schemas

### `PhotoAnalysis` (Stage 1 Model Output — Cached Without `photo_id`)
Cached on disk under a composite SHA-256 key of `(preprocessed_image_bytes, prompt_version, response_schema_hash, model, thinking_level, max_image_edge, slot_catalog_hash)`. The model outputs short enum keys (`S01`…`S16`), never raw UUIDs:

```json
{
  "matched_slot_keys": [
    {
      "slot_key": "S05",
      "confidence": 0.94,
      "rationale": "Open electrical meter cabinet showing fuses and meter panel."
    }
  ],
  "quality_ok": true,
  "quality_issues": [],
  "scene_summary": "Open electrical meter cabinet with wooden mounting board and ceramic screw-in fuses.",
  "observed_facts": [
    "Wooden meter board",
    "Old ceramic screw-in fuses",
    "No spare meter bay visible"
  ],
  "ocr_readings": [
    {
      "kind": "meter_number",
      "label": "Meter ID",
      "value": "1EMH0012345678",
      "unit": null,
      "legible": true
    }
  ],
  "hazard_signals": [
    {
      "category": "meter_cabinet",
      "level": "high",
      "detail": "Outdated meter cabinet with wooden board and screw-in fuses; replacement likely needed."
    }
  ]
}
```

### Enums Used in `PhotoAnalysis` & `ChecklistMatchResult`
- **`QualityIssue`:**
  - *Reonic per-photo criteria:* `reflection_glare`, `brightness_exposure`, `finger_shadow_obstruction`
  - *Additional technical defects:* `blurry_unreadable`, `cover_closed`
  - *(Reonic's 4th criterion — "Important areas photographed from different angles" — is evaluated per-slot in the assembler across all photos in that slot.)*
- **`OcrReading.kind`:** `meter_register` | `meter_number` | `fuse_rating` | `nameplate` | `other`
- **`HazardCategory`:** `meter_cabinet` | `electrical_capacity` | `asbestos_risk` | `roof_condition` | `shading_obstacles` | `existing_systems` | `access_clearance` | `other`
- **`FlagCategory`:** all `HazardCategory` values + assembler-generated `photo_quality` | `missing_required` | `processing_error`

### `TranscriptExtraction` (Stage 2 Output — v1)
```json
{
  "speaker_roles": {
    "Speaker 1": "consultant",
    "Speaker 2": "homeowner"
  },
  "facts": [
    {
      "candidate_item_ids": ["9e6950c6-70b7-4121-acb7-f4a348826585"],
      "claim": "Homeowner wants the project carried out as soon as possible because the old boiler is struggling.",
      "segment_index": 12,
      "timeSeconds": 55.05,
      "speaker": "Speaker 2",
      "inferred_role": "homeowner",
      "quote": "Honestly, as soon as possible. The old boiler is really struggling.",
      "certainty": "stated"
    }
  ]
}
```

---

## 3. Unified Engine Output (`ChecklistMatchResult`)

Keyed by Reonic's `item.id` and `part.id` UUIDs, with human-readable labels alongside for UI rendering. In v0, `items` contains all `Image` items (and leaves non-Image items out or unpopulated until v1); `photo_summary` exposes both **candidate matches** and **final assigned slots**, plus `processing_status`, `observed_facts`, and `ocr_readings`.

```json
{
  "schema_version": "1.0",
  "visit_id": "visit_001",
  "run_metadata": {
    "stage": "v0_photo_triage",
    "model": "gemini-4-hydrogen",
    "thinking_level": "low",
    "total_photos": 8,
    "processed_photos": 7,
    "failed_photos": 1,
    "cache_hits": 0
  },
  "items": {
    "9b1143a1-f60c-4c6a-8344-c20a9f6817ee": {
      "item_type": "Image",
      "block_name": "PV",
      "segment_name": "PV: Meter cabinet",
      "title": "Photos of the meter cabinet",
      "parts": {
        "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5": {
          "slot_title": "Open meter cabinet",
          "required": true,
          "allowed_attachment_type": "Image",
          "max_attachments": 10,
          "photo_ids": ["Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg"],
          "status": "filled",
          "confidence": 0.94,
          "evidence": [
            {
              "type": "photo",
              "photo_id": "Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg",
              "detail": "Open electrical meter cabinet showing fuses and meter panel."
            }
          ],
          "note": null
        }
      }
    },
    "1aa2942f-cf3c-4dbc-bd41-354d75390a11": {
      "item_type": "Image",
      "block_name": "PV",
      "segment_name": "PV: Roof planning",
      "title": "Photos of the roof surfaces",
      "parts": {
        "842e9534-7f80-452a-b4af-4f8159b44e9a": {
          "slot_title": "Roof surfaces to cover",
          "required": true,
          "allowed_attachment_type": "Image",
          "max_attachments": 10,
          "photo_ids": ["Gemini_Generated_Image_299wuk299wuk299w.jpeg"],
          "status": "needs_human",
          "confidence": 0.85,
          "evidence": [
            {
              "type": "photo",
              "photo_id": "Gemini_Generated_Image_299wuk299wuk299w.jpeg",
              "detail": "Pitched tiled roof surface; intent to cover cannot be confirmed from photo alone."
            }
          ],
          "note": "Roof photos detected; confirm via transcript or consultant which surfaces to cover vs. exclude."
        },
        "c917b002-098d-4a22-bc66-b1846b33a641": {
          "slot_title": "Roof surfaces not to cover",
          "required": true,
          "allowed_attachment_type": "Image",
          "max_attachments": 10,
          "photo_ids": [],
          "status": "needs_human",
          "confidence": null,
          "evidence": [],
          "note": "Roof photos detected; confirm via transcript or consultant whether any surfaces should be excluded."
        }
      }
    },
    "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287": {
      "item_type": "Image",
      "block_name": "Step 1 - Grid operator registration",
      "segment_name": "PV system",
      "title": "Photo of the service connection box",
      "parts": {
        "d9ccf6b2-9ec7-43bb-b41a-c7a26471bcd0": {
          "slot_title": "Service connection box",
          "required": false,
          "allowed_attachment_type": "Both",
          "max_attachments": 10,
          "photo_ids": [],
          "status": "missing",
          "confidence": null,
          "evidence": [],
          "note": "Optional photo not found: Photograph the closed service connection box. The PV system sticker must be visible."
        }
      }
    }
  },
  "photo_summary": {
    "Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg": {
      "processing_status": "ok",
      "error": null,
      "candidate_matches": [
        {
          "item_id": "9b1143a1-f60c-4c6a-8344-c20a9f6817ee",
          "part_id": "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5",
          "slot_key": "S05",
          "slot_title": "Open meter cabinet",
          "confidence": 0.94,
          "rationale": "Open electrical meter cabinet showing fuses and meter panel."
        }
      ],
      "assigned_part_ids": ["fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5"],
      "rejected_part_ids": [],
      "quality_ok": true,
      "quality_issues": [],
      "caption": "Open electrical meter cabinet with wooden mounting board and ceramic screw-in fuses.",
      "observed_facts": [
        "Wooden meter board",
        "Old ceramic screw-in fuses",
        "No spare meter bay visible"
      ],
      "ocr_readings": []
    },
    "corrupt_or_timed_out_example.jpeg": {
      "processing_status": "failed",
      "error": "API timeout after 3 retries",
      "candidate_matches": [],
      "assigned_part_ids": [],
      "quality_ok": null,
      "quality_issues": [],
      "caption": null,
      "observed_facts": [],
      "ocr_readings": []
    }
  },
  "flags": [
    {
      "level": "high",
      "category": "meter_cabinet",
      "text": "Outdated meter cabinet with wooden board and screw-in fuses; replacement likely needed.",
      "evidence": [
        {"type": "photo", "photo_id": "Gemini_Generated_Image_1l7ird1l7ird1l7i.jpeg"}
      ]
    },
    {
      "level": "medium",
      "category": "processing_error",
      "text": "1 photo failed processing (corrupt_or_timed_out_example.jpeg); retry before treating missing slots as final.",
      "evidence": [
        {"type": "photo", "photo_id": "corrupt_or_timed_out_example.jpeg"}
      ]
    }
  ]
}
```

### Value & Status Rules by Reonic Item Type
| `item_type` | Value Field(s) | Status Values | Added In |
| :--- | :--- | :--- | :---: |
| `Image` | `parts: dict[part_id, ImagePartMatch]` (`photo_ids`, `required`, `allowed_attachment_type`, `status`, `confidence`, `evidence`, `note`) | Per-part: `filled` \| `missing` \| `needs_human` \| `not_applicable` | **v0** |
| `Radio` | `selected_part_id: str \| null`, `value: str \| null` | `filled` \| `missing` \| `conflict` \| `needs_human` \| `not_applicable` | v1 |
| `Checkbox` | `selected_part_ids: list[str]`, `value: list[str]` | `filled` \| `missing` \| `conflict` \| `needs_human` \| `not_applicable` | v1 |
| `Freetext` | `value: str \| null` | `filled` \| `missing` \| `conflict` \| `needs_human` \| `not_applicable` | v1 |
| `Signature` | `value: null` | Always `needs_human` | v1 |
| Display-only (`Title`, `Description`, etc.) | Omitted from `items` | — | — |
