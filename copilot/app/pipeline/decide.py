"""Step 3: plain code turns facts and photo analyses into the filled checklist.

The LLM never decides a status. Rules here:
- No evidence -> "missing". Signatures -> "needs_human" (a person signs).
- Photo and conversation agree -> "filled" with both as evidence.
- They disagree -> "conflict"; the value follows the photo (CONTEXT.md: a photo usually
  beats a spoken guess) and the note quotes both sides.
- The homeowner changes their answer during the visit -> the latest answer wins, noted.
- A user correction is an override and always wins.
Output follows the team's shared contract (shared/contract.types.ts).
"""

from __future__ import annotations

from collections import Counter

from ..fields import PHOTO_QUALITY_ITEMS, SLOT_MIRRORS, TRANSCRIPT_WINS, catalog, resolve_mirror

QUALITY_OPTIONS = {
    "glare_reflection": "No distracting reflections",
    "too_dark": "Correct brightness (adjust the brightness settings)",
    "overexposed": "Correct brightness (adjust the brightness settings)",
    "finger_or_obstruction": "No fingers, shadows or other objects in the picture",
}


def _t_evidence(f: dict) -> dict:
    if f.get("source") == "voice_note":
        return {"type": "voice_note", "file": f.get("file") or "voice-note", "quote": f["quote"]}
    return {"type": "transcript", "segmentIndex": f["segment"], "timeSeconds": f.get("time_seconds") or 0,
            "speaker": f.get("speaker", ""), "quote": f["quote"]}


def _p_evidence(p: dict) -> dict:
    return {"type": "photo", "file": p["file"], "caption": (p.get("observations") or [""])[0]}


def _label_to_part(item_id: str, label: str) -> str | None:
    return catalog().mirror_part(item_id, label)


def decide(transcript_facts: list[dict], photos: dict[str, dict], overrides: dict[str, dict]) -> dict:
    c = catalog()
    analyzed = {k: p for k, p in photos.items() if p.get("status") == "analyzed"}
    pending = [k for k, p in photos.items() if p.get("status") in ("pending", "failed")]

    t_by_field: dict[str, list[dict]] = {}
    for f in transcript_facts:
        t_by_field.setdefault(f["field"], []).append(f)
    p_by_field: dict[str, list[tuple[str, dict]]] = {}
    for p in analyzed.values():
        for f in p.get("facts", []):
            p_by_field.setdefault(f["field"], []).append((f["value"], p))

    items: dict[str, dict] = {}
    for iid, it in c.items.items():
        if it.type in ("Title", "Description"):
            continue
        base = {"itemId": iid, "itemType": it.type, "title": it.title, "value": None, "displayValue": None,
                "status": "missing", "confidence": 0.0, "evidence": [], "block": it.block, "segment": it.segment,
                "required": it.required, "options": [{"id": p["id"], "text": p.get("text") or ""} for p in it.parts]}
        if it.type == "Signature":
            base["status"] = "needs_human"
            base["note"] = "A person signs this."
        elif it.type == "Image":
            _decide_image(base, it, analyzed, pending)
        elif any(iid.startswith(q) for q in PHOTO_QUALITY_ITEMS):
            _decide_quality(base, analyzed)
        elif iid in c.item_to_field:
            key = c.item_to_field[iid]
            _decide_field(base, c.fields[key], t_by_field.get(key, []), p_by_field.get(key, []))
        ov = overrides.get(iid)
        if ov is not None:
            base["value"] = ov.get("value")
            base["displayValue"] = _display(base, ov.get("value"))
            base["status"] = "filled" if ov.get("value") not in (None, "", [], {}) else "missing"
            base["confidence"] = 1.0
            base["userOverridden"] = True
            base["note"] = ("Corrected by the user. " + (ov.get("note") or "")).strip()
        items[iid] = base
    return items


def _display(base: dict, value):
    opts = {o["id"]: o["text"] for o in base.get("options", [])}
    if isinstance(value, str) and value in opts:
        return opts[value]
    if isinstance(value, list):
        return [opts.get(v, v) for v in value]
    return value


def _decide_image(base: dict, it, analyzed: dict, pending: list[str]) -> None:
    mirrored_from = [src for src, mirrors in SLOT_MIRRORS.items()
                     if any(it.id.startswith(m) for m in mirrors)]
    targets = {it.id} | {resolve_mirror(src) for src in mirrored_from}
    value = {p["id"]: [] for p in it.parts}
    ev = []
    for p in analyzed.values():
        if p.get("assignedItemId") in targets:
            part = p.get("assignedPartId") if p.get("assignedItemId") == it.id else (it.parts[0]["id"] if it.parts else None)
            if part in value:
                value[part].append(p["file"])
                ev.append(_p_evidence(p))
    base["value"] = value
    base["displayValue"] = value
    if ev:
        base["status"] = "filled"
        base["confidence"] = round(min(p.get("confidence", 0.8) for p in analyzed.values()
                                       if p["file"] in {e["file"] for e in ev}), 2)
        base["evidence"] = ev
    elif pending:
        base["note"] = f"{len(pending)} photo(s) waiting for analysis (offline). Sync when back online."


