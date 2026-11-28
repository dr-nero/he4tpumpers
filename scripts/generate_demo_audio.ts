import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../src/env.js";
import {
  stripWavHeaderIfPresent,
  synthesizeSpeech,
  transcribeVoiceNote,
  wrapPcmAsWav,
} from "../src/integrations/gradium.js";

interface RawTranscript {
  meetingName?: string;
  segments: Array<{ timeSeconds: number; speaker: string; text: string }>;
}

function parseCli(argv: string[]) {
  let transcriptPath = "fixtures/reonic/transcripts/transcript-1.json";
  let outDir = "data/demo_audio";
  let start = 0;
  let maxSegments = 8;
  let roundtripStt = false;

  for (const arg of argv) {
    if (arg.startsWith("--transcript=")) transcriptPath = arg.slice("--transcript=".length);
    else if (arg.startsWith("--out-dir=")) outDir = arg.slice("--out-dir=".length);
    else if (arg.startsWith("--start=")) start = Math.max(0, Number(arg.slice("--start=".length)) || 0);
    else if (arg.startsWith("--max-segments=")) maxSegments = Math.max(1, Number(arg.slice("--max-segments=".length)) || 8);
    else if (arg === "--roundtrip-stt") roundtripStt = true;
  }

  return { transcriptPath, outDir, start, maxSegments, roundtripStt };
}

async function main() {
  const args = parseCli(process.argv.slice(2));
  if (!env.GRADIUM_API_KEY) {
    console.log("[demo:audio] GRADIUM_API_KEY is unset; set it in .env to synthesize demo audio.");
    return;
  }

  const raw = JSON.parse(await readFile(path.resolve(args.transcriptPath), "utf8")) as RawTranscript;
  const slice = raw.segments.slice(args.start, args.start + args.maxSegments);
  const absOutDir = path.resolve(args.outDir);
  await mkdir(absOutDir, { recursive: true });

  const pcmParts: Buffer[] = [];
  const pausePcm = Buffer.alloc(24_000 * 2 * 0.3); // 300ms silence at 24kHz 16-bit mono
  const manifest: Array<{ index: number; speaker: string; file: string; text: string; bytes: number }> = [];

  for (let i = 0; i < slice.length; i++) {
    const seg = slice[i]!;
    const segIndex = args.start + i;
    const isConsultant = /speaker\s*1|consultant/i.test(seg.speaker);
    const voiceId = isConsultant ? env.GRADIUM_VOICE_ID_CONSULTANT : env.GRADIUM_VOICE_ID_HOMEOWNER;

    const tts = await synthesizeSpeech({ text: seg.text, voiceId });
    const filename = `seg_${String(segIndex).padStart(3, "0")}_${isConsultant ? "consultant" : "homeowner"}.wav`;
    await writeFile(path.join(absOutDir, filename), tts.audioBuffer);

    const { pcm } = stripWavHeaderIfPresent(tts.audioBuffer);
    pcmParts.push(pcm, pausePcm);
    manifest.push({
      index: segIndex,
      speaker: seg.speaker,
      file: filename,
      text: seg.text,
      bytes: tts.audioBuffer.length,
    });
    console.log(`[demo:audio] wrote ${filename} (${tts.audioBuffer.length} bytes)`);
  }

  const combinedWav = wrapPcmAsWav(Buffer.concat(pcmParts));
  const combinedPath = path.join(absOutDir, "combined_demo.wav");
  await writeFile(combinedPath, combinedWav);
  await writeFile(path.join(absOutDir, "manifest.json"), JSON.stringify({ source: args.transcriptPath, clips: manifest }, null, 2) + "\n");
  console.log(`[demo:audio] wrote combined clip: ${combinedPath} (${combinedWav.length} bytes)`);

  if (args.roundtripStt && manifest[0]) {
    const firstWav = await readFile(path.join(absOutDir, manifest[0].file));
    const stt = await transcribeVoiceNote({ audioBuffer: firstWav, filename: manifest[0].file });
    console.log(`[demo:audio] STT round-trip (${manifest[0].file}): ${stt.text}`);
  }
}

main().catch((err) => {
  console.error("[demo:audio] failed:", err);
  process.exit(1);
});
