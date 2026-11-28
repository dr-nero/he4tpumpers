import WebSocket from "ws";
import type { EvidenceRef } from "../../shared/contract.types.js";
import { env } from "../env.js";

export interface VoiceTranscriptSegment {
  timeSeconds: number;
  text: string;
}

export interface GradiumSttResult {
  text: string;
  segments: VoiceTranscriptSegment[];
  evidence: EvidenceRef[];
  provider: "gradium" | "unconfigured";
}

export interface GradiumTtsResult {
  audioBuffer: Buffer;
  mimeType: string;
  provider: "gradium" | "unconfigured";
}

export type WebSocketFactory = (url: string, headers: Record<string, string>) => WebSocket;

const DEFAULT_DOMAIN_KEYWORDS = [
  "Frankfurt pan tile",
  "beaver tail",
  "asbestos",
  "meter cabinet",
  "screw fuses",
  "HAK",
  "house connection box",
  "heat pump",
  "wallbox",
  "14a",
];

/**
 * Strips a 44+ byte RIFF/WAVE header if present and returns raw PCM payload + detected audio params.
 */
export function stripWavHeaderIfPresent(buf: Buffer): {
  pcm: Buffer;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
} {
  if (
    buf.length >= 44 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WAVE"
  ) {
    let offset = 12;
    let sampleRate = 24_000;
    let channels = 1;
    let bitsPerSample = 16;

    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString("ascii", offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const dataStart = offset + 8;

      if (chunkId === "fmt " && dataStart + 16 <= buf.length) {
        channels = buf.readUInt16LE(dataStart + 2);
        sampleRate = buf.readUInt32LE(dataStart + 4);
        bitsPerSample = buf.readUInt16LE(dataStart + 14);
      } else if (chunkId === "data") {
        const end = Math.min(dataStart + chunkSize, buf.length);
        return { pcm: buf.subarray(dataStart, end), sampleRate, channels, bitsPerSample };
      }

      offset = dataStart + chunkSize + (chunkSize % 2);
    }
  }

  return { pcm: buf, sampleRate: 24_000, channels: 1, bitsPerSample: 16 };
}

/**
 * Wraps raw signed little-endian PCM bytes in a standard RIFF/WAVE container.
 */
export function wrapPcmAsWav(
  pcm: Buffer,
  opts: { sampleRate?: number; channels?: number; bitsPerSample?: number } = {},
): Buffer {
  const sampleRate = opts.sampleRate ?? 24_000;
  const channels = opts.channels ?? 1;
  const bitsPerSample = opts.bitsPerSample ?? 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM format = 1
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

function defaultWsFactory(url: string, headers: Record<string, string>): WebSocket {
  return new WebSocket(url, { headers });
}

/**
 * Gradium voice AI STT adapter (Person 2, stretch goal):
 * Streams consultant site-visit voice notes to Gradium ASR WebSocket and returns
 * text + schema-valid `voice_note` EvidenceRef citations.
 */
export async function transcribeVoiceNote(opts: {
  audioBuffer: Buffer;
  filename: string;
  language?: string;
  keywords?: string[];
  apiKey?: string;
  wsUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  wsFactory?: WebSocketFactory;
}): Promise<GradiumSttResult> {
  const apiKey = opts.apiKey ?? env.GRADIUM_API_KEY;
  if (!apiKey) {
    return { text: "", segments: [], evidence: [], provider: "unconfigured" };
  }

  const wsUrl = opts.wsUrl ?? env.GRADIUM_STT_URL;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const { pcm } = stripWavHeaderIfPresent(opts.audioBuffer);
  const ws = (opts.wsFactory ?? defaultWsFactory)(wsUrl, { "x-api-key": apiKey });

  return new Promise<GradiumSttResult>((resolve, reject) => {
    const segments: VoiceTranscriptSegment[] = [];
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const text = segments.map((s) => s.text).join(" ").trim();
      const evidence: EvidenceRef[] = segments
        .filter((s) => s.text.trim().length > 0)
        .map((s) => ({
          type: "voice_note" as const,
          file: opts.filename,
          timeSeconds: s.timeSeconds,
          quote: s.text.trim(),
        }));
      resolve({ text, segments, evidence, provider: "gradium" });
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => fail(new Error("Gradium STT aborted"));
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => fail(new Error("Gradium STT timed out")), timeoutMs);

    ws.on("open", () => {
      const setup = {
        type: "setup",
        model_name: "default",
        input_format: "pcm",
        json_config: JSON.stringify({
          language: opts.language ?? "en",
          keywords: {
            words: opts.keywords ?? DEFAULT_DOMAIN_KEYWORDS,
            boost: 2,
          },
        }),
      };
      ws.send(JSON.stringify(setup));

      const chunkBytes = 16_384;
      for (let offset = 0; offset < pcm.length; offset += chunkBytes) {
        const chunk = pcm.subarray(offset, offset + chunkBytes);
        ws.send(JSON.stringify({ type: "audio", audio: chunk.toString("base64") }));
      }
      ws.send(JSON.stringify({ type: "end_of_stream" }));
    });

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8")) as {
          type?: string;
          text?: string;
          start_s?: number;
          start?: number;
          message?: string;
        };
        if (msg.type === "error") {
          fail(new Error(`Gradium STT error: ${msg.message ?? "unknown"}`));
          return;
        }
        if ((msg.type === "text" || msg.type === "transcript") && msg.text && msg.text.trim().length > 0) {
          segments.push({
            timeSeconds: Number(msg.start_s ?? msg.start ?? 0),
            text: msg.text.trim(),
          });
        }
        if (msg.type === "end_of_stream") {
          finish();
        }
      } catch {
        // Ignore non-JSON control frames
      }
    });

    ws.on("close", () => finish());
    ws.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

