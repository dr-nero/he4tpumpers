#!/usr/bin/env python3
"""Step B — Generate 4 x 15-second cartoon interview clips via gemini-omni-1.2-flash.

Uploads scientist.png and homeowner.png once via the Gemini Files API, waits until ACTIVE,
then runs scene1..scene4 concurrently through `client.interactions.create(...)` with
native lip-synced dialogue and audio.
"""

from __future__ import annotations

import argparse
import base64
import mimetypes
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from google import genai
from google.genai import errors, types

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    CLIPS_DIR,
    OMNI_VIDEO_COST_PER_SEC_USD,
    REFS_DIR,
    ensure_dirs,
    probe_video,
    require_api_key,
    sanitize_error,
    strip_query_params,
)
from storyboard import CHARACTER_REFS, SCENES

DEFAULT_VIDEO_MODEL = "gemini-omni-1.2-flash"


def upload_and_wait(client: genai.Client, path: Path) -> dict:
    """Upload a local reference image to the Gemini Files API and poll until ACTIVE."""
    if not path.exists():
        raise FileNotFoundError(
            f"Reference image missing: {path}. Run `generate_refs.py` first."
        )
    mime_type = mimetypes.guess_type(str(path))[0] or "image/png"
    print(f"[Step B] Uploading reference '{path.name}' ({mime_type})...")
    file_obj = client.files.upload(
        file=str(path),
        config=types.UploadFileConfig(display_name=path.name, mime_type=mime_type),
    )

    deadline = time.monotonic() + 180
    interval = 2.0
    while True:
        state = getattr(file_obj, "state", None)
        state_name = state.name if hasattr(state, "name") else str(state)
        if state == types.FileState.ACTIVE or state_name == "ACTIVE":
            uri = strip_query_params(getattr(file_obj, "uri", None))
            print(f"[Step B] Reference ready: {path.name} -> {uri}")
            return {"type": "image", "uri": uri, "mime_type": mime_type}
        if state == types.FileState.FAILED or state_name == "FAILED":
            raise RuntimeError(f"Gemini Files API processing failed for {path.name}.")
        if time.monotonic() > deadline:
            raise TimeoutError(f"Timed out waiting for uploaded reference {path.name} to become ACTIVE.")
        time.sleep(interval)
        interval = min(interval * 1.3, 8.0)
        file_obj = client.files.get(name=file_obj.name)


def _save_output_video(interaction, client: genai.Client, output_path: Path) -> None:
    """Download or decode the generated video from an Interaction response."""
    output_video = getattr(interaction, "output_video", None)
    video_uri = getattr(output_video, "uri", None) if output_video else None
    video_data = getattr(output_video, "data", None) if output_video else None

    if not video_uri and not video_data:
        for step in getattr(interaction, "steps", None) or []:
            for part in getattr(step, "content", None) or []:
                if getattr(part, "type", None) == "video":
                    video_uri = getattr(part, "uri", None)
                    video_data = getattr(part, "data", None)
                    if video_uri or video_data:
                        break

    if video_uri:
        print(f"[Step B] Downloading {output_path.name} from {strip_query_params(video_uri)}...")
        video_bytes = client.files.download(file=video_uri)
    elif video_data:
        video_bytes = base64.b64decode(video_data) if isinstance(video_data, str) else bytes(video_data)
    else:
        raise RuntimeError(f"No video output found in Gemini response for {output_path.name}.")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(video_bytes)


def generate_single_scene(
    scene: dict,
    ref_parts: list[dict],
    output_path: Path,
    model: str = DEFAULT_VIDEO_MODEL,
    resolution: str = "720p",
    aspect_ratio: str = "16:9",
    duration: int | None = None,
    timeout: int = 900,
    max_retries: int = 2,
    force: bool = False,
) -> dict:
    """Generate a single 15-second video clip with retries on transient API errors."""
    dur_sec = duration or scene["duration"]
    if output_path.exists() and not force:
        info = probe_video(output_path)
        print(
            f"[Step B] Reusing existing {output_path.name} "
            f"({info['width']}x{info['height']}, {info['duration']:.2f}s, audio={info['has_audio']})"
        )
        return {
            "id": scene["id"],
            "path": output_path,
            "generated": False,
            "elapsed_s": 0.0,
            "cost_usd": 0.0,
            "info": info,
        }

    require_api_key()
    t0 = time.monotonic()
    client = genai.Client(http_options=types.HttpOptions(api_version="v1beta", timeout=timeout * 1000))

    input_parts = [
        *ref_parts,
        {"type": "text", "text": scene["prompt"]},
    ]
    response_format = {
        "type": "video",
        "delivery": "uri",
        "aspect_ratio": aspect_ratio,
        "duration": f"{dur_sec}s",
        "resolution": resolution,
    }

    last_err: Exception | None = None
    for attempt in range(1, max_retries + 2):
        try:
            print(
                f"[Step B] Scene {scene['id']} ({scene['title']}) -> {model} "
                f"({dur_sec}s, {resolution}, {aspect_ratio}) [attempt {attempt}]..."
            )
            interaction = client.interactions.create(
                model=model,
                input=input_parts,
                response_format=response_format,
            )
            _save_output_video(interaction, client, output_path)
            info = probe_video(output_path)
            elapsed = time.monotonic() - t0
            est_cost = OMNI_VIDEO_COST_PER_SEC_USD.get(resolution, 0.0695) * dur_sec
            print(
                f"[Step B] Scene {scene['id']} done in {elapsed:.1f}s -> {output_path} "
                f"({info['width']}x{info['height']}, {info['duration']:.2f}s, audio={info['has_audio']}, ~${est_cost:.2f})"
            )
            return {
                "id": scene["id"],
                "path": output_path,
                "generated": True,
                "elapsed_s": elapsed,
                "cost_usd": est_cost,
                "interaction_id": getattr(interaction, "id", None),
                "info": info,
            }
        except Exception as exc:
            last_err = exc
            is_retryable = isinstance(exc, errors.APIError) and getattr(exc, "code", None) in (429, 500, 502, 503, 504)
            if attempt <= max_retries and (is_retryable or "timeout" in str(exc).lower()):
                wait_s = 10 * attempt
                print(
                    f"[Step B] Scene {scene['id']} transient error ({sanitize_error(exc)}). "
                    f"Retrying in {wait_s}s...",
                    file=sys.stderr,
                )
                time.sleep(wait_s)
                continue
            break

    raise RuntimeError(f"Scene {scene['id']} failed: {sanitize_error(last_err)}")


