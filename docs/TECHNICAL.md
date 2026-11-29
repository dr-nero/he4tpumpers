# Site Visit Copilot: how it works and how well

Team HE4TPUMPERS, Big Berlin Hack 2026

This document explains what we built, why we built it that way, and how well it works. Every number comes with the command to reproduce it. If you only have two minutes, read sections 1, 2 and 6.

## 1. The problem

A Reonic consultant visits a house to plan solar and a heat pump. They talk to the homeowner, take dozens of photos and fill a checklist with 55 items. Some misses are expensive: an asbestos roof, an old wooden meter cabinet, no photo of the service connection box (HAK). Each one changes the quote. And in a basement or a village house, there often isn't any internet.

So we built a copilot that does the checklist while the visit happens, shows proof for every answer, warns about expensive surprises, and keeps working offline.

## 2. The idea we kept everywhere

**The model reads. Plain code decides.**

A language model is good at pulling facts out of messy talk and bad at being trusted. So we only let it return facts like this:

```text
field: "Is the building listed?"   value: "yes"   segment: 14   quote: "das Haus steht unter Denkmalschutz"
```

Then ordinary code takes over:

- If the value isn't a real option, or the quote isn't word for word in that part of the conversation, the fact is thrown away.
- The latest answer wins. If a photo disagrees with what was said, the item becomes a conflict. Signatures always need a human. A manual correction beats everything.
- Warnings and "ready for quote" come from fixed rules, never from the model.

That's why the score for invented answers is 0, and why the exact same decision code can run online and offline.

## 3. The flow

```mermaid
flowchart TD
    subgraph Capture
      V[Voice or conversation]
      P[Photos]
    end
    V --> S{Internet?}
    S -- yes --> G[Gradium speech to text]
    S -- no --> W[whisper.cpp on the laptop]
    G --> T[Transcript]
    W --> T
    T --> M{Internet?}
    M -- yes --> GE[Gemini reads out facts]
    M -- no --> LM[Our distilled model reads out facts<br/>Qwen 4B or 1.7B]
    GE --> CK[Check: real option and word-for-word quote]
    LM --> CK
    P --> PH[Photo check: slot, quality, hazards<br/>offline: saved, checked on Sync]
    CK --> D[Decide: filled, missing, conflict, needs human]
    PH --> D
    D --> RU[Rules: cost warnings and ready for quote]
    RU --> UI[Checklist with proof<br/>phone layout and laptop layout]
    UI --> FIX[Human correction always wins]
```

What happens when the network drops mid-visit:

```mermaid
sequenceDiagram
    participant C as Consultant
    participant App
    participant Cloud as Gemini + Gradium
    participant Local as Local model + Whisper
    C->>App: speaks
    App->>Cloud: try (online or auto mode)
    Cloud--xApp: no connection
    App->>Local: same job, on the laptop
    Local-->>App: facts with quotes
    App-->>C: checklist filled, proof attached
    Note over App: Photos wait as "pending"<br/>and are analysed on Sync
```

## 4. The two modes

| | Online | Offline |
|---|---|---|
| Runs on | Cloud Run, Neon Postgres, Node and TypeScript, a job queue | the laptop, Python and FastAPI, local files |
| Reads the talk | Gemini | our model from distil labs: Qwen3.5-4B on the laptop, Qwen3-1.7B for phone-size hardware, run with llama.cpp |
| Speech to text | Gradium | whisper.cpp, `small` model |
| Photos | Gemini vision | saved, analysed when you sync |

`LLM_MODE` can be `online`, `offline` or `auto`. In auto mode Gemini is tried first and the local model takes over when the network fails. Both sides write the same result format (`shared/contract.types.ts`), so one screen and one scorer serve both.

## 5. The offline model

**What it learns.** Read about 12 numbered segments of a conversation and return the checklist facts, each with its segment number and exact quote. It is the same prompt Gemini gets online, so the two can be compared directly and swapped without touching the app.

**Data.** Training seeds were 3 hand-written and 15 Gemini-written fictional examples, kept apart from the fixtures so nothing leaks into the test. The held-out test is 113 real windows from the three Reonic transcripts and our synthetic visits. We labelled them with Gemini, then had other labellers repeat the work independently, and only windows where the labels agree after validation go into the answer key.

