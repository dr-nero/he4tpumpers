import { Router } from "express";
import { z } from "zod";
import { researchWithTavily, type TavilyResearchOptions } from "../integrations/tavily.js";

const ResearchBodySchema = z.object({
  query: z.string().trim().min(2).max(500),
  topic: z.enum(["general", "news", "finance"]).optional(),
  searchDepth: z.enum(["basic", "advanced"]).optional(),
  maxResults: z.number().int().min(1).max(5).optional(),
  includeAnswer: z.boolean().optional(),
  includeDomains: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  excludeDomains: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
});

export function researchRoutes(defaultOpts: Partial<Omit<TavilyResearchOptions, "query">> = {}) {
  const r = Router();

  r.post("/", async (req, res) => {
    const body = ResearchBodySchema.parse(req.body);
    const result = await researchWithTavily({
      ...defaultOpts,
      ...body,
    });
    res.json(result);
  });

  return r;
}
