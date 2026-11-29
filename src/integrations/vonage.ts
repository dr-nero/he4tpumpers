import { readFileSync } from "node:fs";
import { Vonage } from "@vonage/server-sdk";
import { env } from "../env.js";
import { log } from "../log.js";

const E164_RE = /^\+?[1-9]\d{7,14}$/;

export type VonageVerifyProvider = "vonage_verify_v2" | "vonage_verify_v1" | "unconfigured";

export interface VonageClientLike {
  sms?: {
    send(params: { to: string; from: string; text: string }): Promise<{
      messages?: Array<{ "message-id"?: string; status?: string; "error-text"?: string }>;
    }>;
  };
  verify?: {
    start(params: { number: string; brand: string }): Promise<{ request_id?: string; status?: string }>;
    check(requestId: string, code: string): Promise<{ status?: string; error_text?: string }>;
  };
  verify2?: {
    newRequest(params: {
      brand: string;
      workflow: Array<{ channel: string; to: string }>;
    }): Promise<{ requestId?: string }>;
    checkCode(requestId: string, code: string): Promise<string | { status?: string }>;
  };
}

export interface VonageConfigOptions {
  apiKey?: string;
  apiSecret?: string;
  fromNumber?: string;
  applicationId?: string;
  privateKey?: string;
  privateKeyPath?: string;
  verifyBrand?: string;
  client?: VonageClientLike;
  /** Homeowner follow-up channel; default from VONAGE_CHANNEL. */
  channel?: VonageChannel;
  whatsappFrom?: string;
  sandbox?: boolean;
  fetchImpl?: typeof fetch;
}

export type VonageChannel = "sms" | "whatsapp";

