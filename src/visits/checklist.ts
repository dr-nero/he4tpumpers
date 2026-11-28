import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ChecklistItemResult, ChecklistItemValue } from "../../shared/contract.types.js";

// The checklist template every visit is filled against (TASK.md default: the example checklist).

type RawPart = { id: string; text?: string; title?: string; description?: string; required?: boolean };
type RawItem = { id: string; type: string; title?: string; required?: boolean; parts?: RawPart[] };
type RawChecklist = { name?: string; type: string; blocks: { segments: { items: RawItem[] }[] }[] };

export type FillableType = ChecklistItemResult["itemType"];
export type FillableItem = {
  id: string;
  type: FillableType;
  title: string;
  /** Radio/Freetext/Signature: the item's flag. Checkbox/Image: any part required. */
  required: boolean;
  parts: { id: string; label: string; description: string }[];
};
export type Checklist = { name: string | undefined; type: string; items: FillableItem[]; byId: Map<string, FillableItem> };

const FILLABLE = new Set<string>(["Radio", "Checkbox", "Image", "Freetext", "Signature"]);

export function parseChecklist(raw: RawChecklist): Checklist {
  const items: FillableItem[] = [];
  for (const block of raw.blocks)
    for (const segment of block.segments)
      for (const it of segment.items) {
        if (!FILLABLE.has(it.type)) continue;
        const parts = (it.parts ?? []).map((p) => ({ id: p.id, label: p.text ?? p.title ?? p.id, description: p.description ?? "" }));
        const required = it.type === "Checkbox" || it.type === "Image"
          ? (it.parts ?? []).some((p) => p.required)
          : Boolean(it.required);
        items.push({ id: it.id, type: it.type as FillableType, title: it.title ?? "", required, parts });
      }
  return { name: raw.name, type: raw.type, items, byId: new Map(items.map((i) => [i.id, i])) };
}

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "reonic", "checklist", "checklist.example.en.json");
/** The raw Reonic checklist JSON (the src/pipeline/ steps walk it themselves). */
export const exampleChecklistRaw = JSON.parse(readFileSync(file, "utf8")) as RawChecklist;
export const exampleChecklist: Checklist = parseChecklist(exampleChecklistRaw);

/** Empty value per type, used for items with no evidence (never an invented answer). */
export function emptyValue(type: FillableType): ChecklistItemValue {
  if (type === "Checkbox") return [];
  if (type === "Image") return {};
  return null;
}

/** Does `value` have the right shape for this item, using only its own part ids? */
export function valueFits(item: FillableItem, value: unknown): value is ChecklistItemValue {
  const partIds = new Set(item.parts.map((p) => p.id));
  switch (item.type) {
    case "Radio":
      return value === null || (typeof value === "string" && partIds.has(value));
    case "Checkbox":
      return Array.isArray(value) && value.every((v) => typeof v === "string" && partIds.has(v));
    case "Freetext":
      return value === null || (typeof value === "string" && value.length <= 4000);
    case "Image":
      return typeof value === "object" && value !== null && !Array.isArray(value) &&
        Object.entries(value).every(([k, v]) => partIds.has(k) && Array.isArray(v) && v.every((f) => typeof f === "string"));
    case "Signature":
      return value === null;
  }
}

/** Compact item list for the extraction prompt: the LLM must answer with these ids. */
export function checklistSummary(c: Checklist): string {
  return c.items
    .filter((i) => i.type !== "Signature" && i.type !== "Image")
    .map((i) => `${i.id} | ${i.type} | ${i.title}${i.parts.length ? " | " + i.parts.map((p) => `${p.id}=${p.label}`).join("; ") : ""}`)
    .join("\n");
}

/** Photo upload slots, for sorting photos into the checklist. */
export function imageSlots(c: Checklist): { itemId: string; partId: string; title: string; description: string }[] {
  return c.items.filter((i) => i.type === "Image")
    .flatMap((i) => i.parts.map((p) => ({ itemId: i.id, partId: p.id, title: `${i.title}: ${p.label}`, description: p.description })));
}
