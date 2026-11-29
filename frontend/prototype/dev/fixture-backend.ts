// Local test backend for the prototype's live mode: the real API, database, job queue and decision
// layer, with only the two LLM steps replaced by a fixture double (no GEMINI_API_KEY needed):
//   - photos: fixtures/reonic/image_catalog.json (human-verified category, slot, quality, hazards)
//   - transcript: the answers in the prototype's script (src/data.js), quoted from the segments posted
// It is a test double for checking the wiring, not the AI. Run from the repo root:
//   npx tsx frontend/prototype/dev/fixture-backend.ts      (PORT=3000 by default)
import { readFileSync } from "node:fs";
import type { ExtractedFact } from "../../../src/pipeline/llm_client.js";
import type { Pipeline } from "../../../src/jobs/pipeline.js";
import { createApp } from "../../../src/app.js";
import { createDb } from "../../../src/db.js";
import { handlers } from "../../../src/jobs/handlers.js";
import { startWorker } from "../../../src/jobs/runner.js";
import { BEATS, SCRIPTS, CHECKLIST } from "../src/data.js";

const PORT = Number(process.env.PORT || 3000);
const DELAY = Number(process.env.FIXTURE_DELAY_MS || 800);
const catalog = JSON.parse(readFileSync("fixtures/reonic/image_catalog.json", "utf8")).images as any[];
const checklist = JSON.parse(readFileSync("fixtures/reonic/checklist/checklist.example.en.json", "utf8"));

// Prototype photo key → the example photo it was made from (see the Gemini file names in the catalog).
const SOURCE: Record<string, string> = {
  boiler: "lzqddu", indoor: "b30evs", wallin: "ts3bdc", glare: "dojgfx", cabinet: "hsizg1", meter: "r6syot", hak: "jqbxgm",
  wallout: "djus69", hploc: "qodve7", scaff1: "pg4729", scaff2: "boe3nl", blurry: "fyapcn", roof: "6rqpx3", garage: "j2dsl7", tile: "x5hset",
  r_lvx4om: "lvx4om", r_7y7qae: "7y7qae", r_nae5z2: "nae5z2", r_dick59: "dick59", r_z587n9: "z587n9",
  r_2lwd9u: "2lwd9u", r_3pcwxa: "3pcwxa", r_5cq8xi: "5cq8xi", r_299wuk: "299wuk", r_a7y88l: "a7y88l",
  r_g9h527: "g9h527", r_o3qo1s: "o3qo1s", r_89lk0k: "89lk0k", r_qej4l7: "qej4l7",
};

// Prototype keys → checklist item ids and option part ids, in checklist order (same walk as src/remote.js).
const ours = (CHECKLIST as any).blocks.flatMap((b: any) => b.segments.flatMap((s: any) => s.items.filter((i: any) => i.key)));
const theirs = checklist.blocks.flatMap((b: any) => b.segments.flatMap((s: any) => s.items.filter((i: any) => !["Title", "Description"].includes(i.type))));
const IDS: Record<string, { id: string; parts: string[]; opts?: string[] }> = {};
ours.forEach((a: any, i: number) => { IDS[a.key] = { id: theirs[i].id, parts: (theirs[i].parts || []).map((p: any) => p.id), opts: a.opts }; });
const part = (key: string, v: string) => IDS[key]!.parts[IDS[key]!.opts!.indexOf(v)];

const sleep = (ms: number, signal: AbortSignal) => new Promise((r, j) => { const t = setTimeout(r, ms); signal.addEventListener("abort", () => { clearTimeout(t); j(signal.reason); }); });
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const fixturePipeline: Pipeline = {
  models: ["fixture"],
  async analyzePhoto({ file, signal }) {
    await sleep(DELAY, signal);
    const key = file.replace(/\.(jpe?g|png)$/i, "");
    const c = catalog.find((x) => x.file === file) || (SOURCE[key] && catalog.find((x) => x.file.includes(SOURCE[key]!)));
    return {
      analysis: {
        file, qualityOk: c ? c.qualityOk : true, qualityIssues: c?.qualityIssues ?? [],
        assignedItemId: c?.qualityOk ? c.suggestedItemId ?? null : null, assignedPartId: c?.qualityOk ? c.suggestedPartId ?? null : null,
        detectedCategory: c?.category ?? "unclassified", observations: c ? [c.summary] : [], hazardsDetected: c?.hazards ?? [], confidence: c ? 0.9 : 0,
      },
      facts: [],
    };
  },
  async parseTranscript({ transcript, signal }) {
    await sleep(DELAY, signal);
    const facts: ExtractedFact[] = [];
    const allBeats = Object.entries(SCRIPTS as Record<string, any[]>)
      .filter(([vid]) => vid !== "brandt")
      .flatMap(([, arr]) => arr);
    for (const b of allBeats.length ? allBeats : (BEATS as any[])) {
      if (b.kind !== "speech" || !b.ev) continue;
      const idx = transcript.segments.findIndex((s) => norm(s.text).includes(norm(b.ev.text)));
      if (idx < 0) continue;
      const seg = transcript.segments[idx]!;
      for (const r of b.results || []) {
        if (r.value == null || r.status === "na" || r.status === "after" || r.status === "review" || r.status === "conflict") continue;
        const ids = IDS[r.item]!;
        const value = ids.opts ? (Array.isArray(r.value) ? r.value.map((v: string) => part(r.item, v)) : part(r.item, r.value)) : r.value;
        facts.push({
          fieldHint: ids.id, value, confidence: (r.conf === "Unsure" ? 0.55 : 0.9) + idx / 1e5, source: "transcript",
          evidenceRef: { type: "transcript", segmentIndex: idx, timeSeconds: seg.timeSeconds, speaker: seg.speaker, quote: seg.text },
        });
      }
    }
    return facts;
  },
};

const db = await createDb();
createApp(db).listen(PORT, () => console.log(`fixture backend on http://localhost:${PORT} (in-memory DB, fixture pipeline)`));
startWorker({ db, handlers, pipeline: fixturePipeline, concurrency: 2, pollMs: 200 });
