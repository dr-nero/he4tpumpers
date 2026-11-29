"""Score the copilot on the team's 5 ground-truth visits.

Run from the copilot/ folder:
    python -m evals.run_eval --oracle                       # scorer sanity check (must be 1.0)
    python -m evals.run_eval --text keyword --vision catalog   # no keys: pipeline + rules check
    python -m evals.run_eval --text gemini --vision gemini     # online (GEMINI_API_KEY)
    python -m evals.run_eval --text local --vision none        # offline: distilled model, photos queued
    python -m evals.run_eval --text local --vision catalog --local-url http://127.0.0.1:8080 --label tuned
    python -m evals.run_eval --text local --vision catalog --local-url http://127.0.0.1:8081 --label base
    python -m evals.run_eval --compare evals/report_base.json evals/report_tuned.json
    python -m evals.run_eval --visits-dir evals/holdout --text keyword --vision catalog

--vision catalog uses the team's human photo labels, which isolates the text model:
the base-vs-tuned comparison then differs only in the transcript step.
Use --visits-dir to score a separate directory of visit fixtures without changing
the default synthetic-visit suite.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import mimetypes
import os
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings, get_settings  # noqa: E402
from app.demo import create_demo_visit, demo_list, load_expected, load_segments  # noqa: E402
from app.pipeline.orchestrator import Copilot  # noqa: E402
from app.store import VisitStore, new_visit  # noqa: E402
from evals.score import oracle_response, score_visit  # noqa: E402

HERE = Path(__file__).resolve().parent
KEYS = ["overallScore", "itemValueAccuracy", "transcriptFieldAccuracy", "antiHallucinationRate",
        "evidenceGroundingRate", "photoSlotAccuracy", "highFlagRecall", "allFlagRecall", "conflictRecall"]


def build_text(kind: str, args):
    s = get_settings()
    if kind == "gemini":
        from app.llm.gemini import GeminiClient
        return GeminiClient(model=args.model or s.gemini_model, api_key=s.gemini_api_key)
    if kind == "local":
        from app.llm.local import LocalClient
        return LocalClient(
            args.local_url or s.local_llm_url,
            args.model or s.local_llm_model,
            timeout=s.local_llm_timeout,
        )
    if kind == "keyword":
        from app.llm.fake import KeywordTranscript
        return KeywordTranscript()
    raise SystemExit(f"unknown --text {kind}")


def build_vision(kind: str):
    s = get_settings()
    if kind == "gemini":
        from app.llm.gemini import GeminiClient
        return GeminiClient(model=s.gemini_vision_model, api_key=s.gemini_api_key)
    if kind == "catalog":
        from app.llm.fake import CatalogVision
        return CatalogVision()
    return None


def load_visit_cases(
    visits_dir: Path | None, visit_filter: str | None = None
) -> list[tuple[str, dict, list[dict], Path | None]]:
    if visits_dir is None:
        return [
            (visit_id, load_expected(visit_id), load_segments(visit_id), None)
            for visit_id in (
                v["visitId"] for v in demo_list()
                if not visit_filter or v["visitId"] == visit_filter
            )
        ]

    root = visits_dir.resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"visits directory does not exist: {root}")

    cases = []
    seen = set()
    for expected_path in sorted(root.glob("*/expected_checklist.json")):
        visit_dir = expected_path.parent
        expected = json.loads(expected_path.read_text(encoding="utf-8"))
        visit_id = expected.get("visitId")
        if not isinstance(visit_id, str) or not visit_id:
            raise ValueError(f"{expected_path}: expected a non-empty visitId")
        if visit_id in seen:
            raise ValueError(f"{expected_path}: duplicate visitId {visit_id}")
        seen.add(visit_id)
        if visit_filter and visit_id != visit_filter and visit_dir.name != visit_filter:
            continue

        transcript_rel = expected.get("transcriptPath", "transcript.json")
        if not isinstance(transcript_rel, str) or not transcript_rel:
            raise ValueError(f"{expected_path}: transcriptPath must be a non-empty path")
        transcript_path = (visit_dir / transcript_rel).resolve()
        transcript = json.loads(transcript_path.read_text(encoding="utf-8"))
        segments = transcript.get("segments") if isinstance(transcript, dict) else transcript
        if not isinstance(segments, list):
            raise ValueError(f"{transcript_path}: expected a segments list or a list of segments")
        cases.append((visit_id, expected, segments, visit_dir))

    if not cases:
        selected = f" matching {visit_filter!r}" if visit_filter else ""
        raise ValueError(f"no visit fixtures{selected} found under {root}")
    return cases


def create_fixture_visit(store: VisitStore, visit_id: str, expected: dict,
                         segments: list[dict], fixture_dir: Path) -> dict:
    visit = new_visit(expected.get("title", visit_id), segments, source="demo",
                      id=f"eval-{visit_id}", fixture=visit_id)
    for photo in expected.get("photos", []):
        source_path = (fixture_dir / photo.get("sourcePath", photo["file"])).resolve()
        if not source_path.is_file():
            raise FileNotFoundError(
                f"{visit_id}: photo {photo['file']!r} is missing at {source_path}"
            )
        visit["photos"][photo["file"]] = {
            "file": photo["file"],
            "status": "pending",
            "path": str(source_path),
            "mime": mimetypes.guess_type(source_path.name)[0] or "image/jpeg",
            "qualityOk": True,
            "qualityIssues": [],
            "assignedItemId": None,
            "assignedPartId": None,
            "detectedCategory": "pending",
            "observations": [],
            "hazardsDetected": [],
            "confidence": 0.0,
            "facts": [],
        }
    return store.save(visit)


async def run_suite(args) -> dict:
    visit_cases = load_visit_cases(args.visits_dir, args.visit)
    results = []
    with tempfile.TemporaryDirectory() as tmp:
        settings = Settings(_env_file=None, data_dir=tmp, llm_mode="online", gemini_api_key="", demo_vision=False)
        text = None if args.oracle else build_text(args.text, args)
        cop = Copilot(settings, VisitStore(tmp), text_online=text, vision=None if args.oracle else build_vision(args.vision))
        for vid, exp, segments, fixture_dir in visit_cases:
            visit = (
                create_demo_visit(cop.store, vid)
                if fixture_dir is None
                else create_fixture_visit(cop.store, vid, exp, segments, fixture_dir)
            )
            n = len(visit["transcript"]["segments"])
            t0 = time.perf_counter()
            if args.oracle:
                actual = oracle_response(exp)
            else:
                actual = await cop.run(visit["id"])
            secs = time.perf_counter() - t0
            sc = score_visit(exp, actual, n)
            sc["seconds"] = round(secs, 1)
            sc["segments"] = n
            sc["models"] = actual.get("metadata", {}).get("modelsUsed", [])
            sc["errors"] = actual.get("metadata", {}).get("lastRun", {}).get("errors", [])
            results.append(sc)
            print(f"  {vid:42s} overall {sc['overallScore']:.3f}  transcript-fields "
                  f"{sc['metrics']['transcriptFieldAccuracy']:.2f}  {secs:5.1f}s  {' '.join(sc['errors'])}")
    mean = {k: round(sum((r["overallScore"] if k == "overallScore" else r["metrics"][k]) for r in results)
                     / max(1, len(results)), 4) for k in KEYS}
    t_ok = sum(r["counts"]["transcriptCorrect"] for r in results)
    t_n = sum(r["counts"]["transcriptItems"] for r in results)
    return {"label": args.label or ("oracle" if args.oracle else f"{args.text}+{args.vision}"),
            "text": None if args.oracle else args.text, "vision": None if args.oracle else args.vision,
            "localUrl": args.local_url, "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "visits": len(results), "mean": mean, "transcriptItemsCorrect": f"{t_ok}/{t_n}",
            "readyForQuoteMatches": sum(r["metrics"]["readyForQuoteMatch"] for r in results),
            "totalSeconds": round(sum(r["seconds"] for r in results), 1), "results": results}


def markdown(reports: list[dict]) -> str:
    head = "| metric | " + " | ".join(r["label"] for r in reports) + " |"
    lines = [head, "|---" * (len(reports) + 1) + "|"]
    for k in KEYS:
        lines.append(f"| {k} | " + " | ".join(f"{r['mean'][k]:.3f}" for r in reports) + " |")
    lines.append("| transcript items correct | " + " | ".join(r["transcriptItemsCorrect"] for r in reports) + " |")
    lines.append("| readyForQuote matches | " + " | ".join(f"{r['readyForQuoteMatches']}/{r['visits']}" for r in reports) + " |")
    lines.append("| total seconds | " + " | ".join(str(r["totalSeconds"]) for r in reports) + " |")
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--oracle", action="store_true")
    ap.add_argument("--text", default="keyword", choices=["gemini", "local", "keyword"])
    ap.add_argument("--vision", default="catalog", choices=["gemini", "catalog", "none"])
    ap.add_argument("--local-url", default=None)
    ap.add_argument("--model", default=None, help="override model name")
    ap.add_argument("--visit", default=None)
    ap.add_argument("--visits-dir", type=Path, default=None,
                    help="directory containing per-visit expected_checklist.json and transcript files")
    ap.add_argument("--label", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--compare", nargs="+", default=None)
    ap.add_argument("--failures", action="store_true", help="print failures per visit")
    args = ap.parse_args()

    if args.compare:
        print(markdown([json.loads(Path(p).read_text(encoding="utf-8")) for p in args.compare]))
        return
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    rep = asyncio.run(run_suite(args))
    print()
    print(markdown([rep]))
    if args.failures:
        for r in rep["results"]:
            print(f"\n## {r['visitId']}")
            for f in r["failures"]:
                print(f"  - [{f['category']}] {f['target']}: {f['message']}")
    out = Path(args.out) if args.out else HERE / f"report_{rep['label'].replace('+', '_')}.json"
    out.write_text(json.dumps(rep, indent=1, ensure_ascii=False), encoding="utf-8")
    out.with_suffix(".md").write_text(f"# Eval: {rep['label']}\n\n{markdown([rep])}\n", encoding="utf-8")
    print(f"\nreport: {out}")


if __name__ == "__main__":
    main()
