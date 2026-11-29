"""Split held-out test windows into prompt-ready batches for chat labeling."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.pipeline.prompts import transcript_system_prompt  # noqa: E402

TEST = ROOT / "distil" / "reonic-facts" / "test.jsonl"
BATCHES = ROOT / "distil" / "batches"
BATCH_SIZE = 15


def _read_windows(test_path: Path) -> list[tuple[int, str]]:
    windows = []
    for line_number, line in enumerate(test_path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        row = json.loads(line)
        try:
            user = row["messages"][0]["content"]
        except (KeyError, IndexError, TypeError) as error:
            raise ValueError(f"{test_path}:{line_number}: expected messages[0].content") from error
        if not isinstance(user, str):
            raise ValueError(f"{test_path}:{line_number}: user content must be a string")
        windows.append((line_number, user))
    return windows


def make_batches(
    test_path: Path = TEST,
    output_dir: Path = BATCHES,
    batch_size: int = BATCH_SIZE,
) -> list[Path]:
    if batch_size < 1:
        raise ValueError("batch_size must be positive")
    windows = _read_windows(test_path)
    output_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    instruction = 'For each window return one JSON line {"id": <id>, "facts": [...]} and nothing else.'
    for offset in range(0, len(windows), batch_size):
        batch_number = offset // batch_size + 1
        parts = [transcript_system_prompt(), instruction]
        for line_number, user in windows[offset:offset + batch_size]:
            parts.extend((f"### id={line_number}", user))
        path = output_dir / f"batch_{batch_number:02}.txt"
        path.write_text("\n\n".join(parts) + "\n", encoding="utf-8")
        paths.append(path)
    return paths


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--test", type=Path, default=TEST, help="test.jsonl input file")
    parser.add_argument("--out", type=Path, default=BATCHES, help="batch output directory")
    parser.add_argument("--batch-size", type=int, default=BATCH_SIZE)
    args = parser.parse_args()
    paths = make_batches(args.test, args.out, args.batch_size)
    print(f"Wrote {len(paths)} batches for {len(_read_windows(args.test))} test windows to {args.out}")


if __name__ == "__main__":
    main()
