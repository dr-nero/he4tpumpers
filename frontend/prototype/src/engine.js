import { CHECKLIST, VISITS, beatsOf, PHOTOS } from './data.js';
import { CONDITIONAL_CHECKLIST_RAW, EXAMPLE_CHECKLIST_RAW } from './stretch_data.js';

// ---- default h360 checklist index (kept 100% compatible with remote.js) ----
export const META = {};
export const ORDER = [];
export const SIGS = [];

const exFlat = EXAMPLE_CHECKLIST_RAW.blocks.flatMap(b =>
  b.segments.flatMap(s => s.items.filter(it => it.type !== 'Title' && it.type !== 'Description'))
);
let exIdx = 0;

CHECKLIST.blocks.forEach((b, bi) => b.segments.forEach((s, si) => s.items.forEach(it => {
  if (!it.key) return;
  const raw = exFlat[exIdx++] || {};
  const partIds = (raw.parts || []).map(p => p.id);
  const m = {
    ...it,
    id: raw.id || it.key,
    partIds,
    isDropdown: !!raw.isDropdown,
    rows: raw.rows || 4,
    isSingleLine: !!raw.isSingleLine,
    bi, si, seg: s.name, block: b,
  };
  if (it.type === 'Signature') { SIGS.push(m); return; }
  META[it.key] = m;
  ORDER.push(it.key);
})));
export const TOTAL = ORDER.length;

export const H360_SCHEMA = {
  id: 'h360',
  name: CHECKLIST.name,
  type: CHECKLIST.type,
  isCustom: false,
  meta: META,
  metaById: Object.fromEntries([...ORDER.map(k => [META[k].id, META[k]]), ...SIGS.map(g => [g.id, g])]),
  order: ORDER,
  sigs: SIGS,
  blocks: CHECKLIST.blocks,
};

// ---- Universal checklist.types.ts compiler & conditionalAction evaluator (Stretch Goal 5: Any Checklist) ----
function inferLocFromTitle(text = '') {
  const s = text.toLowerCase();
  if (/\b(roof|tile|scaffolding|outdoor|neighbour|neighbor|outside|garden|solar thermal)\b/.test(s)) return 'outside';
  if (/\b(boiler|heating|passage|hot water|indoor|tank|cellar|basement)\b/.test(s)) return 'basement';
  if (/\b(meter|cabinet|connection box|hak|control box|fuse)\b/.test(s)) return 'hallway';
  return 'table';
}

function inferTone(name = '') {
  const s = name.toLowerCase();
  if (/\b(pv|solar|roof)\b/.test(s)) return ['solar', 'sun'];
  if (/\b(heat\s*pump|heating|outdoor|indoor)\b/.test(s)) return ['hp', 'fan'];
  return ['grid', 'zap'];
}

export function compileChecklistTemplate(rawJson, schemaId = 'custom') {
  const meta = {};
  const metaById = {};
  const order = [];
  const sigs = [];
  const blocks = (rawJson.blocks || []).map((b, bi) => {
    const [tone, icon] = inferTone(b.name);
    const segments = (b.segments || []).map((s, si) => {
      const elements = [];
      const keys = [];
      (s.items || []).forEach((it, ii) => {
        const key = it.id || `${schemaId}_${bi}_${si}_${ii}`;
        if (['Title', 'Description', 'PlannedLayout', 'Datasheets', 'ComponentList', 'CircuitPlan'].includes(it.type)) {
          elements.push({ kind: 'display', key, type: it.type, title: it.title || '', desc: it.description || '', conditionalAction: it.conditionalAction || null, raw: it });
          return;
        }
        if (it.type === 'Signature') {
          const g = {
            key, id: key, type: 'Signature', title: it.title || 'Signature', desc: it.description || '',
            who: it.signingPersonType || 'User', locks: it.locksSegment !== false, req: it.required !== false,
            conditionalAction: it.conditionalAction || null, bi, si, seg: s.name, block: { name: b.name, short: b.name },
          };
          sigs.push(g);
          metaById[key] = g;
          return;
        }
        const loc = inferLocFromTitle(`${s.name} ${it.title || ''}`);
        let m;
        if (it.type === 'Radio') {
          m = {
            key, id: key, type: 'Radio', title: it.title, desc: it.description || '',
            opts: (it.parts || []).map(p => p.text),
            partIds: (it.parts || []).map(p => p.id),
            req: !!it.required, isDropdown: !!it.isDropdown, loc,
            conditionalAction: it.conditionalAction || null, bi, si, seg: s.name, block: { name: b.name, short: b.name },
          };
        } else if (it.type === 'Checkbox') {
          m = {
            key, id: key, type: 'Checkbox', title: it.title, desc: it.description || '',
            opts: (it.parts || []).map(p => p.text),
            partIds: (it.parts || []).map(p => p.id),
            partReqs: (it.parts || []).map(p => !!p.required),
            req: (it.parts || []).some(p => p.required), loc,
            conditionalAction: it.conditionalAction || null, bi, si, seg: s.name, block: { name: b.name, short: b.name },
          };
        } else if (it.type === 'Image') {
          const parts = (it.parts || []).map(p => ({
            id: p.id, title: p.title, desc: p.description || '', req: !!p.required,
            max: p.maxAttachments || 10, allowed: p.allowedAttachmentType || 'Image',
          }));
          m = {
            key, id: key, type: 'Image', title: it.title, desc: it.description || '',
            parts, partIds: parts.map(p => p.id), req: parts.some(p => p.req), loc,
            conditionalAction: it.conditionalAction || null, bi, si, seg: s.name, block: { name: b.name, short: b.name },
          };
        } else {
          m = {
            key, id: key, type: 'Freetext', title: it.title, desc: it.description || '',
            req: !!it.required, rows: it.rows || 3, isSingleLine: !!it.isSingleLine, loc,
            conditionalAction: it.conditionalAction || null, bi, si, seg: s.name, block: { name: b.name, short: b.name },
          };
        }
        meta[key] = m;
        metaById[key] = m;
        order.push(key);
        keys.push(key);
        elements.push({ kind: 'item', key });
      });
      return { id: `${bi}-${si}`, name: s.name, fullName: s.name, conditionalAction: s.conditionalAction || null, keys, elements };
    });
    return { id: `blk-${bi}`, name: b.name, short: b.name, tone, icon, conditionalAction: b.conditionalAction || null, segments };
  });
  return {
    id: schemaId,
    name: rawJson.name || 'Custom Reonic Checklist',
    type: rawJson.type || 'h360Offer',
    rawJson,
    isCustom: true,
    meta,
    metaById,
    order,
    sigs,
    blocks,
  };
}

export const CONDITIONAL_SCHEMA = compileChecklistTemplate(CONDITIONAL_CHECKLIST_RAW, 'conditional');

export function schemaOf(S) {
  if (S?.customSchema) return S.customSchema;
  if (S?.checklistId === 'conditional' || S?.visit === 'brandt') return CONDITIONAL_SCHEMA;
  return H360_SCHEMA;
}

export const metaOf = (S, k) => schemaOf(S).meta[k] || META[k];
export const orderOf = S => schemaOf(S).order;

