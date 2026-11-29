import json

from distil.make_batches import make_batches
from distil.merge_labels import merge_labels


def _write_jsonl(path, rows):
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")


def _window(text):
    return {
        "messages": [
            {"role": "user", "content": f"[0] Speaker 2: {text}"},
            {"role": "assistant", "content": json.dumps({"facts": []})},
        ]
    }


def _fact(value, quote):
    return {"field": "timeline", "value": value, "segment": 0, "quote": quote}


def _test_rows():
    return [
        _window("We need it as soon as possible, please."),
        _window("As soon as possible is too soon; maybe in 2-3 months."),
        _window("We have not decided yet."),
    ]


def test_make_batches_uses_physical_line_ids_and_splits_by_fifteen(tmp_path):
    test_path = tmp_path / "test.jsonl"
    rows = [_window(f"Window {index}") for index in range(17)]
    _write_jsonl(test_path, rows)

    batches = make_batches(test_path, tmp_path / "batches")

    assert [path.name for path in batches] == ["batch_01.txt", "batch_02.txt"]
    first, second = (path.read_text(encoding="utf-8") for path in batches)
    assert first.startswith("You read part of a conversation")
    assert 'For each window return one JSON line {"id": <id>, "facts": [...]} and nothing else.' in first
    assert first.count("### id=") == 15
    assert "### id=1\n\n[0] Speaker 2: Window 0" in first
    assert "### id=15\n\n[0] Speaker 2: Window 14" in first
    assert second.count("### id=") == 2
    assert "### id=16\n\n[0] Speaker 2: Window 15" in second
    assert "### id=17\n\n[0] Speaker 2: Window 16" in second


def test_merge_labels_excludes_unresolved_windows_and_reports_both_answers(tmp_path):
    test_path = tmp_path / "test.jsonl"
    label_a = tmp_path / "a.jsonl"
    label_b = tmp_path / "b.jsonl"
    output = tmp_path / "test_key.jsonl"
    disagreements = tmp_path / "disagreements.md"
    _write_jsonl(test_path, _test_rows())
    _write_jsonl(label_a, [
        {"id": 1, "facts": [_fact("As soon as possible", "as soon as possible")]},
        {"id": 2, "facts": [_fact("As soon as possible", "As soon as possible")]},
        {"id": 3, "facts": []},
    ])
    _write_jsonl(label_b, [
        {"id": 1, "facts": [_fact("As soon as possible", "as soon as possible")]},
        {"id": 2, "facts": [_fact("In 2-3 months", "in 2-3 months")]},
        {"id": 3, "facts": []},
    ])

    totals = merge_labels(
        label_a, label_b, test_path=test_path, output_path=output, disagreements_path=disagreements
    )

    key_rows = [json.loads(line) for line in output.read_text(encoding="utf-8").splitlines()]
    report = disagreements.read_text(encoding="utf-8")
    assert totals == {
        "windows": 3, "agreed": 2, "disagreements": 1, "resolved": 0, "unresolved": 1, "key": 2
    }
    assert len(key_rows) == 2
    assert "### id" not in report
    assert "## Window 2" in report
    assert "As soon as possible" in report
    assert "In 2-3 months" in report
    assert "[0] Speaker 2: As soon as possible is too soon; maybe in 2-3 months." in report


