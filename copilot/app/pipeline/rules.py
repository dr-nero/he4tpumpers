"""Step 4: plain-code rules that raise flags for the planner, each with a cost impact.

High = can change the price after the contract is signed (the business pain Reonic
named): asbestos roof, outdated meter cabinet, unknown main fuse / service connection.
Ready for quote = no open high flags. Flags are computed on read, never stored, so
a correction or a new photo updates them immediately.
"""

from __future__ import annotations

import re

from ..fields import catalog

SPEC = {
    # id: (level, category, title, recommended action)
    "asbestos": ("high", "hazard", "Possible asbestos roof (corrugated fibre-cement)",
                 "Asbestos survey before quoting; roof work needs a licensed contractor and changes the price."),
    "meter_cabinet": ("high", "overlooked", "Meter cabinet likely needs replacement",
                      "Price a new meter cabinet into the offer (old screw fuses / wooden board / no free meter space)."),
    "service_connection": ("high", "missing_info", "No photo of the service connection box (HAK): main fuse unknown",
                           "Ask the homeowner for a photo of the house connection box and main fuse rating before quoting."),
    "main_fuse": ("medium", "overlooked", "Low main fuse (3x35 A) for heat pump + wallbox",
                  "Check the main fuse with the grid operator; an upgrade may be needed."),
    "no_tank": ("medium", "overlooked", "No hot water tank: heat pump needs a new storage tank",
                "Add a hot water storage tank to the offer."),
    "neighbour": ("medium", "regulation", "Heat pump location closer than 5 m to neighbours (noise)",
                  "Check noise limits (TA Lärm) and consider another location or a quieter unit."),
    "heritage": ("medium", "regulation", "Listed building (heritage protection)",
                 "PV and outdoor unit may need a heritage permit; check before quoting."),
    "scaffolding": ("medium", "overlooked", "Scaffolding may not be possible",
                    "Plan an alternative (e.g. aerial platform) and price it in."),
    "passage": ("medium", "overlooked", "Narrow passage for the heat pump indoor unit",
                "Check the indoor unit's transport dimensions against the narrowest door or beam."),
    "oil_tank": ("medium", "overlooked", "Old oil tanks must be removed", "Price oil tank removal and cleaning."),
    "damaged_tiles": ("medium", "overlooked", "Damaged roof tiles", "Repair or replace tiles before mounting PV."),
    "shading": ("low", "overlooked", "Heavy tree shading on a roof face", "Account for shading in the yield estimate."),
    "existing_pv": ("low", "overlooked", "Existing PV system on site", "Plan around the existing system and meters."),
    "meter_unsure": ("medium", "missing_info", "Meter cabinet condition unclear", "Get a clear photo of the open meter cabinet."),
}

ASBESTOS_WORDS = re.compile(r"asbestos|eternit|fibre[- ]?cement|fiber[- ]?cement|corrugated", re.I)
NEGATED = re.compile(r"\b(no|not|without|free of|never)\b[^.?!]{0,30}(asbestos|eternit)|asbestos[- ]free", re.I)


def _flag(fid: str, evidence: list, related: list[str], text: str, resolved: dict) -> dict:
    level, cat, title, action = SPEC[fid]
    note = resolved.get(fid)
    return {"id": fid, "level": level, "category": cat, "title": title, "text": text, "relatedItemIds": related,
            "evidence": evidence, "recommendedAction": action, "resolved": note is not None,
            "resolutionNote": note}


