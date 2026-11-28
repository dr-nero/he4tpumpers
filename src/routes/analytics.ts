import { Router } from "express";
import { z } from "zod";
import {
  getAnalyticsSummary,
  getRecentEvalScores,
  getVisitSnapshots,
  type ClickHouseCallOptions,
} from "../integrations/clickhouse.js";

const LimitQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const VisitIdParam = z.string().trim().min(1).max(128);

export function analyticsRoutes(chOpts: ClickHouseCallOptions = {}) {
  const r = Router();

  r.get("/summary", async (req, res) => {
    const { limit } = LimitQuery.parse(req.query);
    res.json(await getAnalyticsSummary({ ...chOpts, limit }));
  });

  r.get("/visits/:visitId/snapshots", async (req, res) => {
    const visitId = VisitIdParam.parse(req.params.visitId);
    const { limit } = LimitQuery.parse(req.query);
    const result = await getVisitSnapshots(visitId, { ...chOpts, limit });
    res.json({ visitId, ...result });
  });

  r.get("/evals", async (req, res) => {
    const { limit } = LimitQuery.parse(req.query);
    res.json(await getRecentEvalScores({ ...chOpts, limit }));
  });

  return r;
}
