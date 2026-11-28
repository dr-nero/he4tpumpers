# Reonic Data Schema Reference

Exact structure of the official hackathon files in `input/data_reonic_big_hack/`.

---

## 1. Checklist Schema (`checklist.types.ts`)

Source: [../../input/data_reonic_big_hack/checklist.types.ts](../../input/data_reonic_big_hack/checklist.types.ts)

### Hierarchy
```text
Checklist { name?, type: ChecklistParentType, blocks: ChecklistBlock[] }
 └─ ChecklistBlock { name, textColor, backgroundColor, conditionalAction?, segments[] }
     └─ ChecklistSegment { name, textColor, backgroundColor, conditionalAction?, items[] }
         └─ ChecklistItem { id (UUID), type, conditionalAction?, ... }
             └─ parts[] (on Checkbox, Radio, and Image items — each part has its own UUID `id`)
```

### Fillable Item Types & Exact Shapes
| `type` | Granularity | Key Fields | Engine Output Target |
| :--- | :--- | :--- | :--- |
| `Radio` | Whole item = 1 task | `id`, `title`, `description`, `required`, `isDropdown`, `parts: {id, text}[]` | Single selected `part.id` (plus `text`) or `null` |
| `Checkbox` | **Each `part` is its own task** | `id`, `title`, `description`, `parts: {id, text, required}[]` | List of selected `part.id`s (plus `text`s) |
| `Image` | **Each `part` is its own upload slot** | `id`, `title`, `description`, `parts: {id, title, description, required, maxAttachments, allowedAttachmentType}[]` | Map of `part.id` → list of `photo_id`s (respecting `maxAttachments`) |
| `Freetext` | Whole item = 1 task | `id`, `title`, `description` (Markdown), `required`, `rows`, `isSingleLine` | Short Markdown/plain text string or `null` |
| `Signature` | Human-signed only | `id`, `title`, `description`, `required`, `locksSegment`, `signingPersonType` (`User` \| `Customer` \| `Other`) | Always `null` with `status: "needs_human"` |

### Display-Only Item Types (Do Not Fill)
- `Title` (`title`)
- `Description` (`title`, `description`) — useful as extra context when prompting
- Installation-only (`h360Installation`): `PlannedLayout`, `Datasheets`, `ComponentList`, `CircuitPlan`

### Conditional Visibility (`ConditionalAction`)
```ts
type ConditionalAction = {
  action: "show" | "hide";
  condition: {
    type: "partFilled";
    filled: boolean;
    itemId: string;
    partId: string;
  };
};
```
- Strictly forward-referencing: block → earlier block, segment → earlier segment in same block, item → earlier item in same segment.
- Parts of a hidden item count as **not filled**.

---

## 2. Example Checklist Inventory (`checklist.example.en.json`)

Source: [../../input/data_reonic_big_hack/checklist.example.en.json](../../input/data_reonic_big_hack/checklist.example.en.json)

- **Checklist `type`:** `h360Offer`
- **Totals:** 4 blocks · 9 segments · 76 items (`Radio`: 20, `Freetext`: 16, `Image`: 16 items / **18 upload slots**, `Signature`: 7, `Checkbox`: 3, `Title`: 12, `Description`: 2) · `conditionalAction`s: 0.
- **Important quirk:** Two separate blocks share the exact name `"Step 1 - Grid operator registration"` (one for segment `"PV system"`, one for `"Heat pump"`). Never key by block name—always use `item.id` / `part.id` UUIDs.

### Blocks & Segments
1. **PV** (24 items)
   - `PV: Basic customer information` (6 items)
   - `PV: Building and scaffolding` (8 items)
   - `PV: Roof planning` (6 items)
   - `PV: Meter cabinet` (4 items)
2. **Heat pump** (19 items)
   - `HP: Basic planning information` (5 items)
   - `HP: Indoor technical feasibility` (9 items)
   - `HP: Outdoor technical feasibility` (5 items)
3. **Step 1 - Grid operator registration** (20 items)
   - `PV system` (20 items)
4. **Step 1 - Grid operator registration** (13 items)
   - `Heat pump` (13 items)

