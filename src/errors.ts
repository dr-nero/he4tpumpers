import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { log } from "./log.js";

// Throw HttpError anywhere in a route; the error handler turns it into {error:{code,message}}.
export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export const notFound = (what = "Not found") => new HttpError(404, "not_found", what);
export const forbidden = () => new HttpError(403, "forbidden", "Not allowed");

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: { code: "bad_input", message: "Invalid input", issues: err.issues } });
    return;
  }
  // body-parser errors: too large -> 413, broken JSON -> 400 (instead of a 500)
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: { code: "too_large", message: "Request body too large" } });
    return;
  }
  if (err?.type === "entity.parse.failed") {
    res.status(400).json({ error: { code: "bad_json", message: "Invalid JSON" } });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  log.error("unhandled_error", { path: req.path, method: req.method, message: String(err?.message ?? err) });
  res.status(500).json({ error: { code: "internal", message: "Something went wrong" } });
};
