// Three complete, fixture-grounded post-interview Reonic dossiers using real checklist UUIDs,
// verbatim Reonic transcripts (transcript-1.json, visit_02/transcript.json, transcript-2.json),
// real site photos, regulatory citations, and full revision/override audit history.

import checklistRaw from "../../../fixtures/reonic/checklist/checklist.example.en.json";
import transcript1 from "../../../fixtures/reonic/transcripts/transcript-1.json";
import transcript2 from "../../../fixtures/reonic/transcripts/transcript-2.json";
import transcriptWagner from "../../../fixtures/synthetic_visits/visit_02_asbestos_roof_tank_conflict/transcript.json";
import { recomputeSummary } from "./utils.js";

function serializeRawChecklist(raw) {
  return {
    name: raw.name || "First appointment — PV & Heat Pump",
    type: raw.type || "h360Offer",
    blocks: (raw.blocks || []).map((b) => ({
      name: b.name || "Checklist",
      backgroundColor: b.backgroundColor,
      textColor: b.textColor,
      segments: (b.segments || []).map((s) => ({
        name: s.name || "Section",
        items: (s.items || []).map((it) => ({
          id: it.id,
          type: it.type,
          title: it.title || "",
          description: (it.description || "").replace(/<[^>]+>/g, "").replace(/\*\*/g, ""),
          required:
            it.type === "Checkbox" || it.type === "Image"
              ? (it.parts || []).some((p) => Boolean(p.required))
              : Boolean(it.required),
          signingPersonType: it.signingPersonType,
          locksSegment: it.locksSegment,
          parts: (it.parts || []).map((p) => ({
            id: p.id,
            label: p.text || p.title || p.id,
            description: p.description || "",
            required: Boolean(p.required),
          })),
        })),
      })),
    })),
  };
}

export const EXAMPLE_CHECKLIST = serializeRawChecklist(checklistRaw);

const FILLABLE = new Set(["Radio", "Checkbox", "Image", "Freetext", "Signature"]);
const ITEM_DEFS = new Map();
for (const b of EXAMPLE_CHECKLIST.blocks) {
  for (const s of b.segments) {
    for (const it of s.items) {
      if (FILLABLE.has(it.type)) ITEM_DEFS.set(it.id, it);
    }
  }
}

function makeBlankItems() {
  const items = {};
  for (const [id, def] of ITEM_DEFS.entries()) {
    const empty = def.type === "Checkbox" ? [] : def.type === "Image" ? {} : null;
    items[id] = {
      itemId: id,
      itemType: def.type,
      title: def.title,
      value: empty,
      status: def.type === "Signature" ? "needs_human" : "missing",
      confidence: def.type === "Signature" ? 1 : 0,
      evidence: [],
      ...(def.type === "Signature"
        ? { note: "Human signature required before submission. Copilot never signs." }
        : def.required
          ? { note: "Required field — no primary evidence found in interview or photos." }
          : {}),
    };
  }
  return items;
}

function displayFor(itemId, value) {
  const def = ITEM_DEFS.get(itemId);
  if (!def || value === null || value === undefined) return undefined;
  const label = (pid) => def.parts.find((p) => p.id === pid)?.label ?? pid;
  if (def.type === "Radio" && typeof value === "string") return label(value);
  if (def.type === "Checkbox" && Array.isArray(value)) return value.map(label);
  return undefined;
}

function putItem(items, itemId, patch) {
  const cur = items[itemId];
  if (!cur) return;
  const displayValue = patch.displayValue ?? displayFor(itemId, patch.value);
  items[itemId] = {
    ...cur,
    ...patch,
    ...(displayValue !== undefined ? { displayValue } : {}),
  };
}

function tRef(transcript, segmentIndex, speakerMap) {
  const seg = transcript.segments[segmentIndex];
  return {
    type: "transcript",
    segmentIndex,
    timeSeconds: seg?.timeSeconds ?? 0,
    speaker: speakerMap?.[seg?.speaker] || seg?.speaker || "Speaker",
    quote: seg?.text || "",
  };
}

function formatTranscript(raw, speakerMap) {
  return {
    meetingName: raw.meetingName,
    segments: raw.segments.map((s, segmentIndex) => ({
      segmentIndex,
      timeSeconds: s.timeSeconds,
      speaker: speakerMap?.[s.speaker] || s.speaker,
      text: s.text,
    })),
  };
}