### All 18 `ImagePart` Upload Slots (Stage 1 Targets)
| Segment | Item Title | Slot (`part.title`) | `part.id` (prefix) | Req | Max |
| :--- | :--- | :--- | :--- | :---: | :---: |
| PV: Building and scaffolding | Scaffolding area | Scaffolding area on every side of the house that needs it | `806a352f` | Yes | 10 |
| PV: Roof planning | Photos of the roof surfaces | Roof surfaces to cover | `842e9534` | Yes | 10 |
| PV: Roof planning | Photos of the roof surfaces | Roof surfaces not to cover | `c917b002` | Yes | 10 |
| PV: Roof planning | Photo of a roof tile | Roof tile | `a21f5534` | Yes | 10 |
| PV: Meter cabinet | Photos of the meter cabinet | Open meter cabinet | `fc1b7bf0` | Yes | 10 |
| HP: Basic planning information | Photos of the solar thermal system | Solar thermal system, outside view | `755742a1` | Yes | 10 |
| HP: Indoor technical feasibility | Photos of the current heating system | Current heating system | `a154952f` | Yes | 10 |
| HP: Indoor technical feasibility | Photos of the current heating system | Nameplate of the current heating system | `02baa8c8` | Yes | 10 |
| HP: Indoor technical feasibility | Location of the new heat pump's indoor unit | Location of the heat pump indoor unit | `30ec4aa4` | Yes | 10 |
| HP: Indoor technical feasibility | Wall penetration, inside | Wall penetration, inside | `7f133743` | Yes | 10 |
| HP: Outdoor technical feasibility | Heat pump location outdoors | Location, showing some of the surroundings | `1d850399` | Yes | 10 |
| HP: Outdoor technical feasibility | Wall penetration, outside | Wall penetration, outside | `401c890e` | Yes | 10 |
| PV system (Grid reg.) | Photo of meter 1.8.0 (...) | Meter 1.8.0 (readable meter number and reading) | `99f5a523` | No | 10 |
| PV system (Grid reg.) | Photo of meter 2.8.0 (...) | Meter 2.8.0 | `c7fb337b` | No | 10 |
| PV system (Grid reg.) | Photo of the service connection box | Service connection box | `d9ccf6b2` | No | 10 |
| PV system (Grid reg.) | Photo or file of the power of attorney | Power of attorney | `e5d8e8bc` | No | 10 |
| Heat pump (Grid reg.) | Photo of meter 1.8.0 (...) | Meter 1.8.0 (readable meter number and reading) | `c2cc9f8f` | No | 10 |
| Heat pump (Grid reg.) | Photo or file of the power of attorney | Power of attorney | `90b82921` | No | 10 |

*(Note: Grid-registration `Meter 1.8.0` and `Power of attorney` appear in both the PV and Heat pump registration segments with distinct `part.id`s—one photo can legitimately match both slots if both systems are in scope!)*

---

## 3. Transcript Schema (`transcript-*.json`)

Exact JSON shape:
```json
{
  "meetingName": "First appointment - heat pump and PV",
  "segments": [
    {
      "timeSeconds": 3.2,
      "speaker": "Speaker 1",
      "text": "Oh, that's service. Thank you very much."
    }
  ]
}
```

### Available Example Transcripts
| File | `meetingName` | Segments | Duration | Diarized Speakers |
| :--- | :--- | :---: | :---: | :--- |
| `transcript-1.json` | First appointment - heat pump and PV | 324 | ~29.1 min | Speaker 1, 2, 3 |
| `transcript-2.json` | First appointment - PV, battery and heat pump | 334 | ~29.3 min | Speaker 1, 2, 3, 4 |
| `transcript-3.json` | First appointment - replacing oil heating with a heat pump | 292 | ~29.6 min | Speaker 1, 2 |

### Key Implementation Implications
- **Generic speaker labels:** Speakers are `"Speaker 1"`, `"Speaker 2"`, etc., not `"consultant"` / `"homeowner"`. Stage 2 should infer each speaker's role from conversation cues (e.g., who is offering coffee vs. explaining installation numbers).
- **Segment addressing:** Segments do not have an explicit `id` field—use **0-based array index (`segment_index`) + `timeSeconds`** in evidence citations so the UI can jump directly to the exact line/timestamp.
- **Length:** ~300 segments (~4–6k tokens) easily fits inside a single `gemini-4-hydrogen` call with zero chunking needed.
