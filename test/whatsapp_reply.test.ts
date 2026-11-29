import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createDb, type Db } from "../src/db.js";
import { sendMissingInfoRequest } from "../src/integrations/vonage.js";

describe("Vonage WhatsApp: send with magic link, receive the homeowner's reply", () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;
  const waFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify({ message_uuid: "uuid-1" }), { status: 202 }));

  beforeAll(async () => {
    db = await createDb();
    app = createApp(db, {
      vonageWebhookToken: "s3cret",
      integrations: {
        vonage: { apiKey: "k", apiSecret: "s", fromNumber: "Reonic", channel: "whatsapp", whatsappFrom: "14157386102", fetchImpl: waFetch as unknown as typeof fetch, client: { sms: { send: async () => ({ messages: [{ status: "0" }] }) } } },
      },
    });
  });
  afterAll(async () => db.close());
  beforeEach(async () => {
    waFetch.mockClear();
    await db.query("DELETE FROM visits");
    await db.query("DELETE FROM jobs");
  });

  it("sends the magic link over WhatsApp (sandbox endpoint, from number as digits)", async () => {
    const r = await sendMissingInfoRequest({
      toPhoneNumber: "+49 151 1234567", missingSummary: "photo of the HAK", uploadUrl: "https://x.test/public/upload/abc",
      apiKey: "k", apiSecret: "s", channel: "whatsapp", whatsappFrom: "+14157386102", fetchImpl: waFetch as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ sent: true, provider: "vonage_whatsapp", messageId: "uuid-1" });
    const [url, init] = waFetch.mock.calls[0]!;
    expect(String(url)).toBe("https://messages-sandbox.nexmo.com/v1/messages");
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ channel: "whatsapp", to: "491511234567", from: "14157386102" });
    expect(body.text).toContain("https://x.test/public/upload/abc");
  });

  it("falls back to SMS when WhatsApp is rejected", async () => {
    const bad = vi.fn(async () => new Response(JSON.stringify({ title: "Forbidden", detail: "not whitelisted" }), { status: 403 }));
    const sms = vi.fn(async () => ({ messages: [{ "message-id": "sms-1", status: "0" }] }));
    const r = await sendMissingInfoRequest({
      toPhoneNumber: "491511234567", missingSummary: "x", apiKey: "k", apiSecret: "s", fromNumber: "Reonic",
      channel: "whatsapp", whatsappFrom: "14157386102", fetchImpl: bad as unknown as typeof fetch, client: { sms: { send: sms } },
    });
    expect(r.provider).toBe("vonage_sms");
    expect(sms).toHaveBeenCalledOnce();
  });

  it("stores a WhatsApp reply as a visit message and queues extraction; rejects a wrong token", async () => {
    const created = await request(app).post("/api/visits").set("x-user-id", "anna");
    const visitId = created.body.visitId as string;
    const link = await request(app).post(`/api/visits/${visitId}/upload-links`).set("x-user-id", "anna")
      .send({ requestedInfo: "photo of the HAK", toPhoneNumber: "+49 151 1234567" });
    expect(link.status).toBe(201);
    expect(link.body.sms.provider).toBe("vonage_whatsapp");

    const bad = await request(app).post("/webhooks/vonage/inbound?token=nope").send({ from: "491511234567", text: "hi", channel: "whatsapp" });
    expect(bad.status).toBe(401);

    const utf8Bad = await request(app).post("/webhooks/vonage/inbound?token=%C3%BC%C3%BC%C3%BC%C3%BC%C3%BC%C3%BC").send({ from: "491511234567", text: "hi", channel: "whatsapp" });
    expect(utf8Bad.status).toBe(401);

    const ok = await request(app).post("/webhooks/vonage/inbound?token=s3cret")
      .send({ channel: "whatsapp", message_type: "text", from: "491511234567", text: "The main fuse is 3x63A" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ handled: true, visitId });
    const msg = await db.query<{ source_type: string; body: string }>("SELECT source_type, body FROM visit_messages WHERE visit_id = $1", [visitId]);
    expect(msg.rows).toEqual([{ source_type: "whatsapp", body: "The main fuse is 3x63A" }]);
    const jobs = await db.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE kind = 'extract_message'");
    expect(jobs.rows[0]!.n).toBe(1);

    const unknown = await request(app).post("/webhooks/vonage/inbound?token=s3cret").send({ from: "4900000000", text: "who?", channel: "whatsapp" });
    expect(unknown.status).toBe(200);
    expect(unknown.body.handled).toBe(false);
  });
});