/** WhatsApp via the Vonage Messages API (plain HTTPS, basic auth). The sandbox only reaches numbers that joined it. */
export async function sendWhatsAppMessage(opts: {
  to: string;
  text: string;
  apiKey: string;
  apiSecret: string;
  from: string;
  sandbox?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ messageId?: string }> {
  const sandbox = opts.sandbox ?? env.VONAGE_MESSAGES_SANDBOX;
  const url = sandbox ? "https://messages-sandbox.nexmo.com/v1/messages" : "https://api.nexmo.com/v1/messages";
  const res = await (opts.fetchImpl ?? fetch)(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${opts.apiKey}:${opts.apiSecret}`).toString("base64")}`,
    },
    body: JSON.stringify({ message_type: "text", channel: "whatsapp", to: opts.to, from: opts.from.replace(/\D/g, ""), text: opts.text }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as { message_uuid?: string; title?: string; detail?: string };
  if (!res.ok) throw new Error(`Vonage WhatsApp rejected (HTTP ${res.status}): ${body.detail ?? body.title ?? "unknown error"}`);
  return { messageId: body.message_uuid };
}

export function normalizePhoneE164Digits(raw: string): string {
  const cleaned = raw.trim().replace(/[\s()-]/g, "");
  if (!E164_RE.test(cleaned)) {
    throw new Error("Phone number must be a valid E.164 number (8-15 digits)");
  }
  return cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function resolvePrivateKey(opts: VonageConfigOptions): string | undefined {
  const inline = opts.privateKey ?? env.VONAGE_PRIVATE_KEY;
  if (inline && inline.trim().length > 0) {
    return inline.replace(/\\n/g, "\n");
  }
  const keyPath = opts.privateKeyPath ?? env.VONAGE_PRIVATE_KEY_PATH;
  if (keyPath && keyPath.trim().length > 0) {
    return readFileSync(keyPath.trim(), "utf8");
  }
  return undefined;
}

export function detectVonageVerifyProvider(opts: VonageConfigOptions = {}): VonageVerifyProvider {
  const appId = opts.applicationId ?? env.VONAGE_APPLICATION_ID;
  const hasPrivateKey = Boolean(
    (opts.privateKey ?? env.VONAGE_PRIVATE_KEY)?.trim() ||
      (opts.privateKeyPath ?? env.VONAGE_PRIVATE_KEY_PATH)?.trim(),
  );
  if (appId && hasPrivateKey) return "vonage_verify_v2";

  const apiKey = opts.apiKey ?? env.VONAGE_API_KEY;
  const apiSecret = opts.apiSecret ?? env.VONAGE_API_SECRET;
  if (apiKey && apiSecret) return "vonage_verify_v1";

  return "unconfigured";
}

function createVonageClient(opts: VonageConfigOptions): VonageClientLike {
  if (opts.client) return opts.client;
  const apiKey = opts.apiKey ?? env.VONAGE_API_KEY;
  const apiSecret = opts.apiSecret ?? env.VONAGE_API_SECRET;
  const applicationId = opts.applicationId ?? env.VONAGE_APPLICATION_ID;
  const privateKey = resolvePrivateKey(opts);

  const authConfig: Record<string, string> = {};
  if (apiKey) authConfig.apiKey = apiKey;
  if (apiSecret) authConfig.apiSecret = apiSecret;
  if (applicationId) authConfig.applicationId = applicationId;
  if (privateKey) authConfig.privateKey = privateKey;

  return new Vonage(authConfig as never) as unknown as VonageClientLike;
}

/**
 * Vonage adapter (Person 2):
 * Sends an SMS to a homeowner requesting a missing photo (e.g., house connection box / HAK).
 * Degrades gracefully to a dry-run preview when Vonage SMS credentials are unset.
 */
export async function sendMissingInfoRequest(
  opts: {
    toPhoneNumber: string;
    missingSummary: string;
    visitId?: string;
    uploadUrl?: string;
  } & VonageConfigOptions,
): Promise<{
  sent: boolean;
  provider: "vonage_sms" | "vonage_whatsapp" | "unconfigured";
  messageId?: string;
  previewText: string;
}> {
  const to = normalizePhoneE164Digits(opts.toPhoneNumber);
  const summary = opts.missingSummary.trim();
  const safeUploadUrl = opts.uploadUrl && isSafeHttpUrl(opts.uploadUrl) ? opts.uploadUrl : undefined;
  const previewText = safeUploadUrl
    ? `Hi! Quick follow-up from your energy site visit: could you please send a photo/detail for: ${summary}? Upload securely here: ${safeUploadUrl}`
    : `Hi! Quick follow-up from your energy site visit: could you please send a photo/detail for: ${summary}?`;

  const apiKey = opts.apiKey ?? env.VONAGE_API_KEY;
  const apiSecret = opts.apiSecret ?? env.VONAGE_API_SECRET;
  const from = opts.fromNumber ?? env.VONAGE_FROM_NUMBER;

  const channel = opts.channel ?? env.VONAGE_CHANNEL;
  const waFrom = opts.whatsappFrom ?? env.VONAGE_WHATSAPP_FROM;
  const whatsappReady = channel === "whatsapp" && !!apiKey && !!apiSecret && !!waFrom;

  if (!whatsappReady && !opts.client && (!apiKey || !apiSecret || !from)) {
    return { sent: false, provider: "unconfigured", previewText };
  }

  if (whatsappReady) {
    try {
      const wa = await sendWhatsAppMessage({ to, text: previewText, apiKey: apiKey!, apiSecret: apiSecret!, from: waFrom!, sandbox: opts.sandbox, fetchImpl: opts.fetchImpl });
      log.info("vonage_whatsapp_sent", { visitId: opts.visitId, messageId: wa.messageId });
      return { sent: true, provider: "vonage_whatsapp", messageId: wa.messageId, previewText };
    } catch (err) {
      // Not allow-listed in the sandbox, template window closed, ...: fall back to plain SMS below.
      log.warn("vonage_whatsapp_failed", { visitId: opts.visitId, error: String((err as Error)?.message ?? err) });
    }
  }
  const client = createVonageClient(opts);
  const res = await client.sms!.send({
    to,
    from: from || "ReonicCopilot",
    text: previewText,
  });

  const first = res.messages?.[0];
  if (first?.status && first.status !== "0") {
    log.warn("vonage_sms_failed", { visitId: opts.visitId, status: first.status });
    throw new Error(`Vonage SMS rejected (status ${first.status}): ${first["error-text"] ?? "unknown error"}`);
  }

  log.info("vonage_sms_sent", { visitId: opts.visitId, messageId: first?.["message-id"] });
  return {
    sent: true,
    provider: "vonage_sms",
    messageId: first?.["message-id"],
    previewText,
  };
}

/**
 * Starts a Vonage Verify 2FA OTP challenge (Verify v2 preferred; falls back to Verify v1).
 */
export async function startTwoFactorVerification(
  opts: { toPhoneNumber: string; brand?: string } & VonageConfigOptions,
): Promise<{
  started: boolean;
  provider: VonageVerifyProvider;
  requestId?: string;
}> {
  const to = normalizePhoneE164Digits(opts.toPhoneNumber);
  const brand = (opts.brand ?? opts.verifyBrand ?? env.VONAGE_VERIFY_BRAND).slice(0, 18);
  const provider = opts.client
    ? opts.client.verify2
      ? "vonage_verify_v2"
      : opts.client.verify
        ? "vonage_verify_v1"
        : "unconfigured"
    : detectVonageVerifyProvider(opts);

  if (provider === "unconfigured") {
    return { started: false, provider: "unconfigured" };
  }

  const client = createVonageClient(opts);
  if (provider === "vonage_verify_v2" && client.verify2) {
    const res = await client.verify2.newRequest({
      brand,
      workflow: [{ channel: "sms", to }],
    });
    if (!res.requestId) throw new Error("Vonage Verify v2 did not return a requestId");
    return { started: true, provider: "vonage_verify_v2", requestId: res.requestId };
  }

  const res = await client.verify!.start({ number: to, brand });
  if (!res.request_id || (res.status && res.status !== "0")) {
    throw new Error(`Vonage Verify v1 failed (status ${res.status ?? "unknown"})`);
  }
  return { started: true, provider: "vonage_verify_v1", requestId: res.request_id };
}

/**
 * Verifies a user-supplied 2FA OTP code against an existing Vonage Verify request.
 */
export async function checkTwoFactorVerification(
  opts: {
    provider: Exclude<VonageVerifyProvider, "unconfigured">;
    requestId: string;
    code: string;
  } & VonageConfigOptions,
): Promise<{ verified: boolean }> {
  const client = createVonageClient(opts);
  if (opts.provider === "vonage_verify_v2" && client.verify2) {
    try {
      const status = await client.verify2.checkCode(opts.requestId, opts.code);
      if (typeof status === "string") {
        return { verified: status.toLowerCase() === "completed" };
      }
      return { verified: status.status?.toLowerCase() === "completed" };
    } catch (err) {
      log.warn("vonage_verify2_check_failed", { message: String((err as Error)?.message ?? err) });
      return { verified: false };
    }
  }

  try {
    const res = await client.verify!.check(opts.requestId, opts.code);
    return { verified: res.status === "0" };
  } catch (err) {
    log.warn("vonage_verify1_check_failed", { message: String((err as Error)?.message ?? err) });
    return { verified: false };
  }
}
