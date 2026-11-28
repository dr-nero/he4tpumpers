#!/usr/bin/env python3
"""Step C — Record 60-second mobile portrait Reonic Copilot screen overlay (media_demo/app_screen.mp4).

Captures a crisp Retina portrait viewport: 390x844 CSS px @ 2x DPR (780x1688, ~9:19.5 aspect ratio),
matching modern iPhone/Android screen recordings 1:1 so a real mobile recording can drop straight in later.

Supports two modes:
  1. Default (mockup): serves our interactive mobile Reonic Copilot mockup using the real photos
     in `fixtures/reonic/images/` and runs a choreographed 60s walkthrough synced to Scenes 1-4.
  2. Live URL (`--url http://...` or Cloud Run URL): opens the real mobile web app at 390x844 @ 2x,
     supports `--interactive` manual walkthrough, and exports crisp 780x1688 MP4.
"""

from __future__ import annotations

import argparse
import http.server
import shutil
import socketserver
import subprocess
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    APP_SCREEN_PATH,
    FIXTURES_IMAGES_DIR,
    MOCKUP_DIR,
    TMP_DIR,
    ensure_dirs,
    probe_video,
)

MOBILE_CSS_W = 390
MOBILE_CSS_H = 844
MOBILE_DPR = 2
MOBILE_OUT_W = MOBILE_CSS_W * MOBILE_DPR  # 780
MOBILE_OUT_H = MOBILE_CSS_H * MOBILE_DPR  # 1688


class MockupRequestHandler(http.server.SimpleHTTPRequestHandler):
    """Serve media_demo/mockup/ at `/` and fixtures/reonic/images/ at `/fixtures-images/`."""

    def translate_path(self, path: str) -> str:
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean.startswith("/fixtures-images/"):
            rel = clean[len("/fixtures-images/") :].lstrip("/")
            return str(FIXTURES_IMAGES_DIR / rel)
        if clean in ("", "/"):
            return str(MOCKUP_DIR / "index.html")
        return str(MOCKUP_DIR / clean.lstrip("/"))

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        pass


class _ReusableTCPServer(socketserver.TCPServer):
    allow_reuse_address = True


