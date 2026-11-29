// Eval for the upload-time photo quality check (src/visits/quickCheck.ts). No LLM, no network.
//   npm run eval:quality            (add --json for machine-readable output)
// Sets:
//   good       fixtures/reonic/images labelled qualityOk=true in image_catalog.json  -> should pass
//   bad_real   catalog photos labelled qualityOk=false + fixtures/synthetic_images   -> should fail
//   degraded   each good photo made blurry / dark / overexposed with sharp           -> should fail with that problem
// Degradation strengths were fixed before looking at results: blur sigma 4 (and a milder sigma 2),
// brightness x0.25, brightness +110 (clipped highlights).
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { PhotoQualityIssue } from "../shared/contract.types.js";
import { QUALITY_THRESHOLDS, quickCheckPhoto } from "../src/visits/quickCheck.js";

type Img = ReturnType<typeof sharp>;
type CatalogEntry = { file: string; qualityOk: boolean; qualityIssues: PhotoQualityIssue[] };
type Case = { name: string; set: string; expected: PhotoQualityIssue | "any" | null; load: () => Promise<Buffer> };

const IMAGES = "fixtures/reonic/images";
const catalog = (JSON.parse(readFileSync("fixtures/reonic/image_catalog.json", "utf8")) as { images: CatalogEntry[] }).images;
const good = catalog.filter((c) => c.qualityOk);

const SCENARIO_ROOT = "fixtures/copilot_test_scenarios";
const copilotCases: Case[] = [];
for (const dir of ["scenario_a_baseline", "scenario_b_hazards_conflicts", "scenario_c_gaps_noise"]) {
  const base = path.join(SCENARIO_ROOT, dir);
  const manifest = JSON.parse(readFileSync(path.join(base, "photos.json"), "utf8")) as Array<{
    file: string;
    qualityIssues: string[];
  }>;
  const expectedOut = JSON.parse(readFileSync(path.join(base, "expected_output.json"), "utf8")) as {
    rejectedPhotos: Array<{ file: string }>;
  };
  const rejected = new Set(expectedOut.rejectedPhotos.map((r) => r.file));
  for (const p of manifest) {
    const filePath = path.join(base, "photos", p.file);
    const isRejected = rejected.has(p.file);
    copilotCases.push({
      name: `${dir}/${p.file}${p.qualityIssues.length ? ` (${p.qualityIssues.join("+")})` : ""}`,
      set: isRejected ? "figma_bad" : "figma_good",
      expected: isRejected ? "any" : null,
      load: async () => readFileSync(filePath),
    });
  }
}

const degradations: { set: string; expected: PhotoQualityIssue; apply: (img: Img) => Img }[] = [
  { set: "blur σ4", expected: "blurry", apply: (img) => img.blur(4) },
  { set: "blur σ2 (mild)", expected: "blurry", apply: (img) => img.blur(2) },
  { set: "dark ×0.25", expected: "too_dark", apply: (img) => img.linear(0.25, 0) },
  { set: "overexposed +110", expected: "overexposed", apply: (img) => img.linear(1, 110) },
];

const cases: Case[] = [
  ...good.map((c): Case => ({ name: c.file, set: "good", expected: null, load: async () => readFileSync(path.join(IMAGES, c.file)) })),
  ...catalog.filter((c) => !c.qualityOk).map((c): Case => ({
    name: `${c.file} (${c.qualityIssues.join("+")})`, set: "bad_real", expected: "any", load: async () => readFileSync(path.join(IMAGES, c.file)),
  })),
  ...readdirSync("fixtures/synthetic_images").filter((f) => /\.jpe?g$/i.test(f)).map((f): Case => ({
    name: f, set: "bad_real", expected: "any", load: async () => readFileSync(path.join("fixtures/synthetic_images", f)),
  })),
  ...copilotCases,
  ...degradations.flatMap((d) => good.map((c): Case => ({
    name: c.file, set: d.set, expected: d.expected,
    load: () => d.apply(sharp(path.join(IMAGES, c.file))).jpeg({ quality: 90 }).toBuffer(),
  }))),
];

type Row = { set: string; name: string; expected: Case["expected"]; problems: PhotoQualityIssue[]; ms: number };
const rows: Row[] = [];
for (const c of cases) {
  const bytes = await c.load();
  const t0 = performance.now();
  const check = await quickCheckPhoto(bytes);
  rows.push({ set: c.set, name: c.name, expected: c.expected, problems: check.problems, ms: performance.now() - t0 });
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—");
const sets = [...new Set(rows.map((r) => r.set))];
const summary = sets.map((set) => {
  const rs = rows.filter((r) => r.set === set);
  const flagged = rs.filter((r) => r.problems.length > 0).length;
  const right = rs.filter((r) => r.expected && r.expected !== "any" && r.problems.includes(r.expected)).length;
  return { set, photos: rs.length, flagged, rightProblem: rs[0]?.expected && rs[0].expected !== "any" ? right : null };
});
const goodRows = rows.filter((r) => r.expected === null);
const badRows = rows.filter((r) => r.expected !== null);
const times = rows.map((r) => r.ms).sort((a, b) => a - b);
const result = {
  thresholds: QUALITY_THRESHOLDS,
  goodWronglyRejected: { count: goodRows.filter((r) => r.problems.length).length, of: goodRows.length },
  badCaught: { count: badRows.filter((r) => r.problems.length).length, of: badRows.length },
  sets: summary,
  missedRealBad: rows.filter((r) => (r.set === "bad_real" || r.set === "figma_bad") && r.problems.length === 0).map((r) => r.name),
  falseRejects: goodRows.filter((r) => r.problems.length).map((r) => `${r.name}: ${r.problems.join("+")}`),
  latencyMs: { median: Math.round(times[Math.floor(times.length / 2)]!), p95: Math.round(times[Math.floor(times.length * 0.95)]!) },
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log("## Photo quick check eval\n");
  console.log("| Set | Photos | Flagged | Right problem |\n|---|---|---|---|");
  for (const s of summary) console.log(`| ${s.set} | ${s.photos} | ${s.flagged} (${pct(s.flagged, s.photos)}) | ${s.rightProblem === null ? "—" : `${s.rightProblem} (${pct(s.rightProblem, s.photos)})`} |`);
  console.log(`\nGood photos wrongly rejected: ${result.goodWronglyRejected.count}/${result.goodWronglyRejected.of}`);
  console.log(`Bad photos caught: ${result.badCaught.count}/${result.badCaught.of} (${pct(result.badCaught.count, result.badCaught.of)})`);
  console.log(`Real bad photos missed: ${result.missedRealBad.join(", ") || "none"}`);
  console.log(`Latency per photo (measured from bytes): median ${result.latencyMs.median} ms, p95 ${result.latencyMs.p95} ms`);
}
