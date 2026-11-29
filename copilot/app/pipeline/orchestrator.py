"""Runs a visit end to end, online or offline.

online : transcript + voice notes -> Gemini, photos -> Gemini vision
offline: transcript + voice notes -> the distilled local model (llama-server),
         photos are stored and marked "pending"
auto   : online when Gemini is configured; if Gemini fails mid-visit (no network)
         the transcript falls back to the local model.
sync   : back online -> analyse pending photos and, by default, re-check the
         transcript with Gemini. User corrections always survive.

Whatever the mode, steps 3-4 (decide + rules) are the same plain code.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from dataclasses import asdict
from typing import Awaitable, Callable

from ..config import Settings
from ..fields import catalog
from ..llm.base import LlmClient
from ..store import VisitStore, safe_name
from . import rules
from .chunking import windows
from .decide import decide
from .photos import analyze_photo, pending_analysis
from .quality import message, quick_check
from .transcript import extract_transcript

log = logging.getLogger("copilot.orchestrator")
PIPELINE_VERSION = "copilot-py-0.3"
CONTRACT_PHOTO_KEYS = ("file", "qualityOk", "qualityIssues", "assignedItemId", "assignedPartId",
                       "detectedCategory", "observations", "hazardsDetected", "confidence")


class _Tracked:
    """Wraps a client and counts failures, so a dead network is noticed even though
    extract_window swallows per-window errors."""

    def __init__(self, inner: LlmClient):
        self.inner, self.name, self.supports_images = inner, inner.name, inner.supports_images
        self.calls = self.errors = 0
        self.last_error = ""

    async def generate_json(self, **kw):
        self.calls += 1
        try:
            return await self.inner.generate_json(**kw)
        except Exception as e:
            self.errors += 1
            self.last_error = f"{type(e).__name__}: {e}"[:200]
            raise


def split_sentences(text: str, speaker: str = "Consultant (voice note)") -> list[dict]:
    parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+|\n+", text) if p.strip()]
    return [{"speaker": speaker, "text": p, "timeSeconds": 0} for p in parts]


class Copilot:
    def __init__(self, settings: Settings, store: VisitStore, events=None, *,
                 text_online: LlmClient | None = None, text_offline: LlmClient | None = None,
                 vision: LlmClient | None = None,
                 online_probe: Callable[[], Awaitable[bool]] | None = None,
                 network_probe_ttl: float = 3.0):
        self.s = settings
        self.store = store
        self.events = events
        self.requested_mode = settings.llm_mode if settings.llm_mode in ("online", "offline", "auto") else "auto"
        self._text_online, self._text_offline, self._vision = text_online, text_offline, vision
        self._online_probe = online_probe
        self._network_probe_ttl = network_probe_ttl
        self._network_reachable: bool | None = None
        self._network_checked_at: float = 0.0
        self._fallback_active: bool = False
        self._fallback_reason: str = ""
        self._locks: dict[str, asyncio.Lock] = {}
        self._progress: dict[str, dict] = {}

    # ---------- models ----------
    def online_available(self) -> bool:
        return self._text_online is not None or bool(self.s.gemini_api_key)

    @property
    def fallback_active(self) -> bool:
        return self.requested_mode == "auto" and self._fallback_active

    @property
    def fallback_reason(self) -> str:
        return self._fallback_reason if self.fallback_active else ""

    @property
    def network_reachable(self) -> bool | None:
        return self._network_reachable

    def _mark_offline_fallback(self, reason: str) -> None:
        self._network_reachable = False
        self._network_checked_at = time.monotonic()
        if self.requested_mode == "auto":
            self._fallback_active = True
            self._fallback_reason = reason

    def _mark_online_ok(self) -> None:
        self._network_reachable = True
        self._network_checked_at = time.monotonic()
        self._fallback_active = False
        self._fallback_reason = ""

    def effective_mode(self) -> str:
        if self.requested_mode == "auto":
            if not self.online_available() or self._network_reachable is False:
                return "offline"
            return "online"
        return self.requested_mode

    def set_mode(self, mode: str) -> str:
        if mode not in ("online", "offline", "auto"):
            raise ValueError(mode)
        self.requested_mode = mode
        self._network_reachable = None
        self._network_checked_at = 0.0
        self._fallback_active = False
        self._fallback_reason = ""
        return self.effective_mode()

    async def check_online_reachable(self, *, force: bool = False) -> bool | None:
        """Fast connectivity probe for auto-mode failover.

        Returns None when explicit offline mode is selected (zero outbound traffic),
        False when offline/unconfigured, and True when the online path is reachable.
        Hermetic tests with an injected `text_online` (and no custom probe) skip real network I/O.
        """
        if self.requested_mode == "offline":
            return None
        if not self.online_available():
            self._network_reachable = False
            self._fallback_active = False
            self._fallback_reason = ""
            return False

        # Injected test double without a custom probe: stay 100% hermetic.
        if self._online_probe is None and self._text_online is not None and not self.s.gemini_api_key:
            return self._network_reachable is not False

        now = time.monotonic()
        if (not force and self._network_reachable is not None
                and (now - self._network_checked_at) < self._network_probe_ttl):
            return self._network_reachable

        if self._online_probe is not None:
            reachable = bool(await self._online_probe())
        else:
            from ..llm.gemini import probe_gemini_reachable
            reachable = await probe_gemini_reachable()

        if reachable:
            self._mark_online_ok()
        else:
            self._mark_offline_fallback("No internet connection — using local distilled model")
        return reachable

    async def resolve_mode(self, *, force_probe: bool = False) -> str:
        """Return effective mode after a fast reachability check in auto mode."""
        if self.requested_mode == "auto":
            await self.check_online_reachable(force=force_probe)
        return self.effective_mode()

    def text_llm(self, mode: str) -> LlmClient:
        if mode == "online":
            if self._text_online is None:
                from ..llm.gemini import GeminiClient
                self._text_online = GeminiClient(model=self.s.gemini_model, api_key=self.s.gemini_api_key)
            return self._text_online
        if self._text_offline is None:
            from ..llm.local import LocalClient
            self._text_offline = LocalClient(
                self.s.local_llm_url, self.s.local_llm_model, timeout=self.s.local_llm_timeout,
            )
        return self._text_offline

    def vision_llm(self, mode: str) -> LlmClient | None:
        if mode == "offline":
            return None
        if self._vision is None:
            if self.s.demo_vision:
                from ..llm.fake import CatalogVision
                self._vision = CatalogVision()
            elif self.s.gemini_api_key:
                from ..llm.gemini import GeminiClient
                self._vision = GeminiClient(model=self.s.gemini_vision_model, api_key=self.s.gemini_api_key)
        return self._vision

    async def local_health(self) -> bool:
        llm = self.text_llm("offline")
        h = getattr(llm, "health", None)
        return True if h is None else await h()

    def _lock(self, vid: str) -> asyncio.Lock:
        return self._locks.setdefault(vid, asyncio.Lock())

    def _log(self, event: str, **props) -> None:
        if self.events is not None:
            try:
                self.events.log(event, **props)
            except Exception:  # noqa: BLE001  logging must never break a visit
                log.debug("event log failed", exc_info=True)

    # ---------- extraction ----------
    async def _extract(self, segments: list[dict], mode: str, source: str,
                       progress_vid: str | None = None) -> tuple[list[dict], str, str, bool, str]:
        """Returns (facts, model name, mode actually used, fallback_used, fallback_reason).
        Raises RuntimeError if no model works."""
        order = [mode] + (["offline"] if mode == "online" and self.requested_mode == "auto" else [])
        last = ""
        proactive_fallback = mode == "offline" and self.fallback_active
        proactive_reason = self.fallback_reason if proactive_fallback else ""
        for m in order:
            if m == "offline" and not await self.local_health():
                last = f"local model not reachable at {self.s.local_llm_url}"
                continue
            try:
                llm = _Tracked(self.text_llm(m))
            except Exception as e:  # noqa: BLE001  e.g. missing key
                last = f"{type(e).__name__}: {e}"
                continue
            if progress_vid is not None:
                total = len(windows(segments))
                self._update_transcript_progress(progress_vid, 0, total)
                on_progress = lambda done, count: self._update_transcript_progress(progress_vid, done, count)
            else:
                on_progress = None
            facts = await extract_transcript(
                llm, segments, source=source, concurrency=self.s.llm_concurrency,
                on_progress=on_progress,
            )
            if llm.calls and llm.errors == llm.calls:
                last = llm.last_error
                if m == "online" and self.requested_mode == "auto":
                    self._mark_offline_fallback(f"Gemini unreachable ({last}) — switched to local model")
                continue
            if m == "online":
                self._mark_online_ok()
            fallback_used = proactive_fallback or (mode == "online" and m == "offline")
            fallback_reason = (
                self.fallback_reason or proactive_reason or last
                if fallback_used else ""
            )
            return [asdict(f) for f in facts], llm.name, m, fallback_used, fallback_reason
        raise RuntimeError(last or "no model available")

    def _update_transcript_progress(self, vid: str, done: int, total: int) -> None:
        progress = self._progress.get(vid)
        if progress is not None:
            progress["transcript"] = {"done": done, "total": total}

    def progress(self, vid: str) -> dict:
        current = self._progress.get(vid)
        if current is None:
            return {"running": False, "transcript": {"done": 0, "total": 0},
                    "photos": {"done": 0, "total": 0}}
        return {**current, "transcript": dict(current["transcript"]), "photos": dict(current["photos"])}

    async def _analyze_pending(self, visit: dict, mode: str,
                               on_progress: Callable[[int, int], None] | None = None) -> int:
        vision = self.vision_llm(mode)
        if vision is None:
            return 0
        todo = [f for f, p in visit["photos"].items() if p.get("status") in ("pending", "failed")]
        sem = asyncio.Semaphore(self.s.llm_concurrency)
        completed = 0
        auto_mode = self.requested_mode == "auto"
        network_down = False

        async def one(file):
            nonlocal completed, network_down
            try:
                if auto_mode and network_down:
                    return file, None
                path = self.store.photo_path(visit, file)
                if path is None:
                    return file, None
                rec = visit["photos"][file]
                async with sem:
                    if auto_mode and network_down:
                        return file, None
                    res = await analyze_photo(
                        vision, file, rec.get("mime") or "image/jpeg", path.read_bytes(),
                        queue_on_network_error=auto_mode,
                    )
                if res.pop("networkError", False):
                    network_down = True
                    self._mark_offline_fallback("Gemini Vision unreachable — photos queued pending Sync")
                return file, res
            finally:
                completed += 1
                if on_progress is not None:
                    on_progress(completed, len(todo))

        done = 0
        for file, res in await asyncio.gather(*(one(f) for f in todo)):
            if res is None:
                continue
            keep = {k: visit["photos"][file].get(k) for k in ("path", "mime", "addedAt")}
            keep["quickCheck"] = visit["photos"][file].get("quickCheck")
            merged = {**res, **keep}
            if res.get("status") == "analyzed":
                merged["model"] = vision.name
            qc = keep["quickCheck"]
            if qc and not qc["ok"]:  # the plain-code check and the model's verdict are combined (union of reasons)
                merged["qualityIssues"] = list(dict.fromkeys(qc["problems"] + list(merged.get("qualityIssues") or [])))
                merged["qualityOk"] = False
            visit["photos"][file] = merged
            done += res["status"] == "analyzed"
        return done

    # ---------- visit operations ----------
    async def run(self, vid: str, *, recheck_transcript: bool = False) -> dict:
        async with self._lock(vid):
            visit = self.store.get(vid)
            mode = await self.resolve_mode()
            t0 = time.perf_counter()
            fallback_used = mode == "offline" and self.fallback_active
            fallback_reason = self.fallback_reason if fallback_used else ""
            run = {
                "at": time.time(),
                "requestedMode": self.requested_mode,
                "mode": mode,
                "fallback": fallback_used,
                "fallbackReason": fallback_reason,
                "errors": [],
            }
            segs = visit["transcript"]["segments"]
            need = segs and (not visit["transcriptFacts"] or recheck_transcript)
            transcript_total = len(windows(segs)) if need else 0
            pending_photos = [p for p in visit["photos"].values() if p.get("status") in ("pending", "failed")]
            photos_total = len(pending_photos) if self.vision_llm(mode) is not None else 0
            self._progress[vid] = {
                "running": True,
                "transcript": {"done": 0, "total": transcript_total},
                "photos": {"done": 0, "total": photos_total},
            }
            try:
                effective_run_mode = mode
                if need:
                    try:
                        facts, model, used, fb, fb_reason = await self._extract(
                            segs, mode, "transcript", progress_vid=vid
                        )
                        visit["transcriptFacts"], visit["factsModel"], visit["factsMode"] = facts, model, used
                        run.update(transcriptModel=model, transcriptMode=used, facts=len(facts))
                        if used == "offline" and effective_run_mode == "online":
                            effective_run_mode = "offline"
                            run["mode"] = "offline"
                            self._progress[vid]["photos"] = {"done": 0, "total": 0}
                        if fb:
                            run["fallback"] = True
                            run["fallbackReason"] = fb_reason
                    except RuntimeError as e:
                        run["errors"].append(f"transcript: {e}")
                run["photosAnalyzed"] = await self._analyze_pending(
                    visit, effective_run_mode,
                    on_progress=lambda done, total: self._progress[vid].update(
                        photos={"done": done, "total": total}
                    ),
                )
                if self.fallback_active and effective_run_mode == "online":
                    run["mode"] = "offline"
                    run["fallback"] = True
                    run["fallbackReason"] = self.fallback_reason
                run["seconds"] = round(time.perf_counter() - t0, 2)
                visit["runs"].append(run)
                self.store.save(visit)
                self._log("visit_run", path=vid, duration_ms=run["seconds"] * 1000, mode=run["mode"],
                          model=run.get("transcriptModel"), facts=run.get("facts"), photos=run["photosAnalyzed"],
                          errors=len(run["errors"]), fallback=run["fallback"])
                return self.result(visit)
            finally:
                self._progress[vid]["running"] = False

    async def sync(self, vid: str, recheck_transcript: bool = True) -> dict:
        """Back online: analyse queued photos; optionally upgrade offline transcript facts."""
        visit = self.store.get(vid)
        mode = await self.resolve_mode(force_probe=True)
        if mode != "online":
            reason = self.fallback_reason or "switch to online or auto with a Gemini key"
            raise RuntimeError(f"still offline: {reason}")
        has_offline_notes = any(n.get("mode") == "offline" for n in visit.get("voiceNotes", []))
        upgrade = recheck_transcript and visit.get("factsMode") == "offline"
        res = await self.run(vid, recheck_transcript=upgrade)
        if recheck_transcript and (upgrade or has_offline_notes):
            await self._recheck_voice_notes(vid)
            res = self.result(self.store.get(vid))
        return res

    async def _recheck_voice_notes(self, vid: str) -> None:
        async with self._lock(vid):
            visit = self.store.get(vid)
            facts = []
            for note in visit["voiceNotes"]:
                try:
                    speaker = ("Homeowner (WhatsApp)"
                               if note.get("via") == "whatsapp-homeowner"
                               else "Consultant (voice note)")
                    f, model, used, fb, fb_reason = await self._extract(
                        split_sentences(note["text"], speaker=speaker), "online", "voice_note"
                    )
                    note.update(model=model, mode=used, facts=len(f), fallback=fb, fallbackReason=fb_reason)
                except RuntimeError:
                    f = [x for x in visit["voiceFacts"] if x.get("file") == note["id"]]
                for x in f:
                    x["file"] = note["id"]
                facts += f
            visit["voiceFacts"] = facts
            self.store.save(visit)

    async def add_photo(self, vid: str, name: str, data: bytes, mime: str = "image/jpeg") -> dict:
        async with self._lock(vid):
            visit = self.store.get(vid)
            file = safe_name(name)
            path = self.store.save_photo(vid, file, data)
            qc = quick_check(data)  # instant, plain code: works offline, tells the consultant to retake right away
            rec = {**pending_analysis(file), "path": str(path), "mime": mime, "addedAt": time.time(), "quickCheck": qc}
            if not qc["ok"]:
                rec.update(qualityOk=False, qualityIssues=list(qc["problems"]))
            visit["photos"][file] = rec
            mode = await self.resolve_mode()
            n = await self._analyze_pending(visit, mode)
            self.store.save(visit)
            self._log("photo_added", path=vid, analyzed=n, mode=self.effective_mode())
            return visit["photos"][file]

    async def add_voice_note(self, vid: str, text: str, via: str = "text",
                             speaker: str = "Consultant (voice note)") -> dict:
        text = text.strip()
        if not text:
            raise ValueError("empty voice note")
        async with self._lock(vid):
            visit = self.store.get(vid)
            note = {"id": f"note-{uuid.uuid4().hex[:6]}", "text": text, "createdAt": time.time(), "via": via}
            mode = await self.resolve_mode()
            facts, model, used, fb, fb_reason = await self._extract(
                split_sentences(text, speaker=speaker), mode, "voice_note"
            )
            for f in facts:
                f["file"] = note["id"]
            note.update(model=model, mode=used, facts=len(facts), fallback=fb, fallbackReason=fb_reason)
            visit["voiceNotes"].append(note)
            visit["voiceFacts"] += facts
            self.store.save(visit)
            self._log("voice_note", path=vid, mode=used, model=model, facts=len(facts), via=via, fallback=fb)
            return note

    def override(self, vid: str, item_id: str, value, note: str = "", resolve_flag_ids=()) -> dict:
        visit = self.store.get(vid)
        it = catalog().items.get(item_id)
        if it is None or it.type in ("Title", "Description", "Signature"):
            raise KeyError(item_id)
        ids = {p["id"] for p in it.parts}
        if it.type == "Radio" and value is not None and value not in ids:
            raise ValueError("unknown option")
        if it.type == "Checkbox" and (not isinstance(value, list) or not set(value) <= ids):
            raise ValueError("unknown option")
        if it.type == "Freetext" and value is not None and not isinstance(value, str):
            raise ValueError("text expected")
        if it.type == "Image":
            raise ValueError("add a photo instead")
        if value is None:
            visit["overrides"].pop(item_id, None)
        else:
            visit["overrides"][item_id] = {"value": value, "note": note[:300], "at": time.time()}
        for fid in resolve_flag_ids or ():
            visit["resolved"][fid] = note[:300] or "resolved by user"
        self.store.save(visit)
        self._log("override", path=vid, item=item_id)
        return self.result(visit)

    def resolve_flag(self, vid: str, flag_id: str, note: str = "", reopen: bool = False) -> dict:
        visit = self.store.get(vid)
        if reopen:
            visit["resolved"].pop(flag_id, None)
        else:
            visit["resolved"][flag_id] = note[:300] or "resolved by user"
        self.store.save(visit)
        return self.result(visit)

    # ---------- output (shared contract) ----------
    def result(self, visit: dict) -> dict:
        t0 = time.perf_counter()
        facts = list(visit["transcriptFacts"]) + list(visit["voiceFacts"])
        items = decide(facts, visit["photos"], visit["overrides"])
        flags = rules.evaluate(items, visit["photos"], facts, visit["transcript"]["segments"], visit["resolved"])
        for f in flags:  # attach cached Tavily rule lookups as external_rule evidence
            for r in visit.get("ruleLookups", {}).get(f["id"].split(":")[0], [])[:2]:
                f["evidence"].append({"type": "external_rule", "title": r["title"], "url": r["url"],
                                      "snippet": r.get("snippet", "")[:300]})
        pending = [k for k, p in visit["photos"].items() if p.get("status") in ("pending", "failed")]
        counted = [i for i in items.values() if i["itemType"] != "Signature"]
        filled = sum(i["status"] == "filled" for i in counted)
        high_open = [f for f in flags if f["level"] == "high" and not f["resolved"]]
        photos = {}
        for k, p in visit["photos"].items():
            photos[k] = {key: p.get(key) for key in CONTRACT_PHOTO_KEYS}
            reasons = list(p.get("qualityIssues") or []) if not p.get("qualityOk", True) else []
            photos[k]["retake"] = {"needed": bool(reasons), "reasons": reasons, "message": message(reasons) if reasons else ""}
            photos[k]["status"] = p.get("status")
        models = sorted({m for m in [visit.get("factsModel")] + [p.get("model") for p in visit["photos"].values()]
                         + [n.get("model") for n in visit["voiceNotes"]] if m})
        last = visit["runs"][-1] if visit["runs"] else {}
        return {
            "visitId": visit["id"], "title": visit["title"],
            "checklistName": catalog().raw.get("name", ""), "checklistType": catalog().raw.get("type", ""),
            "processingStatus": "completed" if visit["runs"] else "queued",
            "summary": {
                "readyForQuote": not high_open and not pending and bool(visit["runs"]),
                "completionRate": round(filled / max(1, len(counted)), 3),
                "filledCount": filled,
                "missingCount": sum(i["status"] == "missing" for i in counted),
                "conflictCount": sum(i["status"] == "conflict" for i in counted),
                "needsHumanCount": sum(i["status"] == "needs_human" for i in items.values()),
                "highFlagsCount": len(high_open),
                "pendingPhotos": len(pending),
            },
            "photos": photos, "items": items, "flags": flags,
            "voiceNotes": visit["voiceNotes"], "homeowner": visit.get("homeowner", {}),
            "messages": visit.get("messages", []),
            "metadata": {
                "pipelineVersion": PIPELINE_VERSION,
                "latencyMs": round((last.get("seconds") or 0) * 1000 + (time.perf_counter() - t0) * 1000),
                "modelsUsed": models, "factsMode": visit.get("factsMode"),
                "fallbackActive": self.fallback_active,
                "partnerServicesUsed": sorted({
                    "gemini" if any("gemini" in m for m in models) else "",
                    "distil-labs" if (
                        visit.get("factsMode") == "offline"
                        or any(m.startswith("local:") for m in models)
                        or any(n.get("mode") == "offline" for n in visit.get("voiceNotes", []))
                    ) else "",
                } - {""}),
                "lastRun": last,
            },
        }