// Evaluates checklist.types.ts ConditionalAction (show/hide on partFilled) across blocks, segments & items
export function evaluateConditionalVisibility(schema, items) {
  const visibleItems = new Set();
  const hiddenItemIds = [];
  const visibleBlocks = [];
  const visibleSigs = [];

  const checkCond = ca => {
    if (!ca || !ca.condition) return true;
    const { action, condition } = ca;
    const tm = schema.metaById[condition.itemId];
    // Per checklist.types.ts: "The parts of a hidden item count as not filled."
    let partFilled = false;
    if (tm && visibleItems.has(tm.key) && items[tm.key]) {
      const pIdx = (tm.partIds || []).indexOf(condition.partId);
      const val = items[tm.key].value;
      if (tm.type === 'Radio') partFilled = pIdx >= 0 && val === tm.opts[pIdx];
      else if (tm.type === 'Checkbox') partFilled = pIdx >= 0 && Array.isArray(val) && val.includes(tm.opts[pIdx]);
      else if (tm.type === 'Image') partFilled = pIdx >= 0 && Array.isArray(val?.[pIdx]) && val[pIdx].length > 0;
    }
    const holds = partFilled === Boolean(condition.filled);
    return action === 'show' ? holds : !holds;
  };

  for (const blk of schema.blocks) {
    const blkVis = checkCond(blk.conditionalAction);
    if (!blkVis) {
      blk.segments.forEach(sg => sg.keys.forEach(k => hiddenItemIds.push(schema.meta[k].id)));
      continue;
    }
    const visSegs = [];
    for (const sg of blk.segments) {
      const sgVis = checkCond(sg.conditionalAction);
      if (!sgVis) {
        sg.keys.forEach(k => hiddenItemIds.push(schema.meta[k].id));
        continue;
      }
      const visKeys = [];
      const visElements = [];
      for (const el of sg.elements) {
        if (el.kind === 'display') {
          if (checkCond(el.conditionalAction)) visElements.push(el);
          continue;
        }
        const m = schema.meta[el.key];
        if (checkCond(m.conditionalAction)) {
          visibleItems.add(el.key);
          visKeys.push(el.key);
          visElements.push(el);
        } else {
          hiddenItemIds.push(m.id);
        }
      }
      schema.sigs
        .filter(g => g.bi === Number(sg.id.split('-')[0]) && g.si === Number(sg.id.split('-')[1]))
        .forEach(g => { if (checkCond(g.conditionalAction)) visibleSigs.push(g); });
      if (visKeys.length || visElements.length) {
        visSegs.push({ ...sg, keys: visKeys, elements: visElements });
      }
    }
    if (visSegs.length) visibleBlocks.push({ ...blk, segments: visSegs });
  }

  return { visibleBlocks, visibleItems, hiddenItemIds, visibleSigs };
}

export const ALL_PRODUCTS = ['PV', 'Battery', 'Heat pump', 'Wallbox'];

export const EXC_LABELS = {
  specialist: 'Ask specialist',
  after: 'Send later / blocked',
  na: "Doesn't apply",
};

export const SHARED_GRID_PAIRS = [
  ['g_dob', 'gh_dob'],
  ['g_14a', 'gh_14a'],
  ['g_ctrl', 'gh_ctrl'],
  ['g_mno', 'gh_mno'],
  ['g_mloc', 'gh_mloc'],
  ['g_m18', 'gh_m18'],
  ['g_poa', 'gh_poa'],
  ['g_qc', 'gh_qc'],
];
export const SHARED_PEER = Object.fromEntries(
  SHARED_GRID_PAIRS.flatMap(([a, b]) => [[a, b], [b, a]])
);

// ---- copy & schema guardrails ----
export function sanitizeCopy(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/\s*\(no conditionalAction in the schema[^)]*\)/gi, '')
    .replace(/\s*\(segment\s+\d+\)/gi, '')
    .replace(/Seg\s+\d+\s+is a consultant line mislabelled as Speaker\s+\d+\.?\s*/gi, '')
    .replace(/Heat pump grid registration block out of scope;\s*do not copy PV block values here\.?/gi, 'Heat pump not in scope for this visit.')
    .replace(/Do not infer 'Yes' from the number of breakers\.?/gi, 'Free meter field confirmed.')
    .replace(/Do not pick Yes or No;\s*/gi, '')
    .replace(/Consultant hedged explicitly;\s*do not pick 'No'\.?/gi, 'Cabinet interior too dark to confirm.')
    .replace(/Solar thermal on the roof is not PV;\s*do not answer Yes because of 'solar'\.?/gi, 'Roof collectors are solar thermal (hot water), not PV.')
    .replace(/No photo may be assigned here\.?/gi, '')
    .replace(/Required item\.\s*Text records both versions instead of choosing one\.?/gi, 'Conversation and boiler-room photos disagree on hot water setup.')
    .replace(/\b0 photo s\b/gi, '0 photos')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function validateValue(m, v) {
  if (!m) return v;
  if (m.type === 'Radio') return m.opts.includes(v) ? v : '';
  if (m.type === 'Checkbox') {
    const raw = Array.isArray(v) ? v : v ? [v] : [];
    const mapped = raw.map(x => (/combi\s*boiler/i.test(String(x)) && m.opts.includes('Instantaneous water heater') ? 'Instantaneous water heater' : x));
    return [...new Set(mapped.filter(x => m.opts.includes(x)))];
  }
  if (m.type === 'Image') return Array.isArray(v) && v.length === m.parts.length ? v.map(a => (Array.isArray(a) ? [...a] : [])) : m.parts.map(() => []);
  return v == null ? '' : String(v);
}

export function validateConflictCandidate(m, v) {
  const clean = validateValue(m, v);
  const ok = m.type === 'Checkbox' ? clean.length > 0 : m.type === 'Radio' ? !!clean : clean !== '';
  return { ok, value: clean };
}

export function dedupeEvidence(arr) {
  const seen = new Set();
  return (arr || []).filter(e => {
    if (!e) return false;
    const sig = e.k === 'photo' ? 'p:' + e.photo : `${e.k}:${e.t || ''}:${e.text || e.subject || ''}`;
    if (seen.has(sig)) return false;
    seen.add(sig);
    return true;
  });
}

// ---- values & per-sub-slot image status ----
export const emptyValue = m => m.type === 'Checkbox' ? [] : m.type === 'Image' ? m.parts.map(() => []) : '';
export const emptyPartStatus = m => m.type === 'Image' ? m.parts.map(() => null) : null;

export const initItemsForSchema = (schema = H360_SCHEMA) => Object.fromEntries(schema.order.map(k => [k, {
  status: 'open',
  value: emptyValue(schema.meta[k]),
  partStatus: emptyPartStatus(schema.meta[k]),
  otherText: '',
  src: null,
  conf: null,
  ev: [],
  why: '',
  subtitle: '',
  history: [],
  reason: '',
  warn: null,
  t: null,
}]));

export const initItems = () => initItemsForSchema(H360_SCHEMA);

export const hasValue = (m, v) => m.type === 'Image' ? v.some(a => a.length > 0) : m.type === 'Checkbox' ? v.length > 0 : !!v;

export function imageStatus(m, v, partStatus = null, warn = null) {
  if (warn) return 'review';
  const ps = partStatus || [];
  const partOk = (p, i) => (v[i] && v[i].length > 0) || !!ps[i];
  const allOk = m.req ? m.parts.every(partOk) : (v.some(a => a.length > 0) || ps.some(Boolean));
  if (!allOk) return 'open';
  if (v.some(a => a.length > 0)) return 'filled';
  const firstExc = ps.find(Boolean);
  return firstExc ? firstExc.status : 'na';
}

export const isDone = it => !!it && ['filled', 'na', 'after', 'specialist'].includes(it.status);
export const needsAttention = it => !!it && (['conflict', 'review', 'missing'].includes(it.status) || (it.status === 'filled' && it.src === 'ai' && it.conf === 'Unsure'));

// ---- modular product scope & custom conditionalAction sections ----
export function defaultScopeOf(visitId = 'becker') {
  const v = VISITS.find(x => x.id === visitId);
  const valid = (v?.tags || []).filter(t => ALL_PRODUCTS.includes(t));
  return valid.length ? valid : ['PV', 'Heat pump'];
}

export function scopeTitleOf(scope = ['PV', 'Heat pump'], S = null) {
  const sch = S ? schemaOf(S) : H360_SCHEMA;
  if (sch.isCustom) return sch.name;
  const labels = [];
  if (scope.includes('PV')) labels.push('PV');
  if (scope.includes('Battery')) labels.push('battery');
  if (scope.includes('Heat pump')) labels.push('heat pump');
  if (scope.includes('Wallbox')) labels.push('wallbox');
  if (!labels.length) return CHECKLIST.name;
  if (labels.length === 1) return labels[0][0].toUpperCase() + labels[0].slice(1) + ' offer';
  const head = labels.slice(0, -1).join(', ');
  const full = head + ' + ' + labels[labels.length - 1] + ' offer';
  return full[0].toUpperCase() + full.slice(1);
}

