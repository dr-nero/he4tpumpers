import { env } from "../env.js";

/**
 * Vonage adapter (Person 2):
 * Supports requesting a missing photo/answer from a homeowner or 2FA verification.
 * Degrades gracefully when VONAGE_API_KEY / VONAGE_API_SECRET are unset.
 */
export async function sendMissingInfoRequest(opts: {
  toPhoneNumber: string;
  missingSummary: string;
}): Promise<{ sent: boolean; messageId?: string; previewText: string }> {
  const previewText = `Hi! Quick follow-up from your energy site visit: could you please send a photo/detail for: ${opts.missingSummary}?`;

  if (!env.VONAGE_API_KEY || !env.VONAGE_API_SECRET || !env.VONAGE_FROM_NUMBER) {
    return { sent: false, previewText };
  }

  // TODO (Person 2): Wire @vonage/server-sdk SMS or Verify call here.
  void opts.toPhoneNumber;
  return { sent: false, previewText };
}