def start_mockup_server() -> tuple[_ReusableTCPServer, int]:
    server = _ReusableTCPServer(("127.0.0.1", 0), MockupRequestHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def tap_element(page: Page, selector: str) -> None:
    """Scroll element into view cleanly and simulate a crisp mobile tap."""
    loc = page.locator(selector).first
    loc.wait_for(state="visible", timeout=10_000)
    loc.scroll_into_view_if_needed()
    time.sleep(0.25)
    box = loc.bounding_box()
    if not box:
        loc.click()
        return
    tx = box["x"] + box["width"] / 2.0
    ty = box["y"] + box["height"] / 2.0
    page.mouse.move(tx, ty, steps=8)
    page.mouse.down()
    time.sleep(0.14)
    page.mouse.up()


def wait_until(t0: float, target_sec: float) -> None:
    remaining = target_sec - (time.monotonic() - t0)
    if remaining > 0:
        time.sleep(remaining)


def run_mockup_choreography(page: Page, duration: float = 60.0) -> None:
    """Drive the 4 x 15s mobile Reonic Copilot beats synced tightly to Scenes 1-4."""
    t0 = time.monotonic()

    # --- SCENE 1 (0-15s): Arrival & Messy Photo Dump ---
    wait_until(t0, 2.0)
    tap_element(page, "#btn-load-dump")
    # Ingest animation (~5.4s) cascades all 6 photos + transcript + 4 steps -> opens Flags at ~7.6s
    wait_until(t0, 14.8)

    # --- SCENE 2 (15-30s): Old Wooden Fuse Board + Suspected Asbestos Roof ---
    wait_until(t0, 15.2)
    page.evaluate("window.__demoHooks.spotlightCard('card-meter')")
    wait_until(t0, 19.6)
    tap_element(page, "#btn-resolve-meter")

    wait_until(t0, 22.0)
    page.evaluate("window.__demoHooks.spotlightCard('card-asbestos')")
    wait_until(t0, 26.8)
    tap_element(page, "#btn-resolve-asbestos")
    wait_until(t0, 28.8)
    page.evaluate("window.__demoHooks.spotlightCard(null)")

    # --- SCENE 3 (30-45s): Caught Lying — Photo vs Transcript Conflict ---
    wait_until(t0, 30.0)
    tap_element(page, "#tab-conflict")
    wait_until(t0, 35.5)
    page.evaluate("window.__demoHooks.scrollBody(140)")
    wait_until(t0, 41.0)
    tap_element(page, "#btn-confirm-tank")

    # --- SCENE 4 (45-60s): Missing HAK Photo Fixed Live & Closer ---
    wait_until(t0, 45.0)
    tap_element(page, "#tab-missing")
    wait_until(t0, 49.2)
    tap_element(page, "#btn-upload-hak")
    # Hold cleanly to exact target duration (+ lead-in trim safety pad)
    wait_until(t0, duration + 1.4)


def run_live_url_walkthrough(page: Page, duration: float, interactive: bool) -> None:
    """Record a live mobile frontend URL interactively or via timed scroll."""
    if interactive:
        print(f"Interactive mobile recording active (390x844 @ 2x). Perform your ~{duration:.0f}s walkthrough.")
        print("Press Enter in this terminal when finished...")
        try:
            input()
        except EOFError:
            time.sleep(duration)
        return

    t0 = time.monotonic()
    wait_until(t0, 4.0)
    for frac in (0.25, 0.5, 0.75, 1.0, 0.0):
        page.evaluate(
            "(f) => window.scrollTo({ top: document.body.scrollHeight * f, behavior: 'smooth' })",
            frac,
        )
        time.sleep(max(2.0, (duration - 6.0) / 5.0))
    wait_until(t0, duration + 0.6)


def transcode_to_mp4(raw_webm: Path, output_mp4: Path, target_duration: float, fps: int = 24) -> None:
    """Convert Playwright portrait WebM capture to crisp 780x1688 H.264 MP4 of exact duration."""
    info = probe_video(raw_webm)
    actual_dur = info["duration"]

    # Trim initial 0.5s browser startup blank frame so frame 0 is crisp painted UI
    lead_trim = 0.5 if actual_dur > target_duration + 0.6 else 0.0
    usable_dur = max(0.1, actual_dur - lead_trim)

    vf_parts = [
        f"scale={MOBILE_OUT_W}:{MOBILE_OUT_H}:flags=lanczos",
        f"fps={fps}",
        "setsar=1",
        "format=yuv420p",
    ]
    if actual_dur > 0 and abs(usable_dur - target_duration) > 3.0:
        pts_factor = target_duration / usable_dur
        vf_parts.insert(0, f"setpts={pts_factor:.6f}*PTS")
        print(f"Retiming live recording from {usable_dur:.2f}s -> {target_duration:.2f}s (setpts={pts_factor:.3f})")

    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{lead_trim:.3f}",
        "-i",
        str(raw_webm),
        "-vf",
        ",".join(vf_parts),
        "-t",
        f"{target_duration:.3f}",
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "17",
        "-movflags",
        "+faststart",
        str(output_mp4),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed converting recording:\n{proc.stderr[-800:]}")


def record_app_screen(
    output_path: Path = APP_SCREEN_PATH,
    url: str | None = None,
    duration: float = 60.0,
    fps: int = 24,
    interactive: bool = False,
    force: bool = False,
) -> Path:
    ensure_dirs()
    if output_path.exists() and not force:
        info = probe_video(output_path)
        print(
            f"[Step C] Reusing existing app screen recording: {output_path} "
            f"({info['width']}x{info['height']}, {info['duration']:.2f}s)"
        )
        return output_path

    raw_dir = TMP_DIR / "pw_videos"
    if raw_dir.exists():
        shutil.rmtree(raw_dir)
    raw_dir.mkdir(parents=True, exist_ok=True)

    server = None
    target_url = url
    mode = "live" if url else "mockup"
    if not target_url:
        server, port = start_mockup_server()
        target_url = f"http://127.0.0.1:{port}/"
        print(f"[Step C] Serving mobile portrait Reonic Copilot mockup at {target_url}")
    else:
        print(f"[Step C] Recording live mobile app URL: {target_url}")

    raw_video_path: Path | None = None
    try:
        with sync_playwright() as p:
            # Launch Chromium at native 2x Retina pixel scale matching 390x844 -> 780x1688 video.
            # NOTE: Using viewport=780x1688 + CSS zoom=2 fills 100% of the 780x1688 screencast
            # frame with crisp 2x pixels (avoiding Playwright's DPR=2 top-left quadrant padding bug).
            browser = p.chromium.launch(headless=not interactive)
            context = browser.new_context(
                viewport={"width": MOBILE_OUT_W, "height": MOBILE_OUT_H},
                device_scale_factor=1,
                is_mobile=True,
                has_touch=True,
                record_video_dir=str(raw_dir),
                record_video_size={"width": MOBILE_OUT_W, "height": MOBILE_OUT_H},
            )
            page = context.new_page()
            page.add_init_script(
                f"document.addEventListener('DOMContentLoaded', () => {{ document.documentElement.style.zoom = '{MOBILE_DPR}'; }});"
            )
            page.goto(target_url, wait_until="networkidle")
            page.evaluate(f"document.documentElement.style.zoom = '{MOBILE_DPR}'")
            if mode == "mockup":
                print(
                    f"[Step C] Recording choreographed {duration:.0f}s mobile walkthrough "
                    f"({MOBILE_CSS_W}x{MOBILE_CSS_H} @ {MOBILE_DPR}x -> {MOBILE_OUT_W}x{MOBILE_OUT_H})..."
                )
                run_mockup_choreography(page, duration=duration)
            else:
                run_live_url_walkthrough(page, duration=duration, interactive=interactive)

            video = page.video
            context.close()
            if video:
                raw_video_path = Path(video.path())
            browser.close()
    finally:
        if server:
            server.shutdown()
            server.server_close()

    if not raw_video_path or not raw_video_path.exists():
        raise RuntimeError("Playwright did not produce a video file.")

    raw_info = probe_video(raw_video_path)
    print(f"[Step C] Raw Playwright capture: {raw_info['width']}x{raw_info['height']}, {raw_info['duration']:.2f}s")
    print(f"[Step C] Encoding crisp {MOBILE_OUT_W}x{MOBILE_OUT_H} portrait MP4 -> {output_path}...")
    transcode_to_mp4(raw_video_path, output_path, target_duration=duration, fps=fps)
    info = probe_video(output_path)
    print(
        f"[Step C] Done: {output_path} "
        f"({info['width']}x{info['height']}, {info['fps']} fps, {info['duration']:.2f}s)"
    )
    return output_path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Record 60-second mobile portrait (390x844 @ 2x -> 780x1688) Reonic Copilot overlay."
    )
    parser.add_argument("--url", default=None, help="Live frontend URL to record (omit to use built-in mobile mockup)")
    parser.add_argument("--output", type=Path, default=APP_SCREEN_PATH, help=f"Output MP4 path (default: {APP_SCREEN_PATH})")
    parser.add_argument("--duration", type=float, default=60.0, help="Target recording duration in seconds (default: 60)")
    parser.add_argument("--fps", type=int, default=24, help="Output framerate (default: 24)")
    parser.add_argument("--interactive", action="store_true", help="Open visible browser for manual mobile click-through")
    parser.add_argument("--force", action="store_true", help="Re-record even if output already exists")
    args = parser.parse_args()

    record_app_screen(
        output_path=args.output,
        url=args.url,
        duration=args.duration,
        fps=args.fps,
        interactive=args.interactive,
        force=args.force,
    )


if __name__ == "__main__":
    main()
