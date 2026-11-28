import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import {
  extractBearerToken,
  hashSecretToken,
  timingSafeHashEquals,
  type User,
} from "../auth.js";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { HttpError } from "../errors.js";
import {
  checkTwoFactorVerification,
  detectVonageVerifyProvider,
  startTwoFactorVerification,
  type VonageConfigOptions,
} from "../integrations/vonage.js";
import { log } from "../log.js";

const Start2faSchema = z.object({
  userId: z.string().trim().min(1).max(64),
  phoneNumber: z.string().trim().min(8).max(24).optional(),
});

const Verify2faSchema = z.object({
  challengeId: z.string().trim().min(1).max(128),
  code: z.string().trim().regex(/^\d{4,8}$/, "Verification code must be 4-8 digits"),
});

type ChallengeRow = {
  id: string;
  user_id: string;
  provider: "vonage_verify_v2" | "vonage_verify_v1" | "dev_mock";
  vonage_request_id: string | null;
  dev_code_hash: string | null;
  status: string;
  attempts: number;
  expires_at: string | Date;
};

const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_VERIFY_ATTEMPTS = 5;

export function authRoutes(
  db: Db,
  opts: { vonage?: VonageConfigOptions; require2fa?: boolean } = {},
) {
  const r = Router();
  const vonageOpts = opts.vonage ?? {};
  const require2fa = opts.require2fa ?? env.AUTH_REQUIRE_2FA;

  r.get("/status", (_req, res) => {
    res.json({
      require2fa,
      vonageVerifyProvider: detectVonageVerifyProvider(vonageOpts),
    });
  });

  r.post("/2fa/start", async (req, res) => {
    const { userId, phoneNumber } = Start2faSchema.parse(req.body);
    const { rows } = await db.query<User & { phone_e164: string | null }>(
      "SELECT id, name, role, phone_e164 FROM users WHERE id = $1",
      [userId],
    );
    const user = rows[0];
    if (!user) throw new HttpError(401, "unauthenticated", "Unknown user");

    const targetPhone = phoneNumber ?? user.phone_e164 ?? undefined;
    const challengeId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);

    const hasVonage = Boolean(vonageOpts.client) || detectVonageVerifyProvider(vonageOpts) !== "unconfigured";

    if (hasVonage) {
      if (!targetPhone) {
        throw new HttpError(400, "phone_required", "A valid E.164 phoneNumber is required for Vonage 2FA");
      }
      let started: Awaited<ReturnType<typeof startTwoFactorVerification>>;
      try {
        started = await startTwoFactorVerification({ ...vonageOpts, toPhoneNumber: targetPhone });
      } catch (err) {
        throw new HttpError(400, "invalid_phone_or_provider", String((err as Error)?.message ?? err));
      }
      if (!started.started || started.provider === "unconfigured" || !started.requestId) {
        throw new HttpError(503, "vonage_unavailable", "Vonage Verify is not configured");
      }

      await db.query(
        `INSERT INTO auth_2fa_challenges (id, user_id, provider, vonage_request_id, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [challengeId, user.id, started.provider, started.requestId, expiresAt.toISOString()],
      );

      log.info("auth_2fa_started", { userId: user.id, challengeId, provider: started.provider });
      res.status(201).json({
        challengeId,
        provider: started.provider,
        expiresAt: expiresAt.toISOString(),
      });
      return;
    }

    if (env.NODE_ENV === "production") {
      throw new HttpError(503, "vonage_unconfigured", "Vonage Verify credentials are required in production");
    }

    // Local dev / test fallback when Vonage credentials are not set
    const devCode = String(crypto.randomInt(100_000, 1_000_000));
    await db.query(
      `INSERT INTO auth_2fa_challenges (id, user_id, provider, dev_code_hash, expires_at)
       VALUES ($1, $2, 'dev_mock', $3, $4)`,
      [challengeId, user.id, hashSecretToken(devCode), expiresAt.toISOString()],
    );

    log.info("auth_2fa_started", { userId: user.id, challengeId, provider: "dev_mock" });
    res.status(201).json({
      challengeId,
      provider: "dev_mock",
      expiresAt: expiresAt.toISOString(),
      devCode,
    });
  });

  r.post("/2fa/verify", async (req, res) => {
    const { challengeId, code } = Verify2faSchema.parse(req.body);
    const { rows } = await db.query<ChallengeRow>(
      `SELECT id, user_id, provider, vonage_request_id, dev_code_hash, status, attempts, expires_at
       FROM auth_2fa_challenges WHERE id = $1`,
      [challengeId],
    );
    const challenge = rows[0];
    if (!challenge || challenge.status !== "pending") {
      throw new HttpError(401, "invalid_challenge", "2FA challenge is invalid or already used");
    }
    if (new Date(challenge.expires_at).getTime() <= Date.now()) {
      await db.query("UPDATE auth_2fa_challenges SET status = 'expired' WHERE id = $1", [challengeId]);
      throw new HttpError(401, "challenge_expired", "2FA challenge expired");
    }
    if (challenge.attempts >= MAX_VERIFY_ATTEMPTS) {
      await db.query("UPDATE auth_2fa_challenges SET status = 'failed' WHERE id = $1", [challengeId]);
      throw new HttpError(429, "too_many_attempts", "Too many verification attempts");
    }

    await db.query("UPDATE auth_2fa_challenges SET attempts = attempts + 1 WHERE id = $1", [challengeId]);

    let verified = false;
    if (challenge.provider === "dev_mock") {
      verified = Boolean(challenge.dev_code_hash && timingSafeHashEquals(challenge.dev_code_hash, code));
    } else if (challenge.vonage_request_id) {
      const check = await checkTwoFactorVerification({
        ...vonageOpts,
        provider: challenge.provider,
        requestId: challenge.vonage_request_id,
        code,
      });
      verified = check.verified;
    }

    if (!verified) {
      throw new HttpError(401, "invalid_2fa_code", "Invalid verification code");
    }

    const token = crypto.randomBytes(32).toString("base64url");
    const sessionExpiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 3600_000);

    const user = await db.transaction(async (tx) => {
      await tx.query("UPDATE auth_2fa_challenges SET status = 'verified' WHERE id = $1", [challengeId]);
      await tx.query(
        `INSERT INTO auth_sessions (token_hash, user_id, two_factor_verified, expires_at)
         VALUES ($1, $2, true, $3)`,
        [hashSecretToken(token), challenge.user_id, sessionExpiresAt.toISOString()],
      );
      const u = await tx.query<User>("SELECT id, name, role FROM users WHERE id = $1", [challenge.user_id]);
      return u.rows[0]!;
    });

    log.info("auth_2fa_verified", { userId: user.id, challengeId, provider: challenge.provider });
    res.json({
      token,
      user,
      twoFactorVerified: true,
      expiresAt: sessionExpiresAt.toISOString(),
    });
  });

  r.post("/logout", async (req, res) => {
    const bearer = extractBearerToken(req.header("authorization")) ?? req.header("x-session-token")?.trim() ?? null;
    if (bearer) {
      await db.query("DELETE FROM auth_sessions WHERE token_hash = $1", [hashSecretToken(bearer)]);
    }
    res.json({ ok: true });
  });

  return r;
}
