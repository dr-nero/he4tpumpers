"""Build the distil labs dataset for the offline model.

    python distil/build_dataset.py            # writes distil/reonic-facts/
    python distil/label_with_gemini.py        # optional: labels the real test windows -> test.jsonl

Task: one window of numbered transcript segments -> {"facts": [...]} (see
app/pipeline/prompts.py). The system prompt here is byte-for-byte the one the app
sends at inference time, online and offline.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.pipeline.chunking import windows  # noqa: E402
from app.pipeline.prompts import format_window, transcript_system_prompt  # noqa: E402

OUT = ROOT / "distil" / "reonic-facts"
FIX = ROOT.parent / "fixtures"

JUDGE = (
    "Compare the predicted facts with the reference facts. A reference fact is found when the prediction "
    "has a fact with the same field and the same value (ignore case, spaces and punctuation; for short-text "
    "fields count it as the same value when it states the same information). Segment numbers and quotes are "
    "not scored. Output the F1 score between predicted and reference facts as a number between 0 and 1 "
    "inside the score tag, for example <score>0.8</score>. Output 1 when both lists are empty and 0 when "
    "exactly one of them is empty. Output 0 if the prediction is not valid JSON in the required format."
)

GENERATION = (
    "Each input is 6 to 14 consecutive segments from an English transcript of a home visit in Germany by an "
    "energy consultant selling solar PV, batteries and heat pumps. Format exactly one segment per line as "
    "'[N] Speaker K: text', where N is the segment number (consecutive, starting anywhere from 0 to 320) and K "
    "is 1 to 4. Speech is natural and messy: filler words (uh, um, okay, right), interruptions, small talk "
    "(coffee, weather, children, holidays), half answers, numbers spoken as words, homeowners who are unsure "
    "or change their mind, the consultant thinking aloud while looking at the roof, basement or meter cabinet. "
    "Some inputs are a consultant's dictated voice note in short sentences, all from Speaker 1. The answer is "
    "the JSON object defined in the task description, listing every checklist fact stated in these segments "
    "and nothing else. Every quote is copied word for word from the segment whose number is given. Values for "
    "fields with allowed values are exactly one allowed value. Uncertain or unanswered points produce no fact."
)

VALIDATOR = (
    "Re-derive the facts from the segments yourself before reading the answer. Reject the example if any fact "
    "is not clearly stated in its segment, its quote is not copied word for word from the segment with that "
    "number, a value for a field with allowed values is not exactly one allowed value, a field key is not in "
    "the task description, a clearly stated fact is missing, a corrected statement is reported in its old form, "
    "or the answer contains anything besides the JSON object."
)

MUTATORS = [
    {"name": "content", "values": [
        "segments that are mostly small talk or logistics with no checklist facts",
        "segments where exactly one checklist fact is stated clearly",
        "segments where two to four checklist facts are stated",
        "segments where the homeowner corrects or revises an earlier statement",
        "segments with vague or uncertain answers that must be skipped or mapped with care",
        "segments where the consultant asks a question the homeowner does not answer",
        "a consultant's dictated voice note summarising observations in short sentences",
    ], "target_distribution": [2, 3, 3, 1, 2, 1, 2]},
    {"name": "topic", "values": [
        "customer wishes: system size, smart energy management, timeline, competing offers, battery or wallbox",
        "the building: ownership, heritage protection, scaffolding, property type",
        "the roof: tile type, roof pitch, existing PV or balcony solar",
        "heating and hot water: storage tank or instantaneous heater or combi boiler, solar thermal, boiler room",
        "electrics: meter cabinet condition, meter number and location, merging meters, control box, grid fee module",
        "outdoor area and access: heat pump location, distance to neighbours, narrow doors and passages",
        "personal data: date of birth, meter applications",
    ], "target_distribution": [3, 2, 2, 3, 3, 2, 1]},
]

SEEDS = [
    (
        [(37, "Speaker 1", "So when would you ideally like the system to be running?"),
         (38, "Speaker 2", "As soon as possible, honestly. Well, no, let's say after the winter. Four to six months is realistic."),
         (39, "Speaker 1", "Okay, four to six months. And have you had other offers already?"),
         (40, "Speaker 2", "One, from a local company. Their price was quite high though."),
         (41, "Speaker 1", "Do you own the house and live here yourselves?"),
         (42, "Speaker 2", "Yes, we bought it in 2009, we live here with the kids."),
         (43, "Speaker 1", "Is the house listed in any way, heritage protection?"),
         (44, "Speaker 2", "No, nothing like that. It's from the seventies."),
         (45, "Speaker 1", "And you'd want a battery too?"),
         (46, "Speaker 2", "Yes, a battery, and maybe later a wallbox when we get an electric car.")],
        [{"field": "timeline", "value": "In 4-6 months", "segment": 38, "quote": "Four to six months is realistic"},
         {"field": "competing_offer", "value": "Yes", "segment": 40, "quote": "One, from a local company"},
         {"field": "ownership", "value": "Owner and primary residence", "segment": 42,
          "quote": "we bought it in 2009, we live here with the kids"},
         {"field": "heritage_listed", "value": "No", "segment": 44, "quote": "No, nothing like that"},
         {"field": "other_wishes", "value": "Battery, and maybe a wallbox later for an electric car", "segment": 46,
          "quote": "a battery, and maybe later a wallbox when we get an electric car"}],
    ),
    (
        [(3, "Speaker 1", "Thanks for having me, lovely garden you have."),
         (4, "Speaker 2", "Thank you, my wife does all of that. Coffee?"),
         (5, "Speaker 1", "Yes please, black."),
         (6, "Speaker 2", "We just got back from holiday, so excuse the mess."),
         (7, "Speaker 1", "No problem at all. Where did you go?"),
         (8, "Speaker 2", "Lake Garda. Too hot, honestly."),
         (9, "Speaker 1", "I'll explain quickly how today works, then we look at the roof and the basement.")],
        [],
    ),
    (
        [(0, "Speaker 1", "Voice note, basement. Gas boiler from 2004, combi unit, no storage tank, hot water comes straight from the boiler."),
         (1, "Speaker 1", "Door to the boiler room is 74 centimetres wide, ceiling beam at about 1.90."),
         (2, "Speaker 1", "Meter cabinet in the hallway, old one with screw fuses, no free space for a second meter. Needs replacing."),
         (3, "Speaker 1", "Meter number on the front reads 1 EMH 0081 4472 19.")],
        [{"field": "hot_water", "value": "Instantaneous water heater", "segment": 0,
          "quote": "combi unit, no storage tank, hot water comes straight from the boiler"},
         {"field": "hot_water_info", "value": "Gas combi boiler from 2004, no storage tank", "segment": 0,
          "quote": "Gas boiler from 2004, combi unit, no storage tank"},
         {"field": "narrowest_passage", "value": "Door 74 cm wide, ceiling beam at about 1.90 m", "segment": 1,
          "quote": "Door to the boiler room is 74 centimetres wide, ceiling beam at about 1.90"},
         {"field": "meter_location", "value": "Hallway", "segment": 2, "quote": "Meter cabinet in the hallway"},
         {"field": "meter_cabinet_replacement", "value": "Yes", "segment": 2,
          "quote": "old one with screw fuses, no free space for a second meter. Needs replacing"},
         {"field": "meter_number", "value": "1 EMH 0081 4472 19", "segment": 3,
          "quote": "Meter number on the front reads 1 EMH 0081 4472 19"}],
    ),
]


def config(student: str) -> str:
    big = "4B" in student
    return f"""base:
  task: question-answering
  student_model_name: {student}
  teacher_model_name: zai.glm-5.3-low-thinking
  llm_num_parallel_requests: 32
