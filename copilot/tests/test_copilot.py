"""End-to-end tests with fakes (no network, no keys). Run: cd copilot && python -m pytest -q"""

from __future__ import annotations

import asyncio
import io
import json
import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings  # noqa: E402
from app.demo import create_demo_visit, load_expected  # noqa: E402
from app.fields import catalog  # noqa: E402
from app.llm.gemini import GeminiClient  # noqa: E402
from app.llm.local import LocalClient  # noqa: E402
from app.llm.fake import CatalogVision, KeywordTranscript  # noqa: E402
from app.llm.parse import parse_json  # noqa: E402
from app.integrations.gradium_voice import Voice  # noqa: E402
from app.pipeline.decide import decide  # noqa: E402
from app.pipeline.orchestrator import Copilot  # noqa: E402
from app.pipeline.photos import pending_analysis, validate_photo  # noqa: E402
from app.pipeline.transcript import match_option, quote_in_segment, validate_facts  # noqa: E402
from app.store import VisitStore  # noqa: E402
from evals.score import oracle_response, score_visit  # noqa: E402

HOT_WATER = catalog().fields["hot_water"].item_ids[0]
TILE = catalog().fields["tile_type"].item_ids[0]


class Dead:
    name, supports_images = "dead", False

    async def generate_json(self, **kw):
        raise ConnectionError("no network")


def make(tmp_path, **kw) -> Copilot:
    s = Settings(_env_file=None, data_dir=str(tmp_path), llm_mode=kw.pop("mode", "online"), gemini_api_key="")
    return Copilot(s, VisitStore(tmp_path), **kw)


def run(coro):
    return asyncio.run(coro)


def tiny_pcm_wav() -> bytes:
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\x00\x00" * 160)
    return output.getvalue()


# ---------- validation ----------
@pytest.mark.parametrize("wrong_segment", [5, 9])
def test_validate_recovers_unique_quote_segment_and_drops_bad_facts(wrong_segment):
    win = [
        (5, {"speaker": "A", "text": "The project can start in a few months."}),
        (6, {"speaker": "B", "text": "We heat water with a big hot water tank in the cellar."}),
    ]
    raw = [{"field": "hot_water", "value": "Solar", "segment": 6, "quote": "a big hot water tank"},  # bad option
           {"field": "timeline", "value": "As soon as possible", "segment": 5, "quote": "tomorrow please now"},  # nowhere
           {"field": "nope", "value": "x", "segment": 6, "quote": "a big hot water tank"},  # bad field
           {"field": "hot_water", "value": "Hot water storage tank", "segment": wrong_segment,
            "quote": "a big hot water tank"}]
    out = validate_facts(raw, win)
    assert out == [{"field": "hot_water", "value": "Hot water storage tank", "segment": 6,
                    "quote": "a big hot water tank"}]


def test_validate_facts_drops_ambiguous_quote_matches():
    win = [
        (5, {"speaker": "A", "text": "We have a big hot water tank in the cellar."}),
        (6, {"speaker": "B", "text": "We also have a big hot water tank upstairs."}),
    ]
    facts = validate_facts([
        {"field": "hot_water", "value": "Hot water storage tank", "segment": 4,
         "quote": "a big hot water tank"},
    ], win)

    assert facts == []


def test_validate_facts_recovers_unique_fuzzy_quote_match():
    win = [
        (5, {"speaker": "A", "text": "The installer measured a large hot water tank in the cellar."}),
        (6, {"speaker": "B", "text": "We will discuss another topic later."}),
    ]
    facts = validate_facts([
        {"field": "hot_water", "value": "Hot water storage tank", "segment": 6,
         "quote": "a big hot water tank in the cellar"},
    ], win)

    assert facts == [{
        "field": "hot_water",
        "value": "Hot water storage tank",
        "segment": 5,
        "quote": "a big hot water tank in the cellar",
    }]


def test_local_generate_json_uses_field_schema_and_falls_back_on_rejection(caplog):
    import httpx

    requests = []

    async def handler(request):
        body = json.loads(request.content)
        requests.append(body)
        if len(requests) == 1:
            return httpx.Response(400, json={"error": "json_schema unsupported"})
        return httpx.Response(200, json={
            "choices": [{"message": {"content": '{"facts": []}'}}],
        })

    client = LocalClient()
    run(client._http.aclose())
    client._http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        with caplog.at_level("WARNING", logger="copilot.local"):
            result = run(client.generate_json(system="system", user="user"))
    finally:
        run(client._http.aclose())

    schema_format = requests[0]["response_format"]
    assert schema_format["type"] == "json_schema"
    schema = schema_format["json_schema"]["schema"]
    variants = schema["properties"]["facts"]["items"]["anyOf"]
    schemas_by_field = {variant["properties"]["field"]["const"]: variant for variant in variants}
    fields = catalog().fields
    for key, field in fields.items():
        value_schema = schemas_by_field[key]["properties"]["value"]
        if field.type == "Freetext":
            assert value_schema == {"type": "string", "maxLength": 120}
        else:
            assert value_schema == {"type": "string", "enum": field.options}
        assert schemas_by_field[key]["properties"]["quote"]["maxLength"] == 200
    assert requests[1]["response_format"] == {"type": "json_object"}
    assert result == {"facts": []}
    assert "retrying with json_object" in caplog.text


def test_local_generate_json_retries_truncated_or_length_completion():
    import httpx

    requests = []
    responses = [
        {"content": '{"facts":[', "finish_reason": "length"},
        {"content": '{"facts":[]}', "finish_reason": "stop"},
    ]

    async def handler(request):
        requests.append(json.loads(request.content))
        completion = responses.pop(0)
        return httpx.Response(200, json={"choices": [{
            "message": {"content": completion["content"]},
            "finish_reason": completion["finish_reason"],
        }]})

    client = LocalClient()
    run(client._http.aclose())
    client._http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        assert run(client.generate_json(system="system", user="user")) == {"facts": []}
    finally:
        run(client._http.aclose())

    assert len(requests) == 2
    assert requests[1]["max_tokens"] == 1536
    assert requests[1]["repeat_penalty"] == 1.15


