# HE4TPUMPERS · Reonic Site Visit Copilot — Finalist Pitch Deck

- **Event:** Big Berlin Hack 2026 — **Reonic Site Visit Copilot** Track (5-Minute Finalist Pitch: 10 slides × 30 seconds)
- **Live Deployment (Cloud Run):** https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app
- **Interactive HTML5 Slides:** `/pitch/` (`https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app/pitch/`)
- **GitHub Repository:** https://github.com/dr-nero/he4tpumpers

| Reonic Judging Criterion | Slides Covering It |
|---|---|
| **Business Impact** | Slides 1, 2, 10 |
| **User Fit** | Slides 3, 5, 8 |
| **Technical Depth** | Slides 4, 6, 7, 8, 9 |
| **Execution & Demo** | Slides 3, 5, 6, 9, 10 |

---

## Slide 1 — Title & Hook (`0:00 – 0:30`)

# HE4TPUMPERS · Reonic Site Visit Copilot
### From messy on-site visit to verified quote on visit #1.

- **One pipeline** turning unsorted site photos, conversations, voice notes, and homeowner replies into Reonic's nested checklist — with clickable proof on every answer.
- **95.3%** combined live eval score across **12 ground-truth visits** (**97.0%** Reonic + **89.9%** unseen OOD Figma/Claude).
- **100%** high-cost flag recall · **100%** anti-hallucination · **100%** evidence grounding · **0/78** false photo rejections.
- **Online & Zero-Signal Offline:** Full cloud workflow on Google Cloud Run + local Distil Labs basement mode (`copilot/`).
- **Live App:** https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app · **Code:** https://github.com/dr-nero/he4tpumpers

> **Speaker Notes (~30s):**
> "Hi everyone — we're HE4TPUMPERS, and we built the Reonic Site Visit Copilot to take solar and heat pump installers from a messy on-site visit to a verified, change-order-free quote on visit number one. Every answer in Reonic's checklist is backed by a clickable photo or verbatim transcript quote, evaluated across 12 ground-truth visits at 95.3% accuracy with 100% high-cost hazard recall and zero hallucinations — live right now on Cloud Run, and even working offline in zero-signal basements."

---

## Slide 2 — The Problem (`0:30 – 1:00`)

### Installers quote after visit #1 — and missed details kill margin and trust.

- **Capacity is the bottleneck of the energy transition, not demand.** Every hour spent re-typing checklists or driving a second truck roll is an hour not installing.
- **Expensive hidden surprises discovered on installation day:**
  - **~€3,500** — Outdated screw-fuse wooden meter cabinet requiring full VDE-AR-N 4100 replacement.
  - **€5,000 – €15,000+** — Corrugated fibre-cement roof containing suspected asbestos (TRGS 519 remediation).
  - **Second truck roll** — Missing service connection box (**HAK**) photo, blurry/glare meter LCD, or homeowner vs. hardware contradictions (e.g., *"instantaneous heater"* vs. physical hot water tank).
- **Expert knowledge doesn't scale:** Senior consultants know what to photograph and ask; new hires miss critical blockers under time pressure.

> **Speaker Notes (~30s):**
> "Installers have to quote immediately after visit number one. When a consultant walks out with 20 unsorted photos and a 20-minute conversation, critical details slip through: an old screw-fuse meter cabinet that costs €3,500 to replace, a suspected asbestos roof that adds €5,000 to €15,000, or simply forgetting the HAK photo. Finding that out on installation day triggers painful change-order fights, wasted second visits, and lost deals. Senior consultants catch these instinctively — our copilot gives every consultant that same eye."

---

## Slide 3 — The Solution: 3 Connected Experiences + Offline Mode (`1:00 – 1:30`)

### End-to-end field-to-office workflow built natively for Reonic's checklist schema.