// ---------- DOSSIER 1: BECKER HOME (transcript-1.json) ----------
function buildBeckerDossier() {
  const spk = { "Speaker 1": "Ben (Consultant)", "Speaker 2": "Mr. Becker", "Speaker 3": "Mrs. Becker" };
  const items = makeBlankItems();

  const photos = {
    "cabinet.jpg": {
      file: "cabinet.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "9b1143a1-f60c-4c6a-8344-c20a9f6817ee",
      assignedPartId: "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5",
      detectedCategory: "meter_cabinet_two_meters_old",
      observations: [
        "Open legacy meter cabinet with three meter slots (two active meters: 1ESY1161204937 & 1EMH0015882306).",
        "White ceramic screw-in Diazed fuses on upper left rail; no APZ / reserve field.",
        "Does not meet VDE-AR-N 4100 continuous-load rules for PV + heat pump.",
      ],
      hazardsDetected: ["outdated_meter_cabinet_screw_fuses"],
      confidence: 0.96,
    },
    "glare.jpg": {
      file: "glare.jpg",
      qualityOk: false,
      qualityIssues: ["glare_reflection"],
      assignedItemId: "2541a74d-d6fb-4c29-b866-1a159bdac688",
      assignedPartId: "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f",
      detectedCategory: "meter_reading_glare",
      observations: [
        "Camera flash reflection washes out central LCD digits on meter cover.",
        "Retake meter.jpg captured 71 seconds later is crisp and readable.",
      ],
      hazardsDetected: [],
      confidence: 0.91,
    },
    "meter.jpg": {
      file: "meter.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "2541a74d-d6fb-4c29-b866-1a159bdac688",
      assignedPartId: "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f",
      detectedCategory: "meter_reading_180_clean",
      observations: [
        "Clear glare-free close-up of digital meter display 1.8.0.",
        "Main meter serial 1ESY1161204937 clearly legible.",
      ],
      hazardsDetected: [],
      confidence: 0.95,
    },
    "tile.jpg": {
      file: "tile.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "8386b490-4831-4fd2-b8b1-2b2029872d15",
      assignedPartId: "a21f5534-2048-4635-9a47-4786677b58da",
      detectedCategory: "roof_tile_frankfurt_pan",
      observations: [
        "Symmetrical double-wave concrete interlocking tile profile (Frankfurter Pfanne).",
        "Not rounded flat clay beaver-tail tiles as initially guessed by homeowner.",
      ],
      hazardsDetected: [],
      confidence: 0.94,
    },
    "roof.jpg": {
      file: "roof.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "1aa2942f-cf3c-4dbc-bd41-354d75390a11",
      assignedPartId: "842e9534-7f80-452a-b4af-4f8159b44e9a",
      detectedCategory: "roof_surface_to_cover",
      observations: [
        "Drone overview of main pitched roof surfaces with dormers and chimney.",
        "Clean south-west exposure suitable for ~24 modules (10.8 kWp).",
      ],
      hazardsDetected: [],
      confidence: 0.93,
    },
    "garage.jpg": {
      file: "garage.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "1aa2942f-cf3c-4dbc-bd41-354d75390a11",
      assignedPartId: "c917b002-098d-4a22-bc66-b1846b33a641",
      detectedCategory: "roof_flat_not_to_cover",
      observations: [
        "Excluded side garage roof surface (corrugated sheets — excluded from PV layout).",
      ],
      hazardsDetected: [],
      confidence: 0.88,
    },
    "scaff1.jpg": {
      file: "scaff1.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "b3d365c5-3e1b-44f1-a790-d3f8cb089a81",
      assignedPartId: "806a352f-7026-44bc-9101-d8dc8f9bd449",
      detectedCategory: "scaffolding_area_clear",
      observations: ["Level paved 1.50 m walkway between facade wall and garden hedge — standard scaffolding fits."],
      hazardsDetected: [],
      confidence: 0.93,
    },
    "boiler.jpg": {
      file: "boiler.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "1c1070c9-1532-4fcd-bc3c-a12f0ea383b0",
      assignedPartId: "a154952f-5a94-4b6b-b528-904b8e5683f7",
      detectedCategory: "heating_gas_boiler_with_tank",
      observations: ["2004 Vaillant 24 kW gas boiler connected to ~160 L floor-standing hot water tank."],
      hazardsDetected: [],
      confidence: 0.95,
    },
    "indoor.jpg": {
      file: "indoor.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "7715652d-e2de-475b-9653-781ce74620f3",
      assignedPartId: "30ec4aa4-f3d4-4958-adc6-c342358069c9",
      detectedCategory: "hp_indoor_location",
      observations: ["Clear tiled basement floor corner next to existing hydraulic pipes; ceiling height 202 cm."],
      hazardsDetected: [],
      confidence: 0.91,
    },
    "wallin.jpg": {
      file: "wallin.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "409f7ad8-414c-4014-9461-a28450eae8d7",
      assignedPartId: "7f133743-6191-4ac3-8edb-3cdb1310937b",
      detectedCategory: "wall_penetration_inside",
      observations: ["Interior masonry wall marked for core-hole penetration above basement window."],
      hazardsDetected: [],
      confidence: 0.90,
    },
    "wallout.jpg": {
      file: "wallout.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "5dd345d5-89fc-4db5-a60c-31599a7fdf5c",
      assignedPartId: "401c890e-5d90-461d-98ee-d9b7073abbb9",
      detectedCategory: "wall_penetration_outside",
      observations: ["Exterior wall clearance directly behind boiler room, garden side."],
      hazardsDetected: [],
      confidence: 0.92,
    },
    "hploc.jpg": {
      file: "hploc.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9",
      assignedPartId: "1d850399-40ad-4972-ac1e-cdada9ff973c",
      detectedCategory: "hp_outdoor_location",
      observations: ["Level garden strip beside facade, ~14 m setback to neighbouring house."],
      hazardsDetected: [],
      confidence: 0.93,
    },
  };

  // Fill items with real UUIDs + multi-source evidence
  putItem(items, "6c27d96c-a094-4a04-a792-66b929c22029", {
    value: "9004bed8-4ef4-4be8-923c-41f18601075c",
    status: "filled",
    confidence: 1.0,
    userOverridden: true,
    evidence: [tRef(transcript1, 225, spk)],
    note: "Verified 24 × 450 Wp layout (10.8 kWp) on south-west face; customer specifically prefers 10–11 kWp over full roof.",
  });
  putItem(items, "b5e75f13-f2fc-4213-8877-e749616d3f8e", {
    value: "5658cef7-0066-4811-9465-6be36adc046a",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript1, 237, spk)],
    note: "Homeowner wants PV-to-HP/battery smart energy manager, explicitly without dynamic stock-exchange tariff.",
  });
  putItem(items, "9e6950c6-70b7-4121-acb7-f4a348826585", {
    value: "74500378-6d1d-4d7c-bfe3-ca2e3b15da79",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript1, 294, spk), tRef(transcript1, 12, spk)],
    note: "Revised mid-interview: initially said ASAP (#12 @ 00:55), later clarified 4–6 months / start of next year (#294 @ 26:50).",
  });
  putItem(items, "b9ff8b42-c19f-4c29-977e-0a5eaaf41984", {
    value: null,
    status: "missing",
    confidence: 0.42,
    evidence: [tRef(transcript1, 268, spk)],
    note: "Mrs. Becker mentioned her brother's €25k offer (#268), not an offer for this house — requires confirmation.",
  });
  putItem(items, "3a610b58-00e9-4a9f-8250-dfde30075803", {
    value: "10 kWh battery with emergency backup power required; smart energy manager yes (no dynamic tariff); no wallbox for now.",
    status: "filled",
    confidence: 0.92,
    evidence: [tRef(transcript1, 237, spk)],
  });
  putItem(items, "f2e029d6-2700-460b-b79b-1c1789c52e39", {
    value: "bb8e651a-8ac4-492d-8c14-71aaee98c515",
    status: "filled",
    confidence: 0.88,
    evidence: [tRef(transcript1, 143, spk), tRef(transcript1, 144, spk)],
  });
  putItem(items, "bd6aa2b7-d067-4bd8-8f8b-f002d9411e13", {
    value: "72cf61ad-64b0-4b5b-bdcb-c8d599cfcc67",
    status: "filled",
    confidence: 0.96,
    evidence: [
      { type: "photo", file: "scaff1.jpg", caption: "1.50 m clear paved path along hedge side." },
      tRef(transcript1, 189, spk),
    ],
  });
  putItem(items, "b3d365c5-3e1b-44f1-a790-d3f8cb089a81", {
    value: { "806a352f-7026-44bc-9101-d8dc8f9bd449": ["scaff1.jpg"] },
    status: "filled",
    confidence: 0.93,
    evidence: [{ type: "photo", file: "scaff1.jpg", caption: "Side facade scaffolding corridor (1.50 m)." }],
  });
  putItem(items, "1aa2942f-cf3c-4dbc-bd41-354d75390a11", {
    value: {
      "842e9534-7f80-452a-b4af-4f8159b44e9a": ["roof.jpg"],
      "c917b002-098d-4a22-bc66-b1846b33a641": ["garage.jpg"],
    },
    status: "filled",
    confidence: 0.91,
    evidence: [
      { type: "photo", file: "roof.jpg", caption: "Main pitched roof surfaces (drone)." },
      { type: "photo", file: "garage.jpg", caption: "Excluded garage roof." },
    ],
  });
  putItem(items, "faf31360-166e-49e0-b2e1-0448c2138fc5", {
    value: "28° (drone measurement; replaces initial ~25° visual estimate)",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 210, spk)],
  });
  putItem(items, "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b", {
    value: "60547455-9b00-432e-81f4-38548958e783",
    status: "conflict",
    confidence: 0.93,
    evidence: [
      { type: "photo", file: "tile.jpg", caption: "Ladder close-up confirms double-wave concrete Frankfurt pan tile." },
      tRef(transcript1, 211, spk),
      tRef(transcript1, 212, spk),
    ],
    note: 'Photo shows "Frankfurt pan tile", but the conversation says "Beaver tail" (homeowner guess at 19:29, corrected by consultant at 19:34). Showing the photo\'s answer; please confirm.',
  });
  putItem(items, "8386b490-4831-4fd2-b8b1-2b2029872d15", {
    value: { "a21f5534-2048-4635-9a47-4786677b58da": ["tile.jpg"] },
    status: "filled",
    confidence: 0.94,
    evidence: [{ type: "photo", file: "tile.jpg", caption: "Close-up of concrete Frankfurt pan tile." }],
  });
  putItem(items, "9b1143a1-f60c-4c6a-8344-c20a9f6817ee", {
    value: { "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5": ["cabinet.jpg"] },
    status: "filled",
    confidence: 0.96,
    evidence: [{ type: "photo", file: "cabinet.jpg", caption: "Open 3-bay legacy cabinet with Diazed screw fuses." }],
  });
  putItem(items, "9e18fc3f-02f8-4064-bc94-9179ee9393de", {
    value: "b174a574-ffc1-40ec-9b8d-82e9fa590dd1",
    status: "filled",
    confidence: 0.97,
    evidence: [
      { type: "photo", file: "cabinet.jpg", caption: "Old screw-in Diazed fuses, no APZ or reserve meter space." },
      tRef(transcript1, 156, spk),
    ],
    note: "Photo and consultant statement agree: full replacement required (~€3,500).",
  });
  putItem(items, "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a", {
    value: ["9bf40ee2-5231-49c2-af35-8b44eccbd5eb", "827fc899-04bc-45eb-856c-1256b88c168c"],
    status: "filled",
    confidence: 0.94,
    evidence: [
      { type: "photo", file: "boiler.jpg", caption: "160 L hot water storage tank visible beside Vaillant gas boiler." },
      tRef(transcript1, 114, spk),
      tRef(transcript1, 116, spk),
    ],
  });
  putItem(items, "1de0a7b5-efbc-484b-8b99-b7894753754a", {
    value: "7c454444-86a4-4995-8aac-2abdaa94133a",
    status: "filled",
    confidence: 0.87,
    evidence: [{ type: "photo", file: "roof.jpg", caption: "No solar thermal collectors visible on roof." }, tRef(transcript1, 229, spk)],
  });
  putItem(items, "c5e43025-830c-4a47-98b5-19d76484bc93", {
    value: "160 L floor tank serves ground & 1st floor (runs out with guests); attic shower uses separate electric instantaneous heater.",
    status: "filled",
    confidence: 0.93,
    evidence: [tRef(transcript1, 114, spk), tRef(transcript1, 116, spk)],
  });
  putItem(items, "1c1070c9-1532-4fcd-bc3c-a12f0ea383b0", {
    value: { "a154952f-5a94-4b6b-b528-904b8e5683f7": ["boiler.jpg"] },
    status: "filled",
    confidence: 0.95,
    evidence: [
      { type: "photo", file: "boiler.jpg", caption: "Vaillant 2004 gas boiler with floor storage tank." },
      tRef(transcript1, 112, spk),
    ],
    note: "Nameplate photo slot still empty (specs read aloud at 09:11: Vaillant, 2004, 24 kW).",
  });
  putItem(items, "4de79312-09c1-4786-af04-56ff91d32a12", {
    value: "Basement bottom door frame: 72 cm wide × 192 cm high (stairs ~85 cm wide; boiler room ceiling 202 cm).",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 100, spk)],
  });
  putItem(items, "7715652d-e2de-475b-9653-781ce74620f3", {
    value: { "30ec4aa4-f3d4-4958-adc6-c342358069c9": ["indoor.jpg"] },
    status: "filled",
    confidence: 0.91,
    evidence: [{ type: "photo", file: "indoor.jpg", caption: "Indoor unit footprint in basement boiler room." }],
  });
  putItem(items, "409f7ad8-414c-4014-9461-a28450eae8d7", {
    value: { "7f133743-6191-4ac3-8edb-3cdb1310937b": ["wallin.jpg"] },
    status: "filled",
    confidence: 0.90,
    evidence: [{ type: "photo", file: "wallin.jpg", caption: "Planned inside core-hole location." }],
  });
  putItem(items, "0e69a5c7-09b3-4b88-ac88-e26e4dc33c70", {
    value: "Boiler room ceiling is 202 cm → requires compact/low buffer tank (+€715 surcharge). Current boiler: Vaillant 2004, 24 kW.",
    status: "filled",
    confidence: 0.94,
    evidence: [
      tRef(transcript1, 112, spk),
      {
        type: "voice_note",
        file: "consultant_note_basement.wav",
        timeSeconds: 18,
        quote: "Double-checked ceiling height with laser: 202 cm clear, low buffer tank required (+715 EUR).",
      },
    ],
  });
  putItem(items, "aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9", {
    value: { "1d850399-40ad-4972-ac1e-cdada9ff973c": ["hploc.jpg"] },
    status: "filled",
    confidence: 0.93,
    evidence: [{ type: "photo", file: "hploc.jpg", caption: "Outdoor unit garden location." }],
  });
  putItem(items, "5dd345d5-89fc-4db5-a60c-31599a7fdf5c", {
    value: { "401c890e-5d90-461d-98ee-d9b7073abbb9": ["wallout.jpg"] },
    status: "filled",
    confidence: 0.92,
    evidence: [{ type: "photo", file: "wallout.jpg", caption: "Exterior core-hole location above basement window." }],
  });
  putItem(items, "a2aa5384-bca5-49f5-8528-3055955fa440", {
    value: "0fd29168-7a9e-402f-ad51-bdda3d772d14",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript1, 180, spk), { type: "photo", file: "hploc.jpg", caption: "Garden setback ~14 m to neighbor." }],
  });
  putItem(items, "04111cdb-40ae-4417-a193-33ded8e28e7d", {
    value: "17.03.1966 (Mrs. Becker, electricity contract holder)",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript1, 316, spk), tRef(transcript1, 317, spk)],
  });
  putItem(items, "5b22bc4f-0c46-4db2-acca-80a4c1ad48a5", {
    value: "38985898-169d-44b2-8b58-20e571e8765e",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 163, spk), tRef(transcript1, 166, spk)],
  });
  putItem(items, "0c08e347-ba0f-481b-875a-622e45450818", {
    value: "92e943e4-8bda-4f45-8e41-292590318975",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript1, 229, spk)],
  });
  putItem(items, "02312763-1094-45f4-89a8-7df62a843f2e", {
    value: "1ESY1161204937",
    status: "filled",
    confidence: 0.98,
    evidence: [tRef(transcript1, 151, spk), { type: "photo", file: "meter.jpg", caption: "Serial confirmed on meter LCD photo." }],
  });
  putItem(items, "28e68255-1c6f-4cec-93a1-f13444060f26", {
    value: "Hallway, under the basement stairs",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 136, spk)],
  });
  putItem(items, "4e92c68d-178d-421d-bfe0-e730784e6feb", {
    value: "1ESY1161204937 (main) + 1EMH0015882306 (attic)",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript1, 150, spk), tRef(transcript1, 151, spk)],
  });
  putItem(items, "95a7efc3-2acd-4307-a42a-d973f618f6bc", {
    value: "a26318e2-382e-40e9-a795-680e89ef7f04",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript1, 143, spk), tRef(transcript1, 144, spk)],
  });
  putItem(items, "bbb6898c-dffd-44d9-8e06-a42e5643d9de", {
    value: "b80281f3-482d-4baa-8ea5-0c14f78bcadc",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 150, spk)],
  });
  putItem(items, "c72e7218-9c14-4299-84a9-f85a80aee8dc", {
    value: "79565e30-ddba-4d23-8c30-919750cdd168",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 158, spk)],
  });
  putItem(items, "2541a74d-d6fb-4c29-b866-1a159bdac688", {
    value: { "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f": ["meter.jpg", "glare.jpg"] },
    status: "filled",
    confidence: 0.91,
    evidence: [
      { type: "photo", file: "meter.jpg", caption: "Clean glare-free 1.8.0 reading." },
      { type: "photo", file: "glare.jpg", caption: "Initial shot rejected for flash glare." },
    ],
  });
  // Intentionally missing HAK photo (triggers HIGH missing_info flag)
  putItem(items, "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287", {
    value: { "d9ccf6b2-9ec7-43bb-b41a-c7a26471bcd0": [] },
    status: "missing",
    confidence: 1.0,
    evidence: [],
    note: "No photo of the closed service connection box (HAK) was uploaded during the interview.",
  });
  // Grid HP mirrored answers
  putItem(items, "82246a9c-96f9-4f7c-ae08-0a994cb4380c", {
    value: "17.03.1966 (Mrs. Becker, electricity contract holder)",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 316, spk)],
  });
  putItem(items, "4b9c1f09-2f48-4382-ba8f-5b3fd5e9e798", {
    value: "8c3c29df-b7f1-46de-951e-f7854c892c3e",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 166, spk)],
  });
  putItem(items, "67f982fb-32cf-4232-99cc-91f2a15f0392", {
    value: "1ESY1161204937",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript1, 151, spk)],
  });
  putItem(items, "4cb4b054-0716-434e-bf69-fd0b1a92638b", {
    value: "Hallway, under the basement stairs",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript1, 136, spk)],
  });
  putItem(items, "3f99f655-a4fe-4fc8-87d0-411c9d5083c7", {
    value: "5770760e-0531-43c7-93b8-356842e7e52e",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript1, 166, spk)],
  });

  const flags = [
    {
      id: "flag-meter-cabinet-cabinet.jpg",
      level: "high",
      category: "overlooked",
      title: "Old meter cabinet (screw fuses / no APZ field — ~€3,500)",
      text: "Open cabinet photo shows ceramic screw-in Diazed fuses, 2 active meters, and zero reserve space. Replacement required before grid operator approves PV + 19 kW heat pump.",
      relatedItemIds: ["9b1143a1-f60c-4c6a-8344-c20a9f6817ee", "9e18fc3f-02f8-4064-bc94-9179ee9393de"],
      evidence: [
        { type: "photo", file: "cabinet.jpg", caption: "Diazed screw-in fuses & no spare APZ bay." },
        tRef(transcript1, 156, spk),
        {
          type: "external_rule",
          title: "VDE-AR-N 4100: Meter cabinet requirements for continuous load (PV + Heat Pump)",
          url: "https://www.vde.com/de/fnn/arbeitsgebiete/tar/tar-niederspannung-vde-ar-n-4100",
          snippet: "Adding PV generation or a heat pump converts a household installation to continuous-current operation (Dauerstrombetrieb), requiring an APZ field, SLS main switch, and surge protection (ÜSS).",
        },
      ],
      recommendedAction: "Add complete VDE-AR-N 4100 meter cabinet replacement (+€3,500) to initial customer offer before signing.",
      resolved: false,
    },
    {
      id: "flag-missing-hak-2dd18f63-5bfd-474b-81d0-f7a8f4ebc287",
      level: "high",
      category: "missing_info",
      title: "Missing photo of closed service connection box (HAK)",
      text: "The main fuse rating (e.g., 3×35 A vs 3×50 A) determines whether a 19 kW heat pump + PV can connect without a DSO service upgrade.",
      relatedItemIds: ["2dd18f63-5bfd-474b-81d0-f7a8f4ebc287"],
      evidence: [
        {
          type: "external_rule",
          title: "§ 14a EnWG Grid Connection & Controllable Consumption Devices (BNetzA)",
          url: "https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/Aktuelles_enwg/14a/start.html",
          snippet: "Heat pumps > 4.2 kW are controllable consumption devices under § 14a EnWG; DSO registration requires verified HAK fuse rating and Module 1/2 metering topology.",
        },
      ],
      recommendedAction: "Send homeowner a 1-click Vonage SMS photo request for the closed HAK cover, or upload follow-up photo.",
      resolved: false,
    },
    {
      id: "flag-conflict-d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b",
      level: "medium",
      category: "conflict",
      title: 'Source conflict on "Tile type": Beaver tail vs Frankfurt pan tile',
      text: 'Homeowner guessed "beaver tails" at 19:29 (#211), whereas ladder photo tile.jpg and consultant (#212) show concrete Frankfurt pan tiles. Photo value selected pending planner confirmation.',
      relatedItemIds: ["d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b", "8386b490-4831-4fd2-b8b1-2b2029872d15"],
      evidence: [
        { type: "photo", file: "tile.jpg", caption: "Double-wave interlocking concrete Frankfurt pan tile." },
        tRef(transcript1, 211, spk),
        tRef(transcript1, 212, spk),
      ],
      recommendedAction: "Confirm Frankfurt pan tile roof hooks in BOM (avoids €800+ beaver-tail mounting hook surcharge).",
      resolved: false,
    },
    {
      id: "flag-quality-glare.jpg",
      level: "low",
      category: "photo_quality",
      title: "Photo quality issue: glare_reflection on glare.jpg",
      text: "Flash reflection obscures meter LCD digits in glare.jpg. Clean retake meter.jpg is already attached to the same slot.",
      relatedItemIds: ["2541a74d-d6fb-4c29-b866-1a159bdac688"],
      evidence: [{ type: "photo", file: "glare.jpg", caption: "Harsh camera flash glare across LCD cover." }],
      recommendedAction: "Keep meter.jpg as primary proof and archive glare.jpg.",
      resolved: true,
      resolutionNote: "Verified crisp serial 1ESY1161204937 on retake meter.jpg.",
    },
  ];

  const visit = {
    visitId: "demo-becker",
    checklistName: "Mr. & Mrs. Becker — PV + Heat Pump",
    checklistType: "h360Offer",
    processingStatus: "completed",
    summary: { readyForQuote: false, completionRate: 0, filledCount: 0, missingCount: 0, conflictCount: 0, needsHumanCount: 0, highFlagsCount: 0 },
    photos,
    items,
    flags,
    metadata: {
      pipelineVersion: "0.4.0-gemini4",
      latencyMs: 3840,
      modelsUsed: ["gemini-4-hydrogen", "gemini-4-neon"],
      partnerServicesUsed: ["gemini", "gradium", "tavily", "clickhouse"],
    },
  };
  visit.summary = recomputeSummary(visit);

  const facts = [
    {
      id: 101,
      itemId: "9e6950c6-70b7-4121-acb7-f4a348826585",
      itemTitle: "When should the project be carried out?",
      itemType: "Radio",
      value: "01f71abe-0b92-4e40-ba72-73718b31accf",
      displayValue: "As soon as possible",
      source: "transcript",
      photoFilename: null,
      evidence: [tRef(transcript1, 12, spk)],
      confidence: 0.78,
      createdAt: "2026-11-28T14:32:10.000Z",
    },
    {
      id: 102,
      itemId: "9e6950c6-70b7-4121-acb7-f4a348826585",
      itemTitle: "When should the project be carried out?",
      itemType: "Radio",
      value: "74500378-6d1d-4d7c-bfe3-ca2e3b15da79",
      displayValue: "In 4-6 months",
      source: "transcript",
      photoFilename: null,
      evidence: [tRef(transcript1, 294, spk)],
      confidence: 0.95,
      createdAt: "2026-11-28T14:58:15.000Z",
    },
    {
      id: 103,
      itemId: "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b",
      itemTitle: "Tile type",
      itemType: "Radio",
      value: "6c3a11f4-8e20-4361-a89f-70d7524089be",
      displayValue: "Beaver tail",
      source: "transcript",
      photoFilename: null,
      evidence: [tRef(transcript1, 211, spk)],
      confidence: 0.61,
      createdAt: "2026-11-28T14:50:12.000Z",
    },
    {
      id: 104,
      itemId: "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b",
      itemTitle: "Tile type",
      itemType: "Radio",
      value: "60547455-9b00-432e-81f4-38548958e783",
      displayValue: "Frankfurt pan tile",
      source: "photo",
      photoFilename: "tile.jpg",
      evidence: [{ type: "photo", file: "tile.jpg", caption: "Double-wave concrete tile profile." }],
      confidence: 0.94,
      createdAt: "2026-11-28T14:51:44.000Z",
    },
    {
      id: 105,
      itemId: "9e18fc3f-02f8-4064-bc94-9179ee9393de",
      itemTitle: "Meter cabinet replacement",
      itemType: "Radio",
      value: "b174a574-ffc1-40ec-9b8d-82e9fa590dd1",
      displayValue: "Yes",
      source: "photo",
      photoFilename: "cabinet.jpg",
      evidence: [{ type: "photo", file: "cabinet.jpg", caption: "Screw-in Diazed fuses, zero spare space." }],
      confidence: 0.95,
      createdAt: "2026-11-28T14:43:20.000Z",
    },
    {
      id: 106,
      itemId: "9e18fc3f-02f8-4064-bc94-9179ee9393de",
      itemTitle: "Meter cabinet replacement",
      itemType: "Radio",
      value: "b174a574-ffc1-40ec-9b8d-82e9fa590dd1",
      displayValue: "Yes",
      source: "transcript",
      photoFilename: null,
      evidence: [tRef(transcript1, 156, spk)],
      confidence: 0.97,
      createdAt: "2026-11-28T14:44:50.000Z",
    },
    {
      id: 107,
      itemId: "6c27d96c-a094-4a04-a792-66b929c22029",
      itemTitle: "Desired system size in kWp",
      itemType: "Radio",
      value: "9004bed8-4ef4-4be8-923c-41f18601075c",
      displayValue: "10-15 kWp",
      source: "transcript",
      photoFilename: null,
      evidence: [tRef(transcript1, 225, spk)],
      confidence: 0.91,
      createdAt: "2026-11-28T14:53:05.000Z",
    },
    {
      id: 108,
      itemId: "0e69a5c7-09b3-4b88-ac88-e26e4dc33c70",
      itemTitle: "Anything else noticeable",
      itemType: "Freetext",
      value: "Boiler room ceiling is 202 cm → requires compact/low buffer tank (+€715 surcharge).",
      displayValue: "Boiler room ceiling is 202 cm → requires compact/low buffer tank (+€715 surcharge).",
      source: "voice_note",
      photoFilename: null,
      evidence: [
        {
          type: "voice_note",
          file: "consultant_note_basement.wav",
          timeSeconds: 18,
          quote: "Double-checked ceiling height with laser: 202 cm clear, low buffer tank required (+715 EUR).",
        },
      ],
      confidence: 0.94,
      createdAt: "2026-11-28T14:41:10.000Z",
    },
  ];

  const overrides = [
    {
      id: 501,
      itemId: "6c27d96c-a094-4a04-a792-66b929c22029",
      itemTitle: "Desired system size in kWp",
      itemType: "Radio",
      value: "9004bed8-4ef4-4be8-923c-41f18601075c",
      displayValue: "10-15 kWp",
      previousValue: "9004bed8-4ef4-4be8-923c-41f18601075c",
      previousDisplayValue: "10-15 kWp (AI 91%)",
      note: "Verified 24 × 450 Wp layout (10.8 kWp) on south-west face; customer specifically prefers 10–11 kWp over full roof.",
      createdBy: "anna",
      createdAt: "2026-11-28T15:18:22.000Z",
    },
  ];

  const flagResolutions = [
    {
      flagId: "flag-quality-glare.jpg",
      note: "Verified crisp serial 1ESY1161204937 on retake meter.jpg.",
      createdBy: "anna",
      createdAt: "2026-11-28T15:14:05.000Z",
    },
  ];

  const timeline = [
    {
      id: "ev-becker-10",
      at: "2026-11-28T15:18:22.000Z",
      kind: "item_overridden",
      actor: "anna",
      actorKind: "human",
      title: 'Confirmed "Desired system size in kWp"',
      detail: "Verified 24 × 450 Wp layout (10.8 kWp) on south-west face; raw transcript citation preserved.",
      itemId: "6c27d96c-a094-4a04-a792-66b929c22029",
      beforeDisplay: "10-15 kWp (AI 91%)",
      afterDisplay: "10-15 kWp (Planner Verified)",
    },
    {
      id: "ev-becker-9",
      at: "2026-11-28T15:14:05.000Z",
      kind: "flag_resolved",
      actor: "anna",
      actorKind: "human",
      title: 'Resolved low flag "glare_reflection on glare.jpg"',
      detail: "Verified crisp serial 1ESY1161204937 on retake meter.jpg.",
      flagId: "flag-quality-glare.jpg",
      photoFilename: "glare.jpg",
    },
    {
      id: "ev-becker-8",
      at: "2026-11-28T15:05:12.000Z",
      kind: "job_completed",
      actor: "Tavily Regulatory Research",
      actorKind: "system",
      title: "Attached 2 regulatory citations (VDE-AR-N 4100, § 14a EnWG)",
      detail: "Auto-enriched HIGH flags with German grid-operator & continuous-load references.",
      flagId: "flag-meter-cabinet-cabinet.jpg",
    },
    {
      id: "ev-becker-7",
      at: "2026-11-28T15:04:58.000Z",
      kind: "fact_extracted",
      actor: "Deterministic Rules Engine",
      actorKind: "system",
      title: 'Flagged source conflict on "Tile type"',
      detail: "Photo (tile.jpg, 94%) contradicts homeowner spoken guess (#211, 61%). Showing photo value pending confirmation.",
      itemId: "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b",
      beforeDisplay: "Beaver tail (#211 · 19:29)",
      afterDisplay: "Frankfurt pan tile (tile.jpg)",
      photoFilename: "tile.jpg",
    },
    {
      id: "ev-becker-6",
      at: "2026-11-28T14:58:15.000Z",
      kind: "fact_extracted",
      actor: "Gemini 4 Transcript",
      actorKind: "ai",
      title: 'Revised "When should the project be carried out?"',
      detail: "Later explicit homeowner correction (#294 @ 26:50) superseded earlier ASAP statement (#12 @ 00:55).",
      itemId: "9e6950c6-70b7-4121-acb7-f4a348826585",
      beforeDisplay: "As soon as possible (#12)",
      afterDisplay: "In 4-6 months (#294)",
    },
    {
      id: "ev-becker-5",
      at: "2026-11-28T14:51:44.000Z",
      kind: "photo_uploaded",
      actor: "ben",
      actorKind: "human",
      title: "12 site photos uploaded & triaged (1 glare defect flagged)",
      detail: "Sorted across 10 Reonic image slots; HAK slot remains empty.",
      photoFilename: "cabinet.jpg",
    },
    {
      id: "ev-becker-4",
      at: "2026-11-28T14:44:50.000Z",
      kind: "fact_extracted",
      actor: "Gemini 4 Vision + Transcript",
      actorKind: "ai",
      title: 'Corroborated "Meter cabinet replacement" = Yes (97%)',
      detail: "Both cabinet.jpg (screw fuses) and consultant quote (#156 @ 13:12) independently agree.",
      itemId: "9e18fc3f-02f8-4064-bc94-9179ee9393de",
      afterDisplay: "Yes",
      photoFilename: "cabinet.jpg",
    },
    {
      id: "ev-becker-3",
      at: "2026-11-28T14:41:10.000Z",
      kind: "fact_extracted",
      actor: "Gradium Voice AI",
      actorKind: "ai",
      title: "Transcribed consultant basement voice note",
      detail: "Confirmed 202 cm basement ceiling height → compact buffer tank surcharge (+€715).",
      itemId: "0e69a5c7-09b3-4b88-ac88-e26e4dc33c70",
    },
    {
      id: "ev-becker-1",
      at: "2026-11-28T14:30:00.000Z",
      kind: "visit_created",
      actor: "ben",
      actorKind: "human",
      title: "On-site interview completed & handed off to planning",
      detail: "Gartenweg 21, Falkensee · 29m 02s audio (324 segments) + 12 photos.",
    },
  ];

  const snapshots = [
    {
      snapshot_id: "snap-becker-3",
      trigger: "override_applied",
      recorded_at: "2026-11-28T15:18:22.000Z",
      completion_rate: visit.summary.completionRate,
      high_flags_count: visit.summary.highFlagsCount,
      ready_for_quote: 0,
      label: "Current · Planner triage (Anna verified 10–15 kWp, resolved glare)",
    },
    {
      snapshot_id: "snap-becker-2",
      trigger: "pipeline_completed",
      recorded_at: "2026-11-28T15:05:12.000Z",
      completion_rate: 0.56,
      high_flags_count: 2,
      ready_for_quote: 0,
      label: "Post-pipeline extraction (Gemini 4 Vision + Transcript + Tavily)",
    },
    {
      snapshot_id: "snap-becker-1",
      trigger: "manual",
      recorded_at: "2026-11-28T14:59:00.000Z",
      completion_rate: 0.42,
      high_flags_count: 2,
      ready_for_quote: 0,
      label: "Initial on-site handoff from mobile copilot (Ben)",
    },
  ];

  return {
    id: "demo-becker",
    isDemo: true,
    meta: {
      customer: "Mr. & Mrs. Becker",
      address: "Gartenweg 21, 14612 Falkensee",
      phone: "+49 170 4821930",
      consultant: "Ben Weber",
      planner: "Anna Lindner",
      visitDate: "28 Nov 2026 · 14:30",
      duration: "29m 02s",
      tags: ["PV", "Heat pump", "Battery"],
      systemBrief: "10.8 kWp PV · 10 kWh Battery · 19 kW Air-to-Water HP",
    },
    visit,
    audit: {
      visit: {
        visitId: "demo-becker",
        checklistName: visit.checklistName,
        checklistType: "h360Offer",
        createdBy: "ben",
        createdAt: "2026-11-28T14:30:00.000Z",
        transcriptVersion: 3,
      },
      checklist: EXAMPLE_CHECKLIST,
      transcript: formatTranscript(transcript1, spk),
      facts,
      overrides,
      flagResolutions,
      photos: Object.keys(photos).map((filename, idx) => ({
        id: `demo-ph-b-${idx}`,
        filename,
        mime: "image/jpeg",
        sizeBytes: 24500 + idx * 1800,
        createdAt: `2026-11-28T14:${38 + Math.min(idx, 18)}:00.000Z`,
        analyzed: true,
      })),
      jobs: [
        { id: "j-101", kind: "extract_transcript", status: "done", attempts: 1, lastError: null, photoId: null, createdAt: "2026-11-28T15:01:02.000Z", updatedAt: "2026-11-28T15:01:05.000Z" },
        { id: "j-102", kind: "analyze_photo", status: "done", attempts: 1, lastError: null, photoId: "demo-ph-b-0", createdAt: "2026-11-28T15:01:02.000Z", updatedAt: "2026-11-28T15:01:06.000Z" },
      ],
      timeline,
    },
    snapshots,
    photoUrls: Object.fromEntries(Object.keys(photos).map((f) => [f, `img/${f}`])),
  };
}