def test_local_generate_json_repairs_last_complete_fact(caplog):
    import httpx

    responses = [
        '{"facts":',
        '{"facts":[{"field":"hot_water","value":"Hot water storage tank",'
        '"segment":1,"quote":"tank"},{"field":"unfinished"',
    ]

    async def handler(_request):
        content = responses.pop(0)
        return httpx.Response(200, json={"choices": [{
            "message": {"content": content},
            "finish_reason": "stop",
        }]})

    client = LocalClient()
    run(client._http.aclose())
    client._http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        with caplog.at_level("WARNING", logger="copilot.local"):
            result = run(client.generate_json(system="system", user="user"))
    finally:
        run(client._http.aclose())

    assert result == {"facts": [{
        "field": "hot_water",
        "value": "Hot water storage tank",
        "segment": 1,
        "quote": "tank",
    }]}
    assert "Repaired truncated JSON" in caplog.text


def test_quote_and_option_helpers():
    assert quote_in_segment("hot water TANK", "We have a hot water tank.")
    assert not quote_in_segment("solar panels everywhere", "We have a hot water tank.")
    assert match_option("tile_type", "frankfurt pan tile") == "Frankfurt pan tile"
    assert match_option("narrowest_passage", "  72 x 192 cm ") == "72 x 192 cm"


def test_validate_photo_keeps_negative_existing_system_facts():
    result = validate_photo("roof.jpg", {
        "slot": "roof_to_cover",
        "facts": [
            {"field": "existing_pv", "value": "No"},
            {"field": "solar_thermal", "value": "No"},
            {"field": "existing_pv", "value": "Yes"},
        ],
    })

    assert result["facts"] == [
        {"field": "existing_pv", "value": "No"},
        {"field": "solar_thermal", "value": "No"},
        {"field": "existing_pv", "value": "Yes"},
    ]


def test_photo_negative_is_weak_and_never_conflicts_with_transcript():
    item_id = catalog().fields["existing_pv"].item_ids[0]
    photo = {"roof.jpg": {
        "file": "roof.jpg",
        "status": "analyzed",
        "observations": ["No panels visible."],
        "facts": [{"field": "existing_pv", "value": "No"}],
    }}
    photo_only = decide([], photo, {})[item_id]
    assert photo_only["status"] == "filled"
    assert photo_only["displayValue"] == "No"
    assert photo_only["confidence"] == 0.6
    assert photo_only["note"] == "From photo only"

    transcript_wins = decide(
        [{"field": "existing_pv", "value": "Yes", "segment": 4, "quote": "We have solar panels."}],
        photo,
        {},
    )[item_id]
    assert transcript_wins["status"] == "filled"
    assert transcript_wins["displayValue"] == "Yes"
    assert transcript_wins["confidence"] == 0.85


def test_photo_answers_transcript_open_question():
    item_id = catalog().fields["existing_pv"].item_ids[0]
    result = decide(
        [{"field": "existing_pv", "value": "Unknown", "segment": 4, "quote": "It's unknown"}],
        {"roof.jpg": {
            "file": "roof.jpg",
            "status": "analyzed",
            "observations": ["Panels visible on the roof."],
            "facts": [{"field": "existing_pv", "value": "Yes"}],
        }},
        {},
    )[item_id]

    assert result["status"] == "filled"
    assert result["displayValue"] == "Yes"
    assert result["confidence"] == 0.8
    assert result["note"] == "Photo answered an open question."
    assert {evidence["type"] for evidence in result["evidence"]} == {"transcript", "photo"}


@pytest.mark.parametrize(
    ("transcript_value", "photo_value", "expected_status", "expected_value"),
    [
        ("Pantile", "Frankfurt pan tile", "filled", "Pantile"),
        ("Frankfurt pan tile", "Pantile", "filled", "Frankfurt pan tile"),
        ("Beaver tail", "Pantile", "conflict", "Pantile"),
    ],
)
def test_tile_family_photo_comparison(transcript_value, photo_value, expected_status, expected_value):
    item_id = catalog().fields["tile_type"].item_ids[0]
    result = decide(
        [{"field": "tile_type", "value": transcript_value, "segment": 4, "quote": "Those are the roof tiles."}],
        {"roof.jpg": {
            "file": "roof.jpg",
            "status": "analyzed",
            "observations": ["Roof tile close-up."],
            "facts": [{"field": "tile_type", "value": photo_value}],
        }},
        {},
    )[item_id]

    assert result["status"] == expected_status
    assert result["displayValue"] == expected_value


