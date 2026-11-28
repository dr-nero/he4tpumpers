# HE4TPUMPERS — 2-Minute Demo Runbook (Person 4)

Designed for the tight **2-minute** demo slot (maps directly to Reonic's 4 judging criteria: *Technical depth, User fit, Business impact, Execution*).

## Pre-Flight Checklist (2 Minutes Before Demo)
1. **Tab 1 (App UI):** Pre-loaded or ready to upload the **11 unsorted photos** + `transcript-1.json` from `demo_manifest.json` (`visit_01_old_cabinet_frankfurt`), with `Gemini_Generated_Image_z587n9z587n9z587.jpeg` (closed HAK photo) sitting alone in a `step2_add_hak/` folder on Desktop for instant drag-and-drop.
2. **Tab 2 (Pre-processed `visit_02_asbestos_roof_tank_conflict`):** Already completed so you can flash the **suspected asbestos roof** (`HIGH`) + **hot-water-tank conflict** (`MEDIUM`) in 5 seconds without waiting for a second upload.
3. **Terminal Tab (Eval Scorecard):** Pre-run `npm run eval -- --compare=evals/report_baseline.json,evals/report_live.json` (or `npm run eval -- --mode=live`) so the 9-visit scorecard is already crisp on screen.
4. **Fallback Recording:** Keep a clean 2-minute screen recording ready in case Wi-Fi drops.

---

## Second-by-Second Script (120 Seconds)

| Time | Beat | What You Show | What You Say |
|---|---|---|---|
| **0:00 – 0:15** | **Pain & Business Impact** | Show messy folder of 11 unsorted site photos + 20-min transcript. | *"Installers sign quotes after visit #1. Miss an old €3,500 meter cabinet or asbestos roof, and a second visit kills margin and customer trust. Our copilot turns unsorted photos + transcript into a verified Reonic checklist before the quote goes out."* |
| **0:15 – 0:45** | **Pipeline Output & Evidence** | Show completed **Becker visit (`visit_01`)**: photos auto-sorted into Reonic Image slots, filled Radio/Checkbox/Freetext fields, click one filled item to reveal exact **photo + timestamped verbatim quote** evidence. Point out **Signature = `needs_human`** and unmentioned **Heritage status = `missing`** (zero hallucination). | *"Not one giant prompt — Gemini extracts visual observations, quality defects, and quote-grounded facts in separate steps, while deterministic code computes statuses, flags, and `readyForQuote`. Every answer links directly to the photo or exact transcript second, and unmentioned fields stay `missing`."* |
| **0:45 – 1:10** | **High-Cost Flags & Conflicts** | Highlight top banner **`NOT READY FOR QUOTE (2 HIGH flags)`**: (1) Old screw-fuse meter cabinet (`~€3,500`), (2) Missing service connection box (HAK) photo, (3) **CONFLICT** on Tile type (homeowner guessed *beaver tail* vs. ladder close-up showing *Frankfurt pan tile*), (4) `LOW` glare warning on meter LCD. Briefly flash Tab 2 (`visit_02`) showing **suspected asbestos roof** flag. | *"Flags are ranked by cost impact. It caught the screw-fuse meter cabinet, the missing HAK photo, the homeowner-vs-photo roof tile conflict, glare on the meter LCD — and in visit 2, a corrugated asbestos roof."* |
| **1:10 – 1:35** | **Human-in-the-Loop Update** | (1) Confirm **Frankfurt pan tile** override (raw evidence stays intact, badge shows *Overridden*), (2) Resolve cabinet flag after adding line item, (3) Upload held-back **HAK photo** (`z587n9...jpeg`). Watch checklist re-compute → HAK slot fills → banner flips to **`READY FOR QUOTE`**. | *"Human overrides always win without erasing raw evidence. Confirm the tile, attach the missing HAK photo, and the checklist updates live — now `readyForQuote` turns green."* |
| **1:35 – 2:00** | **How We Know It Works (Evals)** | Switch to terminal showing the **9-visit eval scorecard** (all 3 Reonic transcripts + clean negative control + custom `conditionalAction` checklist + all 6 photo-quality defects) and `--compare` table (**single-prompt baseline vs. modular pipeline**), plus 1 honest failure mode. | *"We built 9 ground-truth visits covering all 3 Reonic transcripts, a zero-false-positive clean control, and a second conditional checklist — logged to ClickHouse. Our modular pipeline beats a single-prompt baseline on high-cost flag recall and anti-hallucination, while our biggest remaining edge case is subtle multi-speaker revisions in long transcripts."* |
