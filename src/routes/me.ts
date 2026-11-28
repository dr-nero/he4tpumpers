import { Router } from "express";

// Example protected route: shows who the current user is. Copy this shape for new routes.
export function meRoutes() {
  const r = Router();
  r.get("/", (req, res) => { res.json({ user: req.user }); });
  return r;
}
