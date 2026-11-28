import { Router } from "express";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { notFound } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { log } from "../log.js";
import { buildVisitResponse } from "../visits/build.js";
import { exampleChecklist } from "../visits/checklist.js";
import { EXTRACT_TRANSCRIPT } from "../visits/jobs.js";
import { TranscriptSchema, VisitId } from "../visits/schemas.js";

// Visits. Access: any signed-in user may use any visit (TASK.md default, no owner column).
// A malformed id is treated like an unknown one: 404.
const visitIdOr404 = (raw: string) => {
  const id = VisitId.safeParse(raw);
  if (!id.success) throw notFound();
  return id.data;
};

export function visitsRoutes(db: Db) {
  const r = Router();
  const checklist = exampleChecklist;

  r.post("/", async (req, res) => {
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO visits (checklist_type, created_by) VALUES ($1, $2) RETURNING id", [checklist.type, req.user!.id]);
    log.info("visit_created", { visitId: rows[0]!.id, userId: req.user!.id });
    res.status(201).json({ visitId: rows[0]!.id });
  });

  // Saving the transcript and enqueuing its job happen in one transaction: no transcript without a job.
  r.post("/:id/transcript", async (req, res) => {
    const visitId = visitIdOr404(req.params.id);
    const transcript = TranscriptSchema.parse(req.body);
    const job = await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ v: number }>(
        "UPDATE visits SET transcript = $2, transcript_version = transcript_version + 1 WHERE id = $1 RETURNING transcript_version AS v",
        [visitId, JSON.stringify(transcript)]);
      if (!rows[0]) throw notFound();
      return enqueue(tx, EXTRACT_TRANSCRIPT, { visitId, version: rows[0].v }, { visitId });
    });
    log.info("transcript_received", { visitId, jobId: job.id, segments: transcript.segments.length });
    res.status(202).json({ visitId, jobId: job.id });
  });

  r.get("/:id", async (req, res) => {
    const out = await buildVisitResponse(db, visitIdOr404(req.params.id), checklist, [env.GEMINI_MODEL_FAST]);
    if (!out) throw notFound();
    res.json(out);
  });

  return r;
}
