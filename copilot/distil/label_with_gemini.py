"""Label the real transcript windows with Gemini to make the distil test set.

    set GEMINI_API_KEY (from the hackathon account, never commit it)
    python distil/label_with_gemini.py            # -> distil/reonic-facts/test.jsonl

Uses the same system prompt as the app and the distilled model, then drops any fact
that fails the app's own checks (unknown field, invalid option, quote not in its
segment). Review 20 rows by hand before uploading: the test set defines the score.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.llm.gemini import GeminiClient  # noqa: E402
from app.pipeline.prompts import TRANSCRIPT_SCHEMA, transcript_system_prompt  # noqa: E402
from app.pipeline.transcript import validate_facts  # noqa: E402

DIR = ROOT / "distil" / "reonic-facts"
LINE = re.compile(r"^\[(\d+)\] ([^:]+): (.*)$")


def parse_window(user: str) -> list[tuple[int, dict]]:
    out = []
    for ln in user.splitlines():
        m = LINE.match(ln)
        if m:
            out.append((int(m.group(1)), {"speaker": m.group(2), "text": m.group(3)}))
    return out


async def main() -> None:
    model = os.environ.get("GEMINI_LABEL_MODEL", os.environ.get("GEMINI_MODEL", "gemini-3.8-flash"))
    llm = GeminiClient(model=model)
    rows = [json.loads(l) for l in (DIR / "test_inputs.jsonl").read_text(encoding="utf-8").splitlines() if l]
    sem = asyncio.Semaphore(6)
    system = transcript_system_prompt()

    async def label(r):
        async with sem:
            for attempt in range(3):
                try:
                    res = await llm.generate_json(system=system, user=r["user"], schema=TRANSCRIPT_SCHEMA)
                    return validate_facts(res.get("facts", []), parse_window(r["user"]))
                except Exception as e:  # noqa: BLE001
                    print(f"retry {attempt + 1} for {r['source']} {r['first']}: {e}")
                    await asyncio.sleep(2 * (attempt + 1))
            return None

    labels = await asyncio.gather(*(label(r) for r in rows))
    kept = 0
    with open(DIR / "test.jsonl", "w", encoding="utf-8") as f:
        for r, facts in zip(rows, labels):
            if facts is None:
                continue
            f.write(json.dumps({"messages": [{"role": "user", "content": r["user"]},
                                             {"role": "assistant", "content": json.dumps({"facts": facts})}]}) + "\n")
            kept += 1
    empty = sum(1 for x in labels if x == [])
    print(f"wrote {kept} test rows ({empty} with no facts) using {model}")


if __name__ == "__main__":
    asyncio.run(main())