def test_gemini_generate_json_retries_network_and_retryable_http_errors(monkeypatch, caplog):
    import httpx
    from google.genai.errors import APIError

    attempts = 0
    delays = []

    class Models:
        async def generate_content(self, **kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise httpx.RemoteProtocolError("connection dropped")
            if attempts == 2:
                raise APIError(503, {"message": "temporarily unavailable"})
            if attempts == 3:
                raise httpx.ReadTimeout("request timed out")
            return SimpleNamespace(text='{"facts": []}')

    async def sleep(delay):
        delays.append(delay)

    client = object.__new__(GeminiClient)
    client._client = SimpleNamespace(aio=SimpleNamespace(models=Models()))
    client.model = "test-model"
    monkeypatch.setattr("app.llm.gemini.asyncio.sleep", sleep)

    with caplog.at_level("WARNING", logger="copilot.gemini"):
        result = run(client.generate_json(system="system", user="user", schema={"type": "object"}))

    assert result == {"facts": []}
    assert attempts == 4
    assert delays == [2, 5, 10]
    assert caplog.text.count("Gemini request failed") == 3


@pytest.mark.parametrize(
    ("field", "transcript_value", "photo_value"),
    [
        ("neighbour_distance", "< 5 m", "20-50 m"),
        ("property_type", "Single-family house", "Semi-detached house"),
        ("scaffolding_possible", "Yes", "No"),
    ],
)
def test_transcript_wins_photo_disagreement_for_context_fields(field, transcript_value, photo_value):
    item_id = catalog().fields[field].item_ids[0]
    result = decide(
        [{"field": field, "value": transcript_value, "segment": 4, "quote": "The homeowner said so."}],
        {"photo.jpg": {
            "file": "photo.jpg",
            "status": "analyzed",
            "observations": ["Photo suggests something else."],
            "facts": [{"field": field, "value": photo_value}],
        }},
        {},
    )[item_id]

    assert result["status"] == "filled"
    assert result["displayValue"] == transcript_value
    assert result["confidence"] == 0.8
    assert result["note"] == f"Photo suggests {photo_value}; conversation used."


def test_parse_json_variants():
    assert parse_json('<think>hm</think>```json\n{"facts": []}\n```') == {"facts": []}
    assert parse_json('[{"field":"x"}]') == {"facts": [{"field": "x"}]}


# ---------- scorer ----------
def test_oracle_scores_one():
    exp = load_expected("visit_02_asbestos_roof_tank_conflict")
    assert score_visit(exp, oracle_response(exp), 30)["overallScore"] == 1.0


# ---------- pipeline ----------
def test_online_visit_flags_and_conflict(tmp_path):
    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    v = create_demo_visit(cop.store, "visit_02_asbestos_roof_tank_conflict")
    res = run(cop.run(v["id"]))
    ids = {f["id"] for f in res["flags"]}
    assert {"asbestos", "meter_cabinet"} <= ids
    hw = res["items"][HOT_WATER]
    assert hw["status"] == "conflict"                         # said instantaneous, photo shows a tank
    assert {e["type"] for e in hw["evidence"]} == {"transcript", "photo"}
    assert res["summary"]["readyForQuote"] is False
    assert all(p["status"] == "analyzed" for p in res["photos"].values())


def test_clean_visit_is_ready(tmp_path):
    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    v = create_demo_visit(cop.store, "visit_03_clean_ready_for_quote")
    res = run(cop.run(v["id"]))
    assert [f for f in res["flags"] if f["level"] == "high"] == []
    assert res["summary"]["readyForQuote"] is True


def test_offline_queues_photos_then_sync(tmp_path):
    cop = make(tmp_path, mode="offline", text_offline=KeywordTranscript(), text_online=KeywordTranscript(),
               vision=CatalogVision())
    v = create_demo_visit(cop.store, "visit_01_old_cabinet_frankfurt")
    res = run(cop.run(v["id"]))
    assert res["summary"]["pendingPhotos"] == len(res["photos"]) > 0
    assert res["summary"]["readyForQuote"] is False           # can't be ready with photos unseen
    assert res["metadata"]["factsMode"] == "offline"
    cop.set_mode("online")
    res = run(cop.sync(v["id"]))
    assert res["summary"]["pendingPhotos"] == 0
    assert res["metadata"]["factsMode"] == "online"           # transcript re-checked online
    assert any(f["id"] == "meter_cabinet" for f in res["flags"])


def test_auto_falls_back_to_local_when_network_dies(tmp_path):
    cop = make(tmp_path, mode="auto", text_online=Dead(), text_offline=KeywordTranscript(), vision=None)
    v = create_demo_visit(cop.store, "visit_02_asbestos_roof_tank_conflict", with_photos=False)
    res = run(cop.run(v["id"]))
    assert res["metadata"]["factsMode"] == "offline"
    assert res["items"][HOT_WATER]["status"] == "filled"


def test_override_wins_and_resolves_conflict(tmp_path):
    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    v = create_demo_visit(cop.store, "visit_02_asbestos_roof_tank_conflict")
    run(cop.run(v["id"]))
    tank = catalog().fields["hot_water"].part_ids["Hot water storage tank"]
    res = cop.override(v["id"], HOT_WATER, [tank], "checked in the cellar", [f"conflict:{HOT_WATER}"])
    it = res["items"][HOT_WATER]
    assert it["status"] == "filled" and it["userOverridden"] and it["value"] == [tank]
    assert not any(f["id"] == f"conflict:{HOT_WATER}" for f in res["flags"])   # the conflict is gone
    with pytest.raises(ValueError):
        cop.override(v["id"], HOT_WATER, ["not-an-option"])


def test_voice_note_adds_fact(tmp_path):
    cop = make(tmp_path, text_online=KeywordTranscript(), vision=None)
    v = create_demo_visit(cop.store, "visit_03_clean_ready_for_quote", with_photos=False)
    run(cop.run(v["id"]))
    note = run(cop.add_voice_note(v["id"], "Checked the attic. The building is a listed building."))
    assert note["facts"] == 1
    res = cop.result(cop.store.get(v["id"]))
    heritage = res["items"][catalog().fields["heritage_listed"].item_ids[0]]
    assert heritage["displayValue"] == "Yes" and heritage["evidence"][-1]["type"] == "voice_note"
    assert any(f["id"] == "heritage" for f in res["flags"])


def test_missing_hak_photo_is_high_flag(tmp_path):
    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    v = create_demo_visit(cop.store, "visit_04_heritage_oil_close_neighbor")
    res = run(cop.run(v["id"]))
    hak = next(f for f in res["flags"] if f["id"] == "service_connection")
    assert hak["level"] == "high" and hak["category"] == "missing_info"


# ---------- API ----------
def test_api_roundtrip(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    client = TestClient(create_app(cop.s, cop))
    health = client.get("/api/health")
    assert health.json()["mode"] == "online"
    assert health.headers["X-Content-Type-Options"] == "nosniff"
    assert health.headers["X-Frame-Options"] == "SAMEORIGIN"
    assert health.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    created = client.post("/api/visits", json={})
    assert created.status_code == 200 and created.json()["visitId"]
    vid = created.json()["visitId"]
    assert client.post(f"/api/visits/{vid}/run").json()["processingStatus"] == "completed"
    transcript = client.post(f"/api/visits/{vid}/transcript", json={
        "meetingName": "Prototype demo",
        "segments": [{"speaker": "Homeowner", "text": "As soon as possible, please.",
                      "timeSeconds": 1.0}],
    })
    assert transcript.status_code == 200
    result = transcript.json()
    timeline_id = catalog().fields["timeline"].item_ids[0]
    assert result["processingStatus"] == "completed"
    assert result["items"][timeline_id]["status"] == "filled"
    assert result["items"][timeline_id]["evidence"][0]["type"] == "transcript"
    progress = client.get(f"/api/visits/{vid}/progress").json()
    assert progress == {
        "running": False,
        "transcript": {"done": 1, "total": 1},
        "photos": {"done": 0, "total": 0},
    }
    assert client.get(f"/api/visits/{vid}").json()["visitId"] == vid
    timeline_option = result["items"][timeline_id]["options"][0]["id"]
    overridden = client.patch(f"/api/visits/{vid}/items/{timeline_id}", json={"value": timeline_option})
    assert overridden.status_code == 200 and overridden.json()["items"][timeline_id]["userOverridden"] is True

    res = client.post("/api/demo/visit_01_old_cabinet_frankfurt").json()
    demo_vid = res["visitId"]
    assert res["items"][TILE]["status"] in ("filled", "conflict")
    file = next(iter(res["photos"]))
    assert client.get(f"/api/visits/{demo_vid}/photos/{file}").status_code == 200
    assert client.get(f"/api/visits/{demo_vid}/photos/..%2F..%2Fsecret").status_code == 404
    r = client.post(f"/api/visits/{demo_vid}/voice-notes", data={"text": "Customer wants it as soon as possible."})
    assert r.status_code == 200 and r.json()["note"]["facts"] == 1
    msg = client.post(f"/api/visits/{demo_vid}/ask-homeowner", json={"phone": "+4915100000000"}).json()
    assert msg["status"] == "draft" and "connection box" in msg["text"]
    assert client.post("/api/mode", json={"mode": "offline"}).json()["mode"] == "offline"
    up = client.post(f"/api/visits/{demo_vid}/photos",
                     files=[("photos", ("new.jpg", b"\xff\xd8\xff fake", "image/jpeg"))]).json()
    assert up["photos"]["new.jpg"]["status"] == "pending"
    flag_id = res["flags"][0]["id"]
    resolved = client.post(f"/api/visits/{res['visitId']}/flags/{flag_id}/resolve",
                           json={"note": "Checked during the visit"})
    assert resolved.status_code == 200
    assert next(flag for flag in resolved.json()["flags"] if flag["id"] == flag_id)["resolved"] is True
    spoken = client.post(f"/api/visits/{vid}/speak").json()
    assert spoken["engine"] == "browser" and "quote" in spoken["text"]
    assert client.get("/").status_code == 200
    t = client.post("/api/visits", data={"title": "Typed"},
                    files={"transcript": ("t.txt", b"Consultant: When?\nOwner: As soon as possible please.", "text/plain")})
    assert t.status_code == 200 and t.json()["processingStatus"] == "completed"
    app_page = client.get("/app")
    if app_page.status_code == 200:
        assert 'window.__SVC_API__={base:"",user:"anna"}' in app_page.text
    else:
        assert app_page.status_code == 503


def test_llm_concurrency_is_configurable_and_progress_tracks_both_stages(tmp_path, monkeypatch):
    class SlowClient:
        supports_images = False

        def __init__(self, name, image=False):
            self.name = name
            self.supports_images = image
            self.active = 0
            self.max_active = 0

        async def generate_json(self, **kwargs):
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            await asyncio.sleep(0.02)
            self.active -= 1
            return {}

    text = SlowClient("text")
    vision = SlowClient("vision", image=True)
    cop = make(tmp_path, text_online=text, vision=vision)
    assert cop.s.llm_concurrency == 10
    from app.store import new_visit

    segments = [{"speaker": "Homeowner", "text": f"Segment {i}."} for i in range(120)]
    visit = new_visit("Concurrency test", segments)
    cop.store.save(visit)
    for i in range(12):
        filename = f"photo-{i}.jpg"
        path = cop.store.save_photo(visit["id"], filename, b"photo")
        visit["photos"][filename] = {
            **pending_analysis(filename),
            "path": str(path),
            "mime": "image/jpeg",
            "addedAt": 0,
        }
    cop.store.save(visit)

    async def execute_and_observe():
        task = asyncio.create_task(cop.run(visit["id"]))
        snapshots = []
        while not task.done():
            snapshots.append(cop.progress(visit["id"]))
            await asyncio.sleep(0.002)
        await task
        return snapshots

    snapshots = run(execute_and_observe())
    assert text.max_active == 10
    assert vision.max_active == 10
    assert any(0 < p["transcript"]["done"] < p["transcript"]["total"] for p in snapshots)
    assert any(0 < p["photos"]["done"] < p["photos"]["total"] for p in snapshots)
    assert cop.progress(visit["id"]) == {
        "running": False,
        "transcript": {"done": 13, "total": 13},
        "photos": {"done": 12, "total": 12},
    }

    monkeypatch.setenv("LLM_CONCURRENCY", "3")
    custom = Settings(_env_file=None)
    assert custom.llm_concurrency == 3


def test_local_llm_timeout_setting_is_passed_to_app_client(tmp_path):
    settings = Settings(_env_file=None, local_llm_timeout=42)
    cop = Copilot(settings, VisitStore(tmp_path))
    client = cop.text_llm("offline")
    try:
        assert client._http.timeout.read == 42
    finally:
        run(client._http.aclose())


def test_gradium_tts_uses_configured_german_voice():
    import httpx

    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, content=b"wav")

    client = httpx.Client(transport=httpx.MockTransport(handler))
    try:
        voice = Voice("key", "https://voice.test/api", "english-id", http=client, voice_id_de="german-id")
        assert voice.tts("Guten Tag", language="de") == b"wav"
        assert voice.tts("Hello") == b"wav"
    finally:
        client.close()

    assert [request["voice_id"] for request in requests] == ["german-id", "english-id"]


def test_voice_api_passes_wav_and_language_to_stt_and_tts(tmp_path, caplog):
    from fastapi.testclient import TestClient

    from app.main import create_app

    class FakeVoice:
        enabled = True

        def __init__(self):
            self.stt_language = None
            self.stt_mime = None
            self.tts_language = None
            self.tts_text = None

        def stt(self, audio, mime, language="en"):
            self.stt_language = language
            self.stt_mime = mime
            return "Wir möchten bald starten."

        def tts(self, text, language="en"):
            self.tts_language = language
            self.tts_text = text
            return b"fake wav"

    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    app = create_app(cop.s, cop)
    voice = FakeVoice()
    app.state.ctx.voice = voice
    client = TestClient(app)
    vid = client.post("/api/visits", json={}).json()["visitId"]

    with caplog.at_level("INFO", logger="copilot.api"):
        note = client.post(
            f"/api/visits/{vid}/voice-notes",
            data={"language": "de"},
            files={"audio": ("voice.wav", tiny_pcm_wav(), "audio/wav")},
        )
    assert note.status_code == 200
    assert voice.stt_language == "de"
    assert voice.stt_mime == "audio/wav"
    assert note.json()["note"]["text"] == "Wir möchten bald starten."
    audio_log = next(record.getMessage() for record in caplog.records
                     if record.name == "copilot.api" and "voice_note_audio_received" in record.msg)
    assert "content_type=audio/wav" in audio_log
    assert f"size_bytes={len(tiny_pcm_wav())}" in audio_log

    alias_note = client.post(
        f"/api/visits/{vid}/voice-note",
        data={"language": "en"},
        files={"audio": ("voice.wav", tiny_pcm_wav(), "audio/wav")},
    )
    assert alias_note.status_code == 200
    assert voice.stt_language == "en"

    spoken = client.post(f"/api/visits/{vid}/speak?language=de")
    assert spoken.status_code == 200 and spoken.content == b"fake wav"
    assert voice.tts_language == "de"
    assert "Antworten ausgefüllt" in voice.tts_text

    spoken_get = client.get(f"/api/visits/{vid}/speak?language=de")
    assert spoken_get.status_code == 200 and spoken_get.content == b"fake wav"
    assert voice.tts_language == "de"

    invalid = client.post(f"/api/visits/{vid}/speak?language=fr")
    assert invalid.status_code == 400


def test_voice_api_falls_back_to_whisper_offline_and_after_gradium_failure(tmp_path, monkeypatch):
    import subprocess

    import app.api as api
    from fastapi.testclient import TestClient

    from app.main import create_app

    class FakeVoice:
        enabled = True
        calls = 0

        def stt(self, audio, mime, language="en"):
            self.calls += 1
            raise RuntimeError("Gradium unavailable")

    commands = []

    def fake_run(command, **kwargs):
        commands.append(command)
        wav_path = Path(command[command.index("-f") + 1])
        assert wav_path.is_file()
        with wave.open(str(wav_path), "rb") as wav:
            assert wav.getframerate() == 16000
            assert wav.getnchannels() == 1
        return subprocess.CompletedProcess(
            command, 0,
            stdout="[00:00:00.000 --> 00:00:00.500] Offline words\n\n second line \n",
            stderr="",
        )

    monkeypatch.setattr(api.subprocess, "run", fake_run)
    modes = [
        ("offline", "de", 0),
        ("auto", "en", 1),
    ]
    for mode, language, gradium_calls in modes:
        cop = make(
            tmp_path / mode, mode=mode,
            text_online=KeywordTranscript(), text_offline=KeywordTranscript(),
            vision=CatalogVision(),
        )
        cop.s.whisper_bin = r"C:\test\whisper-cli.exe"
        cop.s.whisper_model = r"C:\test\small.bin"
        cop.s.whisper_threads = 6
        cop.s.whisper_extra_args = '--no-gpu --prompt "solar panels roof"'
        app = create_app(cop.s, cop)
        voice = FakeVoice()
        app.state.ctx.voice = voice
        client = TestClient(app)
        vid = client.post("/api/visits", json={}).json()["visitId"]

        response = client.post(
            f"/api/visits/{vid}/voice-note",
            data={"language": language},
            files={"audio": ("voice.wav", tiny_pcm_wav(), "audio/wav")},
        )
        assert response.status_code == 200
        assert response.json()["note"]["text"] == "Offline words second line"
        assert response.json()["note"]["via"] == "whisper-stt"
        assert voice.calls == gradium_calls

        command = commands[-1]
        assert command == [
            cop.s.whisper_bin, "-m", cop.s.whisper_model,
            "-t", "6", "-ac", "256", "--no-gpu", "--prompt", "solar panels roof",
            "-f", command[command.index("-f") + 1],
            "-l", language, "-nt",
        ]
        assert not Path(command[command.index("-f") + 1]).exists()


def test_whisper_transcribe_scales_ac_and_chunks_long_wav(monkeypatch):
    import subprocess

    import app.api as api
    from app.config import Settings

    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\x00\x00" * (16000 * 30))
    settings = Settings(
        _env_file=None,
        whisper_bin="whisper-cli",
        whisper_model="model.bin",
        whisper_threads=8,
    )
    commands = []

    def fake_run(command, **kwargs):
        commands.append(command)
        wav_path = Path(command[command.index("-f") + 1])
        with wave.open(str(wav_path), "rb") as wav:
            assert wav.getnframes() / wav.getframerate() in (25, 5)
        return subprocess.CompletedProcess(
            command, 0, stdout=f"Chunk {len(commands)}\n", stderr="",
        )

    monkeypatch.setattr(api.subprocess, "run", fake_run)

    assert api.whisper_transcribe(output.getvalue(), "en", settings) == "Chunk 1 Chunk 2"
    assert [command[command.index("-ac") + 1] for command in commands] == ["1350", "350"]
    assert [command[command.index("-t") + 1] for command in commands] == ["8", "8"]
    assert all(not Path(command[command.index("-f") + 1]).exists() for command in commands)


def test_voice_api_returns_whisper_failure_detail_and_rejects_non_wav(tmp_path, monkeypatch):
    import subprocess

    import app.api as api
    from fastapi.testclient import TestClient

    from app.main import create_app

    class FailingVoice:
        enabled = True

        def stt(self, audio, mime, language="en"):
            assert mime == "audio/wav"
            raise RuntimeError("Gradium rejected the WAV payload")

    def fail_run(command, **kwargs):
        raise FileNotFoundError("whisper not installed")

    monkeypatch.setattr(api.subprocess, "run", fail_run)
    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    app = create_app(cop.s, cop)
    app.state.ctx.voice = FailingVoice()
    client = TestClient(app)
    vid = client.post("/api/visits", json={}).json()["visitId"]

    failed = client.post(
        f"/api/visits/{vid}/voice-note",
        data={"language": "en"},
        files={"audio": ("voice.wav", tiny_pcm_wav(), "audio/wav")},
    )
    assert failed.status_code == 502
    assert failed.json()["detail"] == (
        "speech-to-text failed; Gradium: Gradium rejected the WAV payload; "
        "Whisper: whisper not installed"
    )

    invalid = client.post(
        f"/api/visits/{vid}/voice-note",
        data={"language": "en"},
        files={"audio": ("voice.webm", b"not a wav", "audio/webm")},
    )
    assert invalid.status_code == 400
    assert invalid.json()["detail"] == "audio upload must be a PCM 16-bit WAV (.wav) file"

    empty_wav = io.BytesIO()
    with wave.open(empty_wav, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
    empty = client.post(
        f"/api/visits/{vid}/voice-notes",
        data={"language": "en"},
        files={"audio": ("voice.wav", empty_wav.getvalue(), "audio/wav")},
    )
    assert empty.status_code == 400
    assert empty.json()["detail"] == "audio upload must be a PCM 16-bit WAV (.wav) file"


def test_vonage_sdk_error_returns_draft_and_api_reason(tmp_path, monkeypatch):
    import types

    from fastapi.testclient import TestClient

    from app.integrations.vonage_sms import HomeownerMessenger
    from app.main import create_app

    class SmsError(Exception):
        pass

    class FakeVonage:
        def __init__(self, auth):
            self.sms = self

        def send(self, message):
            raise SmsError("Number is not verified")

    monkeypatch.setitem(sys.modules, "vonage", types.SimpleNamespace(Auth=lambda **kwargs: kwargs, Vonage=FakeVonage))
    monkeypatch.setitem(sys.modules, "vonage_sms", types.SimpleNamespace(SmsMessage=lambda **kwargs: kwargs))

    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    cop.s.vonage_sms_enabled = True
    cop.s.vonage_api_key = "test-key"
    cop.s.vonage_api_secret = "test-secret"
    app = create_app(cop.s, cop)
    app.state.ctx.messenger = HomeownerMessenger(cop.s)
    client = TestClient(app)
    vid = client.post("/api/visits", json={}).json()["visitId"]

    result = app.state.ctx.messenger.send("+4915100000000", "Please send a photo.")
    assert result == {
        "sent": False,
        "draft": "Please send a photo.",
        "reason": "Number is not verified",
    }

    response = client.post(
        f"/api/visits/{vid}/ask-homeowner",
        json={"phone": "+4915100000000", "text": "Please send a photo."},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "draft"
    assert response.json()["note"] == "Number is not verified"
    assert response.json()["text"] == "Please send a photo."


def test_vonage_whatsapp_sandbox_202_returns_message_uuid(monkeypatch):
    import httpx

    from app.integrations.vonage_sms import HomeownerMessenger

    requests = []

    def fake_post(url, *, auth, json, timeout):
        requests.append((url, auth, json, timeout))
        return httpx.Response(202, json={"message_uuid": "whatsapp-message-123"})

    monkeypatch.setattr(httpx, "post", fake_post)
    settings = Settings(
        _env_file=None,
        vonage_api_key="test-key",
        vonage_api_secret="test-secret",
        vonage_sms_enabled=True,
        vonage_channel="whatsapp",
        vonage_whatsapp_from="14157386102",
        vonage_messages_sandbox=True,
    )

    result = HomeownerMessenger(settings).send("+49 151 00000000", "Please send a photo.")

    assert requests == [(
        "https://messages-sandbox.nexmo.com/v1/messages",
        ("test-key", "test-secret"),
        {
            "from": "14157386102",
            "to": "4915100000000",
            "message_type": "text",
            "text": "Please send a photo.",
            "channel": "whatsapp",
        },
        20,
    )]
    assert result == {
        "sent": True,
        "channel": "whatsapp",
        "message_uuid": "whatsapp-message-123",
        "draft": "Please send a photo.",
        "whatsapp": {"sent": True, "message_uuid": "whatsapp-message-123"},
    }


def test_vonage_whatsapp_sandbox_failure_falls_back_to_sms(monkeypatch):
    import types

    import httpx

    from app.integrations.vonage_sms import HomeownerMessenger

    sent_sms = []

    class FakeVonage:
        def __init__(self, auth, http_client_options=None):
            self.sms = types.SimpleNamespace(send=self.send_sms)

        def send_sms(self, message):
            sent_sms.append(message)
            return types.SimpleNamespace(messages=[types.SimpleNamespace(status="0")])

    def fake_post(url, *, auth, json, timeout):
        assert url == "https://messages-sandbox.nexmo.com/v1/messages"
        assert auth == ("test-key", "test-secret")
        assert json["to"] == "4915100000000"
        return httpx.Response(400, text="Sandbox recipient not enabled")

    monkeypatch.setattr(httpx, "post", fake_post)
    monkeypatch.setitem(
        sys.modules, "vonage",
        types.SimpleNamespace(Auth=lambda **kwargs: kwargs, Vonage=FakeVonage),
    )
    monkeypatch.setitem(sys.modules, "vonage_sms", types.SimpleNamespace(SmsMessage=lambda **kwargs: kwargs))

    settings = Settings(
        _env_file=None,
        vonage_api_key="test-key",
        vonage_api_secret="test-secret",
        vonage_sms_enabled=True,
        vonage_channel="whatsapp",
        vonage_whatsapp_from="14157386102",
        vonage_messages_sandbox=True,
    )
    result = HomeownerMessenger(settings).send("+49 151 00000000", "Please send a photo.")

    assert sent_sms == [{"to": "+49 151 00000000", "from_": "SiteCopilot", "text": "Please send a photo."}]
    assert result == {
        "sent": True,
        "channel": "sms",
        "draft": "Please send a photo.",
        "reason": "WhatsApp failed: WhatsApp API returned HTTP 400: Sandbox recipient not enabled; "
                  "SMS fallback succeeded: 0",
        "whatsapp": {"sent": False, "reason": "WhatsApp API returned HTTP 400: Sandbox recipient not enabled"},
        "sms": {"sent": True, "status": "0"},
    }


def test_vonage_inbound_text_matches_visit_and_shows_homeowner_reply(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    class CapturingTranscript:
        name, supports_images = "capturing-transcript", False

        def __init__(self):
            self.users = []

        async def generate_json(self, *, system, user, schema=None, image=None):
            self.users.append(user)
            return {"facts": []}

    text_model = CapturingTranscript()
    cop = make(tmp_path, text_online=text_model, vision=CatalogVision())
    app = create_app(cop.s, cop)
    client = TestClient(app)
    vid = client.post("/api/visits", json={"title": "WhatsApp reply"}).json()["visitId"]
    client.patch(f"/api/visits/{vid}/homeowner", json={
        "name": "Homeowner", "phone": "+49 (151) 0000-0000",
    })

    cop.s.webhook_token = "test-webhook-token"
    response = client.post("/api/webhooks/vonage/inbound?token=test-webhook-token", json={
        "channel": "whatsapp",
        "from": "4915100000000",
        "message_type": "text",
        "text": "We would like to start the installation in June.",
    })

    assert response.status_code == 200 and response.json() == {"accepted": True}
    visit = client.get(f"/api/visits/{vid}").json()
    assert visit["voiceNotes"][0]["via"] == "whatsapp-homeowner"
    assert visit["voiceNotes"][0]["text"] == "We would like to start the installation in June."
    assert any("Homeowner (WhatsApp): We would like to start" in user for user in text_model.users)
    assert visit["processingStatus"] == "completed"


def test_vonage_inbound_image_downloads_adds_photo_and_runs_analysis(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    import app.api as api
    from app.main import create_app

    downloaded = []

    async def fake_download(url, settings):
        downloaded.append(url)
        return b"fake image bytes", "image/jpeg"

    monkeypatch.setattr(api, "download_vonage_media", fake_download)
    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    app = create_app(cop.s, cop)
    client = TestClient(app)
    vid = client.post("/api/visits", json={"title": "Photo reply"}).json()["visitId"]
    client.patch(f"/api/visits/{vid}/homeowner", json={"phone": "+1 415 555 0100"})

    cop.s.webhook_token = "test-webhook-token"
    response = client.post("/api/webhooks/vonage/inbound?token=test-webhook-token", json={
        "channel": "whatsapp",
        "from": {"number": "14155550100"},
        "message_type": "image",
        "image": {"url": "https://api.nexmo.com/v3/media/media-id", "name": "meter.jpg"},
    })

    assert response.status_code == 200 and response.json() == {"accepted": True}
    assert downloaded == ["https://api.nexmo.com/v3/media/media-id"]
    visit = client.get(f"/api/visits/{vid}").json()
    assert visit["photos"]["meter.jpg"]["status"] == "analyzed"
    assert visit["processingStatus"] == "completed"


def test_vonage_media_download_rejects_untrusted_urls_before_network():
    import app.api as api

    settings = Settings(_env_file=None, vonage_api_key="test-key", vonage_api_secret="test-secret")
    with pytest.raises(ValueError, match="untrusted Vonage media URL"):
        run(api.download_vonage_media("http://127.0.0.1/v3/media/private", settings))


def test_vonage_inbound_unknown_sender_and_status_callback_are_logged(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    class FakeEvents:
        enabled = True

        def __init__(self):
            self.rows = []

        def log(self, event, **kwargs):
            self.rows.append((event, kwargs))

    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    app = create_app(cop.s, cop)
    events = FakeEvents()
    app.state.ctx.events = events
    client = TestClient(app)
    cop.s.webhook_token = "test-webhook-token"

    unknown = client.post("/api/webhooks/vonage/inbound?token=test-webhook-token", json={
        "channel": "whatsapp", "from": "4915111111111",
        "message_type": "text", "text": "Hello",
    })
    status = client.post("/api/webhooks/vonage/status?token=test-webhook-token", json={
        "message_uuid": "message-123", "status": "delivered",
    })

    assert unknown.status_code == 200 and unknown.json() == {"accepted": True}
    assert status.status_code == 200 and status.json() == {"accepted": True}
    assert any(event == "vonage_inbound" and props["result"] == "visit_not_found"
               for event, props in events.rows)
    assert any(event == "vonage_status" and props["result"] == "delivered"
               for event, props in events.rows)


@pytest.mark.parametrize("route", [
    "/api/webhooks/vonage/inbound",
    "/api/webhooks/vonage/status",
])
def test_vonage_webhooks_require_configured_shared_token(tmp_path, route):
    from fastapi.testclient import TestClient

    from app.main import create_app

    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    client = TestClient(create_app(cop.s, cop))
    payload = {"channel": "whatsapp", "from": "4915100000000", "message_type": "text", "text": "Hi"}

    cop.s.webhook_token = ""
    assert client.post(f"{route}?token=anything", json=payload).status_code == 401
    cop.s.webhook_token = "expected-secret"
    assert client.post(route, json=payload).status_code == 401
    assert client.post(f"{route}?token=wrong-secret", json=payload).status_code == 401

    accepted = client.post(f"{route}?token=expected-secret", json=payload)
    assert accepted.status_code == 200


def test_vonage_inbound_processing_error_logs_cleanly_and_store_rejects_dotdot(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    class FakeEvents:
        enabled = True

        def __init__(self):
            self.rows = []

        def log(self, event, **kwargs):
            self.rows.append((event, kwargs))

    cop = make(tmp_path, text_online=KeywordTranscript(), vision=CatalogVision())
    with pytest.raises(KeyError):
        cop.store.get("..")

    app = create_app(cop.s, cop)
    events = FakeEvents()
    app.state.ctx.events = events
    client = TestClient(app)
    vid = client.post("/api/visits", json={"title": "Error path"}).json()["visitId"]
    client.patch(f"/api/visits/{vid}/homeowner", json={"phone": "+4915100000000"})
    cop.s.webhook_token = "test-webhook-token"

    resp = client.post("/api/webhooks/vonage/inbound?token=test-webhook-token", json={
        "channel": "whatsapp",
        "from": "4915100000000",
        "message_type": "audio",
    })
    assert resp.status_code == 200 and resp.json() == {"accepted": True}
    assert any(event == "vonage_inbound" and props["result"] == "processing_failed"
               for event, props in events.rows)


# ---------- Airplane Mode / fast auto-failover ----------
@pytest.mark.parametrize("exc_cls", ["ConnectError", "ConnectTimeout"])
def test_gemini_connect_errors_fail_fast_without_retry_sleep(monkeypatch, exc_cls):
    import httpx

    attempts = 0
    delays = []

    class Models:
        async def generate_content(self, **kwargs):
            nonlocal attempts
            attempts += 1
            raise getattr(httpx, exc_cls)("network is unreachable")

    async def sleep(delay):
        delays.append(delay)

    client = object.__new__(GeminiClient)
    client._client = SimpleNamespace(aio=SimpleNamespace(models=Models()))
    client.model = "test-model"
    monkeypatch.setattr("app.llm.gemini.asyncio.sleep", sleep)

    with pytest.raises(getattr(httpx, exc_cls)):
        run(client.generate_json(system="system", user="user", schema={"type": "object"}))

    assert attempts == 1
    assert delays == []


def test_auto_mode_airplane_probe_skips_gemini_and_queues_photos_then_syncs(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    class CountingText:
        supports_images = False

        def __init__(self, name):
            self.name = name
            self.calls = 0
            self._inner = KeywordTranscript()

        async def generate_json(self, **kw):
            self.calls += 1
            return await self._inner.generate_json(**kw)

    class CountingVision:
        name = "gemini:vision"
        supports_images = True

        def __init__(self):
            self.calls = 0
            self._inner = CatalogVision()

        async def generate_json(self, **kw):
            self.calls += 1
            return await self._inner.generate_json(**kw)

    is_online = False

    async def probe():
        return is_online

    online_text = CountingText("gemini:test")
    local_text = CountingText("local:reonic-facts")
    vision = CountingVision()
    cop = make(
        tmp_path,
        mode="auto",
        text_online=online_text,
        text_offline=local_text,
        vision=vision,
        online_probe=probe,
    )
    client = TestClient(create_app(cop.s, cop))

    # Airplane Mode ON: /api/health reports offline auto-fallback immediately
    h1 = client.get("/api/health").json()
    assert h1["mode"] == "offline"
    assert h1["requestedMode"] == "auto"
    assert h1["networkReachable"] is False
    assert h1["fallbackActive"] is True
    assert h1["fallbackReason"]

    # Demo visit runs straight on local model, 0 Gemini calls, photos stay pending
    res = client.post("/api/demo/visit_02_asbestos_roof_tank_conflict").json()
    vid = res["visitId"]
    assert online_text.calls == 0
    assert vision.calls == 0
    assert local_text.calls > 0
    assert res["metadata"]["factsMode"] == "offline"
    assert res["metadata"]["lastRun"]["fallback"] is True
    assert "distil-labs" in res["metadata"]["partnerServicesUsed"]
    assert res["summary"]["pendingPhotos"] == len(res["photos"]) > 0
    assert all(p["status"] == "pending" for p in res["photos"].values())

    # Voice note in Airplane Mode uses local model and flags fallback
    vn = client.post(
        f"/api/visits/{vid}/voice-notes",
        data={"text": "Checked the basement. The building is a listed building."},
    ).json()
    assert vn["note"]["mode"] == "offline"
    assert vn["note"]["model"] == "local:reonic-facts"
    assert vn["note"]["fallback"] is True
    assert online_text.calls == 0

    # Photo upload in Airplane Mode stays pending with 0 vision calls
    up = client.post(
        f"/api/visits/{vid}/photos",
        files=[("photos", ("basement.jpg", b"\xff\xd8\xff fake", "image/jpeg"))],
    ).json()
    assert up["photos"]["basement.jpg"]["status"] == "pending"
    assert vision.calls == 0

    # Homeowner ask queues offline instead of trying SMS
    msg = client.post(f"/api/visits/{vid}/ask-homeowner", json={"phone": "+4915100000000"}).json()
    assert msg["status"] == "queued"

    # Sync while still offline fails fast with 409
    assert client.post(f"/api/visits/{vid}/sync").status_code == 409

    # Turn Airplane Mode OFF: /api/health recovers and Sync analyses photos + upgrades notes
    is_online = True
    h2 = client.get("/api/health").json()
    assert h2["mode"] == "online"
    assert h2["networkReachable"] is True
    assert h2["fallbackActive"] is False

    synced = client.post(f"/api/visits/{vid}/sync")
    assert synced.status_code == 200
    body = synced.json()
    assert body["summary"]["pendingPhotos"] == 0
    assert body["metadata"]["factsMode"] == "online"
    assert body["voiceNotes"][0]["mode"] == "online"
    assert body["voiceNotes"][0]["fallback"] is False
    assert vision.calls > 0
    assert online_text.calls > 0


def test_auto_mid_run_network_drop_falls_back_and_skips_photos(tmp_path):
    class CountingDeadVision:
        name = "dead-vision"
        supports_images = True

        def __init__(self):
            self.calls = 0

        async def generate_json(self, **kw):
            self.calls += 1
            raise ConnectionError("no network")

    vision = CountingDeadVision()
    cop = make(
        tmp_path,
        mode="auto",
        text_online=Dead(),
        text_offline=KeywordTranscript(),
        vision=vision,
    )
    v = create_demo_visit(cop.store, "visit_02_asbestos_roof_tank_conflict")
    res = run(cop.run(v["id"]))

    assert res["metadata"]["factsMode"] == "offline"
    assert res["metadata"]["lastRun"]["mode"] == "offline"
    assert res["metadata"]["lastRun"]["fallback"] is True
    assert vision.calls == 0
    assert res["summary"]["pendingPhotos"] == len(res["photos"]) > 0
    assert all(p["status"] == "pending" for p in res["photos"].values())
    assert cop.effective_mode() == "offline"
    assert cop.fallback_active is True


def test_auto_mid_photo_upload_network_error_keeps_photo_pending(tmp_path):
    import httpx

    class OfflineVision:
        name = "gemini:vision"
        supports_images = True

        async def generate_json(self, **kw):
            raise httpx.ConnectError("network unreachable")

    cop = make(
        tmp_path,
        mode="auto",
        text_online=KeywordTranscript(),
        text_offline=KeywordTranscript(),
        vision=OfflineVision(),
    )
    v = create_demo_visit(cop.store, "visit_03_clean_ready_for_quote", with_photos=False)
    rec = run(cop.add_photo(v["id"], "meter.jpg", b"\xff\xd8\xff fake", "image/jpeg"))

    assert rec["status"] == "pending"
    assert cop.fallback_active is True
    assert cop.effective_mode() == "offline"


def test_explicit_offline_mode_skips_online_probe(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    probe_calls = 0

    async def probe():
        nonlocal probe_calls
        probe_calls += 1
        return True

    cop = make(
        tmp_path,
        mode="offline",
        text_online=KeywordTranscript(),
        text_offline=KeywordTranscript(),
        online_probe=probe,
    )
    client = TestClient(create_app(cop.s, cop))
    h = client.get("/api/health").json()
    assert h["mode"] == "offline"
    assert h["networkReachable"] is None
    assert h["fallbackActive"] is False
    assert probe_calls == 0