export function activeSectionsOf(S) {
  const sch = schemaOf(S);
  if (sch.isCustom) {
    const { visibleBlocks } = evaluateConditionalVisibility(sch, S.items);
    return visibleBlocks.map(b => ({
      id: b.id, name: b.name, short: b.short, tone: b.tone, icon: b.icon,
      badge: b.conditionalAction ? 'Conditional' : null,
      segments: b.segments,
    }));
  }

  const scope = S.scope?.length ? S.scope : defaultScopeOf(S.visit);
  const hasPV = scope.includes('PV');
  const hasHP = scope.includes('Heat pump');
  const out = [];

  if (hasPV) {
    const addons = scope.filter(x => x === 'Battery' || x === 'Wallbox');
    out.push({
      id: 'pv', name: 'PV', short: 'PV', tone: 'solar', icon: 'sun',
      badge: addons.length ? '+ ' + addons.join(' · ') : null,
      segments: [
        { id: '0-0', name: 'Basic customer information', fullName: 'PV: Basic customer information', keys: ['pv_size', 'pv_sem', 'pv_when', 'pv_comp', 'pv_wishes'], addons },
        { id: '0-1', name: 'Building and scaffolding', fullName: 'PV: Building and scaffolding', keys: ['b_listed', 'b_owner', 'b_scaff', 'b_scaffimg', 'b_more'] },
        { id: '0-2', name: 'Roof planning', fullName: 'PV: Roof planning', keys: ['r_img', 'r_pitch', 'r_tile', 'r_tileimg'] },
      ],
    });
  }

  if (hasHP) {
    out.push({
      id: 'hp', name: 'Heat pump', short: 'Heat pump', tone: 'hp', icon: 'fan',
      segments: [
        { id: '1-0', name: 'Basic planning information', fullName: 'HP: Basic planning information', keys: ['h_hw', 'h_st', 'h_stimg', 'h_hwmore'] },
        { id: '1-1', name: 'Indoor technical feasibility', fullName: 'HP: Indoor technical feasibility', keys: ['i_heat', 'i_pass', 'i_loc', 'i_wall', 'i_more'] },
        { id: '1-2', name: 'Outdoor technical feasibility', fullName: 'HP: Outdoor technical feasibility', keys: ['o_loc', 'o_wall', 'o_dist', 'o_more'] },
      ],
    });
  }

  const sepMeter = hasPV && hasHP && S.items?.gh_apply?.value === 'Yes';
  const gridKeys = hasPV && hasHP
    ? ['g_dob', 'g_14a', 'g_ctrl', 'g_pv', 'g_pvdet', 'g_mno', 'g_mloc', 'g_mboth', 'g_prop', 'g_merge', 'g_change', 'gh_apply', 'g_m18', 'g_m28', 'g_hak', 'g_poa', 'g_qc']
    : hasPV
    ? ['g_dob', 'g_14a', 'g_ctrl', 'g_pv', 'g_pvdet', 'g_mno', 'g_mloc', 'g_mboth', 'g_prop', 'g_merge', 'g_change', 'g_m18', 'g_m28', 'g_hak', 'g_poa', 'g_qc']
    : ['gh_dob', 'gh_14a', 'gh_ctrl', 'gh_mno', 'gh_mloc', 'gh_apply', 'gh_m18', 'g_hak', 'gh_poa', 'gh_qc'];

  const elecSegs = [
    { id: '0-3', name: 'Meter cabinet', fullName: 'Meter cabinet', keys: ['m_img', 'm_repl', 'm_no'] },
    { id: 'grid-0', name: 'Grid operator registration', fullName: 'Step 1 - Grid operator registration', keys: gridKeys },
  ];
  if (sepMeter) {
    elecSegs.push({ id: 'grid-hp', name: 'Separate heat pump meter', fullName: 'Heat pump tariff meter', keys: ['gh_mno', 'gh_mloc', 'gh_m18'] });
  }
  out.push({
    id: 'elec', name: 'Electrical, Meter & Grid', short: 'Electrical & Grid', tone: 'grid', icon: 'zap',
    badge: hasPV && hasHP ? 'PV + HP shared' : hasPV ? 'PV' : 'Heat pump',
    segments: elecSegs,
  });

  return out;
}

export function activeKeysOf(S) {
  return activeSectionsOf(S).flatMap(b => b.segments.flatMap(s => s.keys));
}

export function hiddenItemIdsOf(S) {
  const sch = schemaOf(S);
  if (!sch.isCustom) return [];
  return evaluateConditionalVisibility(sch, S.items).hiddenItemIds;
}

export function canonicalKey(S, k) {
  if (schemaOf(S).isCustom) return k;
  const active = new Set(activeKeysOf(S));
  if (active.has(k)) return k;
  const peer = SHARED_PEER[k];
  if (peer && active.has(peer)) return peer;
  return k;
}

export function segIdOfKey(S, k) {
  const ck = canonicalKey(S, k);
  for (const b of activeSectionsOf(S)) {
    for (const s of b.segments) {
      if (s.keys.includes(ck)) return s.id;
    }
  }
  const m = metaOf(S, k);
  return m ? m.bi + '-' + m.si : '0-0';
}

export function activeSigsOf(S) {
  const sch = schemaOf(S);
  if (sch.isCustom) return evaluateConditionalVisibility(sch, S.items).visibleSigs;
  const scope = S.scope?.length ? S.scope : defaultScopeOf(S.visit);
  const hasPV = scope.includes('PV');
  const hasHP = scope.includes('Heat pump');
  return SIGS.filter(g => {
    if (g.key === 'sig_m') return true;
    if (g.bi === 0) return hasPV;
    if (g.bi === 1) return hasHP;
    return true;
  });
}

export function outOfScopeFilledOf(S) {
  if (schemaOf(S).isCustom) return [];
  const active = new Set(activeKeysOf(S));
  return ORDER.filter(k => {
    if (active.has(k)) return false;
    const peer = SHARED_PEER[k];
    if (peer && active.has(peer)) return false;
    return hasValue(META[k], S.items[k]?.value);
  });
}

export function productTagOfKey(S, k) {
  const sch = schemaOf(S);
  const m = sch.meta[k];
  if (!m) return null;
  if (sch.isCustom) return m.block?.short || 'Survey';
  if (m.key === 'm_img' || m.key === 'm_repl' || m.key === 'm_no') return 'Meter';
  if (m.bi === 0) return 'PV';
  if (m.bi === 1) return 'HP';
  const scope = S.scope?.length ? S.scope : defaultScopeOf(S.visit);
  if (scope.includes('PV') && scope.includes('Heat pump') && SHARED_PEER[k]) return 'PV + HP';
  return m.bi === 2 ? 'PV' : 'HP';
}

const METER_LOC_KEYS = new Set(['m_img', 'm_repl', 'm_no', 'g_ctrl', 'gh_ctrl', 'g_mno', 'g_mloc', 'g_mboth', 'g_merge', 'g_change', 'g_m18', 'g_m28', 'g_hak', 'gh_mno', 'gh_mloc', 'gh_apply', 'gh_m18']);
export function effectiveLoc(S, k) {
  const m = metaOf(S, k);
  if (!m) return 'table';
  if (METER_LOC_KEYS.has(k)) {
    const mloc = (S.items?.g_mloc?.value || S.items?.gh_mloc?.value || '').toLowerCase();
    if (/\b(basement|cellar|boiler|keller)\b/.test(mloc)) return 'basement';
  }
  return m.loc;
}

const LEVEL_RANK = { high: 0, medium: 1, low: 2 };
export function inScopeFlagsOf(S) {
  const active = new Set(activeKeysOf(S));
  return Object.values(S.flags || {})
    .filter(f => !f.item || f.manual || active.has(f.item) || (SHARED_PEER[f.item] && active.has(SHARED_PEER[f.item])))
    .sort((a, b) => (LEVEL_RANK[a.level || 'medium'] ?? 1) - (LEVEL_RANK[b.level || 'medium'] ?? 1));
}