tuning:
  num_train_epochs: 2
  per_device_train_batch_size: 4
  gradient_accumulation_steps: 4
  learning_rate: 0.0002{chr(10) + '  memory_optimized_training: 1' if big else ''}
evaluation:
  llm_as_a_judge_model_name: zai.glm-5.3-low-thinking
synthgen:
  train_generation_target: 1500
  output_is_json: true
  validation_instructions: {json.dumps(VALIDATOR)}
  mutators:
{_yaml_mutators()}"""


def _yaml_mutators() -> str:
    lines = []
    for m in MUTATORS:
        lines.append(f"  - name: {m['name']}")
        lines.append("    values:")
        lines += [f"    - {json.dumps(v)}" for v in m["values"]]
        lines.append("    target_distribution: [" + ", ".join(str(x) for x in m["target_distribution"]) + "]")
    return "\n".join(lines)


def row(user: str, facts: list) -> str:
    return json.dumps({"messages": [{"role": "user", "content": user},
                                    {"role": "assistant", "content": json.dumps({"facts": facts})}]})


def transcripts() -> list[tuple[str, list[dict]]]:
    out = []
    for p in sorted((FIX / "reonic" / "transcripts").glob("*.json")):
        out.append((p.stem, json.loads(p.read_text(encoding="utf-8"))["segments"]))
    for p in sorted((FIX / "synthetic_visits").glob("*/transcript.json")):
        out.append((p.parent.name, json.loads(p.read_text(encoding="utf-8"))["segments"]))
    return out


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "job_description.json").write_text(json.dumps({
        "task_description": transcript_system_prompt(),
        "llm_as_a_judge_instructions": JUDGE,
        "synthetic_data_generation_instructions": GENERATION,
    }, indent=2), encoding="utf-8")
    (OUT / "config.yaml").write_text(config("Qwen3-1.7B"), encoding="utf-8")
    (OUT / "config_4b.yaml").write_text(config("Qwen3.5-4B"), encoding="utf-8")
    with open(OUT / "train.jsonl", "w", encoding="utf-8") as f:
        for segs, facts in SEEDS:
            user = format_window([(i, {"speaker": sp, "text": t}) for i, sp, t in segs])
            f.write(row(user, facts) + "\n")
    n = 0
    with open(OUT / "test_inputs.jsonl", "w", encoding="utf-8") as f:
        for name, segs in transcripts():
            for w in windows(segs):
                f.write(json.dumps({"source": name, "first": w[0][0], "last": w[-1][0],
                                    "user": format_window(w)}) + "\n")
                n += 1
    print(f"wrote {OUT} ({len(SEEDS)} seed rows, {n} real test windows to label)")


if __name__ == "__main__":
    main()
