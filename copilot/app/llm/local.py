"""Local model (offline): any OpenAI-compatible server on this machine, e.g.

    llama-server -m reonic-facts-1.7b.gguf --jinja --port 8080 \
        --chat-template-kwargs '{"enable_thinking": false}'

The distilled model is text-only, so image calls raise OfflineError and photos are
queued until the app is online again.
"""

from __future__ import annotations

import json
import logging
import os
import re

import httpx

from ..fields import catalog
from .base import OfflineError
from .parse import parse_json

log = logging.getLogger("copilot.local")

_THINK = re.compile(r"<think>.*?</think>", re.S)
_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.S)


def _repair_facts_json(text: str) -> dict | None:
    cleaned = _FENCE.sub("", _THINK.sub("", text).strip()).strip()
    match = re.search(r'"facts"\s*:\s*\[', cleaned)
    if match is None:
        return None

    decoder = json.JSONDecoder()
    cursor = match.end()
    facts = []
    while cursor < len(cleaned):
        while cursor < len(cleaned) and (cleaned[cursor].isspace() or cleaned[cursor] == ","):
            cursor += 1
        if cursor >= len(cleaned) or cleaned[cursor] == "]":
            break
        try:
            fact, end = decoder.raw_decode(cleaned, cursor)
        except json.JSONDecodeError:
            break
        if not isinstance(fact, dict):
            break
        facts.append(fact)
        cursor = end

    return {"facts": facts} if facts else None


def _facts_json_schema() -> dict:
    variants = []
    for key, field in catalog().fields.items():
        value_schema = (
            {"type": "string", "maxLength": 120}
            if field.type == "Freetext"
            else {"type": "string", "enum": field.options}
        )
        variants.append({
            "type": "object",
            "properties": {
                "field": {"type": "string", "const": key},
                "value": value_schema,
                "segment": {"type": "integer"},
                "quote": {"type": "string", "maxLength": 200},
            },
            "required": ["field", "value", "segment", "quote"],
            "additionalProperties": False,
        })
    return {
        "type": "object",
        "properties": {
            "facts": {
                "type": "array",
                "items": {"anyOf": variants},
            },
        },
        "required": ["facts"],
        "additionalProperties": False,
    }


class LocalClient:
    supports_images = False

    def __init__(self, base_url: str | None = None, model: str | None = None, timeout: float = 300.0):
        self.base_url = (base_url or os.environ.get("LOCAL_LLM_URL", "http://127.0.0.1:8080")).rstrip("/")
        self.model = model or os.environ.get("LOCAL_LLM_MODEL", "reonic-facts")
        self.name = f"local:{self.model}"
        self._http = httpx.AsyncClient(timeout=timeout)

    async def _completion(self, body: dict) -> dict:
        response = await self._http.post(f"{self.base_url}/v1/chat/completions", json=body)
        if response.status_code in (400, 422) and body["response_format"]["type"] == "json_schema":
            log.warning("Local server rejected json_schema response format; retrying with json_object")
            body["response_format"] = {"type": "json_object"}
            response = await self._http.post(f"{self.base_url}/v1/chat/completions", json=body)
        response.raise_for_status()
        choice = response.json()["choices"][0]
        content = choice["message"]["content"] or ""
        finish_reason = choice.get("finish_reason")
        log.info(
            "local_llm_completion finish_reason=%s completion_length=%d",
            finish_reason, len(content),
        )
        return {"content": content, "finish_reason": finish_reason}

    async def generate_json(self, *, system: str, user: str, schema: dict | None = None,
                            image: tuple[str, bytes] | None = None) -> dict:
        if image is not None:
            raise OfflineError("the offline model cannot read photos")
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "temperature": 0,
            "max_tokens": 1024,
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "transcript_facts", "schema": _facts_json_schema()},
            },
            "chat_template_kwargs": {"enable_thinking": False},
            "cache_prompt": True,   # llama-server: reuse the shared system prompt between windows
        }

        completion = await self._completion(body)
        try:
            result = parse_json(completion["content"])
        except ValueError:
            result = None
        if result is not None and completion["finish_reason"] != "length":
            return result

        retry_body = {**body, "max_tokens": 1536, "repeat_penalty": 1.15}
        retry = await self._completion(retry_body)
        try:
            return parse_json(retry["content"])
        except ValueError:
            repaired = _repair_facts_json(retry["content"])
            if repaired is None:
                raise
            log.warning("Repaired truncated JSON from local model output")
            return repaired

    async def health(self) -> bool:
        try:
            r = await self._http.get(f"{self.base_url}/v1/models", timeout=3.0)
            return r.status_code == 200
        except httpx.HTTPError:
            return False
