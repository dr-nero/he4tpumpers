"""Test doubles. Never used for real results.

- CatalogVision answers photo calls from fixtures/reonic/image_catalog.json (the team's
  human-verified photo labels). It lets the whole pipeline, UI and eval run without an
  API key, and gives an upper bound for the photo step. Enable with DEMO_VISION=true.
- KeywordTranscript is a tiny rule-based stand-in for the transcript model in unit tests.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

from ..fields import catalog

CATALOG = Path(__file__).resolve().parents[3] / "fixtures" / "reonic" / "image_catalog.json"

CATEGORY_FACTS = {
    "roof_tile_frankfurt_pan": [("tile_type", "Frankfurt pan tile")],
    "roof_tile_beaver_tail": [("tile_type", "Beaver tail")],
    "roof_tile_beaver_tail_damaged": [("tile_type", "Beaver tail")],
    "meter_cabinet_old_wood": [("meter_cabinet_replacement", "Yes")],
    "meter_cabinet_open": [("meter_cabinet_replacement", "Yes")],
    "meter_cabinet_two_meters_old": [("meter_cabinet_replacement", "Yes"), ("meters_merge", "Yes")],
    "meter_cabinet_hallway_small": [("meter_cabinet_replacement", "Yes")],
    "meter_cabinet_modern": [("meter_cabinet_replacement", "No")],
    "meter_cabinet_modern_spare": [("meter_cabinet_replacement", "No")],
    "heating_gas_boiler_with_tank": [("hot_water", "Hot water storage tank")],
    "heating_combi_boiler_no_tank": [("hot_water", "Instantaneous water heater")],
    "hot_water_instantaneous_heater": [("hot_water", "Instantaneous water heater")],
    "solar_thermal_outside": [("solar_thermal", "Yes")],
    "roof_surface_existing_pv": [("existing_pv", "Yes")],
    "hp_outdoor_close_neighbor": [("neighbour_distance", "< 5 m")],
    "scaffolding_area_blocked": [("scaffolding_possible", "No")],
    "scaffolding_area_clear": [("scaffolding_possible", "Yes")],
}


@lru_cache(maxsize=1)
def _catalog_by_file() -> dict[str, dict]:
    data = json.loads(CATALOG.read_text(encoding="utf-8"))
    return {i["file"]: i for i in data["images"]}


class CatalogVision:
    name = "demo-vision:image_catalog"
    supports_images = True

    async def generate_json(self, *, system: str, user: str, schema: dict | None = None,
                            image: tuple[str, bytes] | None = None) -> dict:
        m = re.search(r"file name: (\S+)", user)
        entry = _catalog_by_file().get(m.group(1) if m else "")
        if entry is None:
            return {"slot": "none", "quality_issues": [], "hazards": [], "facts": [],
                    "caption": "Unknown photo (not in the demo catalog).", "confidence": 0.0}
        slot = "none"
        for s in catalog().slots.values():
            if s.item_id == entry["suggestedItemId"] and s.part_id == entry["suggestedPartId"]:
                slot = s.key
        return {"slot": slot, "quality_issues": entry["qualityIssues"], "hazards": entry["hazards"],
                "facts": [{"field": f, "value": v} for f, v in CATEGORY_FACTS.get(entry["category"], [])],
                "caption": entry["summary"], "confidence": 0.9}


class KeywordTranscript:
    """Very small rule set; enough to exercise the pipeline in tests."""

    name = "keyword-fake"
    supports_images = False
    RULES = [
        (r"two or three months|2-3 months", "timeline", "In 2-3 months"),
        (r"as soon as possible|asap", "timeline", "As soon as possible"),
        (r"as much (solar )?as possible", "system_size", "As much as possible"),
        (r"smart energy management", "smart_energy", "Yes"),
        (r"no other offers|haven't (got|had) (any )?(other )?offers", "competing_offer", "No"),
        (r"instantaneous|under the sink", "hot_water", "Instantaneous water heater"),
        (r"hot water tank|storage tank|cylinder", "hot_water", "Hot water storage tank"),
        (r"listed building|heritage", "heritage_listed", "Yes"),
    ]

    async def generate_json(self, *, system: str, user: str, schema: dict | None = None,
                            image: tuple[str, bytes] | None = None) -> dict:
        facts = []
        for line in user.splitlines():
            m = re.match(r"^\[(\d+)\] [^:]+: (.*)$", line)
            if not m:
                continue
            seg, text = int(m.group(1)), m.group(2)
            for pat, field, value in self.RULES:
                hit = re.search(pat, text, re.I)
                if hit:
                    words = text.split()
                    facts.append({"field": field, "value": value, "segment": seg,
                                  "quote": " ".join(words[:20]) if len(words) >= 3 else text})
        return {"facts": facts}
