"""Visits as JSON files in DATA_DIR/visits/<id>/visit.json, photos next to them.

A single laptop, a few visits: plain files are enough and work offline. Writes go
through a temp file + rename so a crash never leaves half a visit.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from pathlib import Path

SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def safe_name(name: str) -> str:
    name = SAFE.sub("_", Path(name).name).strip("._")
    return name[:120] or f"file-{uuid.uuid4().hex[:8]}"


def new_visit(title: str, segments: list[dict] | None = None, source: str = "upload", **extra) -> dict:
    return {
        "id": extra.pop("id", None) or f"v-{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4]}",
        "title": title, "source": source, "createdAt": time.time(),
        "homeowner": {"name": "", "phone": ""},
        "transcript": {"segments": segments or []},
        "voiceNotes": [],          # [{id, text, createdAt, via}]
        "photos": {},              # file -> PhotoAnalysis (+status, facts, path, mime)
        "transcriptFacts": [],     # facts from the visit recording
        "voiceFacts": [],          # facts from consultant voice notes
        "factsModel": None, "factsMode": None,
        "overrides": {}, "resolved": {}, "runs": [], "messages": [], "ruleLookups": {},
        **extra,
    }


class VisitStore:
    def __init__(self, data_dir: str | Path):
        self.root = Path(data_dir) / "visits"
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    def _dir(self, vid: str) -> Path:
        if vid in (".", "..") or not re.fullmatch(r"[A-Za-z0-9._-]+", vid):
            raise KeyError(vid)
        return self.root / vid

    def exists(self, vid: str) -> bool:
        try:
            return (self._dir(vid) / "visit.json").exists()
        except KeyError:
            return False

    def get(self, vid: str) -> dict:
        p = self._dir(vid) / "visit.json"
        if not p.exists():
            raise KeyError(vid)
        return json.loads(p.read_text(encoding="utf-8"))

    def save(self, visit: dict) -> dict:
        d = self._dir(visit["id"])
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / "visit.json.tmp"
        with self._lock:
            tmp.write_text(json.dumps(visit, ensure_ascii=False, indent=1), encoding="utf-8")
            os.replace(tmp, d / "visit.json")
        return visit

    def list(self) -> list[dict]:
        out = []
        for p in sorted(self.root.glob("*/visit.json")):
            try:
                v = json.loads(p.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            out.append({"id": v["id"], "title": v["title"], "source": v.get("source"),
                        "createdAt": v.get("createdAt"), "photos": len(v.get("photos", {})),
                        "pendingPhotos": sum(1 for x in v.get("photos", {}).values()
                                             if x.get("status") in ("pending", "failed"))})
        out.sort(key=lambda x: x.get("createdAt") or 0, reverse=True)
        return out

    def delete(self, vid: str) -> None:
        d = self._dir(vid)
        if d.exists():
            for p in sorted(d.rglob("*"), reverse=True):
                p.unlink() if p.is_file() else p.rmdir()
            d.rmdir()

    def save_photo(self, vid: str, name: str, data: bytes) -> Path:
        d = self._dir(vid) / "photos"
        d.mkdir(parents=True, exist_ok=True)
        p = d / safe_name(name)
        p.write_bytes(data)
        return p

    def photo_path(self, visit: dict, file: str) -> Path | None:
        rec = visit.get("photos", {}).get(file)
        if not rec:
            return None
        p = Path(rec.get("path") or (self._dir(visit["id"]) / "photos" / file))
        return p if p.exists() else None
