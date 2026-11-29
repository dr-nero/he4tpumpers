"""Tavily web search / extraction with a small in-memory cache to save credits."""

from __future__ import annotations

import logging
from collections import OrderedDict
from typing import Any

from app.config import Settings  # noqa: F401

log = logging.getLogger(__name__)


class WebResearch:
    def __init__(self, client: Any | None, cache_size: int = 256):
        self._client = client
        self._cache: OrderedDict[tuple, dict] = OrderedDict()
        self._cache_size = cache_size

    @property
    def enabled(self) -> bool:
        return self._client is not None

    def _cached(self, key: tuple, fn) -> dict:
        if key in self._cache:
            self._cache.move_to_end(key)
            return self._cache[key]
        value = fn()
        self._cache[key] = value
        if len(self._cache) > self._cache_size:
            self._cache.popitem(last=False)
        return value

    def search(self, query: str, max_results: int = 5, include_answer: bool = True,
               topic: str = "general", include_domains: list[str] | None = None,
               search_depth: str = "basic") -> dict:
        if self._client is None:
            raise RuntimeError("TAVILY_API_KEY not configured")
        key = ("search", query, max_results, include_answer, topic,
               tuple(include_domains or ()), search_depth)
        return self._cached(key, lambda: self._client.search(
            query=query,
            max_results=max_results,
            include_answer=include_answer,
            topic=topic,
            include_domains=include_domains or None,
            search_depth=search_depth,
        ))

    def extract(self, urls: list[str], extract_depth: str = "basic") -> dict:
        if self._client is None:
            raise RuntimeError("TAVILY_API_KEY not configured")
        key = ("extract", tuple(urls), extract_depth)
        return self._cached(key, lambda: self._client.extract(
            urls=urls, extract_depth=extract_depth, format="markdown"))


def build_web_research(settings: Settings) -> WebResearch:
    if not settings.tavily_api_key:
        log.warning("TAVILY_API_KEY not set: web research disabled")
        return WebResearch(None)
    from tavily import TavilyClient

    return WebResearch(TavilyClient(api_key=settings.tavily_api_key))
