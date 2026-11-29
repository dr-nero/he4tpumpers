import io
import random

from PIL import Image, ImageFilter

from app.pipeline.quality import quick_check


def _noise(seed=1):
    random.seed(seed)
    im = Image.new("L", (400, 300))
    im.putdata([random.randint(60, 200) for _ in range(400 * 300)])
    return im.convert("RGB")


def _jpeg(im):
    out = io.BytesIO()
    im.save(out, "JPEG")
    return out.getvalue()


def test_sharp_photo_passes():
    assert quick_check(_jpeg(_noise()))["ok"]


def test_blur_dark_and_overexposed_are_caught_with_a_retake_message():
    im = _noise()
    assert quick_check(_jpeg(im.filter(ImageFilter.GaussianBlur(6))))["problems"] == ["blurry"]
    dark = quick_check(_jpeg(im.point(lambda v: v * 0.2)))
    assert dark["problems"] == ["too_dark"]  # not also "blurry": the advice would be wrong
    assert dark["message"].startswith("Please retake:")
    assert quick_check(_jpeg(im.point(lambda v: min(255, v + 120))))["problems"] == ["overexposed"]


def test_unreadable_image_is_not_rejected():
    assert quick_check(b"not an image")["ok"]
