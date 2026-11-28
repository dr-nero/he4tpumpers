"""Merge two independently labeled test sets, excluding unresolved disagreements."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.fields import catalog  # noqa: E402
from app.pipeline.transcript import validate_facts  # noqa: E402
from distil.label_with_gemini import parse_window  # noqa: E402
from distil.score_facts import same  # noqa: E402

TEST = ROOT / "distil" / "reonic-facts" / "test.jsonl"
KEY = ROOT / "distil" / "reonic-facts" / "test_key.jsonl"
DISAGREEMENTS = ROOT / "distil" / "disagreements.md"


def _read_jsonl(path: Path) -> list[tuple[int, dict]]:
    rows = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"{path}:{line_number}: invalid JSON") from error
        if not isinstance(row, dict):
            raise ValueError(f"{path}:{line_number}: each row must be a JSON object")
        rows.append((line_number, row))
    return rows


def _load_labels(path: Path) -> dict[int, list]:
    labels = {}
    for line_number, row in _read_jsonl(path):
        row_id = row.get("id")
        if not isinstance(row_id, int) or isinstance(row_id, bool):
            raise ValueError(f"{path}:{line_number}: id must be an integer line number")
        if row_id in labels:
            raise ValueError(f"{path}:{line_number}: duplicate label id {row_id}")
        facts = row.get("facts")
        if not isinstance(facts, list):
            raise ValueError(f"{path}:{line_number}: facts must be a list")
        labels[row_id] = facts
    return labels


def _validated_labels(
    path: Path,
    labels: dict[int, list],
    windows: dict[int, list[tuple[int, dict]]],
    *,
    require_complete: bool = True,
) -> dict[int, list[dict]]:
    unknown = labels.keys() - windows.keys()
    if unknown:
        raise ValueError(f"{path}: label ids not present in test input: {', '.join(map(str, sorted(unknown)))}")
    missing = windows.keys() - labels.keys()
    if require_complete and missing:
        raise ValueError(f"{path}: missing labels for test ids: {', '.join(map(str, sorted(missing)))}")
    return {
        row_id: validate_facts(facts, windows[row_id])
        for row_id, facts in labels.items()
    }


def _lenient_text_same(a: dict, b: dict) -> bool:
    if same(a, b):
        return True
    numbers_a = set(re.findall(r"\d+(?:[.,]\d+)*", a["value"].lower()))
    numbers_b = set(re.findall(r"\d+(?:[.,]\d+)*", b["value"].lower()))
    if numbers_a & numbers_b:
        return True
    stopwords = {
        "a", "about", "after", "all", "an", "and", "are", "as", "at", "be", "been", "before",
        "being", "but", "by", "for", "from", "has", "have", "in", "into", "is", "it", "its",
        "near", "of", "on", "or", "our", "the", "their", "there", "this", "to", "was", "we",
        "were", "with",
    }

    def content_words(value: str) -> set[str]:
        return set(re.findall(r"[a-z]+", value.lower())) - stopwords

    return len(content_words(a["value"]) & content_words(b["value"])) >= 2


def _match_facts(
    a_facts: list[dict],
    b_facts: list[dict],
    *,
    lenient_text: bool = False,
) -> tuple[list[dict], bool, list[dict], list[dict]]:
    fields_a: dict[str, list[dict]] = {}
    fields_b: dict[str, list[dict]] = {}
    for fact in a_facts:
        fields_a.setdefault(fact["field"], []).append(fact)
    for fact in b_facts:
        fields_b.setdefault(fact["field"], []).append(fact)

    agreed = []
    differing_a = []
    differing_b = []
    has_disagreement = False
    fields = catalog().fields
    field_order = dict.fromkeys([fact["field"] for fact in a_facts + b_facts])
    for field in field_order:
        group_a = fields_a.get(field, [])
        group_b = fields_b.get(field, [])
        if not group_a or not group_b:
            has_disagreement = True
            differing_a.extend(group_a)
            differing_b.extend(group_b)
            continue

        free_text = fields[field].type == "Freetext"
        remaining = list(group_b)
        unmatched_a = []
        matched_a = []
        for fact in group_a:
            matcher = (
                (lambda candidate: same(fact, candidate) or _lenient_text_same(fact, candidate))
                if lenient_text and free_text
                else lambda candidate: same(fact, candidate)
            )
            match_index = next((i for i, candidate in enumerate(remaining) if matcher(candidate)), None)
            if match_index is None:
                unmatched_a.append(fact)
            else:
                matched_a.append(fact)
                remaining.pop(match_index)

        if free_text and lenient_text:
            # With both labels present for a free-text field, retain A's wording even
            # when the phrases are too different to pair as the same fact.
            agreed.extend(group_a)
            differing_a.extend(unmatched_a)
            differing_b.extend(remaining)
            continue

        agreed.extend(matched_a)
        differing_a.extend(unmatched_a)
        differing_b.extend(remaining)
        if unmatched_a or remaining:
            has_disagreement = True

    return agreed, has_disagreement, differing_a, differing_b


def merge_labels(
    a_path: Path,
    b_path: Path,
    resolved_path: Path | None = None,
    *,
    test_path: Path = TEST,
    output_path: Path = KEY,
    disagreements_path: Path = DISAGREEMENTS,
    lenient_text: bool = False,
) -> dict[str, int]:
    test_rows = _read_jsonl(test_path)
    windows: dict[int, list[tuple[int, dict]]] = {}
    user_text: dict[int, str] = {}
    original_rows: dict[int, dict] = {}
    for line_number, row in test_rows:
        if line_number in windows:
            raise ValueError(f"{test_path}:{line_number}: duplicate test window id")
        try:
            user = row["messages"][0]["content"]
        except (KeyError, IndexError, TypeError) as error:
            raise ValueError(f"{test_path}:{line_number}: expected messages[0].content") from error
        if not isinstance(user, str):
            raise ValueError(f"{test_path}:{line_number}: user content must be a string")
        parsed = parse_window(user)
        if not parsed:
            raise ValueError(f"{test_path}:{line_number}: user content contains no numbered segments")
        windows[line_number] = parsed
        user_text[line_number] = user
        original_rows[line_number] = row

    labels_a = _validated_labels(a_path, _load_labels(a_path), windows)
    labels_b = _validated_labels(b_path, _load_labels(b_path), windows)
    resolved = (
        _validated_labels(resolved_path, _load_labels(resolved_path), windows, require_complete=False)
        if resolved_path else {}
    )

    key_rows = []
    unresolved = []
    agreed_count = 0
    disagreement_count = 0
    resolved_count = 0
    for row_id in windows:
        agreed, has_disagreement, differing_a, differing_b = _match_facts(
            labels_a[row_id], labels_b[row_id], lenient_text=lenient_text
        )
        disagreement_count += has_disagreement
        if row_id in resolved:
            facts = resolved[row_id]
            resolved_count += 1
        elif has_disagreement:
            unresolved.append((row_id, user_text[row_id], differing_a, differing_b))
            continue
        else:
            facts = agreed
            agreed_count += 1
        key_rows.append({
            "messages": [
                {"role": "user", "content": original_rows[row_id]["messages"][0]["content"]},
                {"role": "assistant", "content": json.dumps({"facts": facts})},
            ]
        })

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in key_rows),
        encoding="utf-8",
    )
    sections = ["# Unresolved label disagreements"]
    if not unresolved:
        sections.append("No unresolved disagreements.")
    for row_id, user, facts_a, facts_b in unresolved:
        sections.extend((
            f"## Window {row_id}",
            "### Transcript",
            "```text",
            user,
            "```",
            "### Label A",
            "```json",
            json.dumps({"facts": facts_a}, ensure_ascii=False, indent=2),
            "```",
            "### Label B",
            "```json",
            json.dumps({"facts": facts_b}, ensure_ascii=False, indent=2),
            "```",
        ))
    disagreements_path.parent.mkdir(parents=True, exist_ok=True)
    disagreements_path.write_text("\n\n".join(sections) + "\n", encoding="utf-8")

    return {
        "windows": len(windows),
        "agreed": agreed_count,
        "disagreements": disagreement_count,
        "resolved": resolved_count,
        "unresolved": len(unresolved),
        "key": len(key_rows),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--a", type=Path, required=True, help="first labels JSONL")
    parser.add_argument("--b", type=Path, required=True, help="second labels JSONL")
    parser.add_argument("--resolved", type=Path, help="manually resolved labels JSONL")
    parser.add_argument(
        "--lenient-text",
        action="store_true",
        help="allow free-text agreement by shared numbers or two content words",
    )
    args = parser.parse_args()
    totals = merge_labels(args.a, args.b, args.resolved, lenient_text=args.lenient_text)
    print(
        f"windows={totals['windows']} agreed={totals['agreed']} "
        f"disagreements={totals['disagreements']} resolved={totals['resolved']} "
        f"unresolved={totals['unresolved']} key={totals['key']}"
    )


if __name__ == "__main__":
    main()
