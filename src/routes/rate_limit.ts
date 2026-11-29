import type { RequestHandler } from "express";

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  code?: string;
  message?: string;
}

const MAX_TRACKED_KEYS = 10_000;

/**
 * In-memory per-IP + route sliding-window rate limiter (Aikido security hardening).
 * Periodically prunes expired buckets so memory stays strictly bounded.
 */
export function createRateLimiter(opts: RateLimiterOptions): RequestHandler {
  const windowMs = Math.max(1, opts.windowMs);
  const max = Math.max(0, opts.max);
  const code = opts.code ?? "rate_limited";
  const message = opts.message ?? "Too many requests, please try again later";

  const buckets = new Map<string, number[]>();
  let lastSweepAt = Date.now();

  function sweepExpired(now: number) {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets) {
      const firstActive = timestamps.findIndex((t) => t > cutoff);
      if (firstActive === -1) {
        buckets.delete(key);
      } else if (firstActive > 0) {
        buckets.set(key, timestamps.slice(firstActive));
      }
    }
    lastSweepAt = now;
  }

  return (req, res, next) => {
    const now = Date.now();
    if (now - lastSweepAt >= windowMs || buckets.size > 2000) {
      sweepExpired(now);
    }

    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const route = `${req.baseUrl ?? ""}${req.path ?? ""}` || (req.originalUrl ?? req.url ?? "").split("?")[0];
    const key = `${ip}::${route}`;
    const cutoff = now - windowMs;

    const existing = buckets.get(key);
    const active = existing ? existing.filter((t) => t > cutoff) : [];

    if (active.length >= max) {
      if (active.length > 0) {
        buckets.set(key, active);
      } else {
        buckets.delete(key);
      }
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: {
          code,
          message,
        },
      });
      return;
    }

    if (!buckets.has(key) && buckets.size >= MAX_TRACKED_KEYS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }

    active.push(now);
    buckets.set(key, active);
    next();
  };
}
