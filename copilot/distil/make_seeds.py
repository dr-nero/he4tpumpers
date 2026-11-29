"""Generate and validate fictional transcript seeds for the distil training set."""

from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from asyncio import sleep
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.fields import FIELD_SPECS  # noqa: E402
from app.llm.gemini import GeminiClient  # noqa: E402
from app.pipeline.prompts import TRANSCRIPT_SCHEMA, format_window, transcript_system_prompt  # noqa: E402
from app.pipeline.transcript import validate_facts  # noqa: E402

OUT = ROOT / "distil" / "reonic-facts" / "train.jsonl"
PENDING = OUT.with_name(".make_seeds.pending.json")
FIXTURES = ROOT.parent / "fixtures"

FIELD_GROUPS = [
    ("system_size", "smart_energy", "timeline"),
    ("competing_offer", "other_wishes"),
    ("heritage_listed", "ownership", "property_type"),
    ("scaffolding_possible", "building_info"),
    ("roof_pitch", "tile_type"),
    ("existing_pv", "existing_pv_details"),
    ("meter_cabinet_replacement", "meter_cabinet_number", "meter_number"),
    ("meter_location", "meters_merge", "merged_meter_numbers"),
    ("hot_water", "hot_water_info", "solar_thermal"),
    ("boiler_room_notes", "narrowest_passage", "neighbour_distance"),
    ("outdoor_area_info", "date_of_birth"),
    ("grid_fee_module", "control_box_connection"),
    ("meter_change", "apply_meter"),
]

WINDOW_KINDS = [
    "ordinary",
    "small_talk",
    "correction",
    "ordinary",
    "correction",
    "ordinary",
    "ordinary",
    "correction",
    "ordinary",
    "ordinary",
    "voice_note",
    "voice_note",
    "ordinary",
    "ordinary",
    "small_talk",
]

WINDOW_SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string"},
        "segments": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "number": {"type": "integer"},
                    "speaker": {"type": "string"},
                    "text": {"type": "string"},
                },
                "required": ["number", "speaker", "text"],
            },
        },
    },
    "required": ["kind", "segments"],
}

NAME_RE = re.compile(r"\b[A-Z][a-z][A-Za-z'-]*\b")
SENTENCE_RE = re.compile(r"(?<=[.!?])\s+")
NORMALIZE_RE = re.compile(r"[^a-z0-9]+")
COMMON_CAPITALIZED_WORDS = {
    "And", "At", "But", "Do", "Does", "For", "Good", "Hello", "Here", "How",
    "I", "If", "In", "Is", "It", "Let", "Maybe", "No", "Now", "Oh", "Okay",
    "On", "So", "That", "The", "There", "They", "This", "Today", "Understood",
    "We", "Well", "What", "When", "Where", "Yes", "You", "Speaker",
}


def _strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for child in value.values():
            yield from _strings(child)
    elif isinstance(value, list):
        for child in value:
            yield from _strings(child)


def _fixture_material() -> tuple[set[str], set[str]]:
    source_strings: list[str] = []
    paths = [
        *sorted((FIXTURES / "reonic" / "transcripts").glob("*.json")),
        *sorted((FIXTURES / "synthetic_visits").glob("*/transcript.json")),
    ]
    for path in paths:
        source_strings.extend(_strings(json.loads(path.read_text(encoding="utf-8"))))

    if OUT.exists():
        for line in OUT.read_text(encoding="utf-8").splitlines():
            if line.strip():
                source_strings.extend(_strings(json.loads(line)))

    banned_names = {
        name
        for text in source_strings
        for name in NAME_RE.findall(text)
        if name not in COMMON_CAPITALIZED_WORDS
    }
    banned_sentences = {
        _normalize(sentence)
        for text in source_strings
        for sentence in SENTENCE_RE.split(text)
        if len(_normalize(sentence)) >= 24
    }
    return banned_names, banned_sentences


def _normalize(text: str) -> str:
    return NORMALIZE_RE.sub(" ", text.lower()).strip()


