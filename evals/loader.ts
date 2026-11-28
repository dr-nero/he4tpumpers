import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { TranscriptInput } from "../src/pipeline/transcript_parser.js";
import { ExpectedVisitSchema, type ExpectedVisit } from "./types.js";

export interface LoadedSyntheticVisit {
  dirPath: string;
  expected: ExpectedVisit;
  checklist: Record<string, unknown>;
  transcript: TranscriptInput;
  photoPaths: Array<{ file: string; absolutePath: string }>;
}

export async function loadSyntheticVisit(visitDir: string): Promise<LoadedSyntheticVisit> {
  const expectedPath = path.join(visitDir, "expected_checklist.json");
  const expectedRaw = await readFile(expectedPath, "utf8");
  const expected = ExpectedVisitSchema.parse(JSON.parse(expectedRaw));

  const checklistAbs = path.resolve(visitDir, expected.checklistPath);
  const transcriptAbs = path.resolve(visitDir, expected.transcriptPath);

  const [checklistRaw, transcriptRaw] = await Promise.all([
    readFile(checklistAbs, "utf8"),
    readFile(transcriptAbs, "utf8"),
  ]);

  const checklist = JSON.parse(checklistRaw) as Record<string, unknown>;
  const transcript = JSON.parse(transcriptRaw) as TranscriptInput;

  const photoPaths = await Promise.all(
    expected.photos.map(async (p) => {
      const absolutePath = path.resolve(visitDir, p.sourcePath);
      await access(absolutePath);
      return { file: p.file, absolutePath };
    }),
  );

  return { dirPath: visitDir, expected, checklist, transcript, photoPaths };
}

export async function loadAllSyntheticVisits(
  rootDir = path.resolve("fixtures/synthetic_visits"),
  filterVisitId?: string,
): Promise<LoadedSyntheticVisit[]> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .filter((name) => !filterVisitId || name === filterVisitId);

  return Promise.all(dirs.map((name) => loadSyntheticVisit(path.join(rootDir, name))));
}

export async function readPhotosAsBase64(
  photoPaths: Array<{ file: string; absolutePath: string }>,
): Promise<Array<{ file: string; mimeType: string; base64Data: string }>> {
  return Promise.all(
    photoPaths.map(async ({ file, absolutePath }) => {
      const buf = await readFile(absolutePath);
      const ext = path.extname(file).toLowerCase();
      const mimeType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      return { file, mimeType, base64Data: buf.toString("base64") };
    }),
  );
}
