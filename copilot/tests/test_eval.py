import json

import pytest

from app.store import VisitStore
from evals.run_eval import build_text, create_fixture_visit, load_visit_cases


def test_load_visit_cases_reads_custom_directory_and_filters(tmp_path):
    visit_dir = tmp_path / "holdout" / "visit_example"
    visit_dir.mkdir(parents=True)
    expected = {
        "visitId": "visit_example",
        "title": "Example holdout",
        "transcriptPath": "transcript.json",
        "photos": [],
    }
    transcript = {"meetingName": "Example visit", "segments": [{"speaker": "Homeowner", "text": "Hello."}]}
    (visit_dir / "expected_checklist.json").write_text(json.dumps(expected), encoding="utf-8")
    (visit_dir / "transcript.json").write_text(json.dumps(transcript), encoding="utf-8")

    cases = load_visit_cases(tmp_path / "holdout")
    selected = load_visit_cases(tmp_path / "holdout", "visit_example")

    assert cases == [("visit_example", expected, transcript["segments"], visit_dir)]
    assert selected == cases


def test_load_visit_cases_reports_missing_directory(tmp_path):
    with pytest.raises(FileNotFoundError, match="visits directory does not exist"):
        load_visit_cases(tmp_path / "missing")


def test_load_visit_cases_reports_unmatched_filter(tmp_path):
    visit_dir = tmp_path / "holdout" / "visit_example"
    visit_dir.mkdir(parents=True)
    (visit_dir / "expected_checklist.json").write_text(
        json.dumps({"visitId": "visit_example", "transcriptPath": "transcript.json"}),
        encoding="utf-8",
    )
    (visit_dir / "transcript.json").write_text(json.dumps({"segments": []}), encoding="utf-8")

    with pytest.raises(ValueError, match="no visit fixtures"):
        load_visit_cases(tmp_path / "holdout", "other")


def test_create_fixture_visit_resolves_photo_paths(tmp_path):
    fixture_dir = tmp_path / "holdout" / "visit_example"
    photo_path = fixture_dir / "photos" / "cabinet.jpg"
    photo_path.parent.mkdir(parents=True)
    photo_path.write_bytes(b"fixture-image")
    store = VisitStore(tmp_path / "data")

    visit = create_fixture_visit(
        store,
        "visit_example",
        {"title": "Example visit", "photos": [
            {"file": "cabinet.jpg", "sourcePath": "photos/cabinet.jpg"},
        ]},
        [{"speaker": "Homeowner", "text": "Hello."}],
        fixture_dir,
    )

    assert visit["transcript"]["segments"][0]["text"] == "Hello."
    assert visit["photos"]["cabinet.jpg"]["path"] == str(photo_path.resolve())


def test_build_local_text_client_uses_configured_timeout(monkeypatch):
    from types import SimpleNamespace

    import app.llm.local
    import evals.run_eval
    from app.config import Settings

    settings = Settings(_env_file=None, local_llm_timeout=42)
    monkeypatch.setattr(evals.run_eval, "get_settings", lambda: settings)
    captured = {}

    class FakeLocalClient:
        def __init__(self, base_url, model, *, timeout):
            captured.update(base_url=base_url, model=model, timeout=timeout)

    monkeypatch.setattr(app.llm.local, "LocalClient", FakeLocalClient)
    build_text("local", SimpleNamespace(local_url=None, model=None))

    assert captured == {
        "base_url": settings.local_llm_url,
        "model": settings.local_llm_model,
        "timeout": 42,
    }