| Experience | Route | Built For | Core Capabilities |
|---|---|---|---|
| **1. Live On-Site Interview** | `/onsite/` | Consultant in the field | Real smartphone camera, live mic STT, instant glare/blur gate, proactive *"Before You Leave"* risks, IndexedDB offline queue, persisted dual signatures. |
| **2. Guided Mobile Companion** | `/app/` | Field demo & training | Scripted mobile companion with live viewfinder feedback, photo/voice capture, glare rejection, and live backend mode (`/app/?mode=live`). |
| **3. Planner & Audit Dashboard** | `/dashboard/` | Office planner & QA | Clickable photo proofs & timestamped verbatim quotes, side-by-side conflict resolver, VDE/TRGS norms, append-only human overrides, Vonage SMS/magic-link follow-up, JSON/Markdown export. |
| **4. Offline Basement Mode** | `copilot/` | Zero-signal basements | Local Distil Labs distilled Qwen3-1.7B / Qwen3.5-4B (`llama.cpp`) + local `whisper.cpp` STT; photos queue safely and auto-Sync when signal returns. |

- All web apps unified under **`/`** with live Postgres visit handoff and **any custom Reonic checklist** supported dynamically.

> **Speaker Notes (~30s):**
> "We built three connected web experiences plus a zero-signal offline mode. In the field, `/onsite/` runs right on the consultant's smartphone with real camera capture, live speech-to-text, instant glare checks, and 'Before You Leave' warnings. `/app/` provides our guided mobile companion and presenter demo. Back at the office, `/dashboard/` lets planners click any field to inspect primary photo proofs, verbatim transcript quotes, and regulatory norms — and in zero-signal basements, our `copilot/` offline mode keeps extracting locally until signal returns."

---

## Slide 4 — Technical Depth: Multi-Step Pipeline, Not One Giant Prompt (`1:30 – 2:00`)

### Core principle: *"LLM extracts, plain code decides — and human overrides always win."*

```text
  Unsorted Photos + Transcript / Voice Note / Homeowner SMS-WhatsApp
                                │
                                ▼
  [1] Upload-Time Quality Gate (plain code · sharp · zero LLM)
      src/visits/quickCheck.ts → 11–32 ms median · 0/78 false rejects · magic-byte JPEG/PNG
                                │  Atomic persist + enqueue (202 non-blocking)
                                ▼
  [2] Resilient Async Job Queue (Postgres / PGlite · FOR UPDATE SKIP LOCKED)
      src/jobs/ → leases, retries, coalesced live transcript chunks, idempotent re-runs
                                │
                                ▼
  [3] Modular Gemini 4 Extraction (@google/genai Interactions API · store: false)
      gemini-4-hydrogen & gemini-4-neon · strict JSON schemas
      • Vision triage: Reonic image slots, qualityOk, 13 canonical hazard slugs
      • Text/voice/SMS extraction: verbatim quote grounding + exact option IDs
                                │
                                ▼
  [4] Deterministic Decision & Risk Engine (plain TypeScript · < 10 ms reads)
      src/integrations/decide.ts & rules.ts
      • Statuses (filled / missing / conflict / needs_human) · photo beats spoken guess
      • Multi-photo hazard dedup · EUR cost-at-risk bands · conditionalAction visibility
      • Signature always needs_human · append-only human overrides win without erasing proof
```

> **Speaker Notes (~30s):**
> "Under the hood, this is not one giant prompt hoping for the best. Our rule is: LLM extracts, plain code decides, and human overrides always win. First, `sharp` runs a plain-code upload check in 11 to 32 milliseconds with zero false rejects. Jobs flow through a Postgres `FOR UPDATE SKIP LOCKED` worker queue into narrow Gemini 4 Hydrogen and Neon Interactions API extractors. Finally, deterministic TypeScript in `decide.ts` and `rules.ts` computes conflicts, deduplicates multi-photo hazards, prices EUR risk, enforces `readyForQuote`, and keeps every read under 10 milliseconds."

---

## Slide 5 — Live 4-Beat Demo Flow (`2:00 – 2:30`)

### Built directly for Reonic's 4-beat judging walkthrough (`CONTEXT.md` §9).

