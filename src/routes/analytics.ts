import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db.js";
import {
  estimateFlagCostEur,
  getAnalyticsSummary,
  getRecentEvalScores,
  getSafeAnalyticsSummary,
  getVisitSnapshots,
  type ClickHouseCallOptions,
} from "../integrations/clickhouse.js";
import { exampleChecklist } from "../visits/checklist.js";

const LimitQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const VisitIdParam = z.string().trim().min(1).max(128);

export function analyticsRoutes(chOpts: ClickHouseCallOptions = {}, db?: Db) {
  const r = Router();

  r.get("/summary", async (req, res) => {
    const { limit } = LimitQuery.parse(req.query);
    res.json(await getAnalyticsSummary({ ...chOpts, limit }));
  });

  r.get("/roi", async (req, res) => {
    const { limit } = LimitQuery.parse(req.query);
    const chSummary = await getSafeAnalyticsSummary({ ...chOpts, limit });

    if (!db) {
      res.json({
        ...chSummary,
        totalVisits: 0,
        completedVisits: 0,
        totalOverridesCount: 0,
        topOverriddenItems: [],
        resolvedFlagsCount: 0,
        surpriseCostPreventedEur: { minEur: 0, maxEur: 0 },
      });
      return;
    }

    const [visitCounts, totalOverrides, topOverrides, resolutions] = await Promise.all([
      db.query<{ total_visits: number; completed_visits: number }>(
        `SELECT
           count(*)::int AS total_visits,
           count(*) FILTER (
             WHERE EXISTS (SELECT 1 FROM jobs j WHERE j.visit_id = v.id)
               AND NOT EXISTS (
                 SELECT 1 FROM jobs j
                 WHERE j.visit_id = v.id AND j.status IN ('queued', 'running', 'failed')
               )
           )::int AS completed_visits
         FROM visits v`,
      ),
      db.query<{ n: number }>("SELECT count(*)::int AS n FROM overrides"),
      db.query<{ item_id: string; override_count: number }>(
        `SELECT item_id, count(*)::int AS override_count
         FROM overrides
         GROUP BY item_id
         ORDER BY override_count DESC, item_id ASC
         LIMIT 10`,
      ),
      db.query<{ flag_id: string }>("SELECT flag_id FROM flag_resolutions"),
    ]);

    let minEur = 0;
    let maxEur = 0;
    for (const row of resolutions.rows) {
      const band = estimateFlagCostEur(row.flag_id);
      minEur += band.minEur;
      maxEur += band.maxEur;
    }

    const topOverriddenItems = topOverrides.rows.map((row) => ({
      itemId: row.item_id,
      title: exampleChecklist.byId.get(row.item_id)?.title ?? row.item_id,
      overrideCount: row.override_count,
    }));

    res.json({
      ...chSummary,
      totalVisits: visitCounts.rows[0]?.total_visits ?? 0,
      completedVisits: visitCounts.rows[0]?.completed_visits ?? 0,
      totalOverridesCount: totalOverrides.rows[0]?.n ?? 0,
      topOverriddenItems,
      resolvedFlagsCount: resolutions.rows.length,
      surpriseCostPreventedEur: { minEur, maxEur },
    });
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