// ---------- DOSSIER 2: WAGNER HOME (visit_02_asbestos_roof_tank_conflict) ----------
function buildWagnerDossier() {
  const spk = { "Speaker 1": "Ben (Consultant)", "Speaker 2": "Mr. Wagner" };
  const items = makeBlankItems();

  const photos = {
    "asbestos_roof.jpg": {
      file: "asbestos_roof.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "1aa2942f-cf3c-4dbc-bd41-354d75390a11",
      assignedPartId: "842e9534-7f80-452a-b4af-4f8159b44e9a",
      detectedCategory: "roof_asbestos_corrugated",
      observations: [
        "Weathered grey corrugated fibre-cement (Eternit-style) panels on annex roof.",
        "Pre-1993 appearance — high probability of chrysotile asbestos fibres; drilling/PV mounting prohibited without TRGS 519 clearance.",
      ],
      hazardsDetected: ["possible_asbestos_roof"],
      confidence: 0.95,
    },
    "blurry.jpg": {
      file: "blurry.jpg",
      qualityOk: false,
      qualityIssues: ["finger_or_obstruction", "blurry", "glare_reflection"],
      assignedItemId: "1aa2942f-cf3c-4dbc-bd41-354d75390a11",
      assignedPartId: "842e9534-7f80-452a-b4af-4f8159b44e9a",
      detectedCategory: "roof_surface_bad_photo",
      observations: ["Finger/glove covers upper-left corner; out of focus with strong sun glare."],
      hazardsDetected: [],
      confidence: 0.94,
    },
    "wood_cabinet.jpg": {
      file: "wood_cabinet.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "9b1143a1-f60c-4c6a-8344-c20a9f6817ee",
      assignedPartId: "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5",
      detectedCategory: "meter_cabinet_old_wood",
      observations: [
        "1974 wooden backboard cabinet with analog black Ferraris meter and 4 white screw-in Diazed fuses.",
        "No protective touch cover, no SLS switch, no APZ compartment — mandatory replacement.",
      ],
      hazardsDetected: ["outdated_meter_cabinet_screw_fuses"],
      confidence: 0.97,
    },
    "boiler_tank.jpg": {
      file: "boiler_tank.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "1c1070c9-1532-4fcd-bc3c-a12f0ea383b0",
      assignedPartId: "a154952f-5a94-4b6b-b528-904b8e5683f7",
      detectedCategory: "heating_gas_boiler_with_tank",
      observations: [
        "Wall-mounted gas boiler piped directly into a cylindrical floor-standing hot water storage tank underneath.",
        "Directly contradicts homeowner's statement of having no tank.",
      ],
      hazardsDetected: [],
      confidence: 0.94,
    },
    "hak_3x35a.jpg": {
      file: "hak_3x35a.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287",
      assignedPartId: "d9ccf6b2-9ec7-43bb-b41a-c7a26471bcd0",
      detectedCategory: "service_connection_box_3x35a",
      observations: ["Service connection box clearly labeled '3 × 35 A' with 3 NH main fuses."],
      hazardsDetected: ["low_main_fuse_3x35a"],
      confidence: 0.93,
    },
    "wallbox.jpg": {
      file: "wallbox.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: null,
      assignedPartId: null,
      detectedCategory: "existing_wallbox",
      observations: ["Existing 11 kW EV wallbox charger mounted on garage interior wall — adds to peak load on 3×35 A HAK."],
      hazardsDetected: [],
      confidence: 0.92,
    },
    "lawn_hp.jpg": {
      file: "lawn_hp.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9",
      assignedPartId: "1d850399-40ad-4972-ac1e-cdada9ff973c",
      detectedCategory: "hp_outdoor_location",
      observations: ["Level side lawn beside facade with ~12 m setback to neighboring property."],
      hazardsDetected: [],
      confidence: 0.91,
    },
  };

  putItem(items, "6c27d96c-a094-4a04-a792-66b929c22029", {
    value: "7c0e8c64-0a1e-4bd0-8cd9-d630a13a38e8",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcriptWagner, 1, spk)],
  });
  putItem(items, "b5e75f13-f2fc-4213-8877-e749616d3f8e", {
    value: "5658cef7-0066-4811-9465-6be36adc046a",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcriptWagner, 5, spk), { type: "photo", file: "wallbox.jpg", caption: "Existing EV wallbox in garage." }],
  });
  putItem(items, "9e6950c6-70b7-4121-acb7-f4a348826585", {
    value: "eae19f44-81c0-46d8-8bcd-831f99cff499",
    status: "filled",
    confidence: 0.94,
    evidence: [tRef(transcriptWagner, 3, spk)],
  });
  putItem(items, "b9ff8b42-c19f-4c29-977e-0a5eaaf41984", {
    value: "8955ab23-434a-4b0c-a7dd-402f6f300529",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcriptWagner, 5, spk)],
  });
  putItem(items, "1aa2942f-cf3c-4dbc-bd41-354d75390a11", {
    value: { "842e9534-7f80-452a-b4af-4f8159b44e9a": ["asbestos_roof.jpg", "blurry.jpg"] },
    status: "filled",
    confidence: 0.92,
    evidence: [
      { type: "photo", file: "asbestos_roof.jpg", caption: "Corrugated fibre-cement annex roof (possible asbestos)." },
      { type: "photo", file: "blurry.jpg", caption: "Obstructed street-side shot." },
      tRef(transcriptWagner, 19, spk),
    ],
  });
  putItem(items, "9b1143a1-f60c-4c6a-8344-c20a9f6817ee", {
    value: { "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5": ["wood_cabinet.jpg"] },
    status: "filled",
    confidence: 0.97,
    evidence: [{ type: "photo", file: "wood_cabinet.jpg", caption: "1974 wooden backboard with screw fuses." }],
  });
  putItem(items, "9e18fc3f-02f8-4064-bc94-9179ee9393de", {
    value: "b174a574-ffc1-40ec-9b8d-82e9fa590dd1",
    status: "filled",
    confidence: 0.97,
    evidence: [
      { type: "photo", file: "wood_cabinet.jpg", caption: "Wooden backboard + Diazed fuses." },
      tRef(transcriptWagner, 13, spk),
      tRef(transcriptWagner, 15, spk),
    ],
  });
  putItem(items, "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a", {
    value: ["9bf40ee2-5231-49c2-af35-8b44eccbd5eb"],
    status: "conflict",
    confidence: 0.91,
    evidence: [
      { type: "photo", file: "boiler_tank.jpg", caption: "Floor-standing grey hot water storage tank visible directly under boiler." },
      tRef(transcriptWagner, 8, spk),
    ],
    note: 'Photo shows "Hot water storage tank", but the conversation says "Instantaneous water heater" ("we don\'t have a tank"). Showing the photo\'s answer; please confirm.',
  });
  putItem(items, "1de0a7b5-efbc-484b-8b99-b7894753754a", {
    value: "7c454444-86a4-4995-8aac-2abdaa94133a",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcriptWagner, 11, spk)],
  });
  putItem(items, "1c1070c9-1532-4fcd-bc3c-a12f0ea383b0", {
    value: { "a154952f-5a94-4b6b-b528-904b8e5683f7": ["boiler_tank.jpg"] },
    status: "filled",
    confidence: 0.94,
    evidence: [{ type: "photo", file: "boiler_tank.jpg", caption: "Basement boiler + floor-standing storage tank." }],
  });
  putItem(items, "aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9", {
    value: { "1d850399-40ad-4972-ac1e-cdada9ff973c": ["lawn_hp.jpg"] },
    status: "filled",
    confidence: 0.91,
    evidence: [{ type: "photo", file: "lawn_hp.jpg", caption: "Level side lawn for outdoor unit." }],
  });
  putItem(items, "a2aa5384-bca5-49f5-8528-3055955fa440", {
    value: "0fd29168-7a9e-402f-ad51-bdda3d772d14",
    status: "filled",
    confidence: 0.93,
    evidence: [tRef(transcriptWagner, 22, spk), { type: "photo", file: "lawn_hp.jpg", caption: "~12 m distance to neighbor." }],
  });
  putItem(items, "5b22bc4f-0c46-4db2-acca-80a4c1ad48a5", {
    value: "38985898-169d-44b2-8b58-20e571e8765e",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcriptWagner, 17, spk)],
  });
  putItem(items, "0c08e347-ba0f-481b-875a-622e45450818", {
    value: "92e943e4-8bda-4f45-8e41-292590318975",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcriptWagner, 11, spk)],
  });
  putItem(items, "95a7efc3-2acd-4307-a42a-d973f618f6bc", {
    value: "a26318e2-382e-40e9-a795-680e89ef7f04",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcriptWagner, 17, spk)],
  });
  putItem(items, "bbb6898c-dffd-44d9-8e06-a42e5643d9de", {
    value: "7a6cd366-e365-4625-8d57-0d5083ed54fd",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcriptWagner, 17, spk)],
  });
  putItem(items, "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287", {
    value: { "d9ccf6b2-9ec7-43bb-b41a-c7a26471bcd0": ["hak_3x35a.jpg"] },
    status: "filled",
    confidence: 0.93,
    evidence: [{ type: "photo", file: "hak_3x35a.jpg", caption: "HAK rated 3 × 35 A." }, tRef(transcriptWagner, 15, spk)],
  });

  const flags = [
    {
      id: "flag-asbestos-asbestos_roof.jpg",
      level: "high",
      category: "hazard",
      title: "Possible asbestos corrugated fibre-cement annex roof",
      text: "Homeowner requested PV modules across the lower annex roof (#19), but asbestos_roof.jpg shows weathered grey corrugated fibre-cement panels. Mounting PV on asbestos roofs is prohibited in Germany under TRGS 519.",
      relatedItemIds: ["1aa2942f-cf3c-4dbc-bd41-354d75390a11"],
      evidence: [
        { type: "photo", file: "asbestos_roof.jpg", caption: "Weathered corrugated Eternit-type fibre-cement sheets." },
        tRef(transcriptWagner, 19, spk),
        {
          type: "external_rule",
          title: "TRGS 519 / GefStoffV: Ban on PV mounting over asbestos-containing roofs",
          url: "https://www.baua.de/DE/Angebote/Regelwerk/TRGS/TRGS-519.html",
          snippet: "Under GefStoffV Annex II & TRGS 519, drilling, covering, or installing solar mounting systems on asbestos cement roofs is strictly prohibited until certified remediation or negative lab test.",
        },
      ],
      recommendedAction: "Order asbestos lab test or exclude annex roof from PV design (€5,000–15,000+ remediation if positive).",
      resolved: false,
    },
    {
      id: "flag-meter-cabinet-wood_cabinet.jpg",
      level: "high",
      category: "overlooked",
      title: "1974 wooden meter cabinet with screw fuses — mandatory replacement",
      text: "Open wooden backboard with analog Ferraris meter and 4 screw-in Diazed fuses cannot pass VDE-AR-N 4100 inspection for PV + HP + EV wallbox.",
      relatedItemIds: ["9b1143a1-f60c-4c6a-8344-c20a9f6817ee", "9e18fc3f-02f8-4064-bc94-9179ee9393de"],
      evidence: [
        { type: "photo", file: "wood_cabinet.jpg", caption: "1974 wooden meter panel with ceramic screw fuses." },
        tRef(transcriptWagner, 13, spk),
        tRef(transcriptWagner, 14, spk),
        {
          type: "external_rule",
          title: "VDE-AR-N 4100: Legacy wooden meter boards prohibited for new PV / HP feeds",
          url: "https://www.vde.com/de/fnn/arbeitsgebiete/tar/tar-niederspannung-vde-ar-n-4100",
          snippet: "Open meter boards on combustible wooden backing without touch protection and APZ field require full cabinet modernization when adding PV or heat pump loads.",
        },
      ],
      recommendedAction: "Include full meter cabinet modernization (+€3,800) in initial offer.",
      resolved: false,
    },
    {
      id: "flag-conflict-b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a",
      level: "medium",
      category: "conflict",
      title: 'Source conflict on "How is hot water supplied?"',
      text: 'Homeowner claimed "we don\'t have a tank, just an instantaneous heater under the sink" (#8 @ 01:19), but boiler_tank.jpg clearly shows a floor-standing hot water storage tank beneath the gas boiler.',
      relatedItemIds: ["b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a", "1c1070c9-1532-4fcd-bc3c-a12f0ea383b0"],
      evidence: [
        { type: "photo", file: "boiler_tank.jpg", caption: "Floor-standing cylindrical hot water storage tank visible." },
        tRef(transcriptWagner, 8, spk),
      ],
      recommendedAction: "Confirm existing tank capacity vs new heat-pump DHW cylinder in hydraulic plan.",
      resolved: false,
    },
    {
      id: "flag-main-fuse-hak_3x35a.jpg",
      level: "medium",
      category: "overlooked",
      title: "3 × 35 A main fuse (HAK) with existing EV wallbox + new heat pump",
      text: "HAK is fused at 3 × 35 A (~24 kVA). Combined heat pump + 11 kW garage wallbox requires load management or DSO fuse upgrade.",
      relatedItemIds: ["2dd18f63-5bfd-474b-81d0-f7a8f4ebc287"],
      evidence: [
        { type: "photo", file: "hak_3x35a.jpg", caption: "3 × 35 A NH fuse rating." },
        { type: "photo", file: "wallbox.jpg", caption: "Existing garage EV wallbox." },
        tRef(transcriptWagner, 15, spk),
      ],
      recommendedAction: "Verify peak simultaneous load with DSO and configure § 14a EnWG EMS curtailment.",
      resolved: false,
    },
    {
      id: "flag-quality-blurry.jpg",
      level: "low",
      category: "photo_quality",
      title: "Photo quality issue: finger_or_obstruction, blurry, glare_reflection",
      text: "Street-side main roof photo blurry.jpg is unusable due to thumb obstruction and glare (#21 @ 04:05).",
      relatedItemIds: ["1aa2942f-cf3c-4dbc-bd41-354d75390a11"],
      evidence: [{ type: "photo", file: "blurry.jpg", caption: "Thumb in frame + motion blur + sun glare." }, tRef(transcriptWagner, 21, spk)],
      recommendedAction: "Request clean exterior photo of main roof face from homeowner via SMS.",
      resolved: false,
    },
  ];

  const visit = {
    visitId: "demo-wagner",
    checklistName: "Mr. Wagner — Detached House (Asbestos & Cabinet Risk)",
    checklistType: "h360Offer",
    processingStatus: "completed",
    summary: { readyForQuote: false, completionRate: 0, filledCount: 0, missingCount: 0, conflictCount: 0, needsHumanCount: 0, highFlagsCount: 0 },
    photos,
    items,
    flags,
    metadata: {
      pipelineVersion: "0.4.0-gemini4",
      latencyMs: 2910,
      modelsUsed: ["gemini-4-hydrogen", "gemini-4-neon"],
      partnerServicesUsed: ["gemini", "tavily", "clickhouse"],
    },
  };
  visit.summary = recomputeSummary(visit);

  return {
    id: "demo-wagner",
    isDemo: true,
    meta: {
      customer: "Mr. Wagner",
      address: "Am Waldhang 8, 14469 Potsdam",
      phone: "+49 172 9084412",
      consultant: "Ben Weber",
      planner: "Anna Lindner",
      visitDate: "28 Nov 2026 · 11:15",
      duration: "04m 30s",
      tags: ["PV", "Heat pump", "Wallbox"],
      systemBrief: "Max PV + Air-to-Water HP · Existing 11 kW Wallbox",
    },
    visit,
    audit: {
      visit: {
        visitId: "demo-wagner",
        checklistName: visit.checklistName,
        checklistType: "h360Offer",
        createdBy: "ben",
        createdAt: "2026-11-28T11:15:00.000Z",
        transcriptVersion: 1,
      },
      checklist: EXAMPLE_CHECKLIST,
      transcript: formatTranscript(transcriptWagner, spk),
      facts: [
        {
          id: 201,
          itemId: "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a",
          itemTitle: "How is hot water supplied?",
          itemType: "Checkbox",
          value: ["827fc899-04bc-45eb-856c-1256b88c168c"],
          displayValue: "Instantaneous water heater",
          source: "transcript",
          photoFilename: null,
          evidence: [tRef(transcriptWagner, 8, spk)],
          confidence: 0.84,
          createdAt: "2026-11-28T11:21:10.000Z",
        },
        {
          id: 202,
          itemId: "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a",
          itemTitle: "How is hot water supplied?",
          itemType: "Checkbox",
          value: ["9bf40ee2-5231-49c2-af35-8b44eccbd5eb"],
          displayValue: "Hot water storage tank",
          source: "photo",
          photoFilename: "boiler_tank.jpg",
          evidence: [{ type: "photo", file: "boiler_tank.jpg", caption: "Floor-standing tank visible under boiler." }],
          confidence: 0.94,
          createdAt: "2026-11-28T11:21:14.000Z",
        },
        {
          id: 203,
          itemId: "9e18fc3f-02f8-4064-bc94-9179ee9393de",
          itemTitle: "Meter cabinet replacement",
          itemType: "Radio",
          value: "b174a574-ffc1-40ec-9b8d-82e9fa590dd1",
          displayValue: "Yes",
          source: "photo",
          photoFilename: "wood_cabinet.jpg",
          evidence: [{ type: "photo", file: "wood_cabinet.jpg", caption: "1974 wooden backboard with 4 Diazed fuses." }],
          confidence: 0.97,
          createdAt: "2026-11-28T11:21:15.000Z",
        },
      ],
      overrides: [],
      flagResolutions: [],
      photos: Object.keys(photos).map((filename, idx) => ({
        id: `demo-ph-w-${idx}`,
        filename,
        mime: "image/jpeg",
        sizeBytes: 31200 + idx * 2400,
        createdAt: `2026-11-28T11:${16 + idx}:00.000Z`,
        analyzed: true,
      })),
      jobs: [
        { id: "j-201", kind: "extract_transcript", status: "done", attempts: 1, lastError: null, photoId: null, createdAt: "2026-11-28T11:20:55.000Z", updatedAt: "2026-11-28T11:21:10.000Z" },
      ],
      timeline: [
        {
          id: "ev-wag-4",
          at: "2026-11-28T11:21:20.000Z",
          kind: "job_completed",
          actor: "Tavily Regulatory Research",
          actorKind: "system",
          title: "Attached TRGS 519 & VDE-AR-N 4100 citations",
          detail: "Blocked quote readiness due to suspected asbestos annex roof and 1974 wooden cabinet.",
          flagId: "flag-asbestos-asbestos_roof.jpg",
        },
        {
          id: "ev-wag-3",
          at: "2026-11-28T11:21:15.000Z",
          kind: "fact_extracted",
          actor: "Deterministic Rules Engine",
          actorKind: "system",
          title: 'Detected conflict on "How is hot water supplied?"',
          detail: "Photo boiler_tank.jpg shows storage tank vs homeowner quote (#8) claiming instantaneous heater only.",
          itemId: "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a",
          beforeDisplay: "Instantaneous water heater (#8)",
          afterDisplay: "Hot water storage tank (boiler_tank.jpg)",
          photoFilename: "boiler_tank.jpg",
        },
        {
          id: "ev-wag-2",
          at: "2026-11-28T11:20:50.000Z",
          kind: "photo_uploaded",
          actor: "ben",
          actorKind: "human",
          title: "7 site photos uploaded — 3 hazards & 1 quality defect detected",
          detail: "Flagged possible_asbestos_roof, outdated_meter_cabinet_screw_fuses, low_main_fuse_3x35a, and blurry/finger defect.",
          photoFilename: "asbestos_roof.jpg",
        },
        {
          id: "ev-wag-1",
          at: "2026-11-28T11:15:00.000Z",
          kind: "visit_created",
          actor: "ben",
          actorKind: "human",
          title: "Site visit recorded & synced to office",
          detail: "Am Waldhang 8, Potsdam · 24 transcript segments + 7 photos.",
        },
      ],
    },
    snapshots: [
      {
        snapshot_id: "snap-wagner-1",
        trigger: "pipeline_completed",
        recorded_at: "2026-11-28T11:21:20.000Z",
        completion_rate: visit.summary.completionRate,
        high_flags_count: visit.summary.highFlagsCount,
        ready_for_quote: 0,
        label: "Post-pipeline triage (2 HIGH blockers: Asbestos + 1974 Cabinet)",
      },
    ],
    photoUrls: Object.fromEntries(Object.keys(photos).map((f) => [f, `img/${f}`])),
  };
}

