"""Settings from environment / .env. Secrets live only in .env (gitignored)."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(ROOT / ".env"), env_file_encoding="utf-8", extra="ignore")

    # online | offline | auto (online if Gemini is configured, else offline)
    llm_mode: str = "auto"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.8-flash"          # transcript facts online
    gemini_vision_model: str = "gemini-3.8-flash"   # photos
    llm_concurrency: int = Field(default=10, ge=1)
    local_llm_url: str = "http://127.0.0.1:8080"
    local_llm_model: str = "reonic-facts"
    local_llm_timeout: float = Field(default=300.0, gt=0)
    demo_vision: bool = False   # True: photo analysis from fixtures/reonic/image_catalog.json (no API key; demo/tests only)

    data_dir: str = str(ROOT / "data")

    clickhouse_host: str = ""
    clickhouse_port: int = 8443
    clickhouse_user: str = "default"
    clickhouse_password: str = ""
    clickhouse_secure: bool = True
    clickhouse_database: str = "default"

    tavily_api_key: str = ""

    vonage_api_key: str = ""
    vonage_api_secret: str = ""
    vonage_from: str = "SiteCopilot"
    vonage_sms_enabled: bool = False   # False: show a draft only; WhatsApp failures fall back to SMS
    vonage_channel: Literal["sms", "whatsapp"] = "sms"
    vonage_whatsapp_from: str = ""
    vonage_messages_sandbox: bool = True
    webhook_token: str = ""

    gradium_api_key: str = ""
    gradium_base_url: str = "https://api.gradium.ai/api"
    gradium_voice_id: str = "Bla6SbVMczYnOhfK"
    gradium_voice_id_de: str = ""
    gradium_language: str = "en"
    whisper_bin: str = r"C:\hack\whisper\Release\whisper-cli.exe"
    whisper_model: str = r"C:\hack\whisper\ggml-small-q5_1.bin"
    whisper_threads: int = Field(default=8, ge=1)
    whisper_extra_args: str = ""


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
