import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import type { ChecklistItemResult, PhotoAnalysis } from "../shared/contract.types.js";
import { decideChecklist } from "../src/integrations/decide.js";
import { evaluateOverlookedRules } from "../src/integrations/rules.js";

describe("shared JSON contract", () => {
  it("validates shared/mock_response.json against SiteVisitCopilotResponseSchema", () => {
    const raw = readFileSync(path.resolve("shared/mock_response.json"), "utf8");
    const parsed = SiteVisitCopilotResponseSchema.parse(JSON.parse(raw));
    expect(parsed.checklistType).toBe("h360Offer");
    expect(parsed.flags.length).toBeGreaterThan(0);
    expect(parsed.summary.readyForQuote).toBe(false);
  });
});

describe("decideChecklist & evaluateOverlookedRules", () => {
  it("lets user overrides win while keeping Signature items as needs_human", () => {
    const items: Record<string, ChecklistItemResult> = {
      "tile-id": {
        itemId: "tile-id",
        itemType: "Radio",
        title: "Tile type",
        value: null,
        status: "missing",
        confidence: 0,
        evidence: [],
      },
      "sig-id": {
        itemId: "sig-id",
        itemType: "Signature",
        title: "Consultant signature",
        value: null,
        status: "needs_human",
        confidence: 1,
        evidence: [],
      },
    };

    const result = decideChecklist({
      items,
      photos: {},
      overrides: { "tile-id": "frankfurt-part-id", "sig-id": "ignored" },
    });

    expect(result.items["tile-id"]?.status).toBe("filled");
    expect(result.items["tile-id"]?.userOverridden).toBe(true);
    expect(result.items["sig-id"]?.status).toBe("needs_human");
    expect(result.items["sig-id"]?.value).toBeNull();
  });

  it("sorts high-cost hazard flags before medium conflicts and low photo quality flags", () => {
    const photos: Record<string, PhotoAnalysis> = {
      "roof.jpg": {
        file: "roof.jpg",
        qualityOk: false,
        qualityIssues: ["glare_reflection"],
        assignedItemId: "roof-slot",
        assignedPartId: "roof-part",
        detectedCategory: "roof",
        observations: ["Corrugated fibre-cement panels"],
        hazardsDetected: ["possible_asbestos_roof"],
        confidence: 0.9,
      },
    };
    const items: Record<string, ChecklistItemResult> = {
      "hot-water": {
        itemId: "hot-water",
        itemType: "Checkbox",
        title: "How is hot water supplied?",
        value: ["tank"],
        status: "conflict",
        confidence: 0.85,
        evidence: [],
      },
    };

    const flags = evaluateOverlookedRules({ items, photos, facts: [] });
    expect(flags.map((f) => f.level)).toEqual(["high", "medium", "low"]);
  });
});
