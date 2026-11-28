import type { RequestHandler } from "express";
import type { Db } from "./db.js";
import { HttpError, forbidden } from "./errors.js";

export type User = { id: string; name: string; role: "admin" | "member" };

declare global {
  namespace Express {
    interface Request { user?: User }
  }
}

// DEV LOGIN: the user id comes from the x-user-id header and is looked up in the users table.
// Good enough for a 60-minute build. In production: a signed session cookie or a JWT from an auth service.
// Rule: everything after this middleware uses req.user, never an id from the body or URL.
export function requireUser(db: Db): RequestHandler {
  return async (req, _res, next) => {
    const id = req.header("x-user-id");
    if (!id) return next(new HttpError(401, "unauthenticated", "Missing x-user-id"));
    const { rows } = await db.query<User>("SELECT id, name, role FROM users WHERE id = $1", [id]);
    if (!rows[0]) return next(new HttpError(401, "unauthenticated", "Unknown user"));
    req.user = rows[0];
    next();
  };
}

export const requireAdmin: RequestHandler = (req, _res, next) =>
  next(req.user?.role === "admin" ? undefined : forbidden());
