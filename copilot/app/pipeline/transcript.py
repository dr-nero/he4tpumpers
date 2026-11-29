"""Step 2: transcript (or voice note) -> checklist facts with evidence.

The LLM (Gemini online, the distilled model offline) reads one window at a time and
returns facts. Plain code then checks every fact: the field must exist, a choice
value must be an allowed option, the segment must be in the window and the quote must
really appear in that segment. A uniquely matching quote can correct a segment
index; otherwise the fact is dropped.
"""

from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from typing import Callable

from ..fields import catalog
from ..llm.base import LlmClient
from .chunking import windows
from .prompts import TRANSCRIPT_SCHEMA, format_window, transcript_system_prompt

log = logging.getLogger("copilot.transcript")


@dataclass
class TranscriptFact:
    field: str
    value: str
    segment: int
    quote: str
    speaker: str
    time_seconds: float | None
    source: str = "transcript"   # or "voice_note"


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def quote_in_segment(quote: str, text: str) -> bool:
    """Lenient check: the normalised quote appears in the normalised segment, or at
    least 80 % of its words do, in order-insensitive form (ASR punctuation varies)."""
    q, t = _norm(quote), _norm(text)
    if not q:
        return False
    if q in t:
        return True
    qw = q.split()
    tw = set(t.split())
    return len(qw) >= 3 and sum(w in tw for w in qw) / len(qw) >= 0.8


def match_option(field_key: str, value: str) -> str | None:
    f = catalog().fields.get(field_key)
    if f is None:
        return None
    if not f.options:
        v = value.strip()
        return v[:200] if v else None
    nv = _norm(value)
    for o in f.options:
        if _norm(o) == nv:
            return o
    return None


def validate_facts(raw_facts: list, window: list[tuple[int, dict]]) -> list[dict]:
    """Keep only well-formed, grounded facts. Returns dicts with canonical values."""
    seg_by_idx = {i: s for i, s in window}
    out = []
    for f in raw_facts or []:
        if not isinstance(f, dict):
            continue
        key = str(f.get("field", "")).strip()
        value = match_option(key, str(f.get("value", "")))
        try:
            seg = int(f.get("segment"))
        except (TypeError, ValueError):
            continue
        quote = str(f.get("quote", "")).strip()
        if value is None or not quote:
            continue
        if seg not in seg_by_idx or not quote_in_segment(quote, seg_by_idx[seg].get("text", "")):
            matches = [
                index for index, segment in window
                if quote_in_segment(quote, segment.get("text", ""))
            ]
            if len(matches) != 1:
                continue
            seg = matches[0]
        out.append({"field": key, "value": value, "segment": seg, "quote": quote})
    return out


async def extract_window(llm: LlmClient, window: list[tuple[int, dict]]) -> list[dict]:
    try:
        res = await llm.generate_json(system=transcript_system_prompt(), user=format_window(window),
                                      schema=TRANSCRIPT_SCHEMA)
    except Exception as e:  # noqa: BLE001  one bad window must not sink the visit
        log.warning("window %s-%s failed: %s", window[0][0], window[-1][0], e)
        return []
    return validate_facts((res or {}).get("facts", []), window)


async def extract_transcript(llm: LlmClient, segments: list[dict], source: str = "transcript",
                             concurrency: int = 10,
                             on_progress: Callable[[int, int], None] | None = None) -> list[TranscriptFact]:
    wins = windows(segments)
    sem = asyncio.Semaphore(concurrency)
    completed = 0

    async def run(w):
        nonlocal completed
        async with sem:
            result = await extract_window(llm, w)
        completed += 1
        if on_progress is not None:
            on_progress(completed, len(wins))
        return result

    results = await asyncio.gather(*(run(w) for w in wins))
    seen: set[tuple] = set()
    facts: list[TranscriptFact] = []
    for facts_w in results:
        for f in facts_w:
            k = (f["field"], f["value"].lower(), f["segment"])
            if k in seen:
                continue
            seen.add(k)
            s = segments[f["segment"]]
            facts.append(TranscriptFact(f["field"], f["value"], f["segment"], f["quote"],
                                        s.get("speaker", ""), s.get("timeSeconds"), source))
    facts.sort(key=lambda x: x.segment)
    return facts
