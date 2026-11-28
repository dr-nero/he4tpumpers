import { readFile } from "node:fs/promises";
import path from "node:path";
import express, { Router } from "express";

/** Built frontend prototype (`cd frontend/prototype && npm run build`). Not in git; may not exist. */
export const PROTOTYPE_DIST = path.resolve("frontend", "prototype", "dist");

const SAFE_USER = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Serves the prototype at /app. `/app?mode=live` turns on its live backend mode by injecting the same config
 * its serve.mjs injects ({ base: "" } = this origin, so no CORS); `&user=ben` picks the seed user (default anna).
 * Without `mode=live` the scripted demo plays. A missing dist/ folder is a 404, not a startup error.
 */
export function prototypeRoutes(dist = PROTOTYPE_DIST): Router {
  const r = Router();

  r.get(["/", "/index.html"], async (req, res, next) => {
    // The page loads img/… relative to itself, so /app must become /app/.
    const url = new URL(req.originalUrl, "http://x");
    if (!url.pathname.endsWith("/") && !url.pathname.endsWith("/index.html")) return res.redirect(302, `${url.pathname}/${url.search}`);

    const html = await readFile(path.join(dist, "index.html"), "utf8").catch(() => null);
    if (html === null) return next();
    let page = html;
    if (req.query.mode === "live") {
      const user = typeof req.query.user === "string" && SAFE_USER.test(req.query.user) ? req.query.user : "anna";
      const cfg = JSON.stringify({ base: "", user }).replace(/</g, "\\u003c");
      page = html.replace("<head>", () => `<head><script>window.__SVC_API__=${cfg}</script>`);
    }
    res.set({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).send(page);
  });

  r.use(express.static(dist, { index: false }));
  return r;
}
