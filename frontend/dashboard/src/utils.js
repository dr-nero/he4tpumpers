// Shared formatting, provenance, and indexing utilities for Reonic Post-Interview Dashboard.

export const cx = (...parts) => parts.filter(Boolean).join(" ");

export function fmtTime(sec) {
  if (typeof sec !== "number" || Number.isNaN(sec)) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function fmtDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtClock(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function fmtBytes(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const HAZARD_META = {
  outdated_meter_cabinet_screw_fuses: { label: "Screw-fuse cabinet", cost: "€2,500–4,500", level: "high", reg: "VDE-AR-N 4100" },
  outdated_meter_cabinet_no_space: { label: "No APZ / meter space", cost: "€2,500–4,000", level: "high", reg: "VDE-AR-N 4100" },
  possible_asbestos_roof: { label: "Possible asbestos", cost: "€5,000–15,000+", level: "high", reg: "TRGS 519" },
  electrical_capacity_issue: { label: "Electrical capacity", cost: "€2,000–4,000", level: "high", reg: "VDE-AR-N 4100" },
  low_main_fuse_3x35a: { label: "3×35 A main fuse", cost: "€1,000–3,000", level: "medium", reg: "§ 14a EnWG" },
  oil_tank_removal_needed: { label: "Oil tank disposal", cost: "€1,500–3,500", level: "medium", reg: "AwSV" },
  existing_oil_heating_or_tank: { label: "Oil boiler / tanks", cost: "€1,500–3,500", level: "medium", reg: "AwSV" },
  existing_solar_thermal: { label: "Solar thermal on roof", cost: "Layout impact", level: "medium" },
  no_hot_water_tank_new_tank_needed: { label: "New DHW tank needed", cost: "€1,500–3,000", level: "medium" },
  neighbor_too_close_noise_risk: { label: "Neighbor < 5 m (TA Lärm)", cost: "€500–2,500", level: "medium", reg: "TA Lärm" },
  possible_heritage_listed_building: { label: "Heritage protection", cost: "Permit lead time", level: "medium", reg: "Denkmalschutz" },
  scaffolding_obstructed: { label: "Scaffolding blocked", cost: "€1,000–2,500", level: "medium" },
  damaged_roof_tiles: { label: "Damaged roof tiles", cost: "€500–2,000", level: "medium" },
  narrow_access_passage: { label: "Narrow passage", cost: "€500–2,000", level: "medium" },
  heavy_tree_shading: { label: "Tree shading", cost: "Yield / optimizers", level: "low" },
  tight_boiler_room_space: { label: "Tight boiler room", cost: "Clearance prep", level: "low" },
};

export const QUALITY_ISSUE_LABEL = {
  blurry: "Blurry focus",
  glare_reflection: "Flash glare / reflection",
  finger_or_obstruction: "Finger / obstruction",
  too_dark: "Too dark",
  overexposed: "Overexposed",
  cut_off: "Important detail cut off",
};

export const STATUS_META = {
  filled: { label: "Filled", tone: "ok" },
  missing: { label: "Missing", tone: "warn" },
  conflict: { label: "Conflict", tone: "bad" },
  needs_human: { label: "Needs signature", tone: "info" },
};

export const CATEGORY_LABEL = {
  hazard: "Safety / Hazard",
  overlooked: "Cost Risk",
  conflict: "Source Conflict",
  missing_info: "Missing Info",
  photo_quality: "Photo Quality",
  regulation: "Regulation",
};

export function valueToDisplay(itemResult, itemDef) {
  if (!itemResult) return "";
  if (itemResult.displayValue !== undefined && itemResult.displayValue !== null) {
    if (Array.isArray(itemResult.displayValue)) return itemResult.displayValue.join(", ");
    if (typeof itemResult.displayValue === "string") return itemResult.displayValue;
  }
  const v = itemResult.value;
  if (v === null || v === undefined || v === "") return "";
  const parts = itemDef?.parts || [];
  const label = (id) => parts.find((p) => p.id === id)?.label ?? id;
  if (itemResult.itemType === "Radio" && typeof v === "string") return label(v);
  if (itemResult.itemType === "Checkbox" && Array.isArray(v)) return v.map(label).join(", ");
  if (itemResult.itemType === "Image" && typeof v === "object" && !Array.isArray(v)) {
    const files = Object.values(v).flat();
    return files.length ? `${files.length} photo${files.length === 1 ? "" : "s"}` : "";
  }
  return String(v);
}

export function imageFilesOf(itemResult) {
  if (!itemResult || itemResult.itemType !== "Image") return [];
  const v = itemResult.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return [];
  return Object.values(v).flat();
}

export function speakerLabel(speaker, speakerMap) {
  if (!speaker) return "Speaker";
  return speakerMap?.[speaker] || speaker;
}

/**
 * Builds bidirectional citation indices for instant jump-to-source and reverse-citations:
 * - itemToFlags: itemId -> PlannerFlag[]
 * - photoToItems: filename -> itemId[]
 * - photoToFlags: filename -> PlannerFlag[]
 * - segmentToItems: segmentIndex -> itemId[]
 * - segmentToFlags: segmentIndex -> PlannerFlag[]
 * - itemToFacts: itemId -> AuditFactEntry[]
 * - itemToOverrides: itemId -> AuditOverrideEntry[]
 */
export function buildCitationIndex(visit, audit) {
  const itemToFlags = new Map();
  const photoToItems = new Map();
  const photoToFlags = new Map();
  const segmentToItems = new Map();
  const segmentToFlags = new Map();
  const itemToFacts = new Map();
  const itemToOverrides = new Map();
  const itemDefById = new Map();
  const itemLocationById = new Map();

  const pushUnique = (map, key, val) => {
    if (key === undefined || key === null) return;
    const arr = map.get(key) || [];
    if (!arr.includes(val)) arr.push(val);
    map.set(key, arr);
  };

  for (const blk of audit?.checklist?.blocks || []) {
    for (const seg of blk.segments || []) {
      for (const it of seg.items || []) {
        itemDefById.set(it.id, it);
        itemLocationById.set(it.id, {
          blockName: blk.name,
          blockColor: blk.backgroundColor || "#2f6bf0",
          segmentName: seg.name,
        });
      }
    }
  }

  for (const it of Object.values(visit?.items || {})) {
    for (const ev of it.evidence || []) {
      if (ev.type === "photo") pushUnique(photoToItems, ev.file, it.itemId);
      if (ev.type === "transcript") pushUnique(segmentToItems, ev.segmentIndex, it.itemId);
    }
    for (const f of imageFilesOf(it)) {
      pushUnique(photoToItems, f, it.itemId);
    }
  }

  for (const fl of visit?.flags || []) {
    for (const itemId of fl.relatedItemIds || []) pushUnique(itemToFlags, itemId, fl);
    for (const ev of fl.evidence || []) {
      if (ev.type === "photo") pushUnique(photoToFlags, ev.file, fl);
      if (ev.type === "transcript") pushUnique(segmentToFlags, ev.segmentIndex, fl);
    }
  }

  for (const f of audit?.facts || []) {
    const arr = itemToFacts.get(f.itemId) || [];
    arr.push(f);
    itemToFacts.set(f.itemId, arr);
    for (const ev of f.evidence || []) {
      if (ev.type === "photo") pushUnique(photoToItems, ev.file, f.itemId);
      if (ev.type === "transcript") pushUnique(segmentToItems, ev.segmentIndex, f.itemId);
    }
  }

  for (const o of audit?.overrides || []) {
    const arr = itemToOverrides.get(o.itemId) || [];
    arr.push(o);
    itemToOverrides.set(o.itemId, arr);
  }

  return {
    itemToFlags,
    photoToItems,
    photoToFlags,
    segmentToItems,
    segmentToFlags,
    itemToFacts,
    itemToOverrides,
    itemDefById,
    itemLocationById,
  };
}

/** Computes aggregate provenance KPIs for the Citing / Proof / Source / History focus. */
export function computeProvenanceStats(visit, audit) {
  const items = Object.values(visit?.items || {});
  const fillable = items.filter((i) => i.itemType !== "Signature");
  const filled = fillable.filter((i) => i.status === "filled" || i.status === "conflict");
  const citedFilled = filled.filter((i) => (i.evidence?.length || 0) > 0 || i.userOverridden);
  const multiSource = filled.filter((i) => {
    const types = new Set((i.evidence || []).map((e) => e.type));
    return types.size >= 2;
  });
  const humanVerified = fillable.filter((i) => i.userOverridden);
  const aiOnly = filled.filter((i) => !i.userOverridden);
  const regCitations = (visit?.flags || []).flatMap((f) => (f.evidence || []).filter((e) => e.type === "external_rule"));
  const uniqueRegs = new Map(regCitations.map((r) => [r.url, r]));
  const totalQuotes = new Set(
    [
      ...items.flatMap((i) => i.evidence || []),
      ...(visit?.flags || []).flatMap((f) => f.evidence || []),
    ]
      .filter((e) => e.type === "transcript")
      .map((e) => e.segmentIndex),
  ).size;
  const totalPhotos = Object.keys(visit?.photos || {}).length;
  const qualityIssuesCount = Object.values(visit?.photos || {}).filter((p) => !p.qualityOk).length;
  const hazardsCount = Object.values(visit?.photos || {}).reduce((acc, p) => acc + (p.hazardsDetected?.length || 0), 0);

  return {
    groundingRate: filled.length ? Math.round((citedFilled.length / filled.length) * 100) : 100,
    citedFilledCount: citedFilled.length,
    filledOrConflictCount: filled.length,
    multiSourceCount: multiSource.length,
    humanVerifiedCount: humanVerified.length,
    aiOnlyCount: aiOnly.length,
    regCitationsCount: uniqueRegs.size,
    totalQuotesCited: totalQuotes,
    totalPhotos,
    qualityIssuesCount,
    hazardsCount,
    overridesCount: (audit?.overrides || []).length,
    rawFactsCount: (audit?.facts || []).length,
  };
}

export function estimateCostExposure(flags) {
  let min = 0;
  let max = 0;
  for (const f of flags || []) {
    if (f.resolved) continue;
    const text = `${f.title} ${f.text} ${f.recommendedAction || ""}`;
    if (/asbestos/i.test(text)) {
      min += 5000;
      max += 15000;
    } else if (/meter cabinet|z[äa]hlerschrank/i.test(text)) {
      min += 3500;
      max += 4500;
    } else if (/oil tank|oil boiler/i.test(text)) {
      min += 1500;
      max += 3500;
    } else if (/3\s*[x×]\s*35\s*a|main fuse|hak/i.test(text)) {
      min += 1000;
      max += 3000;
    } else if (/hot water storage tank|no tank/i.test(text)) {
      min += 1500;
      max += 3000;
    } else if (/scaffolding/i.test(text)) {
      min += 1000;
      max += 2500;
    }
  }
  if (max === 0) return null;
  const fmt = (n) => "€" + n.toLocaleString("en-US");
  return min === max ? fmt(min) : `${fmt(min)}–${fmt(max)}`;
}

export function recomputeSummary(visit) {
  const values = Object.values(visit.items || {});
  const filledCount = values.filter((i) => i.status === "filled").length;
  const missingCount = values.filter((i) => i.status === "missing").length;
  const conflictCount = values.filter((i) => i.status === "conflict").length;
  const needsHumanCount = values.filter((i) => i.status === "needs_human").length;
  const fillableTotal = values.filter((i) => i.itemType !== "Signature").length;
  const highFlagsCount = (visit.flags || []).filter((f) => f.level === "high" && !f.resolved).length;
  return {
    readyForQuote: highFlagsCount === 0,
    completionRate: fillableTotal > 0 ? Number((filledCount / fillableTotal).toFixed(2)) : 0,
    filledCount,
    missingCount,
    conflictCount,
    needsHumanCount,
    highFlagsCount,
  };
}
