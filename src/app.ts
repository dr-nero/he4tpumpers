import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";
import { requireUser } from "./auth.js";
import { errorHandler, notFound } from "./errors.js";
import type { ClickHouseCallOptions } from "./integrations/clickhouse.js";
import type { TavilyResearchOptions } from "./integrations/tavily.js";
import type { VonageConfigOptions } from "./integrations/vonage.js";
import { log } from "./log.js";
import { analyticsRoutes } from "./routes/analytics.js";
import { authRoutes } from "./routes/auth.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { healthRoutes } from "./routes/health.js";
import { integrationsRoutes, type IntegrationsRoutesOptions } from "./routes/integrations.js";
import { jobsRoutes } from "./routes/jobs.js";
import { meRoutes } from "./routes/me.js";
import { onsiteRoutes } from "./routes/onsite.js";
import { prototypeRoutes } from "./routes/prototype.js";
import { publicUploadRoutes, visitUploadLinkRoutes } from "./routes/public_upload.js";
import { createRateLimiter } from "./routes/rate_limit.js";
import { remoteRoutes } from "./routes/remote.js";
import {
  publicRemoteCallRoutes,
  remoteSessionHostRoutes,
  visitRemoteSessionRoutes,
} from "./routes/remote_calls.js";
import { researchRoutes } from "./routes/research.js";
import { visitExportRoutes } from "./routes/visit_export.js";
import { visitSourcesRoutes } from "./routes/visit_sources.js";
import { visitsRoutes } from "./routes/visits.js";
import { vonageWebhookRoutes } from "./routes/vonage_webhooks.js";

export interface CreateAppOptions {
  auth?: {
    vonage?: VonageConfigOptions;
    require2fa?: boolean;
    rateLimitMax?: number;
    rateLimitWindowMs?: number;
  };
  authRateLimitMax?: number;
  research?: Partial<Omit<TavilyResearchOptions, "query">>;
  analytics?: ClickHouseCallOptions;
  integrations?: IntegrationsRoutesOptions;
  /** Inbound Vonage webhook secret (default: VONAGE_WEBHOOK_TOKEN). */
  vonageWebhookToken?: string;
}

// Build the app from its dependencies, so tests can pass an in-memory database and service doubles.
export function createApp(db: Db, opts: CreateAppOptions = {}) {
  const app = express();
  app.disable("x-powered-by");
  // Security headers (Aikido finding). CSP is off: the /app prototype and the upload page use inline scripts and styles.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "same-site" } }));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app.use(express.json({ limit: "2mb" })); // transcripts

  app.use((req, res, next) => {
    const start = Date.now();
    const safePath = (req.originalUrl.split("?")[0] ?? req.originalUrl).replace(
      /(\/(?:public\/remote|remote\/join)\/)[^/]+/,
      "$1[redacted]",
    );
    res.on("finish", () =>
      log.info("request", { method: req.method, path: safePath, status: res.statusCode, ms: Date.now() - start }),
    );
    next();
  });

  app.use(healthRoutes(db));
  app.use("/public/upload", publicUploadRoutes(db));
  app.use(
    "/public/remote",
    createRateLimiter({
      windowMs: 60_000,
      max: 600,
      code: "rate_limited",
      message: "Too many remote call requests, please try again later",
    }),
    publicRemoteCallRoutes(db),
  );
  app.use("/webhooks/vonage", vonageWebhookRoutes(db, opts.vonageWebhookToken));
  app.use(
    "/api/auth/2fa",
    createRateLimiter({
      windowMs: opts.auth?.rateLimitWindowMs ?? 60_000,
      max: opts.auth?.rateLimitMax ?? opts.authRateLimitMax ?? 20,
      code: "rate_limited",
      message: "Too many 2FA requests, please try again later",
    }),
  );
  app.use("/api/auth", authRoutes(db, opts.auth));
  app.use("/api", requireUser(db, { require2fa: opts.auth?.require2fa }));
  app.use("/api/me", meRoutes());
  app.use("/api/jobs", jobsRoutes(db));
  app.use("/api/visits", visitExportRoutes(db));
  app.use("/api/visits", visitsRoutes(db));
  app.use("/api/visits", visitSourcesRoutes(db));
  app.use("/api/visits", visitUploadLinkRoutes(db, opts.integrations?.vonage));
  app.use("/api/visits", visitRemoteSessionRoutes(db, opts.integrations?.vonage));
  app.use("/api/remote-sessions", remoteSessionHostRoutes(db));
  app.use("/api/research", researchRoutes(opts.research));
  app.use("/api/analytics", analyticsRoutes(opts.analytics, db));
  app.use("/api/integrations", integrationsRoutes(opts.integrations));

  app.use("/api", (_req, _res, next) => next(notFound()));
  app.use("/remote", remoteRoutes()); // frontend/remote/dist, if built
  app.use("/onsite", onsiteRoutes()); // frontend/onsite/dist, if built
  app.use("/dashboard", dashboardRoutes()); // frontend/dashboard/dist, if built
  app.use("/app", prototypeRoutes()); // frontend/prototype/dist, if built
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));
  app.use(errorHandler);
  return app;
}