def generate_scenes(
    scene_ids: list[int] | None = None,
    model: str = DEFAULT_VIDEO_MODEL,
    resolution: str = "720p",
    aspect_ratio: str = "16:9",
    duration: int = 15,
    concurrency: int = 4,
    timeout: int = 900,
    force: bool = False,
) -> list[dict]:
    """Upload character refs once and generate requested scenes concurrently."""
    ensure_dirs()
    selected = [s for s in SCENES if not scene_ids or s["id"] in scene_ids]
    if not selected:
        raise ValueError(f"No matching scenes for IDs: {scene_ids}")

    # Check if all selected clips already exist and force=False (skip upload if nothing to generate)
    need_generation = [s for s in selected if force or not (CLIPS_DIR / s["filename"]).exists()]
    ref_parts: list[dict] = []
    if need_generation:
        require_api_key()
        upload_client = genai.Client(http_options=types.HttpOptions(api_version="v1beta", timeout=300 * 1000))
        scientist_path = REFS_DIR / CHARACTER_REFS["scientist"]["filename"]
        homeowner_path = REFS_DIR / CHARACTER_REFS["homeowner"]["filename"]
        # Order matters! First = elderly inventor, Second = nervous teenager (matches prompt wording)
        ref_parts = [
            upload_and_wait(upload_client, scientist_path),
            upload_and_wait(upload_client, homeowner_path),
        ]

    results = []
    with ThreadPoolExecutor(max_workers=max(1, min(concurrency, len(selected)))) as pool:
        futures = {
            pool.submit(
                generate_single_scene,
                scene=scene,
                ref_parts=ref_parts,
                output_path=CLIPS_DIR / scene["filename"],
                model=model,
                resolution=resolution,
                aspect_ratio=aspect_ratio,
                duration=duration,
                timeout=timeout,
                force=force,
            ): scene["id"]
            for scene in selected
        }
        for fut in as_completed(futures):
            results.append(fut.result())

    results.sort(key=lambda r: r["id"])
    return results


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate 4 x 15s cartoon interview scenes via Gemini Omni 1.2 Flash."
    )
    parser.add_argument(
        "--scenes",
        type=int,
        nargs="+",
        choices=[1, 2, 3, 4],
        default=None,
        help="Subset of scene numbers to generate (default: all 1 2 3 4)",
    )
    parser.add_argument("--model", default=DEFAULT_VIDEO_MODEL, help=f"Video model (default: {DEFAULT_VIDEO_MODEL})")
    parser.add_argument(
        "--resolution",
        default="720p",
        choices=["360p", "720p", "1080p", "4k"],
        help="Output resolution (default: 720p; use 360p for cheap drafts, 1080p for crisp finals)",
    )
    parser.add_argument("--duration", type=int, default=15, help="Duration per scene in seconds (3-15, default: 15)")
    parser.add_argument("--concurrency", type=int, default=4, help="Parallel scene requests (default: 4)")
    parser.add_argument("--timeout", type=int, default=900, help="HTTP timeout per request in seconds (default: 900)")
    parser.add_argument("--force", action="store_true", help="Regenerate clips even if they already exist")
    args = parser.parse_args()

    try:
        t0 = time.monotonic()
        results = generate_scenes(
            scene_ids=args.scenes,
            model=args.model,
            resolution=args.resolution,
            duration=args.duration,
            concurrency=args.concurrency,
            timeout=args.timeout,
            force=args.force,
        )
        total_cost = sum(r["cost_usd"] for r in results)
        print(
            f"[Step B] Complete in {time.monotonic() - t0:.1f}s. "
            f"Generated {sum(1 for r in results if r['generated'])}/{len(results)} clips "
            f"(~${total_cost:.2f} estimated)."
        )
    except Exception as exc:
        print(f"Error: {sanitize_error(exc)}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