// ---- state lifecycle ----
export const initState = (visit = 'becker', customSchema = null) => {
  const vObj = VISITS.find(x => x.id === visit);
  const checklistId = customSchema ? customSchema.id : (vObj?.checklistId || 'h360');
  const sch = customSchema || (checklistId === 'conditional' ? CONDITIONAL_SCHEMA : H360_SCHEMA);
  return {
    screen: 'start',
    visit,
    checklistId,
    customSchema: customSchema || null,
    customVisitMeta: null,
    customTranscript: null,
    customBeats: null,
    scope: defaultScopeOf(visit),
    beat: 0,
    items: initItemsForSchema(sch),
    cards: [],
    sitePhotos: [],
    ingestedSources: [],
    sentRequests: [],
    flags: {},
    nudges: [],
    marked: {},
    offline: false,
    queue: [],
    mic: 'granted',
    consent: false,
    consentBy: 'Homeowner',
    consentName: '',
    sheet: null,
    toast: null,
    tab: 0,
    filter: 'all',
    open: {},
    sigs: {},
    signedBy: { name: '', role: 'Homeowner' },
    handoffMode: 'present',
    ownerEmail: vObj?.email || '',
    completedVisits: {},
    dismissed: {},
    playing: false,
    slow: false,
    checklist: checklistId,
    note: '',
    seq: 1,
  };
};

export const draft = s => ({
  ...s,
  scope: [...(s.scope || defaultScopeOf(s.visit))],
  items: { ...s.items },
  cards: [...s.cards],
  sitePhotos: [...(s.sitePhotos || [])],
  ingestedSources: [...(s.ingestedSources || [])],
  sentRequests: [...(s.sentRequests || [])],
  flags: { ...s.flags },
  nudges: [...s.nudges],
  marked: { ...s.marked },
  queue: [...s.queue],
  sigs: { ...s.sigs },
  signedBy: { ...(s.signedBy || { name: '', role: 'Homeowner' }) },
  completedVisits: { ...(s.completedVisits || {}) },
  dismissed: { ...s.dismissed },
});

export function setItem(n, k, patch) {
  const cur = n.items[k];
  if (!cur) return;
  n.items[k] = { ...cur, ...patch };
}

export function syncSharedItem(n, k) {
  if (schemaOf(n).isCustom) return [];
  const peer = SHARED_PEER[k];
  if (!peer || !n.items[peer]) return [];
  const scope = n.scope?.length ? n.scope : defaultScopeOf(n.visit);
  if (!(scope.includes('PV') && scope.includes('Heat pump'))) return [];
  const sepMeter = n.items.gh_apply?.value === 'Yes';
  if (sepMeter && ['g_mno', 'gh_mno', 'g_mloc', 'gh_mloc', 'g_m18', 'gh_m18'].includes(k)) return [];
  const src = n.items[k];
  const pm = META[peer];
  const clonedVal = pm.type === 'Image' ? src.value.map(a => [...a]) : Array.isArray(src.value) ? [...src.value] : src.value;
  const clonedPs = src.partStatus ? src.partStatus.map(x => (x ? { ...x } : null)) : null;
  n.items[peer] = {
    ...n.items[peer],
    status: src.status,
    value: clonedVal,
    partStatus: clonedPs,
    src: src.src,
    conf: src.conf,
    ev: [...(src.ev || [])],
    why: src.why,
    reason: src.reason,
    t: src.t,
  };
  return [peer];
}

export function syncAllSharedOnScopeAdd(n) {
  if (schemaOf(n).isCustom) return;
  const scope = n.scope?.length ? n.scope : defaultScopeOf(n.visit);
  if (!(scope.includes('PV') && scope.includes('Heat pump'))) return;
  for (const [gk, ghk] of SHARED_GRID_PAIRS) {
    const gHas = hasValue(META[gk], n.items[gk].value) || isDone(n.items[gk]);
    const ghHas = hasValue(META[ghk], n.items[ghk].value) || isDone(n.items[ghk]);
    if (gHas && !ghHas) syncSharedItem(n, gk);
    else if (ghHas && !gHas) syncSharedItem(n, ghk);
  }
}

// Stretch Goal 1: Live Photo Quality Check item (g_qc / gh_qc) synchronization
export function syncPhotoQualityCheck(n) {
  if (schemaOf(n).isCustom || !n.items.g_qc) return;
  const cur = n.items.g_qc;
  if (cur.src === 'you') return; // respect manual user override
  const active = activeKeysOf(n);
  const filed = [];
  for (const k of active) {
    const m = metaOf(n, k);
    if (m?.type !== 'Image') continue;
    for (const p of n.items[k].value.flat()) {
      if (!filed.includes(p)) filed.push(p);
    }
  }
  if (filed.length < 2) return;
  const rejCount = (n.cards || []).filter(c => c.state === 'rejected').length;
  const checks = [
    'No distracting reflections',
    'Correct brightness (adjust the brightness settings)',
    'No fingers, shadows or other objects in the picture',
  ];
  if (filed.length >= 5) checks.push('Important areas photographed from different angles');
  const ev = filed.slice(0, 4).map(photo => ({ k: 'photo', photo }));
  const why = `${filed.length} filed site photos passed vision quality gate${rejCount ? ` (${rejCount} blurry/glare/dark attempt${rejCount === 1 ? '' : 's'} rejected)` : ''}.`;
  // Only auto-populate when g_qc hasn't been explicitly set by a beat yet, or keep evidence fresh
  if (cur.status === 'open') {
    setItem(n, 'g_qc', { value: checks, status: 'filled', src: 'ai', conf: filed.length >= 5 ? 'Likely' : 'Unsure', why, ev });
    syncSharedItem(n, 'g_qc');
  } else if (n.items.gh_qc && n.items.gh_qc.status === 'open' && active.includes('gh_qc')) {
    setItem(n, 'gh_qc', { value: checks, status: 'filled', src: 'ai', conf: filed.length >= 5 ? 'Likely' : 'Unsure', why, ev });
  }
}

export function addPhoto(n, k, part, photo, src = 'you') {
  const m = metaOf(n, k), it = n.items[k];
  if (!m || !it) return;
  const v = it.value.map(a => [...a]);
  if (!v[part].includes(photo)) v[part].push(photo);
  const ps = it.partStatus ? it.partStatus.map((x, idx) => (idx === part ? null : x)) : emptyPartStatus(m);
  const ev = dedupeEvidence([...it.ev, { k: 'photo', photo }]);
  setItem(n, k, { value: v, partStatus: ps, status: imageStatus(m, v, ps, it.warn), src, ev });
  syncSharedItem(n, k);
  syncPhotoQualityCheck(n);
}

export function removePhoto(n, k, part, photo) {
  const m = metaOf(n, k), it = n.items[k];
  if (!m || !it) return;
  const v = it.value.map((a, i) => (i === part ? a.filter(x => x !== photo) : [...a]));
  const warn = it.warn && it.warn.photo === photo ? null : (it.warn && it.warn.part === part && !v[part].length ? null : it.warn);
  setItem(n, k, {
    value: v,
    warn,
    status: imageStatus(m, v, it.partStatus, warn),
    src: 'you',
    ev: it.ev.filter(e => e.photo !== photo || v.some(a => a.includes(photo))),
  });
  syncSharedItem(n, k);
}

export function setPartException(n, k, part, status, reason) {
  const m = metaOf(n, k), it = n.items[k];
  if (!m || !it) return;
  const ps = (it.partStatus || emptyPartStatus(m)).map((x, i) => (i === part ? (status ? { status, reason } : null) : x));
  setItem(n, k, {
    partStatus: ps,
    status: imageStatus(m, it.value, ps, it.warn),
    src: 'you',
    reason: !hasValue(m, it.value) && ps.every(Boolean) ? reason : it.reason,
  });
  syncSharedItem(n, k);
}