**Training and packing.**

```mermaid
flowchart LR
    A[Seed rows + job description] --> B[distil labs teacher generates training data]
    B --> C[Train students: Qwen3-1.7B and Qwen3.5-4B]
    C --> D[Merge LoRA adapter into the base model]
    D --> E[Convert to GGUF]
    E --> F[Quantise to Q4_K_M]
    F --> G[llama-server on the laptop]
```

Final files: the 4B is 2.74 GB and the 1.7B is 1.11 GB.

**Making a small model dependable.** Small models sometimes ramble or break the JSON. We use llama.cpp's constrained JSON output. If it still fails, the client retries once with a repeat penalty and a bigger token budget, then rescues every complete fact it can find and logs what it repaired. Slow CPU generation is covered by a configurable timeout.

## 6. Numbers

### 6.1 The KPIs, in plain words

| KPI | What it means | Result |
|---|---|---|
| Overall score | Weighted match against a hand-written answer key (answers 22 %, no invented answers 14 %, photo slots 13 %, expensive warnings 13 %, proof 10 %, status 8 %, hazards 8 %, photo quality 5 %, ready-for-quote 5 %, conditional items 2 %) | 93.5 % on 9 visits |
| Expensive warnings found | Of the high-cost problems in the key, how many we raised | 100 % |
| Invented answers | Items filled without anything to back them | 0 |
| Proof coverage | Filled items that point to a real quote or photo | 99 % |
| Ready for quote | Verdict matches the key | 9 of 9 |
| Photo slots | Photo went into the right checklist slot | 83.6 % |
| Conflicts caught | Photo and conversation disagree and we say so | 89 % |

### 6.2 Online pipeline, 9 hand-checked visits (Gemini)

| Visit | Overall |
|---|---|
| 01 old cabinet, Frankfurt tiles | 97 % |
| 02 asbestos roof, tank conflict | 97 % |
| 03 clean, ready for quote | 97 % |
| 04 heritage, oil, close neighbour | 92 % |
| 05 combi boiler, shading, existing PV | 87 % |
| 06 three units, dormers | 90 % |
| 07 oil, heat pump only | 86 % |
| 08 custom checklist with show/hide rules | 99 % |
| 09 mixed sources, bad photos | 98 % |
| **Mean** | **93.5 %** |

Each visit takes 10 to 47 seconds with all photos and the transcript.
Reproduce: `npm run eval -- --mode=live --out=evals/report_live.json`

### 6.3 Online against offline on the same visits

| Visit | Gemini online | Our 4B, offline | Our 1.7B, offline |
|---|---|---|---|
| 03 clean, ready for quote | 1.000 (11 of 11 items) | 1.000 (11 of 11) | not run |
| 02 asbestos roof, tank conflict | 1.000 (8 of 8) | 0.970 (7 of 8) | not run |
| 04 heritage, oil, close neighbour | not run | 1.000 (6 of 6) | 0.935 |

Where the 4B lost points: it left "desired system size in kWp" empty on visit 02. Every warning, conflict, photo slot and ready-for-quote verdict was right.

One fair caveat: local runs use the catalogue photo labels, so this table compares how well the models read the *conversation*. It says nothing about photo analysis offline.

What "11 of 11" means: that visit's conversation contains 11 checklist answers, and the model got all 11 right.

Reproduce:
```powershell
python -m evals.run_eval --text gemini --vision gemini --visit visit_03_clean_ready_for_quote --label online-v03 --failures
python -m evals.run_eval --text local --vision catalog --local-url http://127.0.0.1:8080 --visit visit_03_clean_ready_for_quote --label s4b-v03 --failures
python -m evals.run_eval --compare evals\report_online-v03.json evals\report_s4b-v03.json
```

### 6.4 Speed, on an HP 14q laptop with no graphics card

| Model | Reads the input | Writes the answer |
|---|---|---|
| Qwen3.5-4B (Q4_K_M) | 36.8 tokens/s | 7.3 tokens/s |
| Qwen3-1.7B (Q4_K_M) | 95.5 tokens/s | 22.5 tokens/s |

