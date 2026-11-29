"""Split a transcript into short overlapping windows of numbered segments.

Small models are far more accurate on short inputs, and every fact keeps its global
segment number as evidence. Overlap makes sure a question and its answer are seen
together at least once; duplicate facts from overlapping windows are merged later.
"""

from __future__ import annotations

WINDOW = 12
STRIDE = 9


def windows(segments: list[dict], size: int = WINDOW, stride: int = STRIDE) -> list[list[tuple[int, dict]]]:
    n = len(segments)
    if n == 0:
        return []
    out = []
    start = 0
    while True:
        end = min(start + size, n)
        out.append([(i, segments[i]) for i in range(start, end)])
        if end >= n:
            break
        start += stride
    return out
