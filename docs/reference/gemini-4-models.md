# Gemini 4 Model Reference

Quick engineering reference for selecting and calling **Gemini 4** models via the official `google-genai` SDK.

---

## 1. Model Family Overview

All four Gemini 4 models share a **1M-token context window** and support **multimodal inputs** (text, image, audio, video, PDF).

| Model | API ID | Pricing (in / out per 1M tokens) | Thinking Levels | Role in Our Pipeline |
| :--- | :--- | :--- | :--- | :--- |
| **Gemini 4 Hydrogen** | `gemini-4-hydrogen` | \$1.50 / \$7.50 *(free tier available)* | `low`, `medium`, `high`, `xhigh` | **Stage 1 (per-photo classification/triage)** and **Stage 2 (transcript fact extraction)**. Fast, cheap, parallelizable. |
| **Gemini 4 Neon** | `gemini-4-neon` | \$3.00 / \$15.00 | `low`, `medium`, `high`, `xhigh` | **Stage 3 (reconciliation, conflict detection, domain flagging)** and optional visual zoom-in on ambiguous photos. |
| **Gemini 4 Carbon** | `gemini-4-carbon` | \$4.00 / \$20.00 | `low`, `medium`, `high` | Heavy deep-thinking flagship; generally overkill for interactive site-visit classification. |
| **Gemini 4 Argon** | `gemini-4-argon` | \$4.00 / \$20.00 | `low`, `medium`, `high` | Initial Gemini 4 release; prefer Hydrogen or Neon for new builds. |

*(Batch/Flex API requests are typically discounted by 50% for offline eval runs.)*

---

## 2. Tuning `thinking_level`
- **`low`:** Lowest latency and thinking-token cost. Default starting point for Stage 1 photo triage/tagging.
- **`medium`:** Good balance of reasoning and speed. Recommended for Stage 2 transcript extraction and interactive Stage 3 reconciliation.
- **`high`:** Default for complex multimodal reasoning and nuanced conflict/flag detection in Stage 3.
- **`xhigh`:** Maximum reasoning budget (Hydrogen & Neon only); reserve for debugging hard edge cases.

---

## 3. Python SDK Usage (`google-genai`)

### Installation & Auth
```bash
pip install google-genai pillow pydantic
export GEMINI_API_KEY="your-api-key"
```

### Pattern A: `generate_content` with Multimodal Input + Structured Output + `thinking_level`
```python
from enum import Enum
from google import genai
from google.genai import types
from PIL import Image
from pydantic import BaseModel, Field


class QualityState(str, Enum):
    OK = "ok"
    POOR = "poor"


class PhotoObservation(BaseModel):
    matched_slots: list[str]
    quality: QualityState
    quality_issues: list[str]
    scene_summary: str
    observed_facts: list[str]
    hazard_signals: list[str]


client = genai.Client()
image = Image.open("input/images/example.jpeg")

response = client.models.generate_content(
    model="gemini-4-hydrogen",
    contents=[image, "Classify this site-visit photo and extract visual facts."],
    config=types.GenerateContentConfig(
        thinking_config=types.ThinkingConfig(thinking_level="low"),
        response_mime_type="application/json",
        response_schema=PhotoObservation,
        temperature=0.1,
    ),
)

observation = PhotoObservation.model_validate_json(response.text)
```

### Pattern B: Interactions API (`client.interactions.create`)
```python
from google import genai

client = genai.Client()

interaction = client.interactions.create(
    model="gemini-4-neon",
    input="Reconcile these photo facts and transcript facts against the checklist.",
    generation_config={"thinking_level": "medium"},
    response_format={
        "type": "text",
        "mime_type": "application/json",
        "schema": PhotoObservation.model_json_schema(),
    },
)

print(interaction.output_text)
```

---

## 4. Classification Best Practices
- **Constrain choices with `Enum`:** Use enums for statuses (`filled`, `missing`, `conflict`, `needs_human`) and fixed checklist options to prevent hallucinated labels.
- **Keep `temperature` low (`0.0`–`0.1`):** Ensures consistent, deterministic classification across runs.
- **Require short evidence/reasoning fields:** Grounding each item in a visual detail or verbatim quote improves accuracy and directly powers the UI's trust features.
- **Tune `thinking_level` before switching models:** Moving `gemini-4-hydrogen` from `low` → `medium` is cheaper than upgrading to `gemini-4-neon` for routine extraction.
