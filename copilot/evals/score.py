"""Python port of the team's evals/scorer.ts (same metrics, same weights), so numbers
from this app and from the TypeScript pipeline can be compared directly.

Extra metric: transcriptFieldAccuracy = value accuracy on the items only the
conversation can answer (where the text model, online or distilled, matters).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.fields import catalog  # noqa: E402


def _norm(a):
    return sorted(str(s).strip().lower() for s in a)


def values_match(exp: dict, act: dict | None) -> bool:
    if not act:
        return False
    t, v = exp["itemType"], act.get("value")
    if t == "Signature":
        return v is None and act.get("status") == "needs_human"
    if exp["expectedStatus"] == "missing":
        if t == "Image":
            if not isinstance(v, dict):
                return v is None
            return all(len(files) == 0 for files in v.values())
        return v is None or v == "" or (isinstance(v, list) and not v)
    if t == "Freetext":
        if not isinstance(v, str) or not v.strip():
            return False
        kws = exp.get("expectedKeywords") or []
        return all(k.lower() in v.lower() for k in kws)
    if t == "Radio":
        return isinstance(v, str) and v == exp.get("expectedValue")
    if t == "Checkbox":
        ev = exp.get("expectedValue")
        return isinstance(v, list) and isinstance(ev, list) and _norm(v) == _norm(ev)
    if t == "Image":
        ev = exp.get("expectedValue")
        if not isinstance(v, dict) or not isinstance(ev, dict):
            return False
        return all(set(files) == set(v.get(part, [])) for part, files in ev.items())
    return False


def evidence_ok(evidence: list, photo_files: set, n_segments: int, required: list | None) -> bool:
    if not evidence:
        return False
    for r in evidence:
        if r["type"] == "photo" and r["file"] not in photo_files:
            return False
        if r["type"] == "transcript" and (not 0 <= r["segmentIndex"] < n_segments or not r["quote"].strip()):
            return False
    if required:
        present = {r["type"] for r in evidence}
        return all(x in present for x in required)
    return True


def flag_matches(exp: dict, act: dict) -> bool:
    if act["level"] != exp["level"] or act["category"] != exp["category"]:
        return False
    if exp.get("relatedItemId") and exp["relatedItemId"] not in act.get("relatedItemIds", []):
        return False
    hay = f"{act['title']} {act['text']}".lower()
    return any(k.lower() in hay for k in exp["keywordsAny"])


def rate(n, d):
    return 1.0 if d == 0 else round(n / d, 4)


def score_visit(expected: dict, actual: dict, n_segments: int) -> dict:
    failures = []
    photo_files = {p["file"] for p in expected["photos"]}
    item_field = catalog().item_to_field
    fields = catalog().fields
    c = dict(values=0, statuses=0, missing=0, nonhall=0, ev_req=0, ev_ok=0, conf=0, conf_hit=0, t_items=0, t_ok=0)
    for e in expected["items"]:
        a = actual["items"].get(e["itemId"])
        if a and a["status"] == e["expectedStatus"]:
            c["statuses"] += 1
        else:
            failures.append(("item_status", e["title"], f"expected {e['expectedStatus']}, got {a and a['status']}"))
        ok = values_match(e, a)
        if ok:
            c["values"] += 1
        else:
            failures.append(("item_value", e["title"],
                             f"expected {e.get('expectedValue', e.get('expectedKeywords'))}, got "
                             f"{a and (a.get('displayValue') if a.get('displayValue') is not None else a.get('value'))}"))
        key = item_field.get(e["itemId"])
        if key and fields[key].source == "transcript":
            c["t_items"] += 1
            c["t_ok"] += ok
        if e["expectedStatus"] == "missing":
            c["missing"] += 1
            if a and a["status"] == "missing" and ok:
                c["nonhall"] += 1
            else:
                failures.append(("hallucination", e["title"], f"status={a and a['status']}"))
        if e["expectedStatus"] == "conflict":
            c["conf"] += 1
            c["conf_hit"] += bool(a and a["status"] == "conflict")
        if e.get("requireEvidence") and e["expectedStatus"] in ("filled", "conflict"):
            c["ev_req"] += 1
            if a and evidence_ok(a.get("evidence", []), photo_files, n_segments, e.get("requiredEvidenceTypes")):
                c["ev_ok"] += 1
            else:
                failures.append(("evidence", e["title"], f"required {e.get('requiredEvidenceTypes') or ['any']}"))

    slot_ok = qual_ok = 0
    for p in expected["photos"]:
        a = actual["photos"].get(p["file"])
        if a and a.get("assignedItemId") == p["expectedItemId"] and a.get("assignedPartId") == p["expectedPartId"]:
            slot_ok += 1
        else:
            failures.append(("photo_slot", p["file"], f"got {a and a.get('detectedCategory')}"))
        if a and a.get("qualityOk") == p["expectedQualityOk"] and all(
                q in a.get("qualityIssues", []) for q in p["expectedQualityIssues"]):
            qual_ok += 1
        else:
            failures.append(("photo_quality", p["file"],
                             f"expected {p['expectedQualityIssues']}, got {a and a.get('qualityIssues')}"))

    matched_ids, matched_all, exp_high, matched_high = set(), 0, 0, 0
    for ef in expected["expectedFlags"]:
        exp_high += ef["level"] == "high"
        m = next((f for f in actual["flags"] if flag_matches(ef, f)), None)
        if m:
            matched_all += 1
            matched_ids.add(m["id"])
            matched_high += ef["level"] == "high"
        else:
            failures.append(("flag_missed", ef["id"], f"{ef['level']} {ef['category']} {ef['keywordsAny']}"))
    extra_high = [f for f in actual["flags"] if f["level"] == "high" and not f["resolved"] and f["id"] not in matched_ids]
    if len(extra_high) > expected["maxUnexpectedHighFlags"]:
        failures += [("flag_false_high", f["id"], f["title"]) for f in extra_high]
    ready_ok = actual["summary"]["readyForQuote"] == expected["expectedReadyForQuote"]
    if not ready_ok:
        failures.append(("ready_for_quote", "summary", f"expected {expected['expectedReadyForQuote']}"))

    n_items = len(expected["items"])
    m = {
        "itemValueAccuracy": rate(c["values"], n_items),
        "statusAccuracy": rate(c["statuses"], n_items),
        "antiHallucinationRate": rate(c["nonhall"], c["missing"]),
        "evidenceGroundingRate": rate(c["ev_ok"], c["ev_req"]),
        "photoSlotAccuracy": rate(slot_ok, len(expected["photos"])),
        "photoQualityAccuracy": rate(qual_ok, len(expected["photos"])),
        "highFlagRecall": rate(matched_high, exp_high),
        "allFlagRecall": rate(matched_all, len(expected["expectedFlags"])),
        "conflictRecall": rate(c["conf_hit"], c["conf"]),
        "readyForQuoteMatch": ready_ok,
        "transcriptFieldAccuracy": rate(c["t_ok"], c["t_items"]),
    }
    penalty = 0.1 if len(extra_high) > expected["maxUnexpectedHighFlags"] else 0
    overall = (m["itemValueAccuracy"] * 0.25 + m["statusAccuracy"] * 0.1 + m["antiHallucinationRate"] * 0.15
               + m["evidenceGroundingRate"] * 0.1 + m["photoSlotAccuracy"] * 0.15 + m["photoQualityAccuracy"] * 0.05
               + m["highFlagRecall"] * 0.15 + (0.05 if ready_ok else 0) - penalty)
    return {
        "visitId": expected["visitId"], "title": expected.get("title"), "difficulty": expected.get("difficulty"),
        "overallScore": round(max(0.0, min(1.0, overall)), 4), "metrics": m,
        "counts": {"evaluatedItems": n_items, "correctItems": c["values"], "transcriptItems": c["t_items"],
                   "transcriptCorrect": c["t_ok"], "missingGroundTruthItems": c["missing"],
                   "hallucinatedItems": c["missing"] - c["nonhall"], "expectedHighFlags": exp_high,
                   "matchedHighFlags": matched_high, "unexpectedHighFlags": len(extra_high),
                   "latencyMs": actual["metadata"]["latencyMs"]},
        "failures": [{"category": a, "target": b, "message": m_} for a, b, m_ in failures],
    }


def oracle_response(expected: dict) -> dict:
    """Ground truth as a response: the scorer must give 1.0 (checks the scorer itself)."""
    photos = {p["file"]: {"file": p["file"], "qualityOk": p["expectedQualityOk"],
                          "qualityIssues": p["expectedQualityIssues"], "assignedItemId": p["expectedItemId"],
                          "assignedPartId": p["expectedPartId"], "detectedCategory": "oracle",
                          "observations": [], "hazardsDetected": p["expectedHazards"], "confidence": 1}
              for p in expected["photos"]}
    first = expected["photos"][0]["file"] if expected["photos"] else ""
    items = {}
    for e in expected["items"]:
        v = e.get("expectedValue")
        if e["itemType"] == "Freetext" and e["expectedStatus"] != "missing":
            v = " ".join(e.get("expectedKeywords") or ["value"])
        ev = []
        if e["expectedStatus"] in ("filled", "conflict"):
            for t in e.get("requiredEvidenceTypes") or ["transcript"]:
                ev.append({"type": "photo", "file": first} if t == "photo" else
                          {"type": "transcript", "segmentIndex": 0, "timeSeconds": 0, "speaker": "", "quote": "x"})
        items[e["itemId"]] = {"itemId": e["itemId"], "itemType": e["itemType"], "value": v,
                              "status": e["expectedStatus"], "evidence": ev}
    flags = [{"id": f["id"], "level": f["level"], "category": f["category"], "title": f["keywordsAny"][0],
              "text": "", "relatedItemIds": [f["relatedItemId"]] if f.get("relatedItemId") else [],
              "resolved": False} for f in expected["expectedFlags"]]
    return {"items": items, "photos": photos, "flags": flags,
            "summary": {"readyForQuote": expected["expectedReadyForQuote"]}, "metadata": {"latencyMs": 0}}