/**
 * Gradium voice AI TTS adapter (Person 2, stretch goal):
 * Synthesizes text into WAV audio for turning Reonic transcripts into realistic demo audio.
 */
export async function synthesizeSpeech(opts: {
  text: string;
  voiceId?: string;
  outputFormat?: "pcm" | "wav";
  apiKey?: string;
  wsUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  wsFactory?: WebSocketFactory;
}): Promise<GradiumTtsResult> {
  const apiKey = opts.apiKey ?? env.GRADIUM_API_KEY;
  if (!apiKey) {
    return { audioBuffer: Buffer.alloc(0), mimeType: "audio/wav", provider: "unconfigured" };
  }

  const wsUrl = opts.wsUrl ?? env.GRADIUM_TTS_URL;
  const outputFormat = opts.outputFormat ?? "pcm";
  const voiceId = opts.voiceId ?? env.GRADIUM_VOICE_ID_CONSULTANT;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const ws = (opts.wsFactory ?? defaultWsFactory)(wsUrl, { "x-api-key": apiKey });

  return new Promise<GradiumTtsResult>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const rawAudio = Buffer.concat(chunks);
      const audioBuffer = outputFormat === "pcm" ? wrapPcmAsWav(rawAudio) : rawAudio;
      resolve({ audioBuffer, mimeType: "audio/wav", provider: "gradium" });
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => fail(new Error("Gradium TTS aborted"));
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => fail(new Error("Gradium TTS timed out")), timeoutMs);

    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "setup",
          model_name: "default",
          voice_id: voiceId,
          output_format: outputFormat,
        }),
      );
      ws.send(JSON.stringify({ type: "text", text: opts.text }));
      ws.send(JSON.stringify({ type: "end_of_stream" }));
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        return;
      }

      try {
        const msg = JSON.parse(data.toString("utf8")) as {
          type?: string;
          audio?: string;
          message?: string;
        };
        if (msg.type === "error") {
          fail(new Error(`Gradium TTS error: ${msg.message ?? "unknown"}`));
          return;
        }
        if (msg.type === "audio" && msg.audio) {
          chunks.push(Buffer.from(msg.audio, "base64"));
        }
        if (msg.type === "end_of_stream") {
          finish();
        }
      } catch {
        // Ignore unexpected control frames
      }
    });

    ws.on("close", () => finish());
    ws.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}
