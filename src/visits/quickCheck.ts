// Fast photo quality check that runs inside the upload request (plain code, no LLM, ~60-160 ms per photo),
// so the consultant hears "retake" while still standing in front of the meter cabinet.
// Three measurements on a downscaled greyscale copy: sharpness (variance of the Laplacian),
// mean brightness, and the share of near-white pixels (glare / overexposure).
// It only advises: the photo is always stored and analysed; GET combines this with Gemini's verdict.
import sharp from "sharp";
import type { PhotoAnalysis, PhotoQualityIssue, PhotoRetake } from "../../shared/contract.types.js";

// Each photo is measured once, so libvips' operation cache only costs memory; one thread per image is
// plenty for a 512 px greyscale copy and keeps native memory low next to the database and the LLM calls.
sharp.cache(false);
sharp.concurrency(1);

/**
 * All thresholds in one place. Tuned with evals/quality_gate.ts so that none of the 45 good photos in
 * fixtures/reonic/images fails (sharpness >= 246, brightness 68-164, near-white <= 4.3%), while clearly
 * blurred, dark or blown-out photos do. Errs on the side of not nagging; Gemini still checks every photo.
 */
export const QUALITY_THRESHOLDS = {
  /** Longest side of the copy we measure; keeps the check fast and the numbers comparable across cameras. */
  analysisSize: 512,
  /** Laplacian variance below this = blurry. */
  minSharpness: 100,
  /** Mean brightness (0-255) below this = too dark. */
  minBrightness: 40,
  /** Mean brightness above this = overexposed. */
  maxBrightness: 215,
  /** A pixel at or above this (0-255) counts as near-white. */
  nearWhite: 250,
  /** Share of near-white pixels above this = glare / blown-out highlights. */
  maxNearWhiteShare: 0.25,
} as const;

export type QuickCheckMetrics = { sharpness: number; brightness: number; nearWhiteShare: number };
export type QuickCheck = { ok: boolean; problems: PhotoQualityIssue[]; message: string; metrics: QuickCheckMetrics };

/** What the consultant should do, per problem, in the order they're listed. */
const ADVICE: Partial<Record<PhotoQualityIssue, string>> = {
  blurry: "the photo is blurry (hold still, tap to focus)",
  too_dark: "the photo is too dark (turn on a light or the flash)",
  overexposed: "the photo is overexposed (step out of direct light)",
  glare_reflection: "there is strong glare (change the angle)",
  finger_or_obstruction: "something covers part of the lens",
  cut_off: "part of the subject is cut off (step back)",
};

/** The human sentence for a set of problems; "" when there are none. */
export function quickCheckMessage(problems: PhotoQualityIssue[]): string {
  if (problems.length === 0) return "";
  const parts = problems.map((p) => ADVICE[p] ?? p.replace(/_/g, " "));
  return `Please retake: ${parts.join("; ")}.`;
}

/** Measures sharpness, brightness and near-white share of an image file (or buffer). */
export async function measurePhoto(input: string | Buffer): Promise<QuickCheckMetrics> {
  const t = QUALITY_THRESHOLDS;
  const { data, info } = await sharp(input)
    .rotate() // respect EXIF orientation
    .greyscale()
    .resize({ width: t.analysisSize, height: t.analysisSize, fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;

  let sum = 0;
  let nearWhite = 0;
  for (let i = 0; i < data.length; i++) {
    sum += data[i]!;
    if (data[i]! >= t.nearWhite) nearWhite++;
  }

  // Laplacian (4-neighbour) over the inner pixels; its variance is high for sharp edges, low for blur.
  let lapSum = 0;
  let lapSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = data[i - 1]! + data[i + 1]! + data[i - w]! + data[i + w]! - 4 * data[i]!;
      lapSum += lap;
      lapSq += lap * lap;
      n++;
    }
  }
  const mean = n ? lapSum / n : 0;
  const sharpness = n ? lapSq / n - mean * mean : 0;
  return {
    sharpness: Number(sharpness.toFixed(1)),
    brightness: Number((sum / data.length).toFixed(1)),
    nearWhiteShare: Number((nearWhite / data.length).toFixed(4)),
  };
}

/** Turns measurements into problems, using QUALITY_THRESHOLDS. */
export function judgePhoto(m: QuickCheckMetrics): PhotoQualityIssue[] {
  const t = QUALITY_THRESHOLDS;
  const problems: PhotoQualityIssue[] = [];
  if (m.brightness < t.minBrightness) problems.push("too_dark");
  else if (m.brightness > t.maxBrightness) problems.push("overexposed");
  else if (m.nearWhiteShare > t.maxNearWhiteShare) problems.push("glare_reflection");
  // A dark or blown-out photo has little contrast, so it also measures "blurry"; only say blurry when
  // the exposure is fine, otherwise the advice would be wrong (more light, not holding still).
  if (m.sharpness < t.minSharpness && !problems.includes("too_dark") && !problems.includes("overexposed")) problems.push("blurry");
  return problems;
}

/**
 * Quality gate, part 2 (GET): retake if either the quick check or Gemini says so. Reasons are the union of both,
 * quick-check problems first. Photos uploaded before the quick check existed only use Gemini's verdict.
 */
export function retakeFor(analysis: PhotoAnalysis, quick: Pick<QuickCheck, "ok" | "problems"> | null): PhotoRetake {
  const geminiReasons = analysis.qualityOk ? [] : analysis.qualityIssues;
  const reasons = [...new Set([...(quick?.problems ?? []), ...geminiReasons])];
  const needed = (quick ? !quick.ok : false) || !analysis.qualityOk;
  return { needed, reasons, message: needed ? quickCheckMessage(reasons) || "Please retake this photo." : "" };
}

/** The part of a quick check the API returns (the raw metrics stay in the database, for tuning). */
export function publicQuickCheck(c: QuickCheck): { ok: boolean; problems: PhotoQualityIssue[]; message: string } {
  return { ok: c.ok, problems: c.problems, message: c.message };
}

/** The full quick check for one uploaded photo. An image sharp can't read gets ok=true (Gemini still checks it). */
export async function quickCheckPhoto(input: string | Buffer): Promise<QuickCheck> {
  const metrics = await measurePhoto(input).catch(() => null);
  if (!metrics) return { ok: true, problems: [], message: "", metrics: { sharpness: 0, brightness: 0, nearWhiteShare: 0 } };
  const problems = judgePhoto(metrics);
  return { ok: problems.length === 0, problems, message: quickCheckMessage(problems), metrics };
}
