"""Gemini (online). Uses the hackathon account's API key from GEMINI_API_KEY."""

from __future__ import annotations

import json
import os

from .base import LlmClient  # noqa: F401  (protocol)
from .parse import parse_json


class GeminiClient:
    supports_images = True

    def __init__(self, model: str | None = None, api_key: str | None = None):
        from google import genai  # imported lazily so offline mode needs no Google package

        key = api_key or os.environ.get("GEMINI_API_KEY", "")
        if not key:
            raise RuntimeError("GEMINI_API_KEY is not set")
        self._client = genai.Client(api_key=key)
        self.model = model or os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")
        self.name = f"gemini:{self.model}"

    async def generate_json(self, *, system: str, user: str, schema: dict | None = None,
                            image: tuple[str, bytes] | None = None) -> dict:
        from google.genai import types

        parts = []
        if image:
            parts.append(types.Part.from_bytes(data=image[1], mime_type=image[0]))
        parts.append(user)
        cfg = {"system_instruction": system, "response_mime_type": "application/json", "temperature": 0}
        if schema:
            cfg["response_json_schema"] = schema
        try:
            res = await self._client.aio.models.generate_content(model=self.model, contents=parts, config=cfg)
        except TypeError:  # older SDK without response_json_schema
            cfg.pop("response_json_schema", None)
            res = await self._client.aio.models.generate_content(model=self.model, contents=parts, config=cfg)
        text = res.text or ""
        if not text:
            raise RuntimeError("Gemini returned an empty response")
        return parse_json(text)


def describe() -> str:
    return json.dumps({"model": os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")})