def _generation_prompt(index: int, kind: str, fields: tuple[str, ...], banned_names: set[str]) -> str:
    if kind == "small_talk":
        instruction = "Make only ordinary pleasantries or logistics; include no checklist facts."
    elif kind == "correction":
        instruction = (
            "The homeowner must state an earlier answer, then clearly correct it (for example with "
            "'actually', 'I meant', or 'let me correct that'). Only the corrected answer is true."
        )
    elif kind == "voice_note":
        instruction = 'Every segment must be Speaker 1, and the first must begin with "Voice note:".'
    else:
        instruction = "Include a clear consultant-homeowner exchange."
    field_instruction = (
        f"State these checklist fields clearly and unambiguously: {', '.join(fields)}."
        if fields else "State no checklist facts."
    )
    return f"""Create exactly one wholly fictional English home-energy site-visit transcript window.
It is window {index} of 15, with kind {kind!r}. Include 8-12 segments numbered consecutively
from any starting number, using exactly "Speaker 1" (consultant) and "Speaker 2" (homeowner).
Each segment must have one numbered id and non-empty text. Use novel names, towns, and details.
Do not use these names from existing fixtures or training data: {', '.join(sorted(banned_names))}
Do not copy any fixture sentence or phrase. Never use real personal data. {instruction}
{field_instruction}
Use the field meanings and allowed values in this prompt:

{transcript_system_prompt()}

Return the single object matching the supplied schema. Set its kind to exactly {kind!r}."""


async def _generate_with_retries(llm: GeminiClient, *, context: str, **kwargs) -> dict:
    for attempt in range(1, 4):
        try:
            return await llm.generate_json(**kwargs)
        except Exception as error:
            if attempt == 3:
                raise RuntimeError(f"Gemini failed for {context} after {attempt} attempts") from error
            print(f"Gemini request for {context} failed (attempt {attempt}/3): {error}", flush=True)
            await sleep(2 * attempt)
    raise RuntimeError(f"Gemini failed for {context}")


def _validate_generated_windows(windows: list, banned_sentences: set[str]) -> list[str]:
    if len(windows) != 15:
        raise ValueError(f"Gemini generated {len(windows)} windows; expected 15")
    covered_kinds: dict[str, int] = {}
    users = []
    for index, (window, expected_kind) in enumerate(zip(windows, WINDOW_KINDS), start=1):
        if window.get("kind") != expected_kind:
            raise ValueError(f"Window {index} has kind {window.get('kind')!r}; expected {expected_kind!r}")
        covered_kinds[expected_kind] = covered_kinds.get(expected_kind, 0) + 1
        segments = window.get("segments")
        if not isinstance(segments, list) or not 8 <= len(segments) <= 12:
            raise ValueError(f"Window {index} must have 8-12 segments")
        numbered = []
        parsed_segments = []
        for segment in segments:
            if not isinstance(segment, dict):
                raise ValueError(f"Window {index} contains a malformed segment")
            number = segment.get("number")
            speaker = segment.get("speaker")
            text = segment.get("text")
            if not isinstance(number, int) or speaker not in {"Speaker 1", "Speaker 2"}:
                raise ValueError(f"Window {index} has an invalid number or speaker")
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"Window {index} has an empty segment")
            if expected_kind == "voice_note" and speaker != "Speaker 1":
                raise ValueError(f"Voice-note window {index} must use Speaker 1 only")
            numbered.append(number)
            parsed_segments.append((number, {"speaker": speaker, "text": text.strip()}))
            for sentence in SENTENCE_RE.split(text):
                if _normalize(sentence) in banned_sentences and len(_normalize(sentence)) >= 24:
                    raise ValueError(f"Window {index} repeats a sentence from existing data")
        if any(right != left + 1 for left, right in zip(numbered, numbered[1:])):
            raise ValueError(f"Window {index} segment numbers must be consecutive")
        speakers = {segment[1]["speaker"] for segment in parsed_segments}
        if expected_kind != "voice_note" and speakers != {"Speaker 1", "Speaker 2"}:
            raise ValueError(f"Window {index} must include the consultant and homeowner")
        if expected_kind == "voice_note" and not parsed_segments[0][1]["text"].lower().startswith("voice note:"):
            raise ValueError(f"Voice-note window {index} must begin with 'Voice note:'")
        homeowner_text = " ".join(
            segment[1]["text"] for segment in parsed_segments if segment[1]["speaker"] == "Speaker 2"
        )
        if expected_kind == "correction" and not re.search(
            r"\b(actually|I mean|no|sorry|rather|let me correct|that was wrong|I misspoke|"
            r"change that|wait|instead|I meant|my mistake|I was wrong)\b",
            homeowner_text,
            flags=re.IGNORECASE,
        ):
            raise ValueError(f"Correction window {index} has no clear correction")
        users.append(format_window(parsed_segments))
    expected_kinds = {"ordinary": 8, "correction": 3, "small_talk": 2, "voice_note": 2}
    if covered_kinds != expected_kinds:
        raise ValueError(f"Unexpected window kind counts: {covered_kinds}")
    return users


