"""Robust JSON parsing for model output (code fences, <think> blocks, trailing text)."""

from __future__ import annotations

import json
import re

_THINK = re.compile(r"<think>.*?</think>", re.S)
_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.S)


def parse_json(text: str) -> dict:
    t = _THINK.sub("", text).strip()
    t = _FENCE.sub("", t).strip()
    try:
        v = json.loads(t)
    except json.JSONDecodeError:
        start, end = t.find("{"), t.rfind("}")
        if start < 0 or end <= start:
            raise
        v = json.loads(t[start:end + 1])
    if isinstance(v, list):  # some models return the bare list
        v = {"facts": v}
    if not isinstance(v, dict):
        raise ValueError("model output is not a JSON object")
    return v
