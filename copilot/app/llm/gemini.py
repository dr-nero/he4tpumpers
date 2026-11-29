"""Gemini (online). Uses the hackathon account's API key from GEMINI_API_KEY."""

from __future__ import annotations

import asyncio
import json
import logging
import os

import httpx

from .base import LlmClient  # noqa: F401  (protocol)
from ..net import GEMINI_HOST, is_cached_unreachable, mark_unreachable
from .parse import parse_json

log = logging.getLogger("copilot.gemini")
RETRY_DELAYS = (2, 5, 10)
RETRYABLE_STATUS_CODES = {429, 500, 503}


class _ConnectTimeoutAsyncClient(httpx.AsyncClient):
    async def request(self, *args, **kwargs):
        timeout = kwargs.get("timeout")
        if isinstance(timeout, (int, float)):
            kwargs["timeout"] = httpx.Timeout(timeout, connect=min(2.0, timeout))
        elif timeout is None:
            kwargs["timeout"] = httpx.Timeout(None, connect=2.0)
        return await super().request(*args, **kwargs)


class GeminiClient:
    supports_images = True

    def __init__(self, model: str | None = None, api_key: str | None = None):
        from google import genai  # imported lazily so offline mode needs no Google package
        from google.genai import types

        key = api_key or os.environ.get("GEMINI_API_KEY", "")
        if not key:
            raise RuntimeError("GEMINI_API_KEY is not set")
        self._client = genai.Client(
            api_key=key,
            http_options=types.HttpOptions(httpx_async_client=_ConnectTimeoutAsyncClient()),
        )
        self.model = model or os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")
        self.name = f"gemini:{self.model}"

    async def generate_json(self, *, system: str, user: str, schema: dict | None = None,
                            image: tuple[str, bytes] | None = None) -> dict:
        from google.genai import types
        from google.genai.errors import APIError

        if is_cached_unreachable(GEMINI_HOST):
            raise httpx.ConnectError("Gemini host is temporarily marked unreachable")

        parts = []
        if image:
            parts.append(types.Part.from_bytes(data=image[1], mime_type=image[0]))
        parts.append(user)
        cfg = {"system_instruction": system, "response_mime_type": "application/json", "temperature": 0}
        if schema:
            cfg["response_json_schema"] = schema
        for attempt in range(len(RETRY_DELAYS) + 1):
            try:
                try:
                    res = await self._client.aio.models.generate_content(
                        model=self.model, contents=parts, config=cfg
                    )
                except TypeError:
                    if "response_json_schema" not in cfg:
                        raise
                    fallback_cfg = {key: value for key, value in cfg.items() if key != "response_json_schema"}
                    res = await self._client.aio.models.generate_content(
                        model=self.model, contents=parts, config=fallback_cfg
                    )
                break
            except (httpx.TransportError, httpx.TimeoutException, APIError) as error:
                if isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout)):
                    mark_unreachable(GEMINI_HOST)
                    raise
                retryable = not isinstance(error, APIError) or error.code in RETRYABLE_STATUS_CODES
                if not retryable or attempt == len(RETRY_DELAYS):
                    raise
                delay = RETRY_DELAYS[attempt]
                log.warning(
                    "Gemini request failed with %s; retrying in %s seconds (retry %s/%s)",
                    type(error).__name__,
                    delay,
                    attempt + 1,
                    len(RETRY_DELAYS),
                )
                await asyncio.sleep(delay)
        text = res.text or ""
        if not text:
            raise RuntimeError("Gemini returned an empty response")
        return parse_json(text)


def describe() -> str:
    return json.dumps({"model": os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")})
