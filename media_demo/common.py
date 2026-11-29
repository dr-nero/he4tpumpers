#!/usr/bin/env python3
"""Shared paths, environment loading, error sanitization, and cost estimation for media_demo."""

from __future__ import annotations

import json
import os
import re
import subprocess
import urllib.parse
from pathlib import Path

from dotenv import load_dotenv

MEDIA_DEMO_DIR = Path(__file__).resolve().parent
REPO_ROOT = MEDIA_DEMO_DIR.parent
REFS_DIR = MEDIA_DEMO_DIR / "refs"
CLIPS_DIR = MEDIA_DEMO_DIR / "clips"
MOCKUP_DIR = MEDIA_DEMO_DIR / "mockup"
TMP_DIR = MEDIA_DEMO_DIR / "tmp"
FIXTURES_IMAGES_DIR = REPO_ROOT / "fixtures" / "reonic" / "images"

INTERVIEW_FULL_PATH = MEDIA_DEMO_DIR / "interview_full.mp4"
APP_SCREEN_PATH = MEDIA_DEMO_DIR / "app_screen.mp4"
FINAL_VIDEO_PATH = MEDIA_DEMO_DIR / "he4tpumpers_demo.mp4"

# Official Gemini API Standard Paid Tier pricing (as of Nov 2026)
# gemini-nano-banana-2.1: $30 / 1M output image tokens
IMAGE_COST_USD = {
    "1K": 0.0336,  # 1,120 tokens
    "2K": 0.0504,  # 1,680 tokens
    "4K": 0.1134,  # 3,780 tokens
}

# gemini-omni-1.2-flash: $12 / 1M output video tokens
OMNI_VIDEO_COST_PER_SEC_USD = {
    "360p": 0.0232,   # 1,931 tokens/s
    "720p": 0.0695,   # 5,792 tokens/s (~$1.04 / 15s)
    "1080p": 0.1043,  # 8,688 tokens/s (~$1.56 / 15s)
    "4k": 0.2085,     # 17,376 tokens/s (~$3.13 / 15s)
}


def ensure_dirs() -> None:
    """Create standard workspace subdirectories."""
    for d in (REFS_DIR, CLIPS_DIR, MOCKUP_DIR, TMP_DIR):
        d.mkdir(parents=True, exist_ok=True)


def load_env() -> None:
    """Load .env from repo root and media_demo/ without overriding explicit env vars."""
    for candidate in (REPO_ROOT / ".env", MEDIA_DEMO_DIR / ".env"):
        if candidate.exists():
            load_dotenv(candidate, override=False)


def get_api_key() -> str | None:
    """Retrieve GEMINI_API_KEY from environment after loading .env."""
    load_env()
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    return key or None


def require_api_key() -> str:
    """Return GEMINI_API_KEY or raise a helpful non-leaking error."""
    key = get_api_key()
    if not key:
        raise RuntimeError(
            "GEMINI_API_KEY is not set. Add `GEMINI_API_KEY=...` to `.env` in the repo root "
            "or export it in your shell before running Gemini generation steps."
        )
    return key


def strip_query_params(url: str | None) -> str:
    """Strip query parameters from a URL for safe logging."""
    if not url:
        return ""
    parsed = urllib.parse.urlparse(url)
    return urllib.parse.urlunparse(parsed._replace(query=""))


def sanitize_error(err: object) -> str:
    """Redact API keys, tokens, and sensitive query parameters from error strings."""
    if err is None:
        return ""
    text = str(err)
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if key and len(key) >= 8:
        text = text.replace(key, "[REDACTED_KEY]")
    text = re.sub(r"AIza[0-9A-Za-z_\-]{25,}", "[REDACTED_KEY]", text)
    text = re.sub(r"AQ\.[0-9A-Za-z_\-]{20,}", "[REDACTED_KEY]", text)
    text = re.sub(r"ya29\.[0-9A-Za-z_\-]+", "[REDACTED_TOKEN]", text)
    text = re.sub(r"Bearer\s+[A-Za-z0-9_\-\.]+", "Bearer [REDACTED_TOKEN]", text, flags=re.IGNORECASE)
    text = re.sub(
        r"([?&](?:key|api_key|apiKey|access_token|auth|signature)=)[^&\s\"'<>()]+",
        r"\1[REDACTED]",
        text,
    )
    text = re.sub(r"\s+", " ", text).strip()
    return text[:600] + ("..." if len(text) > 600 else "")


def _extract_rotation_deg(v_stream: dict) -> int:
    """Read display rotation degrees (handles iOS/Android .mov/.mp4 portrait screen recordings)."""
    tags = v_stream.get("tags") or {}
    if "rotate" in tags:
        try:
            return int(round(float(tags["rotate"])))
        except ValueError:
            pass
    for sd in v_stream.get("side_data_list") or []:
        if "rotation" in sd:
            try:
                return int(round(float(sd["rotation"])))
            except ValueError:
                pass
    return 0


def probe_video(path: Path) -> dict:
    """Return display width, height (rotation-aware), duration, fps, has_audio via ffprobe."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,width,height,r_frame_rate:stream_tags=rotate:stream_side_data=rotation",
        "-of",
        "json",
        str(path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
    data = json.loads(proc.stdout)
    streams = data.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), {})
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    raw_w = int(v_stream.get("width", 0))
    raw_h = int(v_stream.get("height", 0))
    rot = abs(_extract_rotation_deg(v_stream)) % 360
    width, height = (raw_h, raw_w) if rot in (90, 270) else (raw_w, raw_h)

    fps_raw = v_stream.get("r_frame_rate", "24/1")
    num, _, den = fps_raw.partition("/")
    fps = float(num) / float(den) if den and float(den) != 0 else float(num or 24)

    return {
        "width": width,
        "height": height,
        "duration": float(data.get("format", {}).get("duration", 0.0)),
        "fps": round(fps, 3),
        "has_audio": a_stream is not None,
    }