A long test window takes about 100 seconds with the 4B. A single spoken sentence is much shorter. Whisper adds about 3.5 seconds. Online, a voice note took roughly 15 to 20 seconds start to finish.

Settings that mattered: one server slot (`-np 1`), context 4096, 8 threads. With several slots on a CPU, every request just gets slower.

### 6.5 Photo quick check (no AI, runs at upload)

| Test | Result |
|---|---|
| Good photos wrongly rejected | 0 of 45 |
| Degraded photos caught | 128 of 185 (69.2 %) |
| Blurred hard, darkened | about 98 % caught |
| Mildly blurred | 6.7 % (the plain check can't see it, Gemini's quality check covers it) |
| Time per photo | 32 ms median |

Reproduce: `npm run eval:quality`

### 6.6 Tests

128 TypeScript tests (jobs, visits, photos, overrides, rules, the shared format, partner mocks, the screen) and the Python tests, all passing. `npm test`, `python -m pytest -q`.

## 7. Voice

**Online.** The browser records and converts to 16 kHz mono 16-bit WAV before upload. Our first version sent WebM and Gradium answered with HTTP 400, because its speech-to-text accepts only WAV, raw 24 kHz PCM or Ogg-Opus. The server checks the WAV before passing it on, and shows Gradium's error on screen if something goes wrong.

**Offline.** whisper.cpp with the `small` model, 8 threads, a context sized to the clip, and 25-second chunks for long audio. About 3.5 seconds for a short clip.

**Read summary.** Speaks how many items are done, how many are open and how many risks there are. It uses Gradium when online and the browser voice otherwise.

## 8. The screen

One screen serves everything at `/app/`. On a laptop (wide) you get the checklist as a table next to photo proof, warnings and cost estimate. On a phone you get the checklist in groups, a camera button, a timeline and a banner showing what is waiting to sync. Cases covered: empty, processing, unsure, conflict, offline, microphone blocked, bad photo.

## 9. Partners

| Partner | What it does for the user |
|---|---|
| Gemini | reads conversation and photos online |
| distil labs | trained the model that takes over offline |
| Gradium | turns voice notes into text, reads the summary aloud |
| Tavily | finds the rule behind a warning (VDE-AR-N 4100, TRGS 519, § 14a EnWG) |
| Vonage | asks the homeowner on WhatsApp for a missing photo, reads the reply back in |
| ClickHouse | keeps events and eval scores for analysis |
| Aikido | scans code and secrets |

## 10. Who did what

- Online pipeline and contract: photo checks, transcript parsing, checklist mapping, job queue, database, Cloud Run deployment.
- Rules and partners: the decision and rule engine, and the Gradium, Tavily, ClickHouse, Vonage and Aikido work.
- Evaluation: nine hand-checked visits, the scorer, baselines, the photo quality benchmark, the distil dataset, the demo pack.
- Screen: the field prototype, live voice, Safari and iPhone fixes.
- Offline copilot: Python version of the decision logic, the distilled 4B and 1.7B models, whisper.cpp, the WAV voice path, WhatsApp webhooks, the laptop layout and the benchmarks above.

## 11. Honest limits

- The 1.7B is weaker and slower on long input. The 4B is our laptop default and the 1.7B is the phone-size option.
- On a CPU, a sentence takes tens of seconds offline. A graphics card or a shorter context would cut that.
- Offline photo analysis waits for Sync. A small local vision model would fix that.
- Online hazard recall is only 56.5 %. The photo step uses 7 hazard tags while the answer key uses 13, so some can't be produced. Mapping the 13 into the photo step is the fix.
- German offline accuracy is lower than English.
- Next: run the 1.7B on the phone itself, add local photo analysis, run the locked holdout.

## 12. Rebuild it yourself

1. Clone the repo, follow "Try it" in the README (about 10 minutes).
2. Get `llama-server` for Windows (llama.cpp CPU build) and whisper.cpp with `ggml-small-q5_1.bin`.
3. Put the two GGUF models on disk and start `llama-server` on port 8080.
4. Set `LLM_MODE=offline` and the paths in `copilot\.env`, run `.\start.ps1`, turn Wi-Fi off.
5. To retrain the model, follow `copilot/distil/README.md`. It runs in Google Cloud Shell with the `distil` tool, then merge, convert and quantise as in section 5.