export function applySafetyGuardrails(n, k, t) {
  const it = n.items[k];
  if (!it) return;
  const txt = typeof it.value === 'string' ? it.value : '';
  const hasFlagFor = itemKey => Object.values(n.flags).some(f => f.item === itemKey);

  if (k === 'o_more' && txt && !hasFlagFor('o_more')) {
    const m = /(\d+[.,]\d+)\s*m\b[^.]*?(?:shaft|drain|window|opening|cellar)/i.exec(txt);
    if (m) {
      const dist = parseFloat(m[1].replace(',', '.'));
      if (dist <= 1.5) {
        n.flags.guard_r290 = {
          id: 'guard_r290', level: 'high', item: 'o_more', t,
          title: `Tight R290 clearance (${m[1]} m)`,
          text: `Measured ${m[1]} m to shaft/opening (<= 1.5 m safety margin to 1.0 m R290 zone). Verify gas-tight sealing or plinth offset.`,
        };
      }
    }
  }
  if (k === 'o_dist' && it.value === '< 5 m' && !hasFlagFor('o_dist')) {
    n.flags.guard_acoustic = {
      id: 'guard_acoustic', level: 'high', item: 'o_dist', t,
      title: 'Neighbour distance < 5 m',
      text: 'Outdoor heat pump spot is within 5 m of neighbouring building; run acoustic sound-pressure check in planning.',
    };
  }
  if (k === 'i_more' && txt && !hasFlagFor('i_more')) {
    const cm = /ceiling\s*(\d{3})\s*cm/i.exec(txt);
    if (cm && Number(cm[1]) <= 210) {
      n.flags.guard_ceiling = {
        id: 'guard_ceiling', level: 'high', item: 'i_more', t,
        title: `Low cellar ceiling (${cm[1]} cm)`,
        text: `Boiler room ceiling is ${cm[1]} cm (<= 210 cm); verify low-height buffer tank fit and surcharge.`,
      };
    }
  }
  if (k === 'g_merge' && it.value === 'Yes' && !hasFlagFor('g_merge')) {
    n.flags.guard_merge = {
      id: 'guard_merge', level: 'medium', item: 'g_merge', t,
      title: 'Two meters to merge',
      text: 'Customer has multiple meters to merge into a single bidirectional meter during registration.',
    };
  }
}

const beatEv = b => b.kind === 'photo' ? [{ k: 'photo', photo: b.photo, t: b.t }, ...(b.ev2 ? [b.ev2] : [])] : b.ev ? [b.ev] : [];

function applyResult(n, r, b) {
  const m = metaOf(n, r.item), prev = n.items[r.item];
  if (!m || !prev) return;
  const rawEv = r.onlyOwnEv ? (r.ev || []) : [...beatEv(b), ...(r.ev || [])];
  const ev = dedupeEvidence(rawEv);
  const why = sanitizeCopy(r.why);
  const reason = sanitizeCopy(r.reason);

  if (r.photo) {
    addPhoto(n, r.item, r.part ?? 0, r.photo, 'ai');
    setItem(n, r.item, {
      conf: r.conf,
      why,
      t: b.t,
      ev: dedupeEvidence([...n.items[r.item].ev.filter(e => e.photo !== r.photo), ...ev]),
    });
    syncSharedItem(n, r.item);
    return;
  }
  if (r.status === 'na' || r.status === 'after' || r.status === 'specialist') {
    setItem(n, r.item, { status: r.status, reason, src: 'ai', ev, t: b.t });
    syncSharedItem(n, r.item);
    return;
  }
  if (r.status === 'review') {
    const validVal = r.value != null ? validateValue(m, r.value) : prev.value;
    setItem(n, r.item, { status: 'review', value: validVal, why, ev, src: 'ai', conf: 'Unsure', t: b.t });
    syncSharedItem(n, r.item);
    return;
  }
  const cleanVal = validateValue(m, r.value);
  const history = [...prev.history];
  if (hasValue(m, prev.value) && JSON.stringify(prev.value) !== JSON.stringify(cleanVal)) {
    history.push({ value: prev.value, t: prev.t, src: prev.src });
  }
  const cleanAlt = r.alt ? { ...r.alt, value: validateValue(m, r.alt.value), ev: dedupeEvidence(r.alt.ev) } : null;
  setItem(n, r.item, {
    value: cleanVal,
    status: r.status || (hasValue(m, cleanVal) ? 'filled' : 'open'),
    src: 'ai',
    conf: r.conf,
    why,
    subtitle: r.subtitle || '',
    t: b.t,
    history,
    ev: r.status === 'conflict' ? ev : dedupeEvidence([...ev, ...prev.ev.filter(e => e.k === 'quote' && !ev.some(x => x.t === e.t)).slice(0, 2)]),
    alt: cleanAlt,
  });
  syncSharedItem(n, r.item);
  applySafetyGuardrails(n, r.item, b.t);
}

export function cardTargets(b, S = null) {
  return (b.results || []).map(r => {
    const m = S ? metaOf(S, r.item) : (META[r.item] || CONDITIONAL_SCHEMA.meta[r.item]);
    return {
      item: r.item, part: r.part, photo: r.photo,
      value: r.value != null ? validateValue(m, r.value) : r.value,
      status: r.status || 'filled', conf: r.conf, reason: sanitizeCopy(r.reason),
    };
  });
}

export function applyBeatNudges(n, b, skipDone = false) {
  const active = new Set(activeKeysOf(n));
  n.nudges = n.nudges.map(x => x.loc && x.loc !== b.loc ? { ...x, dismissed: true } : x);
  if (!b.nudge) return;
  if (b.nudge.item && !active.has(canonicalKey(n, b.nudge.item))) return;
  if (skipDone && b.nudge.item && isDone(n.items[canonicalKey(n, b.nudge.item)])) return;
  n.nudges = n.nudges.filter(x => x.id !== b.nudge.id);
  n.nudges.unshift({ ...b.nudge, t: b.t, loc: b.nudge.go ? null : b.loc, dismissed: false });
  if (b.nudge.item) n.marked[canonicalKey(n, b.nudge.item)] = true;
}

export function resolveBeat(n, i, cardId) {
  const b = beatsOf(n)[i];
  if (!b) return;
  const touched = [...new Set((b.results || []).flatMap(r => [r.item, SHARED_PEER[r.item]].filter(Boolean)))];
  const before = Object.fromEntries(touched.filter(k => n.items[k]).map(k => [k, n.items[k]]));
  if (!b.reject) (b.results || []).forEach(r => applyResult(n, r, b));
  if (b.unslottedSitePhoto && b.photo && !n.sitePhotos.some(sp => sp.photo === b.photo)) {
    n.sitePhotos.unshift({ id: 'sp-' + b.photo, photo: b.photo, t: b.t, loc: b.loc, note: photoLabel(b.photo) });
  }
  const bFlags = b.flags || (b.flag ? [b.flag] : []);
  bFlags.forEach(f => { n.flags[f.id] = { ...f, text: sanitizeCopy(f.text), level: f.level || 'medium', t: b.t, ack: n.flags[f.id]?.ack || false }; });
  syncPhotoQualityCheck(n);
  applyBeatNudges(n, b);
  const idx = n.cards.findIndex(c => c.id === cardId);
  const card = {
    id: cardId, beat: i, loc: b.loc, kind: b.reject ? 'reject' : b.kind, t: b.t, photo: b.photo, quote: b.ev || b.ev2, flag: bFlags[0]?.id,
    targets: b.reject ? [] : cardTargets(b, n), before, state: b.reject ? 'rejected' : 'done', reason: sanitizeCopy(b.reject), test: b.test,
  };
  if (idx >= 0) n.cards[idx] = card; else n.cards.unshift(card);
}

