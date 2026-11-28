import { env } from "../env.js";

/**
 * Gradium voice AI adapter (Person 2):
 * Transcribes consultant voice notes on site (STT) or synthesizes demo audio (TTS).
 */
export async function transcribeVoiceNote(opts: {
  audioBuffer: Buffer;
  filename: string;
}): Promise<{ text: string; provider: "gradium" | "unconfigured" }> {
  if (!env.GRADIUM_API_KEY) {
    return { text: "", provider: "unconfigured" };
  }

  // TODO (Person 2): Wire Gradium STT endpoint with env.GRADIUM_API_KEY.
  void opts.audioBuffer;
  void opts.filename;
  return { text: "", provider: "gradium" };
}
