#!/usr/bin/env python3
"""End-to-end HE4TPUMPERS 60-second hackathon demo video pipeline.

Runs:
  Step A: Character references (`scientist.png`, `homeowner.png`) via `gemini-nano-banana-2.1`
  Step B: 4 x 15s cartoon clips (`scene1.mp4`..`scene4.mp4`) via `gemini-omni-1.2-flash`
  Step C: 60s Reonic Site Visit Copilot screen overlay (`app_screen.mp4`) via Playwright
  Step D: Normalization, stitching (`interview_full.mp4`), and bottom-left PiP composite (`he4tpumpers_demo.mp4`)
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    APP_SCREEN_PATH,
    CLIPS_DIR,
    FINAL_VIDEO_PATH,
    INTERVIEW_FULL_PATH,
    ensure_dirs,
    sanitize_error,
)
from composite import normalize_and_concat_scenes, overlay_app_screen
from generate_refs import generate_all_refs
from generate_scenes import generate_scenes
from record_app import record_app_screen
from storyboard import SCENES


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Run the complete HE4TPUMPERS 60-second promo video pipeline."
    )
    parser.add_argument(
        "--resolution",
        default="720p",
        choices=["360p", "720p", "1080p", "4k"],
        help="Gemini Omni video resolution (default: 720p; ~$4.17 for 60s)",
    )
    parser.add_argument("--image-size", default="1K", choices=["1K", "2K", "4K"], help="Character ref size (default: 1K)")
    parser.add_argument("--app-url", default=None, help="Real frontend URL for Step C (omit to use built-in Reonic mockup)")
    parser.add_argument("--scenes", type=int, nargs="+", choices=[1, 2, 3, 4], default=None, help="Only regenerate selected scenes")
    parser.add_argument("--concurrency", type=int, default=4, help="Parallel Omni Flash jobs (default: 4)")
    parser.add_argument("--only-refs", action="store_true", help="Stop after Step A so you can preview character refs first")
    parser.add_argument("--skip-refs", action="store_true", help="Skip Step A")
    parser.add_argument("--skip-scenes", action="store_true", help="Skip Step B")
    parser.add_argument("--skip-record", action="store_true", help="Skip Step C (reuse existing app_screen.mp4)")
    parser.add_argument("--skip-composite", action="store_true", help="Skip Step D")
    parser.add_argument("--force", action="store_true", help="Regenerate all assets even if cached")
    parser.add_argument("--force-record", action="store_true", help="Re-record app_screen.mp4 even if cached")
    args = parser.parse_args()

    ensure_dirs()
    t_start = time.monotonic()
    total_cost = 0.0

    try:
        # Step A — Character references
        if not args.skip_refs:
            ref_results = generate_all_refs(image_size=args.image_size, force=args.force)
            total_cost += sum(r["cost_usd"] for r in ref_results)
            if args.only_refs:
                print("\nStopped after Step A (--only-refs). Inspect media_demo/refs/ before generating scenes.")
                return

        # Step C can run right after refs (or reuse existing app_screen.mp4)
        if not args.skip_record:
            record_app_screen(
                output_path=APP_SCREEN_PATH,
                url=args.app_url,
                duration=60.0,
                force=args.force or args.force_record,
            )

        # Step B — 4 x 15s Omni Flash cartoon scenes
        if not args.skip_scenes:
            scene_results = generate_scenes(
                scene_ids=args.scenes,
                resolution=args.resolution,
                concurrency=args.concurrency,
                force=args.force,
            )
            total_cost += sum(r["cost_usd"] for r in scene_results)

        # Step D — Stitch + PiP composite
        if not args.skip_composite:
            scene_paths = [CLIPS_DIR / s["filename"] for s in SCENES]
            normalize_and_concat_scenes(scene_paths, output_path=INTERVIEW_FULL_PATH)
            overlay_app_screen(
                interview_path=INTERVIEW_FULL_PATH,
                overlay_path=APP_SCREEN_PATH,
                output_path=FINAL_VIDEO_PATH,
            )

        elapsed = time.monotonic() - t_start
        print("\n" + "=" * 62)
        print("HE4TPUMPERS DEMO VIDEO PIPELINE SUMMARY")
        print("=" * 62)
        print(f"Final video:     {FINAL_VIDEO_PATH}")
        print(f"Interview only:  {INTERVIEW_FULL_PATH}")
        print(f"App overlay:     {APP_SCREEN_PATH}")
        print(f"Total runtime:   {elapsed:.1f}s")
        print(f"Estimated cost:  ~${total_cost:.2f} USD (cached steps = $0.00)")
        print("=" * 62)

    except Exception as exc:
        print(f"\nPipeline failed: {sanitize_error(exc)}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
