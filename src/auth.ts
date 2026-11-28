import crypto from "node:crypto";
import type { RequestHandler } from "express";
import type { Db } from "./db.js";
import { env } from "./env.js";
import { HttpError, forbidden } from "./errors.js";

export type User = { id: string; name: string; role: "admin" | "member" };

declare global {
  namespace Express {
    interface Request {
      user?: User;
      twoFactorVerified?: boolean;
    }
  }
}

export function hashSecretToken(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export function timingSafeHashEquals(expectedHex: string, candidateRaw: string): boolean {
  const actualBuf = Buffer.from(hashSecretToken(candidateRaw), "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function extractBearerToken(headerValue?: string): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Authentication middleware:
 * 1) Accepts a 2FA-verified session token (`Authorization: Bearer <token>` or `x-session-token`).
 * 2) When AUTH_REQUIRE_2FA is false (default in dev/test), falls back to the `x-user-id` dev header.
 * Rule: everything after this middleware uses `req.user`, never a user id from body or URL.
 */
export function requireUser(db: Db, opts: { require2fa?: boolean } = {}): RequestHandler {
  const require2fa = opts.require2fa ?? env.AUTH_REQUIRE_2FA;

  return async (req, _res, next) => {
    const bearer = extractBearerToken(req.header("authorization")) ?? req.header("x-session-token")?.trim() ?? null;
    if (bearer) {
      const tokenHash = hashSecretToken(bearer);
      const { rows } = await db.query<User & { two_factor_verified: boolean }>(
        `SELECT u.id, u.name, u.role, s.two_factor_verified
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [tokenHash],
      );
      const session = rows[0];
      if (!session) {
        return next(new HttpError(401, "unauthenticated", "Invalid or expired session token"));
      }
      if (require2fa && !session.two_factor_verified) {
        return next(new HttpError(401, "two_factor_required", "2FA verification required"));
      }
      req.user = { id: session.id, name: session.name, role: session.role };
      req.twoFactorVerified = session.two_factor_verified;
      return next();
    }

    if (require2fa) {
      return next(
        new HttpError(
          401,
          "two_factor_required",
          "2FA session required. Complete POST /api/auth/2fa/start and /api/auth/2fa/verify.",
        ),
      );
    }

    const id = req.header("x-user-id");
    if (!id) return next(new HttpError(401, "unauthenticated", "Missing x-user-id"));
    const { rows } = await db.query<User>("SELECT id, name, role FROM users WHERE id = $1", [id]);
    if (!rows[0]) return next(new HttpError(401, "unauthenticated", "Unknown user"));
    req.user = rows[0];
    req.twoFactorVerified = false;
    next();
  };
}

export const requireAdmin: RequestHandler = (req, _res, next) =>
  next(req.user?.role === "admin" ? undefined : forbidden());
