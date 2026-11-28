"""Field catalog: short, readable keys for the Reonic checklist.

The language models never see Reonic's UUIDs. They answer with short keys
("timeline") and option labels ("In 2-3 months"); plain code maps those back to
item and part IDs. Short keys keep prompts small, which matters for a 1.7B model
on a laptop CPU, and the same keys are used online (Gemini) and offline (distilled).

Each field records which source can answer it: the conversation, the photos, or both.
Some questions appear twice in the checklist (PV and heat pump grid registration);
one key then maps to several item IDs and all of them get the same answer.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

# key -> (item id prefixes, sources, short hint for the prompt)
FIELD_SPECS: dict[str, tuple[tuple[str, ...], str, str]] = {
    "system_size": (("6c27d96c",), "transcript", "desired PV system size"),
    "smart_energy": (("b5e75f13",), "transcript", "does the customer want smart energy management"),
    "timeline": (("9e6950c6",), "transcript", "when the project should be carried out"),
    "competing_offer": (("b9ff8b42",), "transcript", "has the customer already received a competitor's offer"),
    "other_wishes": (("3a610b58",), "transcript", "other customer wishes (battery, wallbox, budget, ...)"),
    "heritage_listed": (("e38f2040",), "transcript", "is the building listed / under heritage protection"),
    "ownership": (("f2e029d6",), "transcript", "does the customer own and live in the building"),
    "scaffolding_possible": (("bd6aa2b7",), "both", "can scaffolding be put up around the house"),
    "building_info": (("c492d8da",), "transcript", "other relevant information about the building"),
    "roof_pitch": (("faf31360",), "transcript", "roof pitch in degrees"),
    "tile_type": (("d9a11fbf",), "both", "roof tile type"),
    "meter_cabinet_replacement": (("9e18fc3f",), "both", "does the meter cabinet need replacing"),
    "meter_cabinet_number": (("adf45a2f",), "transcript", "the meter cabinet's number"),
    "hot_water": (("b4da743f",), "both", "how hot water is supplied (one fact per type)"),
    "solar_thermal": (("1de0a7b5",), "both", "is there a solar thermal system"),
    "hot_water_info": (("aeea755f",), "transcript", "anything else about the hot water supply"),
    "narrowest_passage": (("4de79312",), "transcript", "width/height of the narrowest door or passage to the boiler room"),
    "boiler_room_notes": (("f2efc498",), "transcript", "other notes about the boiler room / current heating"),
    "neighbour_distance": (("a2aa5384",), "both", "distance from the heat pump location to neighbouring buildings"),
    "outdoor_area_info": (("ba7ef50f",), "transcript", "other notes about the heat pump outdoor area"),
    "date_of_birth": (("04111cdb", "6e3005da"), "transcript", "customer's date of birth"),
    "grid_fee_module": (("5b22bc4f", "493519fa"), "transcript", "reduced grid fees option (§ 14a EnWG)"),
    "control_box_connection": (("f44ea8c2", "562091a5"), "transcript", "connection to the control box"),
    "existing_pv": (("0c08e347",), "both", "is there an existing PV system (incl. balcony solar)"),
    "existing_pv_details": (("f730f804",), "transcript", "existing PV details: kWp, inverter, year installed"),
    "meter_number": (("02312763", "8d990f28"), "both", "electricity meter number"),
    "meter_location": (("28e68255", "56a5c6e3"), "transcript", "where the electricity meter is"),
    "merged_meter_numbers": (("4e92c68d",), "transcript", "both meter numbers if meters are merged"),
    "property_type": (("95a7efc3",), "both", "property type"),
    "meters_merge": (("bbb6898c",), "both", "do meters need merging"),
    "meter_change": (("c72e7218",), "transcript", "is a meter change needed"),
    "apply_meter": (("3f99f655",), "transcript", "should a (heat pump) meter be applied for"),
}

TRANSCRIPT_WINS = {"neighbour_distance", "property_type", "scaffolding_possible"}

# Photo slots the vision step may assign a photo to: key -> (item prefix, part index, description)
SLOT_SPECS: dict[str, tuple[str, int, str]] = {
    "scaffolding_area": ("b3d365c5", 0, "area where scaffolding would stand"),
    "roof_to_cover": ("1aa2942f", 0, "roof surface to cover with PV"),
    "roof_not_to_cover": ("1aa2942f", 1, "roof surface NOT to cover (flat, shaded, small)"),
    "roof_tile": ("8386b490", 0, "close-up of a roof tile"),
    "meter_cabinet": ("9b1143a1", 0, "open meter cabinet"),
    "solar_thermal": ("4a8e978c", 0, "solar thermal collectors from outside"),
    "heating_system": ("1c1070c9", 0, "current heating system / boiler / hot water tank"),
    "heating_nameplate": ("1c1070c9", 1, "nameplate of the current heating system"),
    "hp_indoor_location": ("7715652d", 0, "location for the heat pump indoor unit"),
    "wall_penetration_inside": ("409f7ad8", 0, "planned wall penetration, inside"),
    "hp_outdoor_location": ("aaa8f15f", 0, "location for the heat pump outdoor unit"),
    "wall_penetration_outside": ("5dd345d5", 0, "planned wall penetration, outside"),
    "meter_180": ("2541a74d", 0, "meter showing 1.8.0 reading and meter number"),
    "meter_280": ("05b94107", 0, "meter showing 2.8.0 (feed-in) reading"),
    "service_connection_box": ("2dd18f63", 0, "service connection box (house connection box, HAK)"),
    "power_of_attorney": ("c53e0089", 0, "power of attorney document"),
}
# slots whose photo should also fill a second, identical item in another block
SLOT_MIRRORS = {"2541a74d": ("8725cdfd",), "c53e0089": ("ddae4772",)}
PHOTO_QUALITY_ITEMS = ("148134d0", "025b3032")

CHECKLIST_PATH = Path(__file__).resolve().parents[2] / "fixtures" / "reonic" / "checklist" / "checklist.example.en.json"


@dataclass
class Item:
    id: str
    type: str
    title: str
    required: bool
    block: str
    segment: str
    parts: list[dict] = field(default_factory=list)   # [{"id", "text"}]
    description: str = ""


@dataclass
class Field:
    key: str
    item_ids: list[str]
    type: str                      # Radio | Checkbox | Freetext
    title: str
    options: list[str]             # option labels (empty for Freetext)
    part_ids: dict[str, str]       # label -> part id (first item)
    source: str
    hint: str


@dataclass
class Slot:
    key: str
    item_id: str
    part_id: str
    title: str
    description: str


@dataclass
class Catalog:
    raw: dict
    items: dict[str, Item]
    fields: dict[str, Field]
    slots: dict[str, Slot]
    item_to_field: dict[str, str]

    def part_text(self, item_id: str, part_id: str) -> str:
        for p in self.items[item_id].parts:
            if p["id"] == part_id:
                return p.get("text") or ""
        return ""

    def mirror_part(self, item_id: str, label: str) -> str | None:
        for p in self.items[item_id].parts:
            if (p.get("text") or "").lower() == label.lower():
                return p["id"]
        return None


def _resolve(prefix: str, items: dict[str, Item]) -> str:
    hits = [i for i in items if i.startswith(prefix)]
    if len(hits) != 1:
        raise ValueError(f"item prefix {prefix} matches {len(hits)} items")
    return hits[0]


def load_catalog(path: str | Path | None = None) -> Catalog:
    raw = json.loads(Path(path or CHECKLIST_PATH).read_text(encoding="utf-8"))
    items: dict[str, Item] = {}
    for b in raw["blocks"]:
        for s in b["segments"]:
            for it in s["items"]:
                items[it["id"]] = Item(it["id"], it["type"], it.get("title", ""), bool(it.get("required")),
                                       b["name"], s["name"], list(it.get("parts") or []), it.get("description") or "")
    fields: dict[str, Field] = {}
    item_to_field: dict[str, str] = {}
    for key, (prefixes, source, hint) in FIELD_SPECS.items():
        ids = [_resolve(p, items) for p in prefixes]
        first = items[ids[0]]
        opts = [p.get("text") or "" for p in first.parts]
        fields[key] = Field(key, ids, first.type, first.title, opts,
                            {p.get("text") or "": p["id"] for p in first.parts}, source, hint)
        for i in ids:
            item_to_field[i] = key
    slots: dict[str, Slot] = {}
    for key, (prefix, part_idx, desc) in SLOT_SPECS.items():
        iid = _resolve(prefix, items)
        part = items[iid].parts[part_idx]
        slots[key] = Slot(key, iid, part["id"], items[iid].title, desc)
    return Catalog(raw, items, fields, slots, item_to_field)


@lru_cache(maxsize=1)
def catalog() -> Catalog:
    return load_catalog()


def resolve_mirror(prefix: str) -> str:
    return _resolve(prefix, catalog().items)
