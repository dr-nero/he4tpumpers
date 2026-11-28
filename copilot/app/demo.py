"""Demo visits built from the team's fixtures (fixtures/synthetic_visits + Reonic data)."""

from __future__ import annotations

import json
from pathlib import Path

from .store import VisitStore, new_visit

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"
VISITS = FIXTURES / "synthetic_visits"


def demo_list() -> list[dict]:
    out = []
    for p in sorted(VISITS.glob("*/expected_checklist.json")):
        e = json.loads(p.read_text(encoding="utf-8"))
        out.append({"visitId": e["visitId"], "title": e.get("title", e["visitId"]),
                    "difficulty": e.get("difficulty"), "scenario": e.get("scenario", ""),
                    "photos": len(e["photos"]), "expectedReadyForQuote": e["expectedReadyForQuote"]})
    return out


def load_expected(visit_id: str) -> dict:
    p = VISITS / visit_id / "expected_checklist.json"
    if not p.resolve().is_relative_to(VISITS.resolve()) or not p.exists():
        raise KeyError(visit_id)
    return json.loads(p.read_text(encoding="utf-8"))


def load_segments(visit_id: str) -> list[dict]:
    e = load_expected(visit_id)
    t = json.loads((VISITS / visit_id / e["transcriptPath"]).resolve().read_text(encoding="utf-8"))
    return t["segments"] if isinstance(t, dict) else t


def create_demo_visit(store: VisitStore, visit_id: str, *, with_photos: bool = True, new_id: str | None = None) -> dict:
    """Copy a fixture visit into the store. Photos point at the fixture files (no copy)."""
    e = load_expected(visit_id)
    v = new_visit(e.get("title", visit_id), load_segments(visit_id), source="demo",
                  id=new_id or f"demo-{visit_id}", fixture=visit_id)
    if with_photos:
        for ph in e["photos"]:
            path = (VISITS / visit_id / ph["sourcePath"]).resolve()
            v["photos"][ph["file"]] = {"file": ph["file"], "status": "pending", "path": str(path),
                                       "mime": "image/jpeg", "qualityOk": True, "qualityIssues": [],
                                       "assignedItemId": None, "assignedPartId": None,
                                       "detectedCategory": "pending", "observations": [], "hazardsDetected": [],
                                       "confidence": 0.0, "facts": []}
    if store.exists(v["id"]):
        store.delete(v["id"])
    return store.save(v)
