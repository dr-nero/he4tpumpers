"""Step 1: one photo -> slot, quality issues, hazards, facts (Gemini vision online).

Offline the photo is stored and marked "pending"; it is analysed on the next sync.
The model's answer is validated like transcript facts: unknown slots, hazards,
fields or options are dropped.
"""

from __future__ import annotations

import logging

from ..fields import catalog
from ..llm.base import LlmClient
from ..llm.gemini import is_network_error
from .prompts import HAZARDS, PHOTO_SCHEMA, QUALITY_ISSUES, photo_prompt
from .transcript import match_option

log = logging.getLogger("copilot.photos")


def pending_analysis(file: str) -> dict:
    return {"file": file, "status": "pending", "qualityOk": True, "qualityIssues": [], "assignedItemId": None,
            "assignedPartId": None, "detectedCategory": "pending", "observations": [], "hazardsDetected": [],
            "confidence": 0.0, "facts": []}


def validate_photo(file: str, res: dict) -> dict:
    c = catalog()
    slot = c.slots.get(str(res.get("slot", "")))
    issues = [q for q in res.get("quality_issues") or [] if q in QUALITY_ISSUES]
    hazards = [h for h in res.get("hazards") or [] if h in HAZARDS]
    facts = []
    for f in res.get("facts") or []:
        if not isinstance(f, dict):
            continue
        key = str(f.get("field", ""))
        fdef = c.fields.get(key)
        if fdef is None or fdef.source != "both":
            continue
        v = match_option(key, str(f.get("value", "")))
        if v is not None:
            facts.append({"field": key, "value": v})
    try:
        conf = float(res.get("confidence", 0.5))
    except (TypeError, ValueError):
        conf = 0.5
    return {
        "file": file, "status": "analyzed", "qualityOk": not issues, "qualityIssues": issues,
        "assignedItemId": slot.item_id if slot else None, "assignedPartId": slot.part_id if slot else None,
        "detectedCategory": slot.key if slot else "none",
        "observations": [str(res.get("caption", ""))[:300]] if res.get("caption") else [],
        "hazardsDetected": hazards, "confidence": max(0.0, min(1.0, conf)), "facts": facts,
    }


async def analyze_photo(llm: LlmClient, file: str, mime: str, data: bytes, *,
                        queue_on_network_error: bool = False) -> dict:
    try:
        res = await llm.generate_json(system=photo_prompt(), user=f"Photo file name: {file}",
                                      schema=PHOTO_SCHEMA, image=(mime, data))
    except Exception as e:  # noqa: BLE001
        log.warning("photo %s failed: %s", file, e)
        out = pending_analysis(file)
        if queue_on_network_error and is_network_error(e):
            out["networkError"] = True
            return out
        out["status"] = "failed"
        out["observations"] = [f"analysis failed: {type(e).__name__}"]
        return out
    return validate_photo(file, res)