// ---------- DOSSIER 3: FISCHER HOME (transcript-2.json — Quote Ready!) ----------
function buildFischerDossier() {
  const spk = { "Speaker 1": "Ben (Consultant)", "Speaker 2": "Mr. Fischer", "Speaker 3": "Mrs. Fischer" };
  const items = makeBlankItems();

  const photos = {
    "fischer_roof.jpg": {
      file: "fischer_roof.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "1aa2942f-cf3c-4dbc-bd41-354d75390a11",
      assignedPartId: "842e9534-7f80-452a-b4af-4f8159b44e9a",
      detectedCategory: "roof_surface_to_cover",
      observations: ["40° pitched main roof with dark grey concrete tiles, chimney, and skylights — ~18 kWp usable area."],
      hazardsDetected: [],
      confidence: 0.96,
    },
    "solar_thermal.jpg": {
      file: "solar_thermal.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "4a8e978c-35ba-49ef-b311-dc0b423a03d7",
      assignedPartId: "755742a1-44b7-4967-87e8-8d4a28a44bd9",
      detectedCategory: "solar_thermal_outside",
      observations: ["Existing 9 m² west-facing solar thermal panels (homeowner approved removal to maximize PV)."],
      hazardsDetected: ["existing_solar_thermal"],
      confidence: 0.95,
    },
    "tile.jpg": {
      file: "tile.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "8386b490-4831-4fd2-b8b1-2b2029872d15",
      assignedPartId: "a21f5534-2048-4635-9a47-4786677b58da",
      detectedCategory: "roof_tile_frankfurt_pan",
      observations: ["Matte concrete Frankfurt pan tiles on main roof."],
      hazardsDetected: [],
      confidence: 0.96,
    },
    "terrace_scaff.jpg": {
      file: "terrace_scaff.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "b3d365c5-3e1b-44f1-a790-d3f8cb089a81",
      assignedPartId: "806a352f-7026-44bc-9101-d8dc8f9bd449",
      detectedCategory: "scaffolding_area_terrace",
      observations: ["2 m clear front pavement & level garden paving suitable for facade scaffolding."],
      hazardsDetected: [],
      confidence: 0.94,
    },
    "modern_cabinet.jpg": {
      file: "modern_cabinet.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "9b1143a1-f60c-4c6a-8344-c20a9f6817ee",
      assignedPartId: "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5",
      detectedCategory: "meter_cabinet_modern",
      observations: ["Modern white 2000 cabinet with neat DIN-rail breakers and spare meter bay — no replacement required."],
      hazardsDetected: [],
      confidence: 0.97,
    },
    "meter_clean.jpg": {
      file: "meter_clean.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "2541a74d-d6fb-4c29-b866-1a159bdac688",
      assignedPartId: "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f",
      detectedCategory: "meter_reading_180_clean",
      observations: ["Crisp 1.8.0 digital meter display reading 61,874 kWh; serial 1ESY1161842907 legible."],
      hazardsDetected: [],
      confidence: 0.98,
    },
    "hak.jpg": {
      file: "hak.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287",
      assignedPartId: "d9ccf6b2-9ec7-43bb-b41a-c7a26471bcd0",
      detectedCategory: "service_connection_box_closed",
      observations: ["Closed grey HAK mounted in basement next to meter cabinet, 3 × 50 A capacity confirmed."],
      hazardsDetected: [],
      confidence: 0.96,
    },
    "oil_boiler.jpg": {
      file: "oil_boiler.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "1c1070c9-1532-4fcd-bc3c-a12f0ea383b0",
      assignedPartId: "a154952f-5a94-4b6b-b528-904b8e5683f7",
      detectedCategory: "heating_oil_boiler",
      observations: ["1997 floor-standing oil heating boiler with basement oil storage tanks behind containment wall."],
      hazardsDetected: ["oil_tank_removal_needed"],
      confidence: 0.96,
    },
    "indoor.jpg": {
      file: "indoor.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "7715652d-e2de-475b-9653-781ce74620f3",
      assignedPartId: "30ec4aa4-f3d4-4958-adc6-c342358069c9",
      detectedCategory: "hp_indoor_location",
      observations: ["Clear floor space once old oil tanks are removed."],
      hazardsDetected: [],
      confidence: 0.94,
    },
    "hploc.jpg": {
      file: "hploc.jpg",
      qualityOk: true,
      qualityIssues: [],
      assignedItemId: "aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9",
      assignedPartId: "1d850399-40ad-4972-ac1e-cdada9ff973c",
      detectedCategory: "hp_outdoor_location",
      observations: ["Rear garden unit pad; laser-measured 7.40 m to neighbor's back wall."],
      hazardsDetected: [],
      confidence: 0.95,
    },
  };

  putItem(items, "6c27d96c-a094-4a04-a792-66b929c22029", {
    value: "7c0e8c64-0a1e-4bd0-8cd9-d630a13a38e8",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript2, 77, spk)],
  });
  putItem(items, "b5e75f13-f2fc-4213-8877-e749616d3f8e", {
    value: "5658cef7-0066-4811-9465-6be36adc046a",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript2, 276, spk)],
  });
  putItem(items, "9e6950c6-70b7-4121-acb7-f4a348826585", {
    value: "eae19f44-81c0-46d8-8bcd-831f99cff499",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript2, 315, spk), tRef(transcript2, 312, spk)],
    note: "Revised from ASAP (#312) to 2–3 months (#315) after discussing delivery lead times.",
  });
  putItem(items, "e38f2040-5ad2-462f-8bc6-6a44b1dc9762", {
    value: "5f14b66f-ab89-4d37-acaa-bddc0666d4fd",
    status: "filled",
    confidence: 0.98,
    evidence: [tRef(transcript2, 17, spk)],
  });
  putItem(items, "f2e029d6-2700-460b-b79b-1c1789c52e39", {
    value: "bb8e651a-8ac4-492d-8c14-71aaee98c515",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript2, 21, spk)],
  });
  putItem(items, "bd6aa2b7-d067-4bd8-8f8b-f002d9411e13", {
    value: "72cf61ad-64b0-4b5b-bdcb-c8d599cfcc67",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript2, 93, spk), { type: "photo", file: "terrace_scaff.jpg", caption: "Clear 2 m pavement & garden access." }],
  });
  putItem(items, "b3d365c5-3e1b-44f1-a790-d3f8cb089a81", {
    value: { "806a352f-7026-44bc-9101-d8dc8f9bd449": ["terrace_scaff.jpg"] },
    status: "filled",
    confidence: 0.94,
    evidence: [{ type: "photo", file: "terrace_scaff.jpg" }],
  });
  putItem(items, "1aa2942f-cf3c-4dbc-bd41-354d75390a11", {
    value: { "842e9534-7f80-452a-b4af-4f8159b44e9a": ["fischer_roof.jpg"] },
    status: "filled",
    confidence: 0.96,
    evidence: [{ type: "photo", file: "fischer_roof.jpg" }],
  });
  putItem(items, "faf31360-166e-49e0-b2e1-0448c2138fc5", {
    value: "40° on main roof (dormers flatter)",
    status: "filled",
    confidence: 0.94,
    evidence: [tRef(transcript2, 62, spk)],
  });
  putItem(items, "d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b", {
    value: "60547455-9b00-432e-81f4-38548958e783",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript2, 64, spk), { type: "photo", file: "tile.jpg", caption: "Matte concrete Frankfurt pan tile." }],
  });
  putItem(items, "8386b490-4831-4fd2-b8b1-2b2029872d15", {
    value: { "a21f5534-2048-4635-9a47-4786677b58da": ["tile.jpg"] },
    status: "filled",
    confidence: 0.96,
    evidence: [{ type: "photo", file: "tile.jpg" }],
  });
  putItem(items, "9b1143a1-f60c-4c6a-8344-c20a9f6817ee", {
    value: { "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5": ["modern_cabinet.jpg"] },
    status: "filled",
    confidence: 0.97,
    evidence: [{ type: "photo", file: "modern_cabinet.jpg" }],
  });
  putItem(items, "9e18fc3f-02f8-4064-bc94-9179ee9393de", {
    value: "bdde3552-a080-4c8b-a9b9-3a5f892b9e06",
    status: "filled",
    confidence: 1.0,
    userOverridden: true,
    evidence: [{ type: "photo", file: "modern_cabinet.jpg", caption: "2000 cabinet with spare field." }, tRef(transcript2, 111, spk)],
    note: "Planner confirmed existing 2000 cabinet meets requirements; only smart meter swap needed.",
  });
  putItem(items, "b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a", {
    value: ["9bf40ee2-5231-49c2-af35-8b44eccbd5eb"],
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript2, 154, spk)],
  });
  putItem(items, "1de0a7b5-efbc-484b-8b99-b7894753754a", {
    value: "1e25cf27-ece9-4fd2-9654-33b056c08c90",
    status: "filled",
    confidence: 0.98,
    evidence: [{ type: "photo", file: "solar_thermal.jpg", caption: "9 m² west solar thermal collectors." }, tRef(transcript2, 13, spk), tRef(transcript2, 51, spk)],
  });
  putItem(items, "4a8e978c-35ba-49ef-b311-dc0b423a03d7", {
    value: { "755742a1-44b7-4967-87e8-8d4a28a44bd9": ["solar_thermal.jpg"] },
    status: "filled",
    confidence: 0.95,
    evidence: [{ type: "photo", file: "solar_thermal.jpg" }],
  });
  putItem(items, "1c1070c9-1532-4fcd-bc3c-a12f0ea383b0", {
    value: { "a154952f-5a94-4b6b-b528-904b8e5683f7": ["oil_boiler.jpg"] },
    status: "filled",
    confidence: 0.96,
    evidence: [{ type: "photo", file: "oil_boiler.jpg", caption: "1997 oil boiler + basement oil tanks." }],
  });
  putItem(items, "4de79312-09c1-4786-af04-56ff91d32a12", {
    value: "76 cm clear width × 185 cm height (corrected from 80 cm outer frame)",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript2, 169, spk), tRef(transcript2, 171, spk)],
  });
  putItem(items, "7715652d-e2de-475b-9653-781ce74620f3", {
    value: { "30ec4aa4-f3d4-4958-adc6-c342358069c9": ["indoor.jpg"] },
    status: "filled",
    confidence: 0.94,
    evidence: [{ type: "photo", file: "indoor.jpg" }],
  });
  putItem(items, "aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9", {
    value: { "1d850399-40ad-4972-ac1e-cdada9ff973c": ["hploc.jpg"] },
    status: "filled",
    confidence: 0.95,
    evidence: [{ type: "photo", file: "hploc.jpg" }],
  });
  putItem(items, "a2aa5384-bca5-49f5-8528-3055955fa440", {
    value: "47566c1b-17c6-4817-9bdc-70113588cc01",
    status: "filled",
    confidence: 1.0,
    userOverridden: true,
    evidence: [tRef(transcript2, 202, spk), tRef(transcript2, 200, spk)],
    note: "Verified 7.40 m laser measurement (5–10 m bracket); supersedes Mr. Fischer's 10–12 m guess.",
  });
  putItem(items, "5b22bc4f-0c46-4db2-acca-80a4c1ad48a5", {
    value: "38985898-169d-44b2-8b58-20e571e8765e",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript2, 134, spk), tRef(transcript2, 135, spk)],
  });
  putItem(items, "0c08e347-ba0f-481b-875a-622e45450818", {
    value: "3ce3e0ff-d955-4e79-ab40-d9734e8a7678",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript2, 83, spk), tRef(transcript2, 86, spk)],
    note: "Mr. Fischer corrected Mrs. Fischer: son Jonas operates an 800 W balcony solar kit installed in 2024.",
  });
  putItem(items, "f730f804-c238-4e42-aa2e-a58745297225", {
    value: "2 × 400 W balcony panels + 800 W micro-inverter (2024)",
    status: "filled",
    confidence: 0.94,
    evidence: [tRef(transcript2, 86, spk)],
  });
  putItem(items, "02312763-1094-45f4-89a8-7df62a843f2e", {
    value: "1ESY1161842907",
    status: "filled",
    confidence: 0.98,
    evidence: [tRef(transcript2, 118, spk), { type: "photo", file: "meter_clean.jpg", caption: "1ESY1161842907 · 61,874 kWh." }],
  });
  putItem(items, "4e92c68d-178d-421d-bfe0-e730784e6feb", {
    value: "1ESY1161842907 (main) + 1EBZ0104472318 (granny flat)",
    status: "filled",
    confidence: 0.95,
    evidence: [tRef(transcript2, 115, spk), tRef(transcript2, 118, spk)],
  });
  putItem(items, "95a7efc3-2acd-4307-a42a-d973f618f6bc", {
    value: "a26318e2-382e-40e9-a795-680e89ef7f04",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript2, 35, spk)],
  });
  putItem(items, "bbb6898c-dffd-44d9-8e06-a42e5643d9de", {
    value: "b80281f3-482d-4baa-8ea5-0c14f78bcadc",
    status: "filled",
    confidence: 0.96,
    evidence: [tRef(transcript2, 115, spk)],
  });
  putItem(items, "c72e7218-9c14-4299-84a9-f85a80aee8dc", {
    value: "79565e30-ddba-4d23-8c30-919750cdd168",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript2, 126, spk)],
  });
  putItem(items, "2541a74d-d6fb-4c29-b866-1a159bdac688", {
    value: { "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f": ["meter_clean.jpg"] },
    status: "filled",
    confidence: 0.98,
    evidence: [{ type: "photo", file: "meter_clean.jpg", caption: "Crisp 1.8.0 meter reading." }],
  });
  putItem(items, "2dd18f63-5bfd-474b-81d0-f7a8f4ebc287", {
    value: { "d9ccf6b2-9ec7-43bb-b41a-c7a26471bcd0": ["hak.jpg"] },
    status: "filled",
    confidence: 0.96,
    evidence: [{ type: "photo", file: "hak.jpg", caption: "Closed grey HAK (3 × 50 A)." }],
  });
  putItem(items, "3f99f655-a4fe-4fc8-87d0-411c9d5083c7", {
    value: "5770760e-0531-43c7-93b8-356842e7e52e",
    status: "filled",
    confidence: 0.97,
    evidence: [tRef(transcript2, 134, spk)],
  });

  const flags = [
    {
      id: "flag-oil-tank-oil_boiler.jpg",
      level: "medium",
      category: "overlooked",
      title: "Oil boiler & basement tanks require certified decommissioning",
      text: "1997 oil heating system and basement storage tanks require certified cleaning & disposal prior to heat pump indoor installation.",
      relatedItemIds: ["1c1070c9-1532-4fcd-bc3c-a12f0ea383b0"],
      evidence: [{ type: "photo", file: "oil_boiler.jpg", caption: "Oil boiler & masonry tank bay." }],
      recommendedAction: "Include certified AwSV oil tank disposal line item (€2,400) in offer.",
      resolved: true,
      resolutionNote: "Added €2,400 certified oil tank disposal package to Offer #REO-2026-419.",
    },
    {
      id: "flag-solar-thermal-solar_thermal.jpg",
      level: "medium",
      category: "overlooked",
      title: "Existing 9 m² solar thermal collectors on west roof",
      text: "Two panels are damaged; dismantling frees 12 m² for additional PV modules.",
      relatedItemIds: ["1de0a7b5-efbc-484b-8b99-b7894753754a", "4a8e978c-35ba-49ef-b311-dc0b423a03d7"],
      evidence: [{ type: "photo", file: "solar_thermal.jpg", caption: "West-facing solar thermal panels." }, tRef(transcript2, 51, spk)],
      recommendedAction: "Confirm dismantling line item in PV offer.",
      resolved: true,
      resolutionNote: "Homeowner confirmed removal; dismantling labor (€650) added to BOM.",
    },
  ];

  const visit = {
    visitId: "demo-fischer",
    checklistName: "Mr. & Mrs. Fischer — 18 kWp PV + Battery + HP",
    checklistType: "h360Offer",
    processingStatus: "completed",
    summary: { readyForQuote: true, completionRate: 0, filledCount: 0, missingCount: 0, conflictCount: 0, needsHumanCount: 0, highFlagsCount: 0 },
    photos,
    items,
    flags,
    metadata: {
      pipelineVersion: "0.4.0-gemini4",
      latencyMs: 3420,
      modelsUsed: ["gemini-4-hydrogen", "gemini-4-neon"],
      partnerServicesUsed: ["gemini", "clickhouse"],
    },
  };
  visit.summary = recomputeSummary(visit);

  return {
    id: "demo-fischer",
    isDemo: true,
    meta: {
      customer: "Mr. & Mrs. Fischer",
      address: "Lindenweg 12, 14532 Kleinmachnow",
      phone: "+49 151 7742089",
      consultant: "Ben Weber",
      planner: "Anna Lindner",
      visitDate: "28 Nov 2026 · 09:00",
      duration: "28m 35s",
      tags: ["PV", "Battery", "Heat pump", "Wallbox"],
      systemBrief: "18 kWp PV · 15 kWh Battery · Oil → Heat Pump Replacement",
    },
    visit,
    audit: {
      visit: {
        visitId: "demo-fischer",
        checklistName: visit.checklistName,
        checklistType: "h360Offer",
        createdBy: "ben",
        createdAt: "2026-11-28T09:00:00.000Z",
        transcriptVersion: 2,
      },
      checklist: EXAMPLE_CHECKLIST,
      transcript: formatTranscript(transcript2, spk),
      facts: [
        {
          id: 301,
          itemId: "a2aa5384-bca5-49f5-8528-3055955fa440",
          itemTitle: "How far is the heat pump's location from neighbouring buildings?",
          itemType: "Radio",
          value: "0fd29168-7a9e-402f-ad51-bdda3d772d14",
          displayValue: "10-20 m",
          source: "transcript",
          photoFilename: null,
          evidence: [tRef(transcript2, 200, spk)],
          confidence: 0.62,
          createdAt: "2026-11-28T09:19:18.000Z",
        },
        {
          id: 302,
          itemId: "a2aa5384-bca5-49f5-8528-3055955fa440",
          itemTitle: "How far is the heat pump's location from neighbouring buildings?",
          itemType: "Radio",
          value: "47566c1b-17c6-4817-9bdc-70113588cc01",
          displayValue: "5-10 m",
          source: "transcript",
          photoFilename: null,
          evidence: [tRef(transcript2, 202, spk)],
          confidence: 0.96,
          createdAt: "2026-11-28T09:19:38.000Z",
        },
        {
          id: 303,
          itemId: "9e6950c6-70b7-4121-acb7-f4a348826585",
          itemTitle: "When should the project be carried out?",
          itemType: "Radio",
          value: "01f71abe-0b92-4e40-ba72-73718b31accf",
          displayValue: "As soon as possible",
          source: "transcript",
          photoFilename: null,
          evidence: [tRef(transcript2, 312, spk)],
          confidence: 0.74,
          createdAt: "2026-11-28T09:27:55.000Z",
        },
        {
          id: 304,
          itemId: "9e6950c6-70b7-4121-acb7-f4a348826585",
          itemTitle: "When should the project be carried out?",
          itemType: "Radio",
          value: "eae19f44-81c0-46d8-8bcd-831f99cff499",
          displayValue: "In 2-3 months",
          source: "transcript",
          photoFilename: null,
          evidence: [tRef(transcript2, 315, spk)],
          confidence: 0.95,
          createdAt: "2026-11-28T09:28:08.000Z",
        },
      ],
      overrides: [
        {
          id: 601,
          itemId: "a2aa5384-bca5-49f5-8528-3055955fa440",
          itemTitle: "How far is the heat pump's location from neighbouring buildings?",
          itemType: "Radio",
          value: "47566c1b-17c6-4817-9bdc-70113588cc01",
          displayValue: "5-10 m",
          previousValue: "0fd29168-7a9e-402f-ad51-bdda3d772d14",
          previousDisplayValue: "10-20 m (homeowner guess)",
          note: "Verified 7.40 m laser measurement (5–10 m bracket); supersedes Mr. Fischer's 10–12 m guess.",
          createdBy: "anna",
          createdAt: "2026-11-28T10:12:40.000Z",
        },
        {
          id: 602,
          itemId: "9e18fc3f-02f8-4064-bc94-9179ee9393de",
          itemTitle: "Meter cabinet replacement",
          itemType: "Radio",
          value: "bdde3552-a080-4c8b-a9b9-3a5f892b9e06",
          displayValue: "No",
          previousValue: "bdde3552-a080-4c8b-a9b9-3a5f892b9e06",
          previousDisplayValue: "No (AI 95%)",
          note: "Planner confirmed existing 2000 cabinet meets requirements; only smart meter swap needed.",
          createdBy: "anna",
          createdAt: "2026-11-28T10:15:10.000Z",
        },
      ],
      flagResolutions: [
        {
          flagId: "flag-oil-tank-oil_boiler.jpg",
          note: "Added €2,400 certified oil tank disposal package to Offer #REO-2026-419.",
          createdBy: "anna",
          createdAt: "2026-11-28T10:16:02.000Z",
        },
        {
          flagId: "flag-solar-thermal-solar_thermal.jpg",
          note: "Homeowner confirmed removal; dismantling labor (€650) added to BOM.",
          createdBy: "anna",
          createdAt: "2026-11-28T10:17:19.000Z",
        },
      ],
      photos: Object.keys(photos).map((filename, idx) => ({
        id: `demo-ph-f-${idx}`,
        filename,
        mime: "image/jpeg",
        sizeBytes: 28000 + idx * 1900,
        createdAt: `2026-11-28T09:${10 + idx}:00.000Z`,
        analyzed: true,
      })),
      jobs: [
        { id: "j-301", kind: "extract_transcript", status: "done", attempts: 1, lastError: null, photoId: null, createdAt: "2026-11-28T09:30:10.000Z", updatedAt: "2026-11-28T09:30:14.000Z" },
      ],
      timeline: [
        {
          id: "ev-fis-5",
          at: "2026-11-28T10:17:19.000Z",
          kind: "flag_resolved",
          actor: "anna",
          actorKind: "human",
          title: 'Resolved flag "Existing 9 m² solar thermal collectors"',
          detail: "Homeowner confirmed removal; dismantling labor (€650) added to BOM.",
          flagId: "flag-solar-thermal-solar_thermal.jpg",
          photoFilename: "solar_thermal.jpg",
        },
        {
          id: "ev-fis-4",
          at: "2026-11-28T10:16:02.000Z",
          kind: "flag_resolved",
          actor: "anna",
          actorKind: "human",
          title: 'Resolved flag "Oil boiler & basement tanks disposal"',
          detail: "Added €2,400 certified oil tank disposal package to Offer #REO-2026-419.",
          flagId: "flag-oil-tank-oil_boiler.jpg",
          photoFilename: "oil_boiler.jpg",
        },
        {
          id: "ev-fis-3",
          at: "2026-11-28T10:12:40.000Z",
          kind: "item_overridden",
          actor: "anna",
          actorKind: "human",
          title: 'Verified "Heat pump distance to neighbouring buildings"',
          detail: "Verified 7.40 m laser measurement (5–10 m bracket); supersedes Mr. Fischer's 10–12 m guess.",
          itemId: "a2aa5384-bca5-49f5-8528-3055955fa440",
          beforeDisplay: "10-20 m (#200 guess)",
          afterDisplay: "5-10 m (7.40 m laser)",
        },
        {
          id: "ev-fis-2",
          at: "2026-11-28T09:30:14.000Z",
          kind: "job_completed",
          actor: "Copilot Pipeline",
          actorKind: "system",
          title: "Extraction completed — Ready for Quote (0 HIGH flags)",
          detail: "Modern 2000 cabinet + closed HAK verified. 2 medium add-on flags raised for planner review.",
        },
        {
          id: "ev-fis-1",
          at: "2026-11-28T09:00:00.000Z",
          kind: "visit_created",
          actor: "ben",
          actorKind: "human",
          title: "On-site visit completed (Kleinmachnow)",
          detail: "28m 35s transcript (334 segments) + 10 site photos.",
        },
      ],
    },
    snapshots: [
      {
        snapshot_id: "snap-fischer-2",
        trigger: "override_applied",
        recorded_at: "2026-11-28T10:17:19.000Z",
        completion_rate: visit.summary.completionRate,
        high_flags_count: 0,
        ready_for_quote: 1,
        label: "Quote Ready · All flags resolved & measurements verified (Anna)",
      },
      {
        snapshot_id: "snap-fischer-1",
        trigger: "pipeline_completed",
        recorded_at: "2026-11-28T09:30:14.000Z",
        completion_rate: 0.52,
        high_flags_count: 0,
        ready_for_quote: 1,
        label: "Post-pipeline extraction (0 HIGH flags, 2 MEDIUM add-ons)",
      },
    ],
    photoUrls: Object.fromEntries(Object.keys(photos).map((f) => [f, `img/${f}`])),
  };
}

export function createInitialDemoDossiers() {
  return [buildBeckerDossier(), buildWagnerDossier(), buildFischerDossier()];
}

// Curated Becker fixture payload for 1-click "Seed Live Backend Visit"
export const BECKER_FIXTURE_SEED = {
  transcript: transcript1,
  photoFiles: ["cabinet.jpg", "glare.jpg", "meter.jpg", "tile.jpg", "roof.jpg", "scaff1.jpg", "boiler.jpg", "indoor.jpg", "hploc.jpg"],
};
