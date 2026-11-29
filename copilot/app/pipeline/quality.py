"""Upload-time photo quality gate: plain code, no model, no network, so it also works offline.

Port of the team's src/visits/quickCheck.ts with the same thresholds (tuned there so none of the 45 good
fixture photos is rejected): sharpness = variance of the Laplacian, mean brightness, and the share of
near-white pixels on a 512 px greyscale copy. It only advises: the photo is always kept and analysed.
"""

from __future__ import annotations

import io

from PIL import Image, ImageFilter, ImageOps, ImageStat

ANALYSIS_SIZE = 512
MIN_SHARPNESS = 100.0
MIN_BRIGHTNESS = 40.0
MAX_BRIGHTNESS = 215.0
NEAR_WHITE = 250
MAX_NEAR_WHITE_SHARE = 0.25

_LAPLACIAN = ImageFilter.Kernel((3, 3), [0, 1, 0, 1, -4, 1, 0, 1, 0], scale=1, offset=128)

ADVICE = {
    "blurry": "the photo is blurry (hold still, tap to focus)",
    "too_dark": "the photo is too dark (turn on a light or the flash)",
    "overexposed": "the photo is overexposed (step out of direct light)",
    "glare_reflection": "there is strong glare (change the angle)",
}


def measure(data: bytes) -> dict | None:
    """sharpness / brightness / nearWhiteShare of an image, or None when it can't be read."""
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
        img = ImageOps.grayscale(img)
        img.thumbnail((ANALYSIS_SIZE, ANALYSIS_SIZE))
    except Exception:  # noqa: BLE001  unreadable image: Gemini still checks it
        return None
    brightness = ImageStat.Stat(img).mean[0]
    hist = img.histogram()
    near_white = sum(hist[NEAR_WHITE:]) / max(1, sum(hist))
    # The offset keeps negative Laplacian values; the variance is unaffected by the shift.
    sharpness = ImageStat.Stat(img.filter(_LAPLACIAN)).var[0]
    return {"sharpness": round(sharpness, 1), "brightness": round(brightness, 1), "nearWhiteShare": round(near_white, 4)}


def judge(m: dict) -> list[str]:
    problems: list[str] = []
    if m["brightness"] < MIN_BRIGHTNESS:
        problems.append("too_dark")
    elif m["brightness"] > MAX_BRIGHTNESS:
        problems.append("overexposed")
    elif m["nearWhiteShare"] > MAX_NEAR_WHITE_SHARE:
        problems.append("glare_reflection")
    # A dark or blown-out photo has little contrast and also measures "blurry": only say blurry when exposure is fine.
    if m["sharpness"] < MIN_SHARPNESS and not {"too_dark", "overexposed"} & set(problems):
        problems.append("blurry")
    return problems


def message(problems: list[str]) -> str:
    if not problems:
        return ""
    return "Please retake: " + "; ".join(ADVICE.get(p, p.replace("_", " ")) for p in problems) + "."


def quick_check(data: bytes) -> dict:
    """{"ok", "problems", "message", "metrics"}; an unreadable image is ok=True."""
    m = measure(data)
    if m is None:
        return {"ok": True, "problems": [], "message": "", "metrics": None}
    problems = judge(m)
    return {"ok": not problems, "problems": problems, "message": message(problems), "metrics": m}
