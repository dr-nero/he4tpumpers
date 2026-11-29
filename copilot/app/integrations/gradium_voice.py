"""Gradium voice: text-to-speech and speech-to-text over the REST API.

Docs: https://docs.gradium.ai/api-reference/introduction.md
  TTS  POST {base}/speech/tts   JSON {text, voice_id, output_format, only_audio, model_name}
  STT  POST {base}/speech/asr?json_config={...}   raw audio body -> NDJSON lines with "text"
Auth header: x-api-key.  For realtime/streaming use the WebSocket endpoints or the `gradium` SDK.
Free tier caps a session at 1,500 characters; claim hackathon credits on Gradium's Discord.
"""

from __future__ import annotations

import json
import logging

import httpx

from app.config import Settings  # noqa: F401

log = logging.getLogger(__name__)


class VoiceError(Exception):
    pass


class Voice:
    def __init__(self, api_key: str, base_url: str, voice_id: str, language: str = "en",
                 http: httpx.Client | None = None, voice_id_de: str = ""):
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._voice_id = voice_id
        self._voice_id_de = voice_id_de
        self._language = language
        self._http = http or httpx.Client(timeout=60)

    @property
    def enabled(self) -> bool:
        return bool(self._api_key and self._base_url)

    def _headers(self, content_type: str) -> dict[str, str]:
        return {"x-api-key": self._api_key, "Content-Type": content_type}

    def tts(self, text: str, voice_id: str | None = None, output_format: str = "wav",
            language: str = "en") -> bytes:
        if not self.enabled:
            raise VoiceError("Gradium not configured")
        selected_voice = voice_id or (
            self._voice_id_de if language == "de" and self._voice_id_de else self._voice_id
        )
        r = self._http.post(
            f"{self._base_url}/speech/tts",
            headers=self._headers("application/json"),
            json={"text": text, "voice_id": selected_voice,
                  "output_format": output_format, "only_audio": True, "model_name": "default"},
        )
        if r.status_code >= 400:
            raise VoiceError(f"TTS failed: HTTP {r.status_code}")
        return r.content

    def stt(self, audio: bytes, mime: str = "audio/wav", language: str | None = None) -> str:
        if not self.enabled:
            raise VoiceError("Gradium not configured")
        cfg = json.dumps({"language": language or self._language})
        r = self._http.post(f"{self._base_url}/speech/asr", params={"json_config": cfg},
                            headers=self._headers(mime), content=audio)
        if r.status_code >= 400:
            raise VoiceError(f"STT failed: HTTP {r.status_code}")
        parts: list[str] = []
        for line in r.text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if msg.get("type") == "text" and msg.get("text"):
                parts.append(msg["text"])
        return " ".join(parts).strip()


def build_voice(settings: Settings) -> Voice:
    voice = Voice(settings.gradium_api_key, settings.gradium_base_url, settings.gradium_voice_id,
                  settings.gradium_language, voice_id_de=settings.gradium_voice_id_de)
    if not voice.enabled:
        log.warning("GRADIUM_API_KEY not set: voice disabled")
    return voice
