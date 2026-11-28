import type { ChecklistItemResult } from "../../shared/contract.types.js";
import type { ExtractedFact, LlmClient } from "./llm_client.js";

/**
 * Step 4 (Person 1): Ground extracted facts against the checklist schema (UUID itemId/partId),
 * respecting conditionalAction visibility and keeping Signature items as needs_human.
 */
export async function mapFactsToChecklist(opts: {
  checklist: Record<string, unknown>;
  facts: ExtractedFact[];
  llm: LlmClient;
  signal?: AbortSignal;
}): Promise<Record<string, ChecklistItemResult>> {
  // TODO (Person 1): Map facts to ChecklistItemResult keyed by ChecklistItem.id,
  // before deterministic conflict/flag evaluation in src/integrations/decide.ts.
  void opts.checklist;
  void opts.facts;
  void opts.llm;
  void opts.signal;

  return {};
}
