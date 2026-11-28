"""Print test rows in a readable form for the hand review (do 20 before uploading).

    python distil/review.py 20
"""

import json
import sys
from pathlib import Path

DIR = Path(__file__).resolve().parent / "reonic-facts"
n = int(sys.argv[1]) if len(sys.argv) > 1 else 20
rows = [json.loads(l) for l in (DIR / "test.jsonl").read_text(encoding="utf-8").splitlines() if l]
step = max(1, len(rows) // n)
for k, r in enumerate(rows[::step][:n]):
    print(f"\n=== row {k * step} ===")
    print(r["messages"][0]["content"])
    for f in json.loads(r["messages"][1]["content"])["facts"]:
        print(f"  -> {f['field']} = {f['value']}   [seg {f['segment']}: \"{f['quote']}\"]")
