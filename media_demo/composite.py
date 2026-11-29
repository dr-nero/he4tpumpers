#!/usr/bin/env python3
"""Step D — Stitch 4 cartoon scenes and composite a vertical portrait smartphone overlay on the left.

Designed as a 1:1 drop-in compositor for BOTH our Playwright portrait mockup (780x1688) AND any
real portrait iOS/Android screen recording (.mp4 or .mov, including rotation metadata):

  .venv/bin/python media_demo/composite.py --overlay-only --overlay path/to/ios_recording.mov

Places the phone vertically on the left edge at ~83% of the video height (leaving ~74% of the
16:9 canvas open on the right for the characters), wrapped in a minimal sleek phone bezel with
rounded corners and subtle drop shadow.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    APP_SCREEN_PATH,
    CLIPS_DIR,
    FINAL_VIDEO_PATH,
    INTERVIEW_FULL_PATH,
    TMP_DIR,
    ensure_dirs,
    probe_video,
)
from storyboard import SCENES


def run_ffmpeg(args: list[str], label: str) -> None:
    cmd = ["ffmpeg", "-y", *args]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed during {label}:\n{proc.stderr[-1200:]}")


def normalize_and_concat_scenes(
    scene_paths: list[Path],
    output_path: Path = INTERVIEW_FULL_PATH,
    target_fps: int = 24,
    clip_duration: float = 15.0,
) -> Path:
    """Normalize resolution, fps, pixel format, and audio across scenes, then concatenate cleanly."""
    ensure_dirs()
    missing = [p for p in scene_paths if not p.exists()]
    if missing:
        raise FileNotFoundError(
            "Missing scene clip(s): " + ", ".join(str(p) for p in missing)
        )

    first_info = probe_video(scene_paths[0])
    target_w = first_info["width"] or 1280
    target_h = first_info["height"] or 720
    target_w -= target_w % 2
    target_h -= target_h % 2

    norm_dir = TMP_DIR / "norm"
    norm_dir.mkdir(parents=True, exist_ok=True)
    norm_paths: list[Path] = []

    print(
        f"[Step D] Normalizing {len(scene_paths)} scenes -> {target_w}x{target_h} @ {target_fps}fps, 48kHz stereo..."
    )
    for idx, src in enumerate(scene_paths, start=1):
        info = probe_video(src)
        dst = norm_dir / f"norm_scene{idx}.mp4"
        vf = (
            f"scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,"
            f"pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2:color=black,"
            f"fps={target_fps},setsar=1,format=yuv420p"
        )

        ffmpeg_args = ["-i", str(src)]
        if info["has_audio"]:
            af = (
                f"aresample=48000,aformat=channel_layouts=stereo,"
                f"loudnorm=I=-16:TP=-1.5:LRA=11,"
                f"apad=whole_dur={clip_duration:.3f},atrim=0:{clip_duration:.3f}"
            )
            ffmpeg_args += [
                "-vf",
                vf,
                "-af",
                af,
                "-t",
                f"{clip_duration:.3f}",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "17",
                "-c:a",
                "aac",
                "-ar",
                "48000",
                "-ac",
                "2",
                "-b:a",
                "192k",
                str(dst),
            ]
        else:
            ffmpeg_args += [
                "-f",
                "lavfi",
                "-i",
                "anullsrc=channel_layout=stereo:sample_rate=48000",
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-vf",
                vf,
                "-t",
                f"{clip_duration:.3f}",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "17",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                str(dst),
            ]

        run_ffmpeg(ffmpeg_args, f"normalizing scene {idx}")
        norm_paths.append(dst)

    concat_list = norm_dir / "concat.txt"
    concat_list.write_text(
        "\n".join(f"file '{p.resolve().as_posix()}'" for p in norm_paths) + "\n",
        encoding="utf-8",
    )

    print(f"[Step D] Concatenating into {output_path}...")
    run_ffmpeg(
        [
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_list),
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "17",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
        "concatenating normalized scenes",
    )

    out_info = probe_video(output_path)
    print(
        f"[Step D] Stitched interview ready: {output_path} "
        f"({out_info['width']}x{out_info['height']}, {out_info['duration']:.2f}s)"
    )
    return output_path


def build_phone_frame_assets(
    screen_w: int,
    screen_h: int,
    bezel: int = 8,
    shadow_pad: int = 24,
) -> tuple[Path, Path, int]:
    """Generate rounded screen alpha mask and minimal sleek smartphone chassis bezel with drop shadow.

    Intentionally keeps the bezel ultra-minimal (no intrusive top notch overlapping the screen) so
    both our mockup and any real iOS/Android screen recording drop in 1:1 with zero clipping.
    """
    ensure_dirs()
    screen_radius = max(20, int(round(screen_w * 0.11)))
    outer_radius = screen_radius + bezel

    mask_path = TMP_DIR / f"phone_mask_{screen_w}x{screen_h}.png"
    bezel_path = TMP_DIR / f"phone_bezel_{screen_w}x{screen_h}.png"

    # 1. Anti-aliased rounded screen mask (2x supersampled for razor-smooth corners)
    ss = 2
    mask_hi = Image.new("L", (screen_w * ss, screen_h * ss), 0)
    m_draw = ImageDraw.Draw(mask_hi)
    m_draw.rounded_rectangle(
        [(0, 0), (screen_w * ss - 1, screen_h * ss - 1)],
        radius=screen_radius * ss,
        fill=255,
    )
    mask = mask_hi.resize((screen_w, screen_h), Image.Resampling.LANCZOS)
    mask.save(mask_path)

    # 2. Minimal dark titanium phone body + subtle hardware side buttons + soft drop shadow
    frame_w = screen_w + 2 * (bezel + shadow_pad)
    frame_h = screen_h + 2 * (bezel + shadow_pad)
    canvas = Image.new("RGBA", (frame_w, frame_h), (0, 0, 0, 0))

    # Soft directional drop shadow
    shadow = Image.new("RGBA", (frame_w, frame_h), (0, 0, 0, 0))
    s_draw = ImageDraw.Draw(shadow)
    s_draw.rounded_rectangle(
        [
            (shadow_pad + 3, shadow_pad + 7),
            (frame_w - shadow_pad + 2, frame_h - shadow_pad + 6),
        ],
        radius=outer_radius,
        fill=(0, 0, 0, 175),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=12))
    canvas.alpha_composite(shadow)

    # Subtle side hardware buttons (power button on right, volume rocker on left)
    b_draw = ImageDraw.Draw(canvas)
    btn_thick = max(2, bezel // 3)
    left_edge = shadow_pad - btn_thick + 1
    right_edge = frame_w - shadow_pad - 1
    # Volume buttons (left)
    b_draw.rounded_rectangle(
        [(left_edge, shadow_pad + int(screen_h * 0.19)), (shadow_pad + 1, shadow_pad + int(screen_h * 0.27))],
        radius=2,
        fill=(71, 85, 105, 235),
    )
    b_draw.rounded_rectangle(
        [(left_edge, shadow_pad + int(screen_h * 0.29)), (shadow_pad + 1, shadow_pad + int(screen_h * 0.37))],
        radius=2,
        fill=(71, 85, 105, 235),
    )
    # Power button (right)
    b_draw.rounded_rectangle(
        [(right_edge, shadow_pad + int(screen_h * 0.24)), (right_edge + btn_thick, shadow_pad + int(screen_h * 0.35))],
        radius=2,
        fill=(71, 85, 105, 235),
    )

    # Phone chassis outer metallic rim + matte obsidian bezel
    outer_box = [
        (shadow_pad, shadow_pad),
        (frame_w - shadow_pad - 1, frame_h - shadow_pad - 1),
    ]
    b_draw.rounded_rectangle(
        outer_box,
        radius=outer_radius,
        fill=(12, 16, 26, 255),
        outline=(100, 116, 139, 225),
        width=2,
    )
    # Subtle inner rim framing the glass
    inner_rim = [
        (shadow_pad + bezel - 1, shadow_pad + bezel - 1),
        (frame_w - shadow_pad - bezel, frame_h - shadow_pad - bezel),
    ]
    b_draw.rounded_rectangle(
        inner_rim,
        radius=screen_radius + 1,
        outline=(30, 41, 59, 240),
        width=1,
    )

    canvas.save(bezel_path)
    return mask_path, bezel_path, screen_radius


def overlay_app_screen(
    interview_path: Path = INTERVIEW_FULL_PATH,
    overlay_path: Path = APP_SCREEN_PATH,
    output_path: Path = FINAL_VIDEO_PATH,
    height_ratio: float = 0.83,
    left_padding: int | None = None,
    retime: bool = True,
) -> Path:
    """Composite a portrait mobile recording vertically along the left edge (~83% video height).

    Works 1:1 with both our Playwright mockup (780x1688) and any real portrait iOS/Android
    screen recording (.mp4/.mov) — automatically adapts aspect ratio, rotation, and duration.
    """
    if not interview_path.exists():
        raise FileNotFoundError(f"Main interview video not found: {interview_path}")
    if not overlay_path.exists():
        raise FileNotFoundError(f"App overlay video not found: {overlay_path}")

    main_info = probe_video(interview_path)
    ov_info = probe_video(overlay_path)

    main_w = main_info["width"]
    main_h = main_info["height"]
    main_dur = main_info["duration"]
    main_fps = int(round(main_info["fps"] or 24))

    # Scale bezel & left margin gracefully for 360p / 720p / 1080p / 4K
    bezel = max(5, int(round(main_h * 0.011)))
    shadow_pad = max(16, int(round(main_h * 0.032)))
    pad_x = left_padding if left_padding is not None else max(18, int(round(main_w * 0.022)))

    # Target outer phone height = ~83% of video height; derive exact inner screen dimensions
    target_outer_h = int(round(main_h * height_ratio))
    screen_h = max(120, target_outer_h - 2 * bezel)
    screen_h -= screen_h % 2

    # Adapt phone width automatically to the source portrait recording's aspect ratio (~9:19.5 default)
    if ov_info["width"] > 0 and ov_info["height"] > 0:
        ov_aspect = ov_info["width"] / ov_info["height"]
    else:
        ov_aspect = 390.0 / 844.0

    # Guardrail: keep phone width <= 28% of frame so right >= 70% stays completely open for characters
    max_screen_w = int(round(main_w * 0.26))
    screen_w = min(int(round(screen_h * ov_aspect)), max_screen_w)
    screen_w -= screen_w % 2

    mask_path, bezel_path, _ = build_phone_frame_assets(
        screen_w=screen_w,
        screen_h=screen_h,
        bezel=bezel,
        shadow_pad=shadow_pad,
    )

    # Left-aligned, vertically centered phone placement
    screen_x = pad_x + bezel
    screen_y = (main_h - screen_h) // 2
    bezel_x = screen_x - bezel - shadow_pad
    bezel_y = screen_y - bezel - shadow_pad

    # Auto-retime overlay smoothly if a real iOS/Android recording differs noticeably from main duration
    ov_pts = ""
    if retime and ov_info["duration"] > 0 and abs(ov_info["duration"] - main_dur) > 1.5:
        factor = main_dur / ov_info["duration"]
        ov_pts = f"setpts={factor:.6f}*PTS,"
        print(
            f"[Step D] Retiming portrait recording {ov_info['duration']:.2f}s -> {main_dur:.2f}s "
            f"(speed {1.0/factor:.2f}x)"
        )

    # Scale + cover-crop cleanly into the rounded screen aperture (1:1 zero-distortion fit)
    filter_complex = (
        f"[1:v]{ov_pts}fps={main_fps},"
        f"scale={screen_w}:{screen_h}:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop={screen_w}:{screen_h},setsar=1,format=rgba[phone_raw];"
        f"[2:v]format=gray[phone_mask];"
        f"[phone_raw][phone_mask]alphamerge[phone_round];"
        f"[0:v][3:v]overlay={bezel_x}:{bezel_y}:shortest=0:format=auto[with_bezel];"
        f"[with_bezel][phone_round]overlay={screen_x}:{screen_y}:eof_action=repeat:format=auto,format=yuv420p[vout]"
    )

    occ_pct = ((screen_x + screen_w + bezel) / main_w) * 100.0
    print(
        f"[Step D] Compositing vertical phone ({screen_w}x{screen_h}, {height_ratio*100:.0f}% height, "
        f"right {100.0 - occ_pct:.1f}% open) -> {output_path}..."
    )
    run_ffmpeg(
        [
            "-i",
            str(interview_path),
            "-i",
            str(overlay_path),
            "-loop",
            "1",
            "-i",
            str(mask_path),
            "-loop",
            "1",
            "-i",
            str(bezel_path),
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-map",
            "0:a?",
            "-t",
            f"{main_dur:.3f}",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
        "compositing vertical phone overlay",
    )

    final_info = probe_video(output_path)
    print(
        f"[Step D] Final demo ready: {output_path} "
        f"({final_info['width']}x{final_info['height']}, {final_info['fps']} fps, {final_info['duration']:.2f}s)"
    )
    return output_path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Concatenate scene1..4 into interview_full.mp4 and composite left vertical portrait phone overlay."
    )
    parser.add_argument(
        "--clips-dir",
        type=Path,
        default=CLIPS_DIR,
        help=f"Directory containing scene1.mp4..scene4.mp4 (default: {CLIPS_DIR})",
    )
    parser.add_argument(
        "--interview",
        type=Path,
        default=INTERVIEW_FULL_PATH,
        help=f"Stitched interview output path (default: {INTERVIEW_FULL_PATH})",
    )
    parser.add_argument(
        "--overlay",
        type=Path,
        default=APP_SCREEN_PATH,
        help=f"Portrait mobile screen recording (.mp4/.mov) to composite on the left (default: {APP_SCREEN_PATH})",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=FINAL_VIDEO_PATH,
        help=f"Final composited MP4 output path (default: {FINAL_VIDEO_PATH})",
    )
    parser.add_argument(
        "--height-ratio",
        type=float,
        default=0.83,
        help="Outer phone height as fraction of video height (default: 0.83, i.e. 83%%)",
    )
    parser.add_argument(
        "--left-padding",
        type=int,
        default=None,
        help="Left-edge margin in pixels (default: ~2.2%% of video width, e.g. 28px at 720p)",
    )
    parser.add_argument(
        "--no-retime",
        action="store_true",
        help="Do not speed-adjust overlay duration if it differs from interview length",
    )
    parser.add_argument(
        "--overlay-only",
        action="store_true",
        help="Skip scene concat and reuse existing interview_full.mp4 (instant 1:1 iOS/Android recording swap!)",
    )
    args = parser.parse_args()

    if not args.overlay_only:
        scene_paths = [args.clips_dir / s["filename"] for s in SCENES]
        normalize_and_concat_scenes(scene_paths, output_path=args.interview)

    overlay_app_screen(
        interview_path=args.interview,
        overlay_path=args.overlay,
        output_path=args.output,
        height_ratio=args.height_ratio,
        left_padding=args.left_padding,
        retime=not args.no_retime,
    )


if __name__ == "__main__":
    main()
