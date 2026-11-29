"""One small interface for every model: Gemini (online), a local OpenAI-compatible
server such as llama.cpp's llama-server (offline, the distilled model), and fakes
for tests."""

from __future__ import annotations

from typing import Protocol


class LlmClient(Protocol):
    name: str
    supports_images: bool

    async def generate_json(self, *, system: str, user: str, schema: dict | None = None,
                            image: tuple[str, bytes] | None = None) -> dict:
        """Return parsed JSON. `image` is (mime_type, bytes)."""
        ...


class OfflineError(RuntimeError):
    """Raised when a step needs a capability (e.g. images) the offline model lacks."""
