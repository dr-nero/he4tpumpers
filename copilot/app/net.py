"""Short-lived reachability checks for online partners."""

from __future__ import annotations

import asyncio
import logging
import time

log = logging.getLogger("copilot.net")

GEMINI_HOST = "generativelanguage.googleapis.com"
GRADIUM_HOST = "api.gradium.ai"
_CACHE_SECONDS = 3.0
_CONNECT_TIMEOUT = 1.0
_cache: dict[str, tuple[float, bool]] = {}
_last_status: dict[str, bool] = {}


async def _probe(host: str) -> bool:
    writer = None
    try:
        _, writer = await asyncio.wait_for(
            asyncio.open_connection(host, 443),
            timeout=_CONNECT_TIMEOUT,
        )
        return True
    except (OSError, asyncio.TimeoutError):
        return False
    finally:
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass


def _record(host: str, reachable: bool) -> None:
    previous = _last_status.get(host)
    if previous is None or previous != reachable:
        service = "gemini" if host == GEMINI_HOST else "gradium"
        log.info("partner_reachability service=%s status=%s", service, "up" if reachable else "down")
        _last_status[host] = reachable


async def host_reachable(host: str) -> bool:
    now = time.monotonic()
    cached = _cache.get(host)
    if cached is not None and cached[0] > now:
        return cached[1]

    reachable = await _probe(host)
    _cache[host] = (time.monotonic() + _CACHE_SECONDS, reachable)
    _record(host, reachable)
    return reachable


async def cloud_reachable() -> bool:
    return await host_reachable(GEMINI_HOST)


async def gradium_reachable() -> bool:
    return await host_reachable(GRADIUM_HOST)


def mark_unreachable(host: str) -> None:
    _cache[host] = (time.monotonic() + _CACHE_SECONDS, False)
    _record(host, False)


def is_cached_unreachable(host: str) -> bool:
    cached = _cache.get(host)
    return cached is not None and cached[0] > time.monotonic() and not cached[1]


async def partner_reachability() -> dict[str, bool]:
    gemini, gradium = await asyncio.gather(cloud_reachable(), gradium_reachable())
    return {"gemini": gemini, "gradium": gradium}


def clear_cache() -> None:
    """Clear cached reachability for deterministic tests."""
    _cache.clear()
    _last_status.clear()