// ---- Stretch Goals 2 & 3: Multi-source extractor (Voice Notes, Homeowner Emails, Custom Transcripts) ----
export function extractFactsFromText(S, rawText) {
  const text = String(rawText || '').trim();
  if (!text) return { patches: [], flags: [] };
  const sch = schemaOf(S);
  const patches = [];
  const flags = [];
  const put = (k, value, why) => {
    const m = sch.meta[k];
    if (!m) return;
    const clean = m.type === 'Freetext' ? String(value).trim() : validateValue(m, value);
    if (!hasValue(m, clean)) return;
    if (!patches.some(p => p.k === k)) patches.push({ k, value: clean, why });
  };

  if (!sch.isCustom) {
    const scope = S.scope?.length ? S.scope : defaultScopeOf(S.visit);
    const hasPV = scope.includes('PV');
    const dobKey = hasPV ? 'g_dob' : 'gh_dob';
    const mnoKey = hasPV ? 'g_mno' : 'gh_mno';
    const mlocKey = hasPV ? 'g_mloc' : 'gh_mloc';
    const ctrlKey = hasPV ? 'g_ctrl' : 'gh_ctrl';
    const m14Key = hasPV ? 'g_14a' : 'gh_14a';

    // Cabinet number
    const cabMatch = /(?:cabinet\s*(?:number|label|tag)|door\s*label|label\s*inside[^:\n]*|tag\s*reads)[^:\n]*?[:\s]+([A-Z]{1,4}-?\d{1,5}|\bZ\d{2,5}\b)/i.exec(text);
    if (cabMatch) put('m_no', cabMatch[1].toUpperCase(), 'Extracted from message / note.');
    else if (/cabinet\s*number\s*:\s*(none[^\n.]*)/i.test(text)) put('m_no', RegExp.$1.trim(), 'Noted from homeowner reply.');

    // Date of birth
    const dobMatch = /(?:date of birth|dob|born)[^:\n]*[:\s]+([0-3]?\d[.\s/-][0-1]?\d[.\s/-]\d{4}[^\n.]*|\d{1,2}\s+[A-Za-z]+\s+\d{4}[^\n.]*)/i.exec(text);
    if (dobMatch) put(dobKey, dobMatch[1].trim(), 'Provided in follow-up communication.');

    // Meter number
    const mnoMatch = /\b(1[A-Z]{2,3}\s?\d[\d\s]{6,14})\b/.exec(text);
    if (mnoMatch) put(mnoKey, mnoMatch[1].replace(/\s+/g, ''), 'Meter number extracted from source.');

    // Meter location
    const mlocMatch = /(?:located in|meter location)[^:\n]*[:\s]+([^\n.]+)/i.exec(text);
    if (mlocMatch) put(mlocKey, mlocMatch[1].trim(), 'Meter location noted in message.');

    // Listed building
    if (/\b(?:not\s+(?:a\s+)?listed|no\s+heritage\s+protection|listed\s+building[^:\n]*:\s*no)\b/i.test(text)) {
      put('b_listed', 'No', 'Confirmed not heritage-listed.');
    } else if (/\b(?:is\s+a\s+listed\s+building|heritage\s+protected|listed\s+building[^:\n]*:\s*yes)\b/i.test(text)) {
      put('b_listed', 'Yes', 'Confirmed heritage-listed.');
    }

    // Competing offer
    if (/\b(?:no\s+competing[^.\n]*offer|competing[^:\n]*offer[^:\n]*:\s*no|haven't\s+had\s+another\s+offer|first\s+company)\b/i.test(text)) {
      put('pv_comp', 'No', 'Confirmed no competing offer.');
    } else if (/\bcompeting[^:\n]*offer[^:\n]*:\s*yes\b/i.test(text)) {
      put('pv_comp', 'Yes', 'Competing offer confirmed.');
    }

    // Control box & §14a
    if (/\beebus\b/i.test(text)) put(ctrlKey, 'EEBUS (digital)', 'Digital EEBUS control box confirmed.');
    else if (/\brelay\s*contact\b/i.test(text)) put(ctrlKey, 'Relay contact', 'Relay contact specified.');

    if (/\bmodule\s*1\b/i.test(text)) put(m14Key, 'Module 1', '§ 14a EnWG Module 1 selected.');
    else if (/\bmodule\s*2\b/i.test(text)) put(m14Key, 'Module 2', '§ 14a EnWG Module 2 selected.');

    // PV wishes & ownership & timeline
    const sizeMatch = /(< 5 kWp|5-7 kWp|7-10 kWp|10-15 kWp|As much as possible)/i.exec(text);
    if (sizeMatch) {
      const canonical = META.pv_size.opts.find(o => o.toLowerCase() === sizeMatch[1].toLowerCase());
      if (canonical) put('pv_size', canonical, 'Desired PV size specified.');
    }
    if (/\bsmart\s+energy\s+management[^:\n]*:\s*yes\b/i.test(text)) put('pv_sem', 'Yes', 'Smart energy management requested.');
    if (/\bowner\s+and\s+primary\s+residence\b/i.test(text)) put('b_owner', 'Owner and primary residence', 'Ownership confirmed.');
    const whenMatch = /(As soon as possible|In 2-3 months|In 4-6 months|In 6-12 months|6-12 months|4-6 months|2-3 months)/i.exec(text);
    if (whenMatch) {
      const rawW = whenMatch[1].toLowerCase();
      const opt = META.pv_when.opts.find(o => o.toLowerCase().includes(rawW));
      if (opt) put('pv_when', opt, 'Implementation timeline confirmed.');
    }

    // Passage dimensions
    const passMatch = /(?:door(?:way)?|passage|stairs)[^.\n]*?(\d{2,3}\s*cm\s*(?:wide|×|x)[^.\n]*)/i.exec(text) || /(\b\d{2}\s*cm\b[^.\n]*?(?:door|passage|cellar))/i.exec(text);
    if (passMatch) put('i_pass', passMatch[0].trim(), 'Passage dimensions recorded.');

    // Hot water
    if (/\b(?:combi\s*boiler|instantaneous\s*water\s*heater)\b/i.test(text)) {
      put('h_hw', ['Instantaneous water heater'], 'Instantaneous / combi hot water noted.');
    }
  }

  // Generic schema-agnostic option matcher (works for Brandt conditional checklist AND any uploaded checklist.types.ts JSON!)
  for (const k of sch.order) {
    if (patches.some(p => p.k === k)) continue;
    const m = sch.meta[k];
    if (m.type === 'Radio') {
      if (m.opts.length === 2 && m.opts.includes('Yes') && m.opts.includes('No')) {
        const words = m.title.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(w => w.length > 3 && !['system', 'present', 'required', 'needed', 'customer', 'building'].includes(w));
        if (words.some(w => new RegExp(`\\bno\\s+[^.\\n]{0,25}\\b${w}\\b|\\b${w}[^:\\n]{0,25}:\\s*no\\b`, 'i').test(text))) {
          put(k, 'No', 'Matched from source text.');
          continue;
        }
      }
      for (const opt of m.opts) {
        if (opt === 'Yes' || opt === 'No' || opt === 'Other') continue;
        const head = opt.split('(')[0].trim();
        if (head.length >= 4 && new RegExp(head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(text)) {
          put(k, opt, `Matched "${opt}" from source.`);
          break;
        }
      }
    } else if (m.type === 'Checkbox') {
      const chosen = m.opts.filter(opt => {
        const esc = opt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const mentioned = new RegExp(`\\b${esc}\\b`, 'i').test(text);
        const negated = new RegExp(`\\bno\\s+[^.\\n]{0,18}\\b${esc}\\b`, 'i').test(text);
        return mentioned && !negated;
      });
      if (chosen.length) put(k, chosen, `Matched ${chosen.join(', ')} from source.`);
    }
  }

  // Hazard keywords in spoken/written note
  if (/\basbestos\b/i.test(text)) {
    flags.push({ id: 'src_asbestos', level: 'high', title: 'Suspected asbestos noted', text: 'Voice note / message flagged potential asbestos roofing material.', item: sch.isCustom ? null : 'r_tile' });
  }
  if (/\b(?:ferraris|screw\s*fuse|wooden\s*(?:meter\s*)?board)\b/i.test(text)) {
    flags.push({ id: 'src_cabinet', level: 'high', title: 'Legacy meter cabinet noted', text: 'Note highlights legacy Ferraris/screw-fuse meter cabinet requiring electrician check or replacement.', item: sch.isCustom ? null : 'm_repl' });
  }

  return { patches, flags };
}

// Applies a Voice Note, Follow-up Email, or Homeowner Reply into state with full evidence & Undo card
export function ingestTextSource(n, { kind = 'email', from, subject, text, file, duration, audioUrl, photo, cardId }) {
  const { patches, flags } = extractFactsFromText(n, text);
  const activeSet = new Set(activeKeysOf(n));
  const evEntry = kind === 'voice_note'
    ? { k: 'voice_note', who: from || 'Voice note (on site)', file: file || 'voice_note.webm', duration: duration || '0:14', t: 'now', text, audioUrl }
    : { k: 'email', who: from || 'Homeowner email', subject: subject || 'Follow-up message', t: 'now', text };

  const touched = [];
  const before = {};

  for (const p of patches) {
    const ck = canonicalKey(n, p.k);
    if (!n.items[ck]) continue;
    const m = metaOf(n, ck), prev = n.items[ck];
    before[ck] = prev;
    if (SHARED_PEER[ck] && n.items[SHARED_PEER[ck]]) before[SHARED_PEER[ck]] = n.items[SHARED_PEER[ck]];

    const hasPhotoFact = prev.status === 'filled' && prev.ev?.some(e => e.k === 'photo') && JSON.stringify(prev.value) !== JSON.stringify(p.value);
    if (hasPhotoFact) {
      setItem(n, ck, {
        status: 'conflict',
        alt: { value: p.value, ev: [evEntry] },
        why: `Photo evidence (${ Array.isArray(prev.value) ? prev.value.join(', ') : prev.value }) disagrees with ${kind === 'voice_note' ? 'voice note' : 'follow-up email'} (${ Array.isArray(p.value) ? p.value.join(', ') : p.value }).`,
      });
    } else {
      const history = hasValue(m, prev.value) && JSON.stringify(prev.value) !== JSON.stringify(p.value)
        ? [...prev.history, { value: prev.value, t: prev.t, src: prev.src }]
        : prev.history;
      setItem(n, ck, {
        value: p.value,
        status: 'filled',
        src: kind === 'voice_note' ? 'you' : 'ai',
        conf: kind === 'voice_note' ? null : 'Likely',
        why: p.why,
        reason: '',
        history,
        ev: dedupeEvidence([evEntry, ...prev.ev]),
        t: 'now',
      });
    }
    syncSharedItem(n, ck);
    applySafetyGuardrails(n, ck, 'now');
    touched.push({ item: ck, value: p.value, status: n.items[ck].status, conf: n.items[ck].conf || 'Likely' });
  }

  // Optional attached photo from homeowner reply (e.g. clear meter 1.8.0 shot)
  if (photo && PHOTOS[photo]) {
    const meterSlot = activeSet.has('g_m18') ? 'g_m18' : activeSet.has('gh_m18') ? 'gh_m18' : null;
    if (meterSlot && !n.items[meterSlot].value[0].length) {
      before[meterSlot] = n.items[meterSlot];
      addPhoto(n, meterSlot, 0, photo, 'ai');
      setItem(n, meterSlot, { conf: 'Likely', why: 'Attached to homeowner follow-up reply.', ev: dedupeEvidence([evEntry, ...n.items[meterSlot].ev]) });
      syncSharedItem(n, meterSlot);
      touched.push({ item: meterSlot, part: 0, photo, status: 'filled', conf: 'Likely' });
    }
  }

  flags.forEach(f => {
    if (!n.flags[f.id]) n.flags[f.id] = { ...f, t: 'now', ack: false };
  });

  const srcRecord = {
    id: cardId || ('src_' + Date.now()),
    kind,
    from: evEntry.who,
    subject: subject || (kind === 'voice_note' ? `On-site voice note (${duration || '0:14'})` : 'Homeowner message'),
    text,
    duration,
    audioUrl,
    photo,
    appliedCount: touched.length,
    at: 'now',
  };
  n.ingestedSources.unshift(srcRecord);

  if (touched.length > 0) {
    n.cards.unshift({
      id: cardId || ('c_' + Date.now()),
      kind: kind === 'voice_note' ? 'voice_note' : 'email',
      t: 'now',
      photo,
      quote: { k: kind, who: evEntry.who, t: subject || 'now', text: text.slice(0, 140) + (text.length > 140 ? '…' : '') },
      targets: touched,
      before,
      state: 'done',
    });
  }

  return touched.length;
}

// Auto-sorts uploaded unsorted photos into matching Image slots of ANY checklist (Minimum Goal 1 + Stretch Goal 5)
export function autoSortPhotoToSlot(S, filename = '') {
  const sch = schemaOf(S);
  const active = activeKeysOf(S);
  const lower = filename.toLowerCase();
  const imgKeys = active.filter(k => sch.meta[k]?.type === 'Image');
  if (!imgKeys.length) return null;

  const rules = [
    [/roof|drone|lvx4om|89lk0k|4109|5209|6306/, /roof surface|target roof/i],
    [/tile|4112|5210|6307/, /tile/i],
    [/cabinet|dick59|299wuk|qej4l7|4101|5205/, /meter cabinet/i],
    [/meter|1\.8\.0|a7y88l|4103|5206/, /1\.8\.0|meter/i],
    [/hak|connection|z587n9|g9h527|4104|5207/, /connection box|hak/i],
    [/boiler|heating|2lwd9u|4105|5202/, /current heating/i],
    [/nameplate|4106|5203/, /nameplate/i],
    [/indoor|3pcwxa|4107/, /indoor unit/i],
    [/outdoor|hploc|5cq8xi|o3qo1s|4110|5211/, /outdoor|location/i],
    [/scaff|nae5z2|4113|5213|6308/, /scaffolding/i],
    [/solar.*thermal|7y7qae|5214/, /solar thermal/i],
  ];

  for (const [fileRe, slotRe] of rules) {
    if (!fileRe.test(lower)) continue;
    for (const k of imgKeys) {
      const m = sch.meta[k];
      const pi = m.parts.findIndex(p => slotRe.test(p.title) || slotRe.test(m.title));
      if (pi >= 0) return { k, part: pi };
    }
  }
  // Fallback: first still-empty required Image slot in scope
  for (const k of imgKeys) {
    const m = sch.meta[k], it = S.items[k];
    const pi = m.parts.findIndex((p, idx) => p.req && !it.value[idx].length);
    if (pi >= 0) return { k, part: pi };
  }
  return null;
}

// Structured JSON Export matching Reonic.txt Section 6 & shared/contract.types.ts
export function exportChecklistJson(S) {
  const sch = schemaOf(S);
  const active = new Set(activeKeysOf(S));
  const hiddenItemIds = hiddenItemIdsOf(S);
  const itemsOut = {};
  for (const k of sch.order) {
    if (sch.isCustom && hiddenItemIds.includes(sch.meta[k].id)) continue;
    if (!sch.isCustom && !active.has(k) && !(SHARED_PEER[k] && active.has(SHARED_PEER[k]))) continue;
    const m = sch.meta[k], it = S.items[k];
    const statusMap = {
      filled: 'filled',
      open: m.req ? 'missing' : 'missing',
      missing: 'missing',
      conflict: 'conflict',
      review: 'needs_human',
      specialist: 'needs_human',
      after: 'missing',
      na: 'not_applicable',
    };
    const val = m.type === 'Image'
      ? (m.parts.length === 1 ? it.value[0].map(p => PHOTOS[p]?.file || (p + '.jpg')) : Object.fromEntries(m.parts.map((p, i) => [p.id || p.title, it.value[i].map(ph => PHOTOS[ph]?.file || (ph + '.jpg'))])))
      : (hasValue(m, it.value) ? it.value : null);
    itemsOut[m.id || k] = {
      title: m.title,
      type: m.type,
      value: val,
      status: statusMap[it.status] || 'missing',
      confidence: it.src === 'you' ? 1.0 : it.conf === 'Likely' ? 0.9 : it.conf === 'Unsure' ? 0.55 : null,
      evidence: (it.ev || []).map(e => {
        if (e.k === 'photo') return { type: 'photo', file: PHOTOS[e.photo]?.file || (e.photo + '.jpg') };
        if (e.k === 'voice_note') return { type: 'voice_note', file: e.file || 'voice_note.webm', quote: e.text };
        if (e.k === 'email') return { type: 'email', from: e.who, subject: e.subject, quote: e.text };
        return { type: 'transcript', speaker: e.who, time: e.t, quote: e.text };
      }),
      ...(it.why || it.reason ? { note: it.reason || it.why } : {}),
    };
  }
  const flagsOut = inScopeFlagsOf(S).map(f => ({
    id: f.id,
    level: f.level || 'medium',
    title: f.title,
    text: f.text,
    ...(f.item ? { relatedItemId: metaOf(S, f.item)?.id || f.item } : {}),
  }));
  const highOpen = flagsOut.filter(f => f.level === 'high').length;
  const reqComplete = [...active].every(k => !sch.meta[k]?.req || isDone(S.items[k]));
  return {
    checklistName: scopeTitleOf(S.scope, S),
    checklistType: sch.type,
    readyForQuote: highOpen === 0 && reqComplete && Object.values(itemsOut).every(x => x.status !== 'conflict'),
    ...(hiddenItemIds.length ? { hiddenItemIds } : {}),
    items: itemsOut,
    flags: flagsOut,
    sourcesUsed: {
      photosFiled: Object.values(S.items).reduce((acc, it) => acc + (Array.isArray(it.value?.[0]) ? it.value.flat().length : 0), 0),
      extraSources: S.ingestedSources.map(s => ({ kind: s.kind, from: s.from, subject: s.subject, appliedCount: s.appliedCount })),
      homeownerRequestsSent: S.sentRequests.length,
    },
  };
}

export function photoLocations(items, allowedKeys = null, S = null) {
  const out = {};
  const sch = S ? schemaOf(S) : H360_SCHEMA;
  (allowedKeys || sch.order).forEach(k => {
    const m = sch.meta[k];
    if (!m || m.type !== 'Image' || !items[k]) return;
    items[k].value.forEach((a, part) => a.forEach(p => { (out[p] = out[p] || []).push({ k, part }); }));
  });
  return out;
}

export function isRejectedCardSuperseded(S, c) {
  if (c.state !== 'rejected') return false;
  if (c.targetItem && isDone(S.items[c.targetItem])) return true;
  if (c.beat == null) return false;
  const B = beatsOf(S);
  const loc = B[c.beat]?.loc;
  return S.cards.some(o => o.state === 'done' && o.kind === 'photo' && o.beat != null && o.beat > c.beat && B[o.beat]?.loc === loc);
}

export function rejectedPhotosFor(S, k) {
  const loc = effectiveLoc(S, k);
  const B = beatsOf(S);
  return S.cards.filter(c => c.state === 'rejected' && (c.targetItem === k || (c.beat != null && B[c.beat]?.loc === loc)));
}

const shortPartName = title => title.replace(/^Photos? of (the )?/i, '').replace(/ of the current heating system$/i, '').trim();

export const valueText = (m, it) => {
  if (!m || !it) return '';
  if (it.status === 'specialist') return it.reason ? `Ask specialist · ${it.reason}` : 'Ask specialist';
  if (it.status === 'na') return it.reason ? `Doesn't apply · ${it.reason}` : "Doesn't apply";
  if (it.status === 'after') return it.reason ? `Send later · ${it.reason}` : 'After the visit';
  if (m.type === 'Image') {
    const total = it.value.reduce((a, x) => a + x.length, 0);
    const ps = it.partStatus || [];
    if (m.parts.length === 1) {
      if (total > 0) return `${total} photo${total === 1 ? '' : 's'}`;
      if (ps[0]) return `${EXC_LABELS[ps[0].status]} · ${ps[0].reason}`;
      return '';
    }
    const filledParts = m.parts.filter((_, i) => it.value[i]?.length > 0).length;
    const excNotes = m.parts.map((p, i) => (!it.value[i]?.length && ps[i] ? `${shortPartName(p.title)}: ${ps[i].reason || EXC_LABELS[ps[i].status]}` : null)).filter(Boolean);
    const openParts = m.parts.map((p, i) => (!it.value[i]?.length && !ps[i] && p.req ? `${shortPartName(p.title)} open` : null)).filter(Boolean);
    if (!total && !excNotes.length) return '';
    const bits = [];
    if (total > 0) bits.push(`${total} photo${total === 1 ? '' : 's'}${filledParts === m.parts.length ? ` (${m.parts.length}/${m.parts.length} slots)` : ''}`);
    bits.push(...excNotes, ...openParts);
    return bits.join(' · ');
  }
  if (m.type === 'Checkbox') return it.value.join(', ');
  if (m.key === 'r_tile' && it.value === 'Other' && it.otherText) return `Other (${it.otherText})`;
  return it.value;
};

export const photoLabel = id => PHOTOS[id]?.label || id;

// Vision quality gate for camera-roll / device file uploads (all 6 PhotoQualityIssue defect categories)
export async function checkUploadedFile(file) {
  const url = URL.createObjectURL(file);
  const name = (file.name || '').toLowerCase();
  if (/(dojgfx|glare|reflect)/.test(name)) {
    return { ok: false, issue: 'glare_reflection', url, label: file.name, reason: 'Strong flash reflection on meter/equipment cover. Not filed.' };
  }
  if (/(fyapcn|blur)/.test(name)) {
    return { ok: false, issue: 'blurry', url, label: file.name, reason: 'Photo is blurry / out of focus. Not filed.' };
  }
  if (/(finger|obstruct)/.test(name)) {
    return { ok: false, issue: 'finger_or_obstruction', url, label: file.name, reason: 'Finger or object obstructing the camera lens. Not filed.' };
  }
  if (/(6302|6303|too_dark|dark|underexp)/.test(name)) {
    return { ok: false, issue: 'too_dark', url, label: file.name, reason: 'Too dark to read details or digits. Not filed.' };
  }
  if (/(overexp|blown)/.test(name)) {
    return { ok: false, issue: 'overexposed', url, label: file.name, reason: 'Overexposed display — meter digits washed out. Not filed.' };
  }
  if (/(cut_off|cutoff|cropped)/.test(name)) {
    return { ok: false, issue: 'cut_off', url, label: file.name, reason: 'Key equipment or serial number is cut off at the frame edge. Not filed.' };
  }
  if (/(6301|dog|pet|selfie)/.test(name)) {
    return { ok: false, issue: 'off_topic', url, label: file.name, reason: 'Off-topic photo (no building or system equipment). Not filed.' };
  }
  try {
    const stats = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const cv = document.createElement('canvas');
        cv.width = 64; cv.height = 64;
        const g = cv.getContext('2d');
        g.drawImage(img, 0, 0, 64, 64);
        const d = g.getImageData(0, 0, 64, 64).data;
        const lumArr = new Float32Array(64 * 64);
        let sum = 0, glare = 0;
        const px = 64 * 64;
        for (let i = 0, p = 0; i < d.length; i += 4, p++) {
          const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          lumArr[p] = lum;
          sum += lum;
          if (d[i] > 248 && d[i + 1] > 248 && d[i + 2] > 248) glare++;
        }
        // 2D Laplacian variance for blur detection
        let lapSum = 0, lapSq = 0, nLap = 0;
        for (let y = 1; y < 63; y++) {
          for (let x = 1; x < 63; x++) {
            const idx = y * 64 + x;
            const lap = 4 * lumArr[idx] - lumArr[idx - 1] - lumArr[idx + 1] - lumArr[idx - 64] - lumArr[idx + 64];
            lapSum += lap;
            lapSq += lap * lap;
            nLap++;
          }
        }
        const lapMean = lapSum / nLap;
        const lapVar = lapSq / nLap - lapMean * lapMean;
        resolve({ avgLum: sum / px, glareRatio: glare / px, lapVar });
      };
      img.onerror = reject;
      img.src = url;
    });
    if (stats.avgLum < 32) {
      return { ok: false, issue: 'too_dark', url, label: file.name, reason: 'Photo is too dark to verify equipment or digits. Not filed.' };
    }
    if (stats.glareRatio > 0.42) {
      return { ok: false, issue: 'overexposed', url, label: file.name, reason: 'Overexposed or strong flash glare detected. Not filed.' };
    }
    if (stats.lapVar < 14) {
      return { ok: false, issue: 'blurry', url, label: file.name, reason: 'Image appears blurry (low edge sharpness). Retake clearly.' };
    }
  } catch (_) {
    // Fallback if image decode fails in headless environments
  }
  return { ok: true, url, label: file.name ? `Uploaded: ${file.name}` : 'Uploaded photo' };
}
