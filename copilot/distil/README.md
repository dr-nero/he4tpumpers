# Offline model: distil labs (Going Offline track)

**What the small model learns:** read about 12 numbered transcript segments (or a dictated voice
note) and return the checklist facts they state, as JSON with the segment number and an exact
quote. It's the same prompt the app sends to Gemini online (`app/pipeline/prompts.py`), so the
two are directly comparable, and the app runs either one without code changes.

**Files** in `reonic-facts/`, made by `python distil/build_dataset.py`:

| File | What it is |
|---|---|
| `job_description.json` | System prompt, judge rubric (fact-level F1), generation instructions |
| `config.yaml` | Qwen3-1.7B student: runs on the laptop CPU and on the phone |
| `config_4b.yaml` | Qwen3.5-4B student: quality comparison only |
| `train.jsonl` | 3 hand-written and 15 Gemini-generated fictional seed rows (not from the fixtures, so there's no test leak) |
| `test_inputs.jsonl` | 113 real windows from the 3 Reonic transcripts and 4 synthetic visit transcripts |
| `test.jsonl` | Made by `label_with_gemini.py`: those windows labelled by Gemini, then checked by the app's own validator |

## Create and merge independent labels

Split the held-out windows into batches of 15 for independent labeling:

```powershell
python distil/make_batches.py
```

Each `distil/batches/batch_NN.txt` contains the transcript system prompt and windows
identified by their one-based line number in `test.jsonl`. Save each annotator's output
as JSONL rows of `{"id": <line number>, "facts": [...]}`, then merge and resolve:

```powershell
python distil/merge_labels.py --a distil/labels_chatgpt.jsonl --b distil/labels_gemini.jsonl
python distil/merge_labels.py --a distil/labels_chatgpt.jsonl --b distil/labels_gemini.jsonl --resolved distil/resolved.jsonl
python distil/merge_labels.py --a distil/labels_neon.jsonl --b distil/labels_kiro.jsonl --lenient-text
```

Only windows whose validated facts agree (using the scoring match rules) or have a
validated resolution are written to `reonic-facts/test_key.jsonl`. `--lenient-text`
keeps label A's free-text wording when both labels have the field and the values share
a number, two content words, or already match by the scorer. Unresolved windows show
only differing facts in `distil/disagreements.md`. Score any chosen held-out JSONL with
`python distil/score_facts.py --test path/to/test.jsonl`.

## Run it (Google Cloud Shell, nothing installed on Windows)

distil's tool supports only Linux and macOS. Cloud Shell is a free Linux terminal that comes
with the hackathon Google account.

```bash
# 1. distil tool
curl -fsSL https://cli-assets.distillabs.ai/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
distil update && distil auth && distil skill install && distil billing balance

# 2. our dataset (clone the branch, or upload the zip with Cloud Shell's Upload button)
git clone -b ani/offline-copilot https://github.com/dr-nero/he4tpumpers.git
cd he4tpumpers/copilot
pip install --user google-genai httpx
export GEMINI_API_KEY=...          # only in this shell, never in a file you commit
python distil/build_dataset.py
python distil/label_with_gemini.py # about 2 minutes
python distil/review.py 20         # read them; fix or delete bad rows in reonic-facts/test.jsonl

# 3. distil's hackathon helper plus a coding agent that follows it
cd ~ && git clone https://github.com/distil-labs/hackathon && cd hackathon
cp -r ~/he4tpumpers/copilot/distil/reonic-facts .
gemini        # Gemini CLI (in Cloud Shell; else: npm i -g @google/gemini-cli). Or `claude`.
```

Prompt for the agent:

> Read hackathon.md and follow it. Our use case and dataset are ready in ./reonic-facts:
> job_description.json, config.yaml (Qwen3-1.7B), config_4b.yaml (Qwen3.5-4B), train.jsonl
> (3 seed rows) and test.jsonl (real windows labelled by Gemini and reviewed). Skip the Phase 1
> interview and do not change the test set. Upload the root Dataset, run the teacher evaluation
> twice at once, and show me the wrong answers. Then smoke 128 rows, generate 1,500, and train
> both students in parallel.

If you prefer typing commands yourself, `distil --help` lists them. Price every generation with
`--dry-run` first.

## Get the model onto the laptop

Merging needs more RAM and disk than Cloud Shell has. Use a temporary VM on the same account:

```bash
gcloud compute instances create distil-merge --zone=europe-west3-a \
  --machine-type=e2-standard-8 --boot-disk-size=60GB \
  --image-family=debian-12 --image-project=debian-cloud
gcloud compute ssh distil-merge --zone=europe-west3-a
# on the VM: install the distil tool, `distil auth`, then follow hackathon.md
# "Run it on the laptop" up to llama-quantize (Q4_K_M). Result: reonic-facts-1.7b.gguf (~1 GB)
gsutil mb gs://<unique-bucket-name> && gsutil cp reonic-facts-1.7b.gguf gs://<unique-bucket-name>/
# download it from the Cloud Console (Storage > bucket), then delete the VM:
gcloud compute instances delete distil-merge --zone=europe-west3-a
```

The account is deleted the day after the event. Keep a copy of the `.gguf` file on the laptop.

## Run offline on Windows

1. Download the llama.cpp Windows CPU zip from its GitHub releases and unzip it.
2. Start the server:
   `llama-server.exe -m reonic-facts-1.7b.gguf --jinja --port 8080`
   The app also sends `enable_thinking: false` with every request.
3. In `copilot/.env` set `LLM_MODE=offline`, then start the app. See `copilot/README.md`.

## Prove it (what the track asks for)

1. **distil's own score:** student vs teacher on `test.jsonl`, from the platform report.
2. **Held-out, local, no internet (the main proof):** serve the base model and the tuned model
   side by side and score both on the same held-out windows:
   ```powershell
   llama-server.exe -m reonic-facts-1.7b.gguf --jinja --port 8080
   llama-server.exe -m Qwen3-1.7B-Q4_K_M.gguf --jinja --port 8081
   python distil/score_facts.py --url http://127.0.0.1:8081 --label base
   python distil/score_facts.py --url http://127.0.0.1:8080 --label tuned
   python distil/score_facts.py --compare distil/results_base.json distil/results_tuned.json
   ```
   Pull the network cable / turn Wi-Fi off while it runs. Same prompt, same validator.
3. **End to end on the 5 ground-truth visits** (photos from the team's labels, so only the
   text model differs):
   ```powershell
   python -m evals.run_eval --text local --vision catalog --local-url http://127.0.0.1:8081 --label base
   python -m evals.run_eval --text local --vision catalog --local-url http://127.0.0.1:8080 --label tuned
   python -m evals.run_eval --text gemini --vision catalog --label gemini
   python -m evals.run_eval --compare evals/report_base.json evals/report_tuned.json evals/report_gemini.json
   ```
   Look at `transcriptFieldAccuracy` and `antiHallucinationRate`. The same table is in the app
   under "Show eval reports".
