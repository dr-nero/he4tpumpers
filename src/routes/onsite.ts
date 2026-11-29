import { readFile } from "node:fs/promises";
import path from "node:path";
import express, { Router } from "express";

/** Built Live On-Site Interview Webapp (`cd frontend/onsite && npm run build`). */
export const ONSITE_DIST = path.resolve("frontend", "onsite", "dist");

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Serves the Reonic Live On-Site Interview Webapp at /onsite.
 * Injects same-origin API config ({ base: "", user, visitId?, newVisit? }) so the mobile/tablet
 * field capture app connects seamlessly to /api/visits, /api/visits/:id/live, and SSE updates.
 */
export function onsiteRoutes(dist = ONSITE_DIST): Router {
  const r = Router();

  r.get(["/", "/index.html"], async (req, res, next) => {
    const url = new URL(req.originalUrl, "http://x");
    if (!url.pathname.endsWith("/") && !url.pathname.endsWith("/index.html")) {
      return res.redirect(302, `${url.pathname}/${url.search}`);
    }

    const html = await readFile(path.join(dist, "index.html"), "utf8").catch(() => null);
    if (html === null) return next();

    const user = typeof req.query.user === "string" && SAFE_ID.test(req.query.user) ? req.query.user : "anna";
    const visitId = typeof req.query.visit === "string" && SAFE_ID.test(req.query.visit) ? req.query.visit : "";
    const rawNew = req.query.new ?? req.query.newVisit;
    const newVisit = rawNew === "1" || rawNew === "true";
    const embed = req.query.embed === "1" || req.query.embed === "true";

    const cfg = JSON.stringify({
      base: "",
      user,
      ...(visitId ? { visitId } : {}),
      ...(newVisit ? { newVisit: true } : {}),
      ...(embed ? { embed: true } : {}),
    }).replace(/</g, "\\u003c");
    const page = html.replace("<head>", () => `<head><script>window.__REONIC_ONSITE__=${cfg}</script>`);
    res.set({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).send(page);
  });

  r.use(express.static(dist, { index: false }));
  return r;
}
