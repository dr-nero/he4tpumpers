/**
 * Shared Reonic checklist catalog extractor for non-Image fillable items
 * (Radio, Checkbox, Freetext, Signature).
 *
 * Assigns short deterministic keys (I01..IN and option keys O1..Ok) so LLMs
 * never have to reproduce 36-character Reonic UUIDs.
 */

export interface ChecklistOption {
  optionKey: string;
  partId: string;
  text: string;
  required?: boolean;
}

export interface FillableChecklistItem {
  itemKey: string;
  itemId: string;
  itemType: "Radio" | "Checkbox" | "Freetext" | "Signature";
  blockName: string;
  segmentName: string;
  title: string;
  description: string;
  required: boolean;
  options: ChecklistOption[];
  /** True when the item can realistically be observed or verified from site-visit photos. */
  visuallyObservable: boolean;
  /** True for Reonic's built-in "Photo quality check" checkbox items. */
  isPhotoQualityCheck: boolean;
}

// Keep visually observable items strictly to attributes reliably judged from a single photo
// (avoids false photo-vs-transcript conflicts on whole-property questions like property type,
// existing PV, or solar thermal that the conversation settles more reliably).
const VISUAL_ITEM_PATTERNS = [
  "tile type",
  "meter cabinet replacement",
  "hot water supplied",
  "meter number",
  "meter change needed",
  "ziegel",
  "zählerkasten",
  "warmwasser",
];

function isVisuallyObservable(itemType: string, title: string): boolean {
  if (itemType === "Signature") return false;
  const low = title.toLowerCase();
  if (low.includes("photo quality check")) return false;
  return VISUAL_ITEM_PATTERNS.some((tok) => low.includes(tok));
}

function isPhotoQualityCheckItem(itemType: string, title: string): boolean {
  return itemType === "Checkbox" && title.toLowerCase().includes("photo quality check");
}

export function extractFillableChecklistItems(
  checklist: Record<string, unknown>,
): FillableChecklistItem[] {
  const result: FillableChecklistItem[] = [];
  const blocks = Array.isArray(checklist.blocks) ? checklist.blocks : [];
  let itemIdx = 1;

  for (const block of blocks) {
    if (typeof block !== "object" || block === null) continue;
    const blockObj = block as Record<string, unknown>;
    const blockName = typeof blockObj.name === "string" ? blockObj.name : "";
    const segments = Array.isArray(blockObj.segments) ? blockObj.segments : [];

    for (const seg of segments) {
      if (typeof seg !== "object" || seg === null) continue;
      const segObj = seg as Record<string, unknown>;
      const segmentName = typeof segObj.name === "string" ? segObj.name : "";
      const items = Array.isArray(segObj.items) ? segObj.items : [];

      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const it = item as Record<string, unknown>;
        const itemType = it.type;
        if (
          itemType !== "Radio" &&
          itemType !== "Checkbox" &&
          itemType !== "Freetext" &&
          itemType !== "Signature"
        ) {
          continue;
        }
        const itemId = typeof it.id === "string" ? it.id : "";
        if (!itemId) continue;

        const title = typeof it.title === "string" ? it.title : "";
        const description = typeof it.description === "string" ? it.description : "";
        const rawParts = Array.isArray(it.parts) ? it.parts : [];
        const options: ChecklistOption[] = [];

        let optIdx = 1;
        for (const p of rawParts) {
          if (typeof p !== "object" || p === null) continue;
          const partObj = p as Record<string, unknown>;
          if (typeof partObj.id !== "string" || typeof partObj.text !== "string") continue;
          options.push({
            optionKey: `O${optIdx}`,
            partId: partObj.id,
            text: partObj.text,
            required: Boolean(partObj.required),
          });
          optIdx += 1;
        }

        const itemKey = `I${String(itemIdx).padStart(2, "0")}`;
        itemIdx += 1;

        result.push({
          itemKey,
          itemId,
          itemType,
          blockName,
          segmentName,
          title,
          description,
          required: Boolean(it.required) || options.some((o) => o.required),
          options,
          visuallyObservable: isVisuallyObservable(itemType, title),
          isPhotoQualityCheck: isPhotoQualityCheckItem(itemType, title),
        });
      }
    }
  }

  return result;
}

/** Render a compact prompt catalog of items with short I-keys and O-keys. */
export function formatItemsForPrompt(items: FillableChecklistItem[]): string {
  return items
    .map((it) => {
      const optStr =
        it.options.length > 0
          ? ` | Options: ${it.options.map((o) => `${o.optionKey}="${o.text}"`).join(", ")}`
          : " | Free text";
      return `- ${it.itemKey} [${it.segmentName}] (${it.itemType}) ${it.title}${optStr}`;
    })
    .join("\n");
}
