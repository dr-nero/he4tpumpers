"""Prompts. TRANSCRIPT_SYSTEM is also the distil `task_description`: the distilled
model is trained on exactly this text, so online (Gemini) and offline (local model)
get the same instructions and the same output format. Change it only together with
a new distil dataset.
"""

from __future__ import annotations

import json

from ..fields import catalog

HAZARDS = [
    "possible_asbestos_roof", "outdated_meter_cabinet_screw_fuses", "outdated_meter_cabinet_no_space",
    "low_main_fuse_3x35a", "no_hot_water_tank_new_tank_needed", "neighbor_too_close_noise_risk",
    "possible_heritage_listed_building", "scaffolding_obstructed", "heavy_tree_shading",
    "damaged_roof_tiles", "oil_tank_removal_needed", "tight_boiler_room_space", "existing_wallbox",
]
QUALITY_ISSUES = ["blurry", "glare_reflection", "finger_or_obstruction", "too_dark", "overexposed", "cut_off"]


def _field_lines(source_filter: tuple[str, ...]) -> str:
    lines = []
    for f in catalog().fields.values():
        if f.source not in source_filter:
            continue
        if f.options:
            opts = " | ".join(f.options)
            lines.append(f"- {f.key}: {f.hint} [{opts}]")
        else:
            lines.append(f"- {f.key}: {f.hint} (short text)")
    return "\n".join(lines)


def transcript_system_prompt() -> str:
    return f"""You read part of a conversation recorded during a home visit by an energy consultant (solar PV, battery, heat pump). Speakers are labelled generically (Speaker 1, Speaker 2, ...): the consultant asks, the homeowner answers. A segment may also be a short voice note the consultant dictated. Extract the facts that answer these checklist fields.

Fields (key: meaning [allowed values]):
{_field_lines(("transcript", "both"))}

Rules:
1. Extract a fact only if it is stated or clearly confirmed in these segments. Never guess. Small talk gives no facts. A question without an answer is not a fact.
2. For fields with allowed values, value must be exactly one allowed value. Map a spoken answer to an allowed value only when it is unambiguous ("in two or three months" -> "In 2-3 months", "as much as fits" -> "As much as possible"). For hot_water output one fact per supply type mentioned.
3. For short-text fields, value is a short answer (at most 15 words) using the speakers' facts, e.g. "Door 71 cm wide, beam at 185 cm". Record only what a planner needs for the offer and what directly answers that field. At most one fact per short-text field: combine related details. Never record energy use, prices, savings, opinions or sales talk. Write meter numbers exactly, without spaces.
4. segment is the number in square brackets of the segment that states the fact. quote is copied word for word from that segment, 3 to 20 words.
5. If a speaker corrects an earlier statement in these segments, output only the corrected fact.
Output only JSON: {{"facts": [{{"field": "timeline", "value": "In 2-3 months", "segment": 12, "quote": "Ideally in two or three months"}}]}}. If there are no facts, output {{"facts": []}}."""


def format_window(segments: list[tuple[int, dict]]) -> str:
    """User message: numbered segments. `segments` is [(global_index, segment_dict)]."""
    return "\n".join(f"[{i}] {s.get('speaker', 'Speaker')}: {s.get('text', '').strip()}" for i, s in segments)


TRANSCRIPT_SCHEMA = {
    "type": "object",
    "properties": {
        "facts": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "field": {"type": "string"},
                    "value": {"type": "string"},
                    "segment": {"type": "integer"},
                    "quote": {"type": "string"},
                },
                "required": ["field", "value", "segment", "quote"],
            },
        }
    },
    "required": ["facts"],
}


def photo_prompt() -> str:
    c = catalog()
    slots = "\n".join(f"- {s.key}: {s.description}" for s in c.slots.values())
    tile_options = "\n".join((
        "- Beaver tail: small, thin, flat tiles with a rounded or pointed lower edge, laid in overlapping courses.",
        "- Flat tile: flat rectangular tiles without a pronounced wave or curved profile.",
        "- Pantile: curved S-shaped clay tiles with alternating ridges and channels.",
        "- Frankfurt pan tile: large interlocking concrete tiles with a broad wave and side channels.",
        "- Other: a clearly visible roof covering that does not match the options above.",
    ))
    return f"""You are checking one photo taken during a home visit for a solar PV / heat pump offer.

Report a fact only when it is clearly visible in this photo. Never infer property type,
distances or ownership from a photo.

1. slot: which checklist photo slot this photo belongs to. For roof photos, use roof_to_cover
by default. Use roof_not_to_cover only for a clearly different roof face that is shaded,
belongs to a garage, or already has PV. Use heating_nameplate only for a close-up of the
heating unit's type plate; use heating_system for a view of the whole unit. Otherwise choose:
{slots}
   or "none" if it fits no slot.
2. quality_issues: any of {json.dumps(QUALITY_ISSUES)} that make the photo hard to use (empty list if fine).
3. hazards: any of {json.dumps(HAZARDS)} that are clearly visible. possible_asbestos_roof = weathered corrugated fibre-cement roof sheets. outdated_meter_cabinet_screw_fuses = old cabinet with a wooden board or screw-in (Diazed) fuses. outdated_meter_cabinet_no_space = no free meter field. low_main_fuse_3x35a = service connection box fuses rated 35 A. no_hot_water_tank_new_tank_needed = combi boiler or instantaneous heater without a storage tank.
4. facts: checklist answers this photo clearly shows, as [{{"field", "value"}}], using only these fields:
{_field_lines(("both",))}
   Values for fields with allowed values must be exactly one allowed value. For hot_water,
   report "Hot water storage tank" only when a separate storage cylinder is visible, not
   from a boiler alone. For solar_thermal, report "Yes" only for visible solar thermal
   collectors (tubes or flat collectors with pipes); PV panels are not solar thermal.
   For tile_type, choose the closest visible option using these one-line descriptions:
{tile_options}
   meter_number only if the number is fully readable.
5. caption: one short sentence describing what the photo shows (mention cabinet age, fuse type, tile type, tank, etc.).
6. confidence: 0 to 1 for the slot.
Output only JSON with keys slot, quality_issues, hazards, facts, caption, confidence."""


PHOTO_SCHEMA = {
    "type": "object",
    "properties": {
        "slot": {"type": "string"},
        "quality_issues": {"type": "array", "items": {"type": "string"}},
        "hazards": {"type": "array", "items": {"type": "string"}},
        "facts": {"type": "array", "items": {"type": "object", "properties": {
            "field": {"type": "string"}, "value": {"type": "string"}}, "required": ["field", "value"]}},
        "caption": {"type": "string"},
        "confidence": {"type": "number"},
    },
    "required": ["slot", "quality_issues", "hazards", "facts", "caption", "confidence"],
}
