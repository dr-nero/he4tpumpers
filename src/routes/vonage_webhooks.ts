import crypto from "node:crypto";
import { Router } from "express";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { enqueue } from "../jobs/queue.js";
import { log } from "../log.js";
import { EXTRACT_MESSAGE } from "../visits/jobs.js";

/**
 * Vonage inbound webhook (WhatsApp / SMS replies from homeowners), mounted at /webhooks/vonage before /api auth.
 * Protected by a shared secret in the URL (?token=VONAGE_WEBHOOK_TOKEN); with no token configured it answers 404.
 *
 * A text reply is matched to the visit via the phone number its magic link was sent to (visit_upload_tokens.to_phone,
 * latest link wins), stored as a visit message and queued for fact extraction: the answer lands in the checklist
 * like an email would. Photos are not taken over WhatsApp: the magic link in our message is the upload path
 * (it runs the upload quality check). Always answers 200 so Vonage doesn't retry.
 */
export function vonageWebhookRoutes(db: Db, tokenOverride?: string) {
  const r = Router();

  r.post("/inbound", async (req, res) => {
    const expected = tokenOverride ?? env.VONAGE_WEBHOOK_TOKEN;
    const provided = typeof req.query.token === "string" ? req.query.token : "";
    const expectedBuf = expected ? Buffer.from(expected) : null;
    const providedBuf = Buffer.from(provided);
    const ok = !!expectedBuf && providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
    if (!ok) {
      res.status(expected ? 401 : 404).json({ error: { code: expected ? "unauthenticated" : "not_found", message: "Not available" } });
      return;
    }

    const b = (req.body ?? {}) as Record<string, unknown>;
    // Messages API: { channel, from: "4915...", message_type: "text", text: "..." }
    // Classic SMS webhook: { msisdn: "4915...", text: "..." }
    const from = String(b.from ?? b.msisdn ?? "").replace(/\D/g, "");
    const rawText = b.text;
    const text = (typeof rawText === "string" ? rawText : typeof (rawText as { body?: unknown })?.body === "string" ? (rawText as { body: string }).body : "").trim();
    const channel = String(b.channel ?? "sms");

    if (!from || !text) {
      log.info("vonage_inbound_ignored", { channel, messageType: String(b.message_type ?? ""), hasFrom: !!from });
      res.status(200).json({ ok: true, handled: false });
      return;
    }

    const { rows } = await db.query<{ visit_id: string }>(
      "SELECT visit_id FROM visit_upload_tokens WHERE to_phone = $1 ORDER BY created_at DESC LIMIT 1",
      [from],
    );
    const visitId = rows[0]?.visit_id;
    if (!visitId) {
      log.info("vonage_inbound_no_visit", { channel });
      res.status(200).json({ ok: true, handled: false });
      return;
    }

    const sourceType = channel === "whatsapp" ? "whatsapp" : "sms";
    const out = await db.transaction(async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO visit_messages (visit_id, source_type, sender, subject, body, created_by)
         SELECT $1, $2, $3, NULL, $4, created_by FROM visit_upload_tokens WHERE to_phone = $3 AND visit_id = $1 ORDER BY created_at DESC LIMIT 1
         RETURNING id`,
        [visitId, sourceType, from, text.slice(0, 20_000)],
      );
      const messageId = ins.rows[0]!.id;
      const job = await enqueue(tx, EXTRACT_MESSAGE, { messageId }, { visitId });
      return { messageId, jobId: job.id };
    });

    log.info("vonage_inbound_stored", { visitId, channel, messageId: out.messageId, jobId: out.jobId });
    res.status(200).json({ ok: true, handled: true, visitId, ...out });
  });

  // Delivery receipts: accepted and ignored.
  r.post("/status", (_req, res) => {
    res.status(200).json({ ok: true });
  });

  return r;
}