def _decide_quality(base: dict, analyzed: dict) -> None:
    if not analyzed:
        return
    issues = {q for p in analyzed.values() for q in p.get("qualityIssues", [])}
    ticked = []
    for o in base["options"]:
        bad = [q for q, label in QUALITY_OPTIONS.items() if label == o["text"] and q in issues]
        if o["text"].startswith("Important areas"):
            continue  # needs a person: can't be judged photo by photo
        if not bad:
            ticked.append(o["id"])
    base["value"] = ticked
    base["displayValue"] = _display(base, ticked)
    base["status"] = "filled"
    base["confidence"] = 0.7
    base["evidence"] = [_p_evidence(p) for p in analyzed.values() if p.get("qualityIssues")]
    if issues:
        base["note"] = "Photo problems found: " + ", ".join(sorted(issues))


def _decide_field(base: dict, fdef, t_facts: list[dict], p_facts: list[tuple[str, dict]]) -> None:
    iid = base["itemId"]
    if fdef.type == "Radio":
        t_final = t_facts[-1]["value"] if t_facts else None
        t_distinct = list(dict.fromkeys(f["value"] for f in t_facts))
        if fdef.key in {"existing_pv", "solar_thermal"} and t_final:
            p_facts = [(value, photo) for value, photo in p_facts if value != "No"]
        p_final = Counter(v for v, _ in p_facts).most_common(1)[0][0] if p_facts else None
        ev = [_t_evidence(f) for f in t_facts[-2:]] + [_p_evidence(p) for _, p in p_facts[:2]]
        if fdef.key in {"existing_pv", "solar_thermal"}:
            if not t_final and p_final == "No":
                _set(base, iid, p_final, "filled", 0.6, ev)
                base["note"] = "From photo only"
                return
        if t_final and p_final:
            transcript_open = any(term in t_final.lower() for term in ("not sure", "unknown"))
            photo_definite = not any(term in p_final.lower() for term in ("not sure", "unknown"))
            if transcript_open and photo_definite:
                _set(base, iid, p_final, "filled", 0.8, ev)
                base["note"] = "Photo answered an open question."
            elif t_final == p_final:
                _set(base, iid, p_final, "filled", 0.95, ev)
            elif fdef.key in TRANSCRIPT_WINS:
                _set(base, iid, t_final, "filled", 0.8, ev)
                base["note"] = f"Photo suggests {p_final}; conversation used."
            elif fdef.key == "tile_type" and {t_final, p_final} <= {"Pantile", "Frankfurt pan tile"}:
                _set(base, iid, t_final, "filled", 0.85, ev)
            else:
                _set(base, iid, p_final, "conflict", 0.6, ev)
                base["note"] = (f"Conversation says \"{t_final}\" (segment {t_facts[-1]['segment']}), "
                                f"photo shows \"{p_final}\". Photo used; please confirm.")
        elif p_final:
            _set(base, iid, p_final, "filled", 0.8, ev)
        elif t_final:
            _set(base, iid, t_final, "filled", 0.7 if len(t_distinct) > 1 else 0.85, ev)
            if len(t_distinct) > 1:
                base["note"] = f"Answer changed during the visit: {' -> '.join(t_distinct)}. Latest used."
    elif fdef.type == "Checkbox":
        t_set = list(dict.fromkeys(f["value"] for f in t_facts))
        p_set = list(dict.fromkeys(v for v, _ in p_facts))
        ev = [_t_evidence(f) for f in t_facts[:3]] + [_p_evidence(p) for _, p in p_facts[:2]]
        if t_set and p_set and not set(t_set) & set(p_set):
            _set_multi(base, iid, p_set, "conflict", 0.6, ev)
            base["note"] = f"Conversation says {', '.join(t_set)}; photo shows {', '.join(p_set)}. Photo used; please confirm."
        elif t_set or p_set:
            merged = list(dict.fromkeys(p_set + t_set))
            _set_multi(base, iid, merged, "filled", 0.9 if (t_set and p_set) else 0.8, ev)
    else:  # Freetext
        texts = list(dict.fromkeys([f["value"] for f in t_facts] + [v for v, _ in p_facts]))
        if texts:
            base["value"] = "; ".join(texts[:3])
            base["displayValue"] = base["value"]
            base["status"] = "filled"
            base["confidence"] = 0.8
            base["evidence"] = [_t_evidence(f) for f in t_facts[:3]] + [_p_evidence(p) for _, p in p_facts[:2]]


def _set(base: dict, iid: str, label: str, status: str, conf: float, ev: list) -> None:
    part = _label_to_part(iid, label)
    if part is None:
        return
    base.update(value=part, displayValue=label, status=status, confidence=conf, evidence=ev)


def _set_multi(base: dict, iid: str, labels: list[str], status: str, conf: float, ev: list) -> None:
    parts = [p for p in (_label_to_part(iid, lbl) for lbl in labels) if p]
    if parts:
        base.update(value=parts, displayValue=labels, status=status, confidence=conf, evidence=ev)
