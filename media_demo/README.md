# HE4TPUMPERS — 60-Second Hackathon Demo Video Pipeline (`media_demo/`)

End-to-end automated pipeline for generating our 4 × 15s (60s) 2D sci-fi cartoon parody site-visit interview with **Gemini Nano Banana 2.1** (`gemini-nano-banana-2.1`) and **Gemini Omni 1.2 Flash** (`gemini-omni-1.2-flash`), overlaid with a vertical **mobile portrait smartphone screen** on the left side (~83% video height, leaving ~74% of the 16:9 canvas open on the right for the characters).

## Directory Layout

- `storyboard.py` — Character descriptions & 4 × 15s scene prompts (zero copyrighted names, locked right-70% framing with open left-30% strip, consistent voices, timed beats).
- `generate_refs.py` — **Step A**: Generates `refs/scientist.png` & `refs/homeowner.png`.
- `generate_scenes.py` — **Step B**: Uploads both refs once to the Gemini Files API and generates `clips/scene1.mp4`..`scene4.mp4` concurrently.
- `mockup/` — Mobile portrait (`390×844 @ 2x DPR = 780×1688`, ~9:19.5) Reonic Site Visit Copilot UI mockup backed by real fixture photos from `fixtures/reonic/images/`.
- `record_app.py` — **Step C**: Records `app_screen.mp4` (`780×1688`, 24fps, 60.0s) via Playwright from either the built-in mobile mockup or a live mobile web app `--url`.
- `composite.py` — **Step D**: Normalizes resolution/fps/loudness, stitches `interview_full.mp4`, and composites the portrait phone screen vertically on the left side (~83% height, rounded corners, minimal dark bezel + side buttons + soft drop shadow) → `he4tpumpers_demo.mp4`.
- `run_pipeline.py` — Runs Steps A → B → C → D end-to-end with caching.

## Prerequisites

1. Put your paid-tier Gemini API key in `.env` at the repo root (gitignored) or export it:
   ```bash
   export GEMINI_API_KEY="your-key-here"
   ```
2. Python virtualenv `.venv/` (already installed with `google-genai`, `python-dotenv`, `pillow`, `playwright`) and `ffmpeg` / `ffprobe` in `PATH`.

## Usage

### 1. Preview character references first (Step A)
```bash
.venv/bin/python media_demo/run_pipeline.py --only-refs
```
Inspect `media_demo/refs/scientist.png` and `media_demo/refs/homeowner.png`. Pass `--force` to regenerate either.

### 2. Run the full 60-second pipeline (Steps A–D)
```bash
# Standard 720p (~$4.24 total)
.venv/bin/python media_demo/run_pipeline.py --resolution 720p

# Fast cheap draft at 360p (~$1.46 total) to check timing/dialogue first
.venv/bin/python media_demo/run_pipeline.py --resolution 360p

# Crisp Full HD 1080p (~$6.33 total)
.venv/bin/python media_demo/run_pipeline.py --resolution 1080p
```

### 3. Regenerate a single scene (cached clips stay untouched)
```bash
.venv/bin/python media_demo/generate_scenes.py --scenes 3 --force --resolution 720p
.venv/bin/python media_demo/composite.py
```

### 4. Drop in a real portrait iOS / Android screen recording later (~2 seconds!)
`composite.py` automatically detects portrait dimensions, QuickTime rotation metadata (`.mov`/`.mp4`), and duration — making any real iPhone/Android screen recording a 1:1 drop-in swap:
```bash
# Option 1: Swap in a real iOS/Android screen recording directly
.venv/bin/python media_demo/composite.py --overlay-only --overlay ~/Downloads/iphone_app_demo.mov

# Option 2: Record your live mobile web app in Playwright (390x844 @ 2x) interactively
.venv/bin/python media_demo/record_app.py --url http://localhost:5173 --interactive --force
.venv/bin/python media_demo/composite.py --overlay-only
```

## Official Cost Estimate (Gemini API Paid Tier)

| Asset | Model | Resolution | Est. Cost (USD) |
|---|---|---|---|
| 2 × Character Refs | `gemini-nano-banana-2.1` | 1K (1024×1024) | ~$0.07 |
| 4 × 15s Clips (draft) | `gemini-omni-1.2-flash` | 360p | ~$1.39 |
| 4 × 15s Clips (default) | `gemini-omni-1.2-flash` | 720p | ~$4.17 |
| 4 × 15s Clips (HD) | `gemini-omni-1.2-flash` | 1080p | ~$6.26 |
| **Total (720p full run)** | | | **~$4.24** |
