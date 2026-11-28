import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createDb, type Db } from "../src/db.js";
import {
  checkTwoFactorVerification,
  sendMissingInfoRequest,
  startTwoFactorVerification,
  type VonageClientLike,
} from "../src/integrations/vonage.js";

describe("Vonage integration (SMS follow-up + 2FA login)", () => {
  it("returns dry-run SMS preview when unconfigured and sends via SDK when configured", async () => {
    const dryRun = await sendMissingInfoRequest({
      toPhoneNumber: "+49 170 1234567",
      missingSummary: "closed house connection box (HAK) photo",
      apiKey: "",
      apiSecret: "",
      fromNumber: "",
    });
    expect(dryRun.sent).toBe(false);
    expect(dryRun.provider).toBe("unconfigured");
    expect(dryRun.previewText).toContain("house connection box (HAK)");

    const smsSend = vi.fn(async () => ({
      messages: [{ "message-id": "msg-hak-001", status: "0" }],
    }));
    const client: VonageClientLike = { sms: { send: smsSend } };

    const sent = await sendMissingInfoRequest({
      toPhoneNumber: "+491701234567",
      missingSummary: "photo of the house connection box (HAK)",
      uploadUrl: "https://demo.he4tpumpers.example/upload/v1",
      fromNumber: "Reonic",
      client,
    });
    expect(sent.sent).toBe(true);
    expect(sent.provider).toBe("vonage_sms");
    expect(sent.messageId).toBe("msg-hak-001");
    expect(smsSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "491701234567", from: "Reonic" }),
    );
  });

  it("supports Verify v2 start + check with injected Vonage SDK client", async () => {
    const client: VonageClientLike = {
      verify2: {
        newRequest: vi.fn(async () => ({ requestId: "req-v2-123" })),
        checkCode: vi.fn(async (_id, code) => (code === "654321" ? "completed" : "failed")),
      },
    };

    const started = await startTwoFactorVerification({ toPhoneNumber: "+491701234567", client });
    expect(started).toEqual({ started: true, provider: "vonage_verify_v2", requestId: "req-v2-123" });

    expect(
      await checkTwoFactorVerification({ provider: "vonage_verify_v2", requestId: "req-v2-123", code: "654321", client }),
    ).toEqual({ verified: true });
    expect(
      await checkTwoFactorVerification({ provider: "vonage_verify_v2", requestId: "req-v2-123", code: "000000", client }),
    ).toEqual({ verified: false });
  });

  describe("Webapp 2FA login & SMS routes", () => {
    let db: Db;
    beforeAll(async () => { db = await createDb(); });
    afterAll(async () => { await db.close(); });

    it("enforces 2FA session tokens when AUTH_REQUIRE_2FA is enabled and unlocks /api/me after Vonage Verify", async () => {
      const client: VonageClientLike = {
        verify2: {
          newRequest: vi.fn(async () => ({ requestId: "req-login-1" })),
          checkCode: vi.fn(async (_id, code) => (code === "123456" ? "completed" : "failed")),
        },
        sms: {
          send: vi.fn(async () => ({ messages: [{ "message-id": "sms-99", status: "0" }] })),
        },
      };

      const app = createApp(db, {
        auth: { vonage: { client }, require2fa: true },
        integrations: { vonage: { client, fromNumber: "Reonic" } },
      });

      // Raw x-user-id header is blocked when require2fa is true
      const blocked = await request(app).get("/api/me").set("x-user-id", "anna");
      expect(blocked.status).toBe(401);
      expect(blocked.body.error.code).toBe("two_factor_required");

      // Start Vonage 2FA
      const start = await request(app)
        .post("/api/auth/2fa/start")
        .send({ userId: "anna", phoneNumber: "+491701234567" });
      expect(start.status).toBe(201);
      expect(start.body.provider).toBe("vonage_verify_v2");

      // Wrong code fails
      const badCode = await request(app)
        .post("/api/auth/2fa/verify")
        .send({ challengeId: start.body.challengeId, code: "999999" });
      expect(badCode.status).toBe(401);

      // Correct code returns Bearer token
      const verified = await request(app)
        .post("/api/auth/2fa/verify")
        .send({ challengeId: start.body.challengeId, code: "123456" });
      expect(verified.status).toBe(200);
      expect(verified.body.twoFactorVerified).toBe(true);
      const token = verified.body.token as string;

      // Authenticated access works with Bearer token
      const me = await request(app).get("/api/me").set("authorization", `Bearer ${token}`);
      expect(me.status).toBe(200);
      expect(me.body.user).toEqual({ id: "anna", name: "Anna", role: "member" });

      // Homeowner missing-info SMS endpoint works with the 2FA session
      const smsRes = await request(app)
        .post("/api/integrations/vonage/missing-info")
        .set("authorization", `Bearer ${token}`)
        .send({
          toPhoneNumber: "+491709998888",
          missingSummary: "House connection box (HAK) photo",
          visitId: "visit-1",
        });
      expect(smsRes.status).toBe(201);
      expect(smsRes.body.sent).toBe(true);
      expect(smsRes.body.messageId).toBe("sms-99");

      // Logout invalidates the session token
      await request(app).post("/api/auth/logout").set("authorization", `Bearer ${token}`);
      const afterLogout = await request(app).get("/api/me").set("authorization", `Bearer ${token}`);
      expect(afterLogout.status).toBe(401);
    });

    it("supports dev_mock 2FA flow when Vonage credentials are not set", async () => {
      const app = createApp(db, { auth: { require2fa: true } });
      const start = await request(app).post("/api/auth/2fa/start").send({ userId: "ben" });
      expect(start.status).toBe(201);
      expect(start.body.provider).toBe("dev_mock");
      expect(start.body.devCode).toMatch(/^\d{6}$/);

      const verify = await request(app)
        .post("/api/auth/2fa/verify")
        .send({ challengeId: start.body.challengeId, code: start.body.devCode });
      expect(verify.status).toBe(200);
      expect(verify.body.user.id).toBe("ben");
    });
  });
});
