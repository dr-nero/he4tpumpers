import { readFile } from "node:fs/promises";
import path from "node:path";
import express, { Router } from "express";

/** Built Post-Interview Planner Dashboard (`cd frontend/dashboard && npm run build`). */
export const DASHBOARD_DIST = path.resolve("frontend", "dashboard", "dist");

const SAFE_USER = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Serves the Reonic Post-Interview Planner Dashboard at /dashboard.
 * Injects same-origin API config ({ base: "", user }) so the dashboard seamlessly connects to /api/visits,
 * /api/research, /api/analytics, and /api/integrations alongside built-in demo dossiers.
 */
export function dashboardRoutes(dist = DASHBOARD_DIST): Router {
  const r = Router();

  r.get(["/", "/index.html"], async (req, res, next) => {
    const url = new URL(req.originalUrl, "http://x");
    if (!url.pathname.endsWith("/") && !url.pathname.endsWith("/index.html")) {
      return res.redirect(302, `${url.pathname}/${url.search}`);
    }

    const html = await readFile(path.join(dist, "index.html"), "utf8").catch(() => null);
    if (html === null) return next();

    const user = typeof req.query.user === "string" && SAFE_USER.test(req.query.user) ? req.query.user : "anna";
    const visitId = typeof req.query.visit === "string" && SAFE_USER.test(req.query.visit) ? req.query.visit : "";
    const cfg = JSON.stringify({ base: "", user, ...(visitId ? { visitId } : {}) }).replace(/</g, "\\u003c");
    const page = html.replace("<head>", () => `<head><script>window.__REONIC_DASHBOARD__=${cfg}</script>`);
    res.set({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).send(page);
  });

  r.use(express.static(dist, { index: false }));
  return r;
}
