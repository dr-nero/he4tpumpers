import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";
import { requireUser } from "./auth.js";
import { errorHandler, notFound } from "./errors.js";
import { log } from "./log.js";
import { healthRoutes } from "./routes/health.js";
import { jobsRoutes } from "./routes/jobs.js";
import { meRoutes } from "./routes/me.js";
import { prototypeRoutes } from "./routes/prototype.js";
import { visitsRoutes } from "./routes/visits.js";

// Build the app from its dependencies, so tests can pass an in-memory database.
export function createApp(db: Db) {
  const app = express();
  app.use(express.json({ limit: "2mb" })); // transcripts

  app.use((req, res, next) => {
    const start = Date.now();
    res.on("finish", () =>
      log.info("request", { method: req.method, path: req.originalUrl.split("?")[0], status: res.statusCode, ms: Date.now() - start }),
    );
    next();
  });

  app.use(healthRoutes(db));
  app.use("/api", requireUser(db));
  app.use("/api/me", meRoutes());
  app.use("/api/jobs", jobsRoutes(db));
  app.use("/api/visits", visitsRoutes(db));
  // app.use("/api/<feature>", featureRoutes(db));   <- add new routes here

  app.use("/api", (_req, _res, next) => next(notFound()));
  app.use("/app", prototypeRoutes()); // frontend/prototype/dist, if built
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));
  app.use(errorHandler);
  return app;
}
