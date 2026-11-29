"""Held-out proof: score a model on distil/reonic-facts/test.jsonl (fact-level F1).

    python distil/score_facts.py --url http://127.0.0.1:8080 --label tuned    # distilled GGUF
    python distil/score_facts.py --url http://127.0.0.1:8081 --label base     # untrained Qwen3 GGUF
    python distil/score_facts.py --gemini --label gemini                      # the online model
    python distil/score_facts.py --compare distil/results_base.json distil/results_tuned.json

The model's answer goes through the app's own validator first (same as in production),
so a fact with a made-up option or a quote that is not in its segment counts as wrong.
Option fields match on (field, value); free-text fields match on field + >= 50% word overlap.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.fields import catalog  # noqa: E402
from app.pipeline.prompts import TRANSCRIPT_SCHEMA, transcript_system_prompt  # noqa: E402
from app.pipeline.transcript import validate_facts  # noqa: E402
from distil.label_with_gemini import parse_window  # noqa: E402

TEST = ROOT / "distil" / "reonic-facts" / "test.jsonl"


def words(s: str) -> set[str]:
    return set(re.findall(r"[a-z0-9.]+", s.lower()))


def same(a: dict, b: dict) -> bool:
    if a["field"] != b["field"]:
        return False
    if catalog().fields[a["field"]].type == "Freetext":
        wa, wb = words(a["value"]), words(b["value"])
        return bool(wa and wb) and len(wa & wb) / min(len(wa), len(wb)) >= 0.5
    return a["value"].lower() == b["value"].lower()


def match(pred: list[dict], gold: list[dict]) -> int:
    used, hits = set(), 0
    for p in pred:
        for i, g in enumerate(gold):
            if i not in used and same(p, g):
                used.add(i)
                hits += 1
                break
    return hits


async def score(llm, rows: list[dict], concurrency: int) -> dict:
    system = transcript_system_prompt()
    sem = asyncio.Semaphore(concurrency)

    async def one(r):
        user = r["messages"][0]["content"]
        gold = json.loads(r["messages"][1]["content"])["facts"]
        async with sem:
            t0 = time.perf_counter()
            try:
                raw = await llm.generate_json(system=system, user=user, schema=TRANSCRIPT_SCHEMA)
                ok_json = isinstance(raw, dict) and isinstance(raw.get("facts"), list)
            except Exception:  # noqa: BLE001  unparseable or failed answer = no facts
                raw, ok_json = {"facts": []}, False
            secs = time.perf_counter() - t0
        raw_n = len(raw.get("facts") or []) if isinstance(raw, dict) else 0
        pred = validate_facts((raw or {}).get("facts") or [], parse_window(user))
        return {"gold": gold, "pred": pred, "hits": match(pred, gold), "json": ok_json, "secs": secs,
                "dropped": max(0, raw_n - len(pred))}

    res = await asyncio.gather(*(one(r) for r in rows))
    tp = sum(x["hits"] for x in res)
    n_pred = sum(len(x["pred"]) for x in res)
    n_gold = sum(len(x["gold"]) for x in res)
    p = tp / n_pred if n_pred else 0.0
    rc = tp / n_gold if n_gold else 0.0
    empty = [x for x in res if not x["gold"]]
    return {
        "rows": len(res), "precision": round(p, 4), "recall": round(rc, 4),
        "f1": round(2 * p * rc / (p + rc), 4) if p + rc else 0.0,
        "exactWindows": round(sum(x["hits"] == len(x["gold"]) == len(x["pred"]) for x in res) / len(res), 4),
        "emptyWindowsCorrect": f"{sum(not x['pred'] for x in empty)}/{len(empty)}",
        "validJson": round(sum(x["json"] for x in res) / len(res), 4),
        "factsDroppedByValidator": sum(x["dropped"] for x in res),
        "medianSeconds": round(statistics.median(x["secs"] for x in res), 2),
        "examples": [{"gold": x["gold"], "pred": x["pred"]} for x in res if x["hits"] != len(x["gold"])][:15],
    }


def table(reps: list[dict]) -> str:
    keys = ["f1", "precision", "recall", "exactWindows", "emptyWindowsCorrect", "validJson",
            "factsDroppedByValidator", "medianSeconds"]
    out = ["| metric | " + " | ".join(r["label"] for r in reps) + " |", "|---" * (len(reps) + 1) + "|"]
    out += [f"| {k} | " + " | ".join(str(r[k]) for r in reps) + " |" for k in keys]
    return "\n".join(out)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", help="OpenAI-compatible server, e.g. llama-server")
    ap.add_argument("--model", default="reonic-facts")
    ap.add_argument("--gemini", action="store_true")
    ap.add_argument("--label", default=None)
    ap.add_argument("--test", type=Path, default=TEST, help="held-out test JSONL")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--concurrency", type=int, default=1, help="1 for a laptop CPU")
    ap.add_argument("--compare", nargs="+")
    a = ap.parse_args()
    if a.compare:
        print(table([json.loads(Path(p).read_text(encoding="utf-8")) for p in a.compare]))
        return
    if a.gemini:
        from app.llm.gemini import GeminiClient
        llm = GeminiClient()
    elif a.url:
        from app.llm.local import LocalClient
        llm = LocalClient(a.url, a.model, timeout=300)
    else:
        raise SystemExit("give --url or --gemini")
    rows = [json.loads(line) for line in a.test.read_text(encoding="utf-8").splitlines() if line.strip()]
    rows = rows[: a.limit] if a.limit else rows
    rep = asyncio.run(score(llm, rows, a.concurrency))
    rep["label"] = a.label or ("gemini" if a.gemini else a.url)
    rep["model"] = llm.name
    out = ROOT / "distil" / f"results_{re.sub(r'[^A-Za-z0-9_-]', '_', rep['label'])}.json"
    out.write_text(json.dumps(rep, indent=1, ensure_ascii=False), encoding="utf-8")
    print(table([rep]))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    main()
