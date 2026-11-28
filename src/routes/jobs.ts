import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth.js";
import type { Db } from "../db.js";
import { HttpError, notFound } from "../errors.js";
import { handlers } from "../jobs/handlers.js";
import { enqueue, getJob, listJobs, retry, stats } from "../jobs/queue.js";

// Admin view of the job queue. Features enqueue their own jobs with `enqueue(tx, ...)`.
const Id = z.string().regex(/^\d+$/);
const ListQuery = z.object({
  status: z.enum(["queued", "running", "done", "failed"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const EnqueueBody = z.object({
  kind: z.string(),
  payload: z.unknown().default({}),
  dedupeKey: z.string().max(200).optional(),
  maxAttempts: z.number().int().min(1).max(25).optional(),
  delayMs: z.number().int().min(0).max(86_400_000).optional(),
});

export function jobsRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  r.get("/stats", async (_req, res) => { res.json(await stats(db)); });

  r.get("/", async (req, res) => { res.json({ jobs: await listJobs(db, ListQuery.parse(req.query)) }); });

  r.get("/:id", async (req, res) => {
    const job = await getJob(db, Id.parse(req.params.id));
    if (!job) throw notFound();
    res.json({ job });
  });

  r.post("/", async (req, res) => {
    const { kind, payload, ...opts } = EnqueueBody.parse(req.body);
    const handler = handlers[kind];
    if (!handler) throw new HttpError(400, "unknown_kind", `No handler for ${kind}`);
    const job = await enqueue(db, kind, handler.schema.parse(payload), opts);
    res.status(201).json({ job });
  });

  r.post("/:id/retry", async (req, res) => {
    const id = Id.parse(req.params.id);
    const job = await retry(db, id);
    if (job) return void res.json({ job });
    if (!(await getJob(db, id))) throw notFound();
    throw new HttpError(409, "not_failed", "Only failed jobs can be retried");
  });

  return r;
}
