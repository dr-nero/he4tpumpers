#!/usr/bin/env python3
"""Step A — Generate consistent character reference images (scientist.png, homeowner.png).

Uses the official google-genai Python SDK with `gemini-nano-banana-2.1` via Interactions API.
"""

from __future__ import annotations

import argparse
import base64
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from google import genai
from google.genai import types
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    IMAGE_COST_USD,
    REFS_DIR,
    ensure_dirs,
    require_api_key,
    sanitize_error,
)
from storyboard import CHARACTER_REFS

DEFAULT_IMAGE_MODEL = "gemini-nano-banana-2.1"


def _extract_image_bytes(interaction, client: genai.Client) -> bytes:
    """Extract raw image bytes from an Interaction response (output_image or steps fallback)."""
    img = getattr(interaction, "output_image", None)
    if img is not None:
        data = getattr(img, "data", None)
        if data:
            return base64.b64decode(data) if isinstance(data, str) else bytes(data)
        uri = getattr(img, "uri", None)
        if uri:
            return client.files.download(file=uri)

    # Fallback: scan steps for model_output image content
    for step in getattr(interaction, "steps", None) or []:
        for part in getattr(step, "content", None) or []:
            if getattr(part, "type", None) == "image":
                data = getattr(part, "data", None)
                if data:
                    return base64.b64decode(data) if isinstance(data, str) else bytes(data)
                uri = getattr(part, "uri", None)
                if uri:
                    return client.files.download(file=uri)

    raise RuntimeError("No image data returned by Gemini API.")


def generate_single_ref(
    name: str,
    prompt: str,
    output_path: Path,
    model: str = DEFAULT_IMAGE_MODEL,
    aspect_ratio: str = "1:1",
    image_size: str = "1K",
    timeout: int = 180,
    force: bool = False,
) -> dict:
    """Generate and save a single character reference image."""
    if output_path.exists() and not force:
        with Image.open(output_path) as im:
            w, h = im.size
        print(f"[Step A] Reusing existing reference: {output_path} ({w}x{h})")
        return {"name": name, "path": output_path, "generated": False, "elapsed_s": 0.0, "cost_usd": 0.0}

    require_api_key()
    t0 = time.monotonic()
    print(f"[Step A] Generating '{name}' via {model} ({aspect_ratio}, {image_size})...")

    client = genai.Client(http_options=types.HttpOptions(timeout=timeout * 1000))
    try:
        interaction = client.interactions.create(
            model=model,
            input=prompt,
            response_format={
                "type": "image",
                "aspect_ratio": aspect_ratio,
                "image_size": image_size,
            },
        )
        img_bytes = _extract_image_bytes(interaction, client)
    except Exception as exc:
        raise RuntimeError(f"Failed generating '{name}': {sanitize_error(exc)}") from exc

    output_path.parent.mkdir(parents=True, exist_ok=True)
    # Normalize returned image bytes (may be JPEG or PNG) to true PNG matching .png extension
    from io import BytesIO

    with Image.open(BytesIO(img_bytes)) as im:
        w, h = im.size
        im.save(output_path, format="PNG")

    elapsed = time.monotonic() - t0
    est_cost = IMAGE_COST_USD.get(image_size.upper(), 0.0336)
    print(f"[Step A] Saved {output_path} ({w}x{h}) in {elapsed:.1f}s (~${est_cost:.4f})")
    return {
        "name": name,
        "path": output_path,
        "generated": True,
        "elapsed_s": elapsed,
        "cost_usd": est_cost,
    }


def generate_all_refs(
    model: str = DEFAULT_IMAGE_MODEL,
    aspect_ratio: str = "1:1",
    image_size: str = "1K",
    force: bool = False,
) -> list[dict]:
    """Generate scientist.png and homeowner.png concurrently."""
    ensure_dirs()
    results = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = {
            pool.submit(
                generate_single_ref,
                name=key,
                prompt=cfg["prompt"],
                output_path=REFS_DIR / cfg["filename"],
                model=model,
                aspect_ratio=aspect_ratio,
                image_size=image_size,
                force=force,
            ): key
            for key, cfg in CHARACTER_REFS.items()
        }
        for fut in as_completed(futures):
            results.append(fut.result())

    results.sort(key=lambda r: r["name"])
    return results


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate character reference images (scientist.png, homeowner.png) via Gemini Nano Banana 2.1."
    )
    parser.add_argument("--model", default=DEFAULT_IMAGE_MODEL, help=f"Image model (default: {DEFAULT_IMAGE_MODEL})")
    parser.add_argument("--aspect-ratio", default="1:1", help="Aspect ratio (default: 1:1)")
    parser.add_argument("--size", default="1K", choices=["1K", "2K", "4K"], help="Output image size (default: 1K)")
    parser.add_argument("--force", action="store_true", help="Regenerate even if files already exist")
    args = parser.parse_args()

    try:
        results = generate_all_refs(
            model=args.model,
            aspect_ratio=args.aspect_ratio,
            image_size=args.size,
            force=args.force,
        )
        total_cost = sum(r["cost_usd"] for r in results)
        print(f"[Step A] Complete. Total estimated image cost: ${total_cost:.4f}")
    except Exception as exc:
        print(f"Error: {sanitize_error(exc)}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