def test_merge_labels_includes_resolved_disagreements(tmp_path):
    test_path = tmp_path / "test.jsonl"
    label_a = tmp_path / "a.jsonl"
    label_b = tmp_path / "b.jsonl"
    resolved = tmp_path / "resolved.jsonl"
    output = tmp_path / "test_key.jsonl"
    disagreements = tmp_path / "disagreements.md"
    _write_jsonl(test_path, _test_rows())
    _write_jsonl(label_a, [
        {"id": 1, "facts": [_fact("As soon as possible", "as soon as possible")]},
        {"id": 2, "facts": [_fact("As soon as possible", "As soon as possible")]},
        {"id": 3, "facts": []},
    ])
    _write_jsonl(label_b, [
        {"id": 1, "facts": [_fact("As soon as possible", "as soon as possible")]},
        {"id": 2, "facts": [_fact("In 2-3 months", "in 2-3 months")]},
        {"id": 3, "facts": []},
    ])
    _write_jsonl(resolved, [{"id": 2, "facts": [_fact("In 2-3 months", "in 2-3 months")]}])

    totals = merge_labels(
        label_a, label_b, resolved, test_path=test_path, output_path=output, disagreements_path=disagreements
    )

    key_rows = [json.loads(line) for line in output.read_text(encoding="utf-8").splitlines()]
    resolved_facts = json.loads(key_rows[1]["messages"][1]["content"])["facts"]
    assert totals == {
        "windows": 3, "agreed": 2, "disagreements": 1, "resolved": 1, "unresolved": 0, "key": 3
    }
    assert resolved_facts == [_fact("In 2-3 months", "in 2-3 months")]
    assert disagreements.read_text(encoding="utf-8").strip().endswith("No unresolved disagreements.")


def test_merge_labels_lenient_text_keeps_a_and_reports_only_differences(tmp_path):
    test_path = tmp_path / "test.jsonl"
    label_a = tmp_path / "a.jsonl"
    label_b = tmp_path / "b.jsonl"
    output = tmp_path / "test_key.jsonl"
    disagreements = tmp_path / "disagreements.md"
    _write_jsonl(test_path, [
        _window("The boiler is downstairs near the stairs, and the timeline is as soon as possible."),
        _window("Door width is 72 cm at the entrance."),
        _window("There is a large heat pump beside the garden wall."),
        _window("The roof has a dormer window."),
    ])
    free = lambda value, quote: {"field": "other_wishes", "value": value, "segment": 0, "quote": quote}
    _write_jsonl(label_a, [
        {"id": 1, "facts": [
            free("Boiler downstairs by the stairs", "boiler is downstairs near the stairs"),
            _fact("As soon as possible", "timeline is as soon as possible"),
        ]},
        {"id": 2, "facts": [free("Door width 72 cm", "Door width is 72 cm")]},
        {"id": 3, "facts": [free("Large heat pump beside garden wall", "large heat pump beside the garden wall")]},
        {"id": 4, "facts": [{"field": "building_info", "value": "Roof has a dormer window",
                             "segment": 0, "quote": "roof has a dormer window"}]},
    ])
    _write_jsonl(label_b, [
        {"id": 1, "facts": [
            free("Boiler in basement near stairs", "boiler is downstairs near the stairs"),
            _fact("In 2-3 months", "timeline is as soon as possible"),
        ]},
        {"id": 2, "facts": [free("Entrance opening measures 72 centimetres", "Door width is 72 cm")]},
        {"id": 3, "facts": [free("Large heat pump beside garden wall", "large heat pump beside the garden wall")]},
        {"id": 4, "facts": []},
    ])

    totals = merge_labels(
        label_a, label_b, test_path=test_path, output_path=output, disagreements_path=disagreements,
        lenient_text=True,
    )

    key_rows = [json.loads(line) for line in output.read_text(encoding="utf-8").splitlines()]
    facts = [json.loads(row["messages"][1]["content"])["facts"] for row in key_rows]
    report = disagreements.read_text(encoding="utf-8")
    assert totals == {
        "windows": 4, "agreed": 2, "disagreements": 2, "resolved": 0, "unresolved": 2, "key": 2
    }
    assert facts[0] == [
        free("Door width 72 cm", "Door width is 72 cm"),
    ]
    assert facts[1] == [
        free("Large heat pump beside garden wall", "large heat pump beside the garden wall"),
    ]
    assert "Boiler downstairs by the stairs" not in report
    assert "Boiler in basement near stairs" not in report
    assert "As soon as possible" in report
    assert "In 2-3 months" in report
    assert "Large heat pump beside garden wall" not in report
    assert "## Window 4" in report
    assert '"facts": []' in report