1. **Beat 1 · Messy Visit Goes In (`/onsite/` or `/dashboard/`):**
   Upload **11 unsorted Becker visit photos** + 20-minute transcript (or live smartphone camera + voice note). Upload gate immediately checks blur, darkness, and glare.
2. **Beat 2 · Checklist Fills Itself with Grounded Proof:**
   Photos sort into Reonic Image slots; Radio, Checkbox, and Freetext fields populate with **clickable photo proofs and timestamped verbatim quotes**. `Signature` stays `needs_human`; unmentioned heritage status stays `missing` (**0% hallucination**).
3. **Beat 3 · High-Cost Flags, Conflict & Human-in-the-Loop Flip:**
   Top banner blocks **`NOT READY FOR QUOTE`**: flags **old screw-fuse meter cabinet (~€3,500)**, **missing HAK photo**, and **tile/hot-water conflict** (plus Visit 02's **asbestos roof**). Planner confirms override (raw evidence preserved) and homeowner uploads HAK via **Vonage magic link** → **`readyForQuote` flips green**.
4. **Beat 4 · Proof It Works (Evals & Edge Cases):**
   Show the **12-visit scorecard** (9 Reonic + 3 unseen OOD Figma/Claude) logged in ClickHouse, plus honest edge cases.

> **Speaker Notes (~30s):**
> "In our live demo, we show four beats. Beat one: 11 unsorted photos and a 20-minute transcript — or live smartphone capture — go in. Beat two: the checklist fills itself, and clicking any answer jumps straight to the photo or verbatim quote, while unmentioned items stay missing and signatures stay `needs_human`. Beat three: the planner sees `NOT READY FOR QUOTE` with the €3,500 old meter cabinet, missing HAK, and conflicts; one override plus a homeowner magic-link HAK photo flips `readyForQuote` green. Beat four: we open our 12-visit eval proof."

---

## Slide 6 — How We Know It Works: 12-Visit Eval + OOD Proof (`2:30 – 3:00`)

### Tested on 12 ground-truth visits — including zero-Gemini OOD scenarios to rule out self-model bias.

| Benchmark Suite | Visits | Overall | Answers | High-Flag Recall | Anti-Hallucination | Evidence Grounding | Photo Quality |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Reonic Synthetic Suite** (`fixtures/synthetic_visits/`) | 9 | **97.0%** | 98.9% | **100.0%** | **100.0%** | **100.0%** | **100.0%** |
| **Unseen OOD Suite** (Figma + Claude Opus, **0 Gemini images**) | 3 | **89.9%** | 94.7% | **100.0%** | **100.0%** | **100.0%** | 97.6% |
| **Combined Live Benchmark (`gemini-4-hydrogen`)** | **12** | **95.3%** | **97.9%** | **100.0%** | **100.0%** | **100.0%** | **99.4%** |

- **Zero self-model bias:** 3 independent full-length OOD visits authored with **Claude Opus** transcripts (118–128 segments) and **36 Figma-generated photos** (`scenario_a` 95.9%, `scenario_b` 96.5%, `scenario_c` 77.1%).
- **Upload-time `quickCheck`:** **0/78 false photo rejections** across 45 good Reonic + 33 good OOD Figma photos (11–32 ms median).
- **Engineering rigor:** **160+ automated hermetic tests** (Vitest + in-memory PGlite + mocks, zero API keys needed) + all 12 live runs persisted in **ClickHouse Cloud**.

> **Speaker Notes (~30s):**
> "How do we know this actually works? We built 12 hand-verified ground-truth visits and scored live Gemini 4 Hydrogen end-to-end: 95.3% overall — 97.0% across 9 Reonic visits, and 89.9% on 3 completely unseen out-of-distribution visits authored with Claude Opus transcripts and 36 Figma photos, zero Gemini images, specifically to rule out self-model bias. Across all 12 visits we hit 100% high-cost flag recall, 100% anti-hallucination, 100% evidence grounding, 0 out of 78 false photo rejections, and over 160 automated hermetic tests."

---

## Slide 7 — Honest Edge Cases & Known Limitations (`3:00 – 3:30`)

### What we battle-tested — and where the system still has honest gaps.

| Proven & Caught | Known Limitations (Observed in 12-Visit Eval) |
|---|---|
| **Adversarial decoys:** Clean trapezoidal steel garage roof (`IMG_6307`) → **0 false asbestos flags**; black lab dog (`IMG_6301`) left unassigned. | **Adjacent photo slot swaps (84.7% slot accuracy):** Unlabeled drone/yard shots without compass context can swap between *"to cover"* vs. *"not to cover"* (ambiguous shots route to `needs_human`). |
| **Multi-photo hazard dedup:** 3 photos of the same asbestos roof (`IMG_5211`/`5212`/`5214`) merge into **1 flag** with 3 proofs (no triple-counted EUR risk). | **Immediate consultant self-correction (Visit 01):** Homeowner guesses *"beaver tails"*, consultant immediately corrects to Frankfurt pan tile → marked `filled` instead of `conflict`. |
| **Custom conditional checklists:** Visit 08 scores **98.9%**; hidden `conditionalAction` blocks stay 100% empty. | **Subtle localized glare (`IMG_4101.jpg`):** Small ceiling-lamp reflection on meter glass passes whole-image stats and `qualityOk`. |
| **6 photo quality defects + upload safety:** Dark cabinet (`IMG_6302`), blurry meter (`IMG_6303`), finger (`IMG_6306`), magic-byte checks, 10 MB / 20-file / dedup guards, idempotent job retries. | **Edge angles & offline photos:** Occasional PV vs. solar-thermal angle (Visit 05), HP meter fan-out without `conditionalAction` (Scenario C), and offline `copilot/` photos stay `pending` until Sync. |

> **Speaker Notes (~30s):**
> "We deliberately stress-tested hard edge cases. A clean trapezoidal steel roof triggers zero false asbestos flags, three photos of the same asbestos roof deduplicate into one risk item so we never triple-count euros, and custom conditional checklists score 98.9%. Just as importantly, here is where it still fails honestly: unlabeled drone shots can swap adjacent slots, immediate consultant self-correction in Visit 01 suppresses a conflict flag, subtle localized lamp glare on `IMG_4101.jpg` slips past quality checks, and offline photos wait for Sync."

---

## Slide 8 — Going Offline: Distil Labs Side Track (`3:30 – 4:00`)

### Real meter rooms and basements have zero cell signal — extraction keeps running locally.

- **Local Distilled Models (`copilot/` + `copilot/distil/`):**
  - Distilled **Qwen3-1.7B** (~1 GB Q4_K_M GGUF, runs on laptop CPU) and **Qwen3.5-4B** student models trained via **Distil Labs** on leak-free OpenAI-messages JSONL splits (`fixtures/distil_labs/`).
  - Served locally via **`llama.cpp` (`llama-server`)** using the exact same extraction prompt & schema validator as cloud Gemini.
- **Offline Audio & Voice Capture:**
  - Local **`whisper.cpp`** offline speech-to-text paired with **browser 16 kHz mono PCM16 WAV resampling** (`copilot/web/index.html`) for hands-free basement notes.
- **Zero-Loss Sync Architecture:**
  - Identical deterministic `decide` + `rules` code runs offline so high-cost spoken flags surface immediately.
  - Captured photos queue safely as `pending` (and in IndexedDB on `/onsite/`) and automatically run Gemini cloud vision + Tavily enrichment the moment signal returns (**Sync**).

> **Speaker Notes (~30s):**
> "Every installer knows the worst cell reception in Germany is inside a basement meter room. For the Distil Labs 'Going Offline' track, our `copilot/` backend runs a distilled Qwen3-1.7B and Qwen3.5-4B GGUF model locally via `llama.cpp`, paired with local `whisper.cpp` offline speech-to-text and browser 16 kHz WAV resampling. The exact same deterministic decision engine flags spoken risks on the spot while photos queue safely as pending — and one tap on Sync finishes cloud vision once you step back outside."

---

## Slide 9 — Partner Stack & Production Security (`4:00 – 4:30`)

### Deep, meaningful integration of Aikido Security + all 6 hackathon partner technologies.

- **Aikido Security (Production-Hardened):**
  - Automated SAST, SCA, and secret scanning; **0 vulnerabilities across root + all 3 frontends** (`npm audit --audit-level=high`).
  - Express `helmet` + `nosniff`, `SAMEORIGIN`, `Referrer-Policy`; timing-safe webhook auth (`crypto.timingSafeEqual`); hashed expiring magic-link tokens with upload quotas; magic-byte JPEG/PNG validation; 2FA IP rate limiting.
- **Google DeepMind:** **Gemini 4 Hydrogen & Neon** (`@google/genai` Interactions API, `store: false`, structured JSON schemas) + **Nano Banana 2.1** & **Omni 1.2 Flash** (`media_demo/` promo pipeline).
- **Distil Labs:** On-device **Qwen3-1.7B / Qwen3.5-4B** GGUF distillation for zero-signal basements.
- **ClickHouse Cloud:** Real-time `visit_runs`, versioned `checklist_snapshots` (with human overrides), and `eval_scores` telemetry (`/api/analytics/*`).
- **Tavily:** Async background regulatory enrichment citing **VDE-AR-N 4100**, **TRGS 519**, **§ 14a EnWG**, **TA Lärm**, and **Denkmalschutz** — cached in Postgres so reads stay `< 10 ms`.
- **Vonage:** Homeowner SMS/WhatsApp follow-up, expiring magic upload links (`/public/upload/:token`), inbound reply webhook auto-extraction, and **Verify 2FA** login.
- **Gradium:** Real-time WebSocket STT for on-site voice notes and TTS audio synthesis.

> **Speaker Notes (~30s):**
> "We integrated Aikido and all six partner platforms meaningfully, not as checkboxes. Aikido guided our production hardening — `helmet`, zero vulnerabilities across the root server and all three React frontends, timing-safe webhooks, magic-byte upload checks, and rate-limited 2FA. Gemini 4 powers extraction while Nano Banana 2.1 and Omni 1.2 Flash generated our demo video. Distil Labs powers offline mode, ClickHouse tracks audit snapshots and evals, Tavily caches VDE-AR-N 4100, TRGS 519, and § 14a EnWG rules, Vonage closes missing-photo loops via WhatsApp magic links, and Gradium powers voice."

---

## Slide 10 — Business Impact for Installers & Live Links (`4:30 – 5:00`)

### Turning visit #1 into a verified, margin-safe quote — ready to test right now.

- **25 – 40 minutes saved per site visit:** Eliminates manual checklist data entry, photo renaming, and back-office chase calls.
- **€2,500 – €15,000+ prevented per caught hazard:** Outdated meter cabinets, suspected asbestos roofs, missing HAK boxes, and equipment conflicts surface *before* the quote goes out — zero installation-day change-order surprises.
- **Fewer second truck rolls:** Instant on-site glare/blur rejection, *"Before You Leave"* warnings, and Vonage homeowner magic-link uploads resolve gaps remotely.
- **Scales senior expertise across every rep:** Works dynamically with every installer's custom Reonic checklist schema.

#### Try It Live Right Now
- **Live Cloud Run App:** https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app
  - Launchpad: `/` · Live Smartphone App: `/onsite/` · Guided Demo: `/app/` · Planner Dashboard: `/dashboard/` · Interactive Deck: `/pitch/` · Promo Video Studio: `/promo/`
- **GitHub Repository:** https://github.com/dr-nero/he4tpumpers

> **Speaker Notes (~30s):**
> "For Reonic's installers, the impact is immediate: 25 to 40 minutes saved per home, €2,500 to €15,000 in hidden installation-day surprises prevented before a quote is ever signed, and far fewer wasted second truck rolls. Because it adapts dynamically to any Reonic checklist schema and runs both on Cloud Run and offline in basements, every junior consultant gets senior-planner verification on visit one. Everything is live at our Cloud Run link and open on GitHub — we'd love to answer your questions!"