async def main() -> None:
    missing = set(FIELD_SPECS) - {field for group in FIELD_GROUPS for field in group}
    extra = {field for group in FIELD_GROUPS for field in group} - set(FIELD_SPECS)
    if missing or extra:
        raise RuntimeError(f"Field plan mismatch; missing={sorted(missing)}, extra={sorted(extra)}")

    model = os.environ.get("GEMINI_SEED_MODEL", "gemini-4-neon")
    llm = GeminiClient(model=model)
    banned_names, banned_sentences = _fixture_material()
    if PENDING.exists():
        generated = json.loads(PENDING.read_text(encoding="utf-8"))
        if not isinstance(generated, dict) or not isinstance(generated.get("windows"), list):
            raise ValueError(f"Invalid saved generation state: {PENDING}")
        windows = generated["windows"]
        if len(windows) > 15:
            raise ValueError(f"Saved generation state contains {len(windows)} windows; expected at most 15")
        print(f"Resuming saved fictional windows ({len(windows)}/15 complete).", flush=True)
    else:
        windows = []
        PENDING.write_text(json.dumps({"windows": windows}), encoding="utf-8")

    field_group_index = sum(kind != "small_talk" for kind in WINDOW_KINDS[:len(windows)])
    for index in range(len(windows), 15):
        kind = WINDOW_KINDS[index]
        fields = ()
        if kind != "small_talk":
            fields = FIELD_GROUPS[field_group_index]
            field_group_index += 1
        print(f"Generating window {index + 1}/15 ({kind}) with {model}...", flush=True)
        window = await _generate_with_retries(
            llm,
            context=f"window {index + 1}",
            system="Create exactly one fictional transcript window. Do not label its facts.",
            user=_generation_prompt(index + 1, kind, fields, banned_names),
            schema=WINDOW_SCHEMA,
        )
        if not isinstance(window, dict):
            raise ValueError(f"Gemini returned an invalid object for window {index + 1}")
        windows.append(window)
        PENDING.write_text(json.dumps({"windows": windows}, ensure_ascii=False), encoding="utf-8")

    users = _validate_generated_windows(windows, banned_sentences)
    print("Window structure validated; labeling with the transcript prompt...", flush=True)

    sem = asyncio.Semaphore(4)
    system = transcript_system_prompt()

    async def label(index: int, user: str) -> list[dict]:
        async with sem:
            result = await _generate_with_retries(
                llm, context=f"label for window {index}", system=system, user=user, schema=TRANSCRIPT_SCHEMA
            )
        raw_facts = result.get("facts")
        if not isinstance(raw_facts, list):
            raise ValueError(f"Gemini label for window {index} is missing a facts array")
        facts = validate_facts(raw_facts, _parse_window(user))
        if WINDOW_KINDS[index - 1] == "small_talk" and facts:
            raise ValueError(f"Small-talk window {index} unexpectedly produced facts")
        return facts

    labels = await asyncio.gather(*(label(index, user) for index, user in enumerate(users, start=1)))
    covered = {fact["field"] for facts in labels for fact in facts}
    missing = set(FIELD_SPECS) - covered
    if missing:
        raise ValueError(f"Generated labels do not cover all fields: {', '.join(sorted(missing))}")

    rows = [
        {"messages": [
            {"role": "user", "content": user},
            {"role": "assistant", "content": json.dumps({"facts": facts})},
        ]}
        for user, facts in zip(users, labels)
    ]
    existing_rows = [
        json.loads(line)
        for line in OUT.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ] if OUT.exists() else []
    existing_users = {
        row["messages"][0]["content"]
        for row in existing_rows
        if row.get("messages") and row["messages"][0].get("role") == "user"
    }
    already_present = [user in existing_users for user in users]
    if all(already_present):
        PENDING.unlink(missing_ok=True)
    elif any(already_present):
        raise ValueError("Some generated windows already exist in train.jsonl; refusing partial duplicate append")
    else:
        if len(set(users)) != len(users):
            raise ValueError("Gemini generated duplicate windows")
        with OUT.open("a", encoding="utf-8", newline="\n") as output:
            if OUT.stat().st_size and not OUT.read_bytes().endswith(b"\n"):
                output.write("\n")
            for row in rows:
                output.write(json.dumps(row) + "\n")
        PENDING.unlink(missing_ok=True)

    row_count = sum(1 for line in OUT.read_text(encoding="utf-8").splitlines() if line.strip())
    print(f"Training rows now total: {row_count} ({len(rows)} generated windows)")
    print(f"Field keys covered ({len(covered)}): {', '.join(sorted(covered))}")


def _parse_window(user: str) -> list[tuple[int, dict]]:
    parsed = []
    for line in user.splitlines():
        match = re.match(r"^\[(\d+)\] (Speaker [12]): (.*)$", line)
        if match:
            parsed.append((int(match.group(1)), {"speaker": match.group(2), "text": match.group(3)}))
    return parsed


if __name__ == "__main__":
    asyncio.run(main())
