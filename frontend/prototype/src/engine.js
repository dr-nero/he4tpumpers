import { CHECKLIST, BEATS, PHOTOS } from './data.js';

// ---- checklist index ----
export const META = {};
export const ORDER = [];
export const SIGS = [];
CHECKLIST.blocks.forEach((b, bi) => b.segments.forEach((s, si) => s.items.forEach(it => {
  if (!it.key) return;
  const m = { ...it, bi, si, seg: s.name, block: b };
  if (it.type === 'Signature') { SIGS.push(m); return; }
  META[it.key] = m; ORDER.push(it.key);
})));
export const TOTAL = ORDER.length;

export const emptyValue = m => m.type === 'Checkbox' ? [] : m.type === 'Image' ? m.parts.map(() => []) : '';
export const initItems = () => Object.fromEntries(ORDER.map(k => [k, { status: 'open', value: emptyValue(META[k]), src: null, conf: null, ev: [], why: '', history: [], reason: '', t: null }]));

export const hasValue = (m, v) => m.type === 'Image' ? v.some(a => a.length) : m.type === 'Checkbox' ? v.length > 0 : !!v;
export function imageStatus(m, v) {
  const ok = m.req ? m.parts.every((p, i) => !p.req || v[i].length) : v.some(a => a.length);
  return ok ? 'filled' : 'open';
}
export const isDone = it => ['filled', 'na', 'after'].includes(it.status);
export const needsAttention = it => ['conflict', 'review', 'missing'].includes(it.status) || (it.status === 'filled' && it.src === 'ai' && it.conf === 'Unsure');

export const initState = () => ({
  screen: 'start', beat: 0, items: initItems(), cards: [], flags: {}, nudges: [], marked: {},
  offline: false, queue: [], mic: 'granted', consent: false, sheet: null, toast: null,
  tab: 0, filter: 'all', open: {}, sigs: {}, dismissed: {}, playing: false, slow: false, checklist: 'h360', note: '', seq: 1,
});

// clone the parts of the state a mutation touches
export const draft = s => ({ ...s, items: { ...s.items }, cards: [...s.cards], flags: { ...s.flags }, nudges: [...s.nudges], marked: { ...s.marked }, queue: [...s.queue], sigs: { ...s.sigs }, dismissed: { ...s.dismissed } });

export function setItem(n, k, patch) { n.items[k] = { ...n.items[k], ...patch }; }

export function addPhoto(n, k, part, photo, src = 'you') {
  const m = META[k], it = n.items[k];
  const v = it.value.map(a => [...a]);
  if (!v[part].includes(photo)) v[part].push(photo);
  const ev = it.ev.some(e => e.photo === photo) ? it.ev : [...it.ev, { k: 'photo', photo }];
  setItem(n, k, { value: v, status: imageStatus(m, v), src, ev });
}
export function removePhoto(n, k, part, photo) {
  const m = META[k], it = n.items[k];
  const v = it.value.map((a, i) => i === part ? a.filter(x => x !== photo) : [...a]);
  setItem(n, k, { value: v, status: imageStatus(m, v), src: 'you', ev: it.ev.filter(e => e.photo !== photo || v.some(a => a.includes(photo))) });
}

const beatEv = b => b.kind === 'photo' ? [{ k: 'photo', photo: b.photo, t: b.t }, ...(b.ev2 ? [b.ev2] : [])] : b.ev ? [b.ev] : [];

function applyResult(n, r, b) {
  const m = META[r.item], prev = n.items[r.item];
  const ev = [...beatEv(b), ...(r.ev || [])];
  if (r.photo) {
    addPhoto(n, r.item, r.part, r.photo, 'ai');
    setItem(n, r.item, { conf: r.conf, why: r.why, t: b.t, ev: [...n.items[r.item].ev.filter(e => e.photo !== r.photo), ...ev] });
    return;
  }
  if (r.status === 'na' || r.status === 'after') { setItem(n, r.item, { status: r.status, reason: r.reason, src: 'ai', ev, t: b.t }); return; }
  if (r.status === 'review') { setItem(n, r.item, { status: 'review', why: r.why, ev, src: 'ai', conf: 'Unsure', t: b.t }); return; }
  const history = [...prev.history];
  if (hasValue(m, prev.value) && JSON.stringify(prev.value) !== JSON.stringify(r.value)) history.push({ value: prev.value, t: prev.t, src: prev.src });
  setItem(n, r.item, {
    value: r.value, status: r.status || 'filled', src: 'ai', conf: r.conf, why: r.why, t: b.t, history,
    ev: r.status === 'conflict' ? ev : [...ev, ...prev.ev.filter(e => e.k === 'quote' && !ev.some(x => x.t === e.t)).slice(0, 2)],
    alt: r.alt || null,
  });
}

export function cardTargets(b) {
  return (b.results || []).map(r => ({ item: r.item, part: r.part, photo: r.photo, value: r.value, status: r.status || 'filled', conf: r.conf, reason: r.reason }));
}

// Nudges are tied to where the consultant is: moving on retires them (the item stays marked missing).
// skipDone: live backend mode only nudges for items that are really still open.
export function applyBeatNudges(n, b, skipDone = false) {
  n.nudges = n.nudges.map(x => x.loc && x.loc !== b.loc ? { ...x, dismissed: true } : x);
  if (!b.nudge || (skipDone && b.nudge.item && isDone(n.items[b.nudge.item]))) return;
  n.nudges = n.nudges.filter(x => x.id !== b.nudge.id);
  n.nudges.unshift({ ...b.nudge, t: b.t, loc: b.nudge.go ? null : b.loc, dismissed: false });
  if (b.nudge.item) n.marked[b.nudge.item] = true;
}

// Resolve a beat into the state (pure; the UI adds the processing delay for photos).
export function resolveBeat(n, i, cardId) {
  const b = BEATS[i];
  const touched = [...new Set((b.results || []).map(r => r.item))];
  const before = Object.fromEntries(touched.map(k => [k, n.items[k]]));
  if (!b.reject) (b.results || []).forEach(r => applyResult(n, r, b));
  if (b.flag) n.flags[b.flag.id] = { ...b.flag, t: b.t, ack: n.flags[b.flag.id]?.ack || false };
  applyBeatNudges(n, b);
  const idx = n.cards.findIndex(c => c.id === cardId);
  const card = {
    id: cardId, beat: i, kind: b.reject ? 'reject' : b.kind, t: b.t, photo: b.photo, quote: b.ev || b.ev2, flag: b.flag?.id,
    targets: b.reject ? [] : cardTargets(b), before, state: b.reject ? 'rejected' : 'done', reason: b.reject, test: b.test,
  };
  if (idx >= 0) n.cards[idx] = card; else n.cards.unshift(card);
}

export function photoLocations(items) {
  const out = {};
  ORDER.forEach(k => { const m = META[k]; if (m.type !== 'Image') return; items[k].value.forEach((a, part) => a.forEach(p => { (out[p] = out[p] || []).push({ k, part }); })); });
  return out;
}

export const valueText = (m, it) => {
  if (it.status === 'na') return 'Not applicable';
  if (it.status === 'after') return 'After the visit';
  if (m.type === 'Image') { const c = it.value.reduce((a, x) => a + x.length, 0); return c ? `${c} photo${c > 1 ? 's' : ''}` : ''; }
  if (m.type === 'Checkbox') return it.value.join(', ');
  return it.value;
};

export const photoLabel = id => PHOTOS[id]?.label || id;
