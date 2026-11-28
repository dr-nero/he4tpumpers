import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { EvidenceRefSchema } from "../shared/contract.schema.js";
import { createApp } from "../src/app.js";
import { createDb, type Db } from "../src/db.js";
import {
  stripWavHeaderIfPresent,
  synthesizeSpeech,
  transcribeVoiceNote,
  wrapPcmAsWav,
} from "../src/integrations/gradium.js";

describe("Gradium voice AI integration (STT + demo TTS)", () => {
  it("wraps and strips WAV headers cleanly around raw PCM", () => {
    const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const wav = wrapPcmAsWav(pcm, { sampleRate: 24_000, channels: 1, bitsPerSample: 16 });
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");

    const stripped = stripWavHeaderIfPresent(wav);
    expect(stripped.sampleRate).toBe(24_000);
    expect(stripped.pcm.equals(pcm)).toBe(true);
  });

  it("degrades cleanly when GRADIUM_API_KEY is unset", async () => {
    const stt = await transcribeVoiceNote({ audioBuffer: Buffer.alloc(16), filename: "note.wav", apiKey: "" });
    expect(stt).toEqual({ text: "", segments: [], evidence: [], provider: "unconfigured" });

    const tts = await synthesizeSpeech({ text: "Hello", apiKey: "" });
    expect(tts.provider).toBe("unconfigured");
    expect(tts.audioBuffer.length).toBe(0);
  });

  describe("WebSocket STT & TTS round-trip against a local mock Gradium server", () => {
    let wss: WebSocketServer;
    let baseUrl: string;
    let seenHeaders: Array<string | undefined> = [];
    let db: Db;

    beforeAll(async () => {
      db = await createDb();
      wss = new WebSocketServer({ port: 0 });
      await new Promise<void>((resolve) => wss.once("listening", resolve));
      const port = (wss.address() as AddressInfo).port;
      baseUrl = `ws://127.0.0.1:${port}`;

      wss.on("connection", (socket, req) => {
        seenHeaders.push(req.headers["x-api-key"] as string | undefined);
        const isTts = req.url?.includes("/tts");

        socket.on("message", (raw) => {
          const msg = JSON.parse(raw.toString("utf8")) as { type?: string; text?: string };
          if (msg.type === "end_of_stream") {
            if (isTts) {
              socket.send(Buffer.from([0, 0, 10, 0, 20, 0, 30, 0]));
              socket.send(JSON.stringify({ type: "end_of_stream" }));
            } else {
              socket.send(
                JSON.stringify({
                  type: "text",
                  start_s: 1.5,
                  text: "Old meter cabinet with screw fuses needs replacement.",
                }),
              );
              socket.send(JSON.stringify({ type: "end_of_stream" }));
            }
          }
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await db.close();
    });

    it("streams audio to Gradium ASR and produces schema-valid voice_note evidence", async () => {
      const wav = wrapPcmAsWav(Buffer.alloc(64));
      const res = await transcribeVoiceNote({
        audioBuffer: wav,
        filename: "consultant_note_1.wav",
        apiKey: "gd-test-key",
        wsUrl: `${baseUrl}/asr`,
      });

      expect(res.provider).toBe("gradium");
      expect(res.text).toContain("Old meter cabinet");
      expect(res.evidence).toHaveLength(1);
      expect(() => EvidenceRefSchema.parse(res.evidence[0])).not.toThrow();
      expect(seenHeaders).toContain("gd-test-key");
    });

    it("synthesizes WAV audio via Gradium TTS and serves /api/integrations/gradium routes", async () => {
      const tts = await synthesizeSpeech({
        text: "Honestly, this whole cabinet has to go.",
        apiKey: "gd-test-key",
        wsUrl: `${baseUrl}/tts`,
      });
      expect(tts.provider).toBe("gradium");
      expect(tts.mimeType).toBe("audio/wav");
      expect(tts.audioBuffer.toString("ascii", 0, 4)).toBe("RIFF");

      const app = createApp(db, {
        integrations: {
          gradium: {
            apiKey: "gd-test-key",
            sttUrl: `${baseUrl}/asr`,
            ttsUrl: `${baseUrl}/tts`,
          },
        },
      });

      const synthRes = await request(app)
        .post("/api/integrations/gradium/synthesize")
        .set("x-user-id", "anna")
        .send({ text: "Demo transcript line", speaker: "consultant" });
      expect(synthRes.status).toBe(200);
      expect(synthRes.body.provider).toBe("gradium");
      expect(synthRes.body.byteLength).toBeGreaterThan(44);

      const sttRes = await request(app)
        .post("/api/integrations/gradium/transcribe")
        .set("x-user-id", "anna")
        .attach("audio", wrapPcmAsWav(Buffer.alloc(32)), { filename: "site_note.wav", contentType: "audio/wav" });
      expect(sttRes.status).toBe(200);
      expect(sttRes.body.provider).toBe("gradium");
      expect(sttRes.body.text).toContain("screw fuses");
    });
  });
});
