import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { env } from "../env.js";
import { HttpError } from "../errors.js";
import {
  synthesizeSpeech,
  type WebSocketFactory,
} from "../integrations/gradium.js";
import {
  sendMissingInfoRequest,
  type VonageConfigOptions,
} from "../integrations/vonage.js";
import { transcribeAudioWithFallback } from "../pipeline/audio_transcribe.js";

const ALLOWED_AUDIO_MIMES = new Set([
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
  "audio/ogg",
  "audio/pcm",
  "application/octet-stream",
]);

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_AUDIO_MIMES.has(file.mimetype)) cb(null, true);
    else cb(new HttpError(400, "unsupported_audio_type", `Unsupported audio type: ${file.mimetype}`));
  },
});

const MissingInfoSchema = z.object({
  toPhoneNumber: z.string().trim().min(8).max(24),
  missingSummary: z.string().trim().min(2).max(400),
  visitId: z.string().trim().min(1).max(128).optional(),
  uploadUrl: z.string().url().optional(),
});

const SynthesizeSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  speaker: z.enum(["consultant", "homeowner"]).optional(),
  voiceId: z.string().trim().min(1).max(128).optional(),
});

export interface IntegrationsRoutesOptions {
  vonage?: VonageConfigOptions;
  gradium?: {
    apiKey?: string;
    sttUrl?: string;
    ttsUrl?: string;
    wsFactory?: WebSocketFactory;
  };
}

export function integrationsRoutes(opts: IntegrationsRoutesOptions = {}) {
  const r = Router();

  // Stretch: Vonage SMS follow-up requesting a missing photo (e.g., house connection box / HAK)
  r.post("/vonage/missing-info", async (req, res) => {
    const body = MissingInfoSchema.parse(req.body);
    try {
      const result = await sendMissingInfoRequest({
        ...opts.vonage,
        ...body,
      });
      res.status(result.sent ? 201 : 200).json(result);
    } catch (err) {
      throw new HttpError(400, "sms_failed", String((err as Error)?.message ?? err));
    }
  });

  // Stretch: Gradium STT for consultant voice notes
  r.post("/gradium/transcribe", audioUpload.single("audio"), async (req, res) => {
    if (!req.file) {
      throw new HttpError(400, "missing_audio", "Upload an audio file in the 'audio' multipart field");
    }
    const safeFilename = path.basename(req.file.originalname || "voice_note.wav").replace(/[^a-zA-Z0-9._-]/g, "_");
    const language = typeof req.body?.language === "string" ? req.body.language : undefined;

    const result = await transcribeAudioWithFallback({
      audioBuffer: req.file.buffer,
      filename: safeFilename,
      mimeType: req.file.mimetype,
      language,
      gradium: {
        apiKey: opts.gradium?.apiKey,
        wsUrl: opts.gradium?.sttUrl,
        wsFactory: opts.gradium?.wsFactory,
      },
    });

    res.json({ filename: safeFilename, ...result });
  });

  // Stretch: Gradium TTS for generating demo audio clips from text/transcript lines
  r.post("/gradium/synthesize", async (req, res) => {
    const body = SynthesizeSchema.parse(req.body);
    const voiceId =
      body.voiceId ??
      (body.speaker === "homeowner"
        ? env.GRADIUM_VOICE_ID_HOMEOWNER
        : env.GRADIUM_VOICE_ID_CONSULTANT);

    const result = await synthesizeSpeech({
      text: body.text,
      voiceId,
      apiKey: opts.gradium?.apiKey,
      wsUrl: opts.gradium?.ttsUrl,
      wsFactory: opts.gradium?.wsFactory,
    });

    res.json({
      provider: result.provider,
      mimeType: result.mimeType,
      byteLength: result.audioBuffer.length,
      base64Audio: result.audioBuffer.toString("base64"),
    });
  });

  return r;
}
