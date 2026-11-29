import { readFile } from "node:fs/promises";
import path from "node:path";
import express, { Router } from "express";
import { notFound } from "../errors.js";

/** Built Remote Video Call Webapp (`cd frontend/remote && npm run build`). */
export const REMOTE_DIST = path.resolve("frontend", "remote", "dist");

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_TOKEN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Serves the Reonic Remote Video Call Webapp at /remote.
 * - `/` and `/index.html`: consultant host mode (`window.__REONIC_REMOTE__ = { mode: "host", ... }`)
 * - `/join/:token`: homeowner guest phone mode (`window.__REONIC_REMOTE__ = { mode: "guest", base: "", token }`)
 */
export function remoteRoutes(dist = REMOTE_DIST): Router {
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

    const cfg = JSON.stringify({
      mode: "host",
      base: "",
      user,
      ...(visitId ? { visitId } : {}),
      ...(newVisit ? { newVisit: true } : {}),
    }).replace(/</g, "\\u003c");
    const page = html.replace("<head>", () => `<head><script>window.__REONIC_REMOTE__=${cfg}</script>`);
    res.set({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).send(page);
  });

  r.get("/join/:token", async (req, res, next) => {
    const token = String(req.params.token ?? "");
    if (!SAFE_TOKEN.test(token)) throw notFound();

    const html = await readFile(path.join(dist, "index.html"), "utf8").catch(() => null);
    if (html === null) return next();

    const cfg = JSON.stringify({
      mode: "guest",
      base: "",
      token,
    }).replace(/</g, "\\u003c");
    const page = html.replace("<head>", () => `<head><script>window.__REONIC_REMOTE__=${cfg}</script>`);
    res
      .set({
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      })
      .send(page);
  });

  r.use(express.static(dist, { index: false }));
  return r;
}
