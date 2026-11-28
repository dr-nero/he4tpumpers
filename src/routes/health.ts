import { Router } from "express";
import type { Db } from "../db.js";

// /health: process is up. /ready: database answers too (use this for k8s readiness).
export function healthRoutes(db: Db) {
  const r = Router();
  r.get("/health", (_req, res) => { res.json({ ok: true }); });
  r.get("/ready", async (_req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });
  return r;
}