def evaluate(items: dict[str, dict], photos: dict[str, dict], transcript_facts: list[dict],
             segments: list[dict], resolved: dict[str, str]) -> list[dict]:
    c = catalog()
    f = c.fields
    analyzed = [p for p in photos.values() if p.get("status") == "analyzed"]

    def item(key):
        return items[f[key].item_ids[0]]

    def disp(key):
        return item(key).get("displayValue")

    def photo_ev(hazard):
        return [{"type": "photo", "file": p["file"], "caption": (p.get("observations") or [""])[0]}
                for p in analyzed if hazard in p.get("hazardsDetected", [])]

    flags: list[dict] = []

    # asbestos: photo hazard or the words in the conversation
    ev = photo_ev("possible_asbestos_roof")
    for i, s in enumerate(segments):
        txt = s.get("text", "")
        if ASBESTOS_WORDS.search(txt) and not NEGATED.search(txt):
            ev.append({"type": "transcript", "segmentIndex": i, "timeSeconds": s.get("timeSeconds") or 0,
                       "speaker": s.get("speaker", ""), "quote": s["text"][:160]})
            break
    if ev:
        flags.append(_flag("asbestos", ev, [c.slots["roof_to_cover"].item_id],
                           "Weathered corrugated fibre-cement roof sheets may contain asbestos. Always flag.", resolved))

    # meter cabinet
    mc = item("meter_cabinet_replacement")
    ev = photo_ev("outdated_meter_cabinet_screw_fuses") + photo_ev("outdated_meter_cabinet_no_space")
    if ev or disp("meter_cabinet_replacement") == "Yes":
        flags.append(_flag("meter_cabinet", ev or mc["evidence"], [mc["itemId"]],
                           "Old meter cabinet (screw-in fuses, wooden board or no free meter space): replacement is "
                           "usually required before PV or a heat pump can be connected.", resolved))
    elif disp("meter_cabinet_replacement") == "Not sure":
        flags.append(_flag("meter_unsure", mc["evidence"], [mc["itemId"]],
                           "The consultant was not sure whether the meter cabinet must be replaced.", resolved))

    # service connection box photo
    hak = items[c.slots["service_connection_box"].item_id]
    if hak["status"] != "filled" and not any(p.get("status") == "pending" for p in photos.values()):
        flags.append(_flag("service_connection", [], [hak["itemId"]],
                           "No photo of the service connection box (house connection box / HAK). The main fuse rating "
                           "decides whether a heat pump and wallbox can be connected.", resolved))
    ev = photo_ev("low_main_fuse_3x35a")
    if ev:
        flags.append(_flag("main_fuse", ev, [hak["itemId"]],
                           "Service connection fused at 3x35 A; heat pump plus wallbox may exceed it.", resolved))

    # hot water: no tank -> new tank
    hw = item("hot_water")
    vals = hw.get("displayValue") or []
    if photo_ev("no_hot_water_tank_new_tank_needed") or (vals and "Hot water storage tank" not in vals):
        flags.append(_flag("no_tank", photo_ev("no_hot_water_tank_new_tank_needed") or hw["evidence"], [hw["itemId"]],
                           "Hot water comes from a combi boiler or instantaneous heater; a heat pump usually needs a "
                           "new hot water storage tank.", resolved))

    if photo_ev("neighbor_too_close_noise_risk") or disp("neighbour_distance") == "< 5 m":
        it = item("neighbour_distance")
        flags.append(_flag("neighbour", photo_ev("neighbor_too_close_noise_risk") or it["evidence"], [it["itemId"]],
                           "The planned outdoor unit is less than 5 m from a neighbouring building.", resolved))
    if disp("heritage_listed") == "Yes" or photo_ev("possible_heritage_listed_building"):
        it = item("heritage_listed")
        flags.append(_flag("heritage", it["evidence"] or photo_ev("possible_heritage_listed_building"),
                           [it["itemId"]], "The building is (possibly) listed: heritage rules apply.", resolved))
    if disp("scaffolding_possible") == "No" or photo_ev("scaffolding_obstructed"):
        it = item("scaffolding_possible")
        flags.append(_flag("scaffolding", it["evidence"] or photo_ev("scaffolding_obstructed"), [it["itemId"]],
                           "Scaffolding area is blocked or scaffolding was ruled out.", resolved))
    passage = item("narrowest_passage")
    widths = [int(x) for x in re.findall(r"(\d{2,3})\s*cm", str(passage.get("value") or ""))]
    if (widths and min(widths) < 80) or photo_ev("tight_boiler_room_space"):
        flags.append(_flag("passage", passage["evidence"] or photo_ev("tight_boiler_room_space"), [passage["itemId"]],
                           f"Narrowest passage: {passage.get('value') or 'tight boiler room'}.", resolved))
    for fid, hz in (("oil_tank", "oil_tank_removal_needed"), ("damaged_tiles", "damaged_roof_tiles"),
                    ("shading", "heavy_tree_shading")):
        ev = photo_ev(hz)
        if ev:
            flags.append(_flag(fid, ev, [], SPEC[fid][2] + ".", resolved))
    if disp("existing_pv") == "Yes":
        it = item("existing_pv")
        flags.append(_flag("existing_pv", it["evidence"], [it["itemId"]],
                           "An existing PV system changes the system design and metering.", resolved))

    # conflicts between photo and conversation
    for it in items.values():
        if it["status"] == "conflict":
            flags.append({"id": f"conflict:{it['itemId']}", "level": "medium", "category": "conflict",
                          "title": f"Conflict: {it['title']}", "text": it.get("note", ""),
                          "relatedItemIds": [it["itemId"]], "evidence": it["evidence"],
                          "recommendedAction": "Check on site or ask the homeowner; correct the field.",
                          "resolved": f"conflict:{it['itemId']}" in resolved,
                          "resolutionNote": resolved.get(f"conflict:{it['itemId']}")})

    # photo quality, one flag per photo
    for p in analyzed:
        if p.get("qualityIssues"):
            fid = f"quality:{p['file']}"
            flags.append({"id": fid, "level": "low", "category": "photo_quality",
                          "title": "Photo quality: " + ", ".join(q.replace("_", " ") for q in p["qualityIssues"]),
                          "text": f"{p['file']} has {', '.join(p['qualityIssues'])}; retake it if it matters "
                                  "(e.g. a cut-off meter number or glare on the display).",
                          "relatedItemIds": [p["assignedItemId"]] if p.get("assignedItemId") else [],
                          "evidence": [{"type": "photo", "file": p["file"], "caption": (p.get("observations") or [""])[0]}],
                          "recommendedAction": "Retake the photo.", "resolved": fid in resolved,
                          "resolutionNote": resolved.get(fid)})

    # required information still missing (one summary flag)
    missing = [it["title"] for it in items.values()
               if it["status"] == "missing" and it.get("required") and it["itemType"] not in ("Image",)]
    if missing:
        flags.append({"id": "missing_required", "level": "low", "category": "missing_info",
                      "title": f"{len(missing)} required answers missing",
                      "text": "Not covered in the visit: " + "; ".join(missing[:8]) + ("…" if len(missing) > 8 else ""),
                      "relatedItemIds": [it["itemId"] for it in items.values()
                                         if it["status"] == "missing" and it.get("required")][:20],
                      "evidence": [], "recommendedAction": "Ask the homeowner (one message) before quoting.",
                      "resolved": "missing_required" in resolved, "resolutionNote": resolved.get("missing_required")})

    order = {"high": 0, "medium": 1, "low": 2}
    flags.sort(key=lambda x: (x["resolved"], order[x["level"]]))
    return flags
