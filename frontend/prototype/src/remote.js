// Live backend mode: translates between the prototype's state and the backend contract
// (shared/contract.types.ts) and runs the capture → process → poll loop. The UI is untouched:
// it renders the same state shape it renders in the scripted demo.
import checklistJson from '../../../fixtures/reonic/checklist/checklist.example.en.json';
import { CHECKLIST, BEATS, PHOTOS } from './data.js';
import { META, ORDER, hasValue, imageStatus } from './engine.js';
import { TRANSCRIPT as transcript1, SEGS, sec, mmss, who } from './transcript.js';
import { API, createVisit, postTranscript, postPhotos, patchItem, getVisit, postVoiceNote, getSpeech, photoFile } from './api.js';

/** Backend confidence at or above this shows as "Likely", below as "Unsure". */
export const LIKELY = 0.7;
const POLL_MS = 1000;

// ---------- checklist ids ----------
// The prototype's checklist is the example checklist in the same order, with short keys.
// Walk both in order to get each key's item id and its part ids (options or image slots).
export const IDS = {};
const KEY_OF = {};
function buildIds() {
  const ours = CHECKLIST.blocks.flatMap(b => b.segments.flatMap(s => s.items.filter(it => it.key)));
  const theirs = checklistJson.blocks.flatMap(b => b.segments.flatMap(s => s.items.filter(it => it.type !== 'Title' && it.type !== 'Description')));
  if (ours.length !== theirs.length) return `item count ${ours.length} ≠ ${theirs.length}`;
  for (let i = 0; i < ours.length; i++) {
    const a = ours[i], b = theirs[i];
    if (a.type !== b.type || a.title !== b.title) return `item ${i}: "${a.title}" ≠ "${b.title}"`;
    const parts = (b.parts || []).map(p => p.id);
    const n = a.type === 'Image' ? a.parts.length : a.opts ? a.opts.length : 0;
    if ((a.type === 'Image' || a.opts) && parts.length !== n) return `parts of "${a.title}"`;
    IDS[a.key] = { id: b.id, parts };
    KEY_OF[b.id] = a.key;
  }
  return null;
}
const idError = buildIds();
if (idError && API) console.error('[live] checklist does not match the backend checklist, live mode off:', idError);
export const LIVE = API && !idError ? API : null;

// ---------- values ----------
const keyOfFile = f => { const k = String(f).replace(/\.(jpe?g|png)$/i, ''); return PHOTOS[k] ? k : null; };

export function toLocal(m, v) {
  const parts = IDS[m.key].parts;
  if (m.type === 'Radio') { const i = parts.indexOf(v); return i >= 0 ? m.opts[i] : ''; }
  if (m.type === 'Checkbox') return (Array.isArray(v) ? v : []).map(id => m.opts[parts.indexOf(id)]).filter(Boolean);
  if (m.type === 'Image') return m.parts.map((_, i) => ((v && v[parts[i]]) || []).map(keyOfFile).filter(Boolean));
  return typeof v === 'string' ? v : '';
}

export function toRemote(m, v) {
  const parts = IDS[m.key].parts;
  if (m.type === 'Radio') { const i = m.opts.indexOf(v); return i >= 0 ? parts[i] : null; }
  if (m.type === 'Checkbox') return (v || []).map(o => parts[m.opts.indexOf(o)]).filter(Boolean);
  if (m.type === 'Image') return Object.fromEntries(parts.map((p, i) => [p, (v[i] || []).map(photoFile)]).filter(([, a]) => a.length));
  return v ? String(v) : null;
}

// ---------- transcript ----------
// What the microphone heard while beat i was the current moment: (end of beat i-1, end of beat i].
// A beat's quote starts at its time, so its segment is inside; the last beat takes the rest.
const bound = i => (i < 0 ? -1 : i >= BEATS.length - 1 ? Infinity : sec(BEATS[i].t) + 1);
export const windowOf = i => [bound(i - 1), bound(i)];
const inWindow = (t, [a, b]) => t > a && t <= b;

// ---------- response → state ----------
function mapEvidence(evidence, photoT) {
  const out = [];
  for (const e of evidence || []) {
    if (e.type === 'photo') { const k = keyOfFile(e.file); if (k) out.push({ k: 'photo', photo: k, t: photoT[k] }); }
    else if (e.type === 'transcript') out.push({ k: 'quote', t: mmss(e.timeSeconds), who: who(e.speaker), text: e.quote, s: e.timeSeconds });
    else if (e.type === 'voice_note') out.push({ k: 'quote', t: e.timeSeconds != null ? mmss(e.timeSeconds) : 'now', who: 'Voice note', text: e.quote });
  }
  return out;
}

const STATUS = { filled: 'filled', missing: 'open', conflict: 'conflict', needs_human: 'review' };

function conflictAlt(m, r, ev) {
  const said = /conversation says "([^"]*)"/.exec(r.note || '')?.[1];
  const quotes = ev.filter(e => e.k === 'quote');
  const value = said == null ? '' : m.type === 'Checkbox' ? said.split(', ') : said;
  return { value, ev: quotes.length ? quotes : [{ k: 'quote', who: 'Conversation', t: '', text: r.note || '' }] };
}

function mapItem(k, r, p, photoT) {
  const m = META[k];
  const value = toLocal(m, r.value);
  const has = hasValue(m, value);
  const ev = mapEvidence(r.evidence, photoT);
  let status = STATUS[r.status] || 'open';
  if (m.type === 'Image' && status === 'filled') status = imageStatus(m, value);
  if (status === 'filled' && !has) status = 'open';
  const src = r.userOverridden ? 'you' : has || status !== 'open' ? 'ai' : null;
  const conf = src === 'ai' ? (status === 'review' || r.confidence < LIKELY ? 'Unsure' : 'Likely') : null;
  const changed = JSON.stringify(p.value) !== JSON.stringify(value);
  const history = changed && hasValue(m, p.value) && has ? [...p.history, { value: p.value, t: p.t, src: p.src }] : p.history;
  const t = [...ev].reverse().find(e => e.t)?.t || p.t;
  const alt = status === 'conflict' && m.type !== 'Image' ? conflictAlt(m, r, ev) : null;
  const next = { ...p, status, value, src, conf, ev, why: r.note || '', alt, history, t };
  const same = ['status', 'value', 'src', 'conf', 'ev', 'why', 'alt'].every(f => JSON.stringify(p[f] ?? null) === JSON.stringify(next[f] ?? null));
  return same ? p : next;
}

// Risk flags the consultant must see on site. Missing answers, conflicts and photo quality
// are already shown by the item statuses and the photo cards, so those categories stay off.
const RISK = new Set(['hazard', 'overlooked', 'regulation']);

function mapFlags(prevFlags, flags, t) {
  const out = {};
  for (const f of flags || []) {
    if (f.resolved || !RISK.has(f.category)) continue;
    const item = (f.relatedItemIds || []).map(id => KEY_OF[id]).find(Boolean);
    const p = prevFlags[f.id];
    out[f.id] = { id: f.id, title: f.title, text: f.text, item, level: f.level, t: p?.t || t, ack: p?.ack || false };
  }
  return out;
}

/** Targets of one capture: the items whose evidence comes from it (same shape as scripted cards). */
function targetsOf(p, res, items) {
  const out = [];
  for (const k of ORDER) {
    const r = res.items[IDS[k].id], it = items[k];
    if (!r || r.userOverridden) continue;
    const hit = (r.evidence || []).some(e => p.type === 'photo' ? e.type === 'photo' && e.file === photoFile(p.key) : e.type === 'transcript' && inWindow(e.timeSeconds, p.win));
    if (!hit) continue;
    if (META[k].type === 'Image') {
      const part = it.value.findIndex(a => a.includes(p.key));
      if (part >= 0) out.push({ item: k, part, photo: p.key, status: it.status === 'filled' || it.status === 'open' ? 'filled' : it.status, conf: it.conf });
    } else out.push({ item: k, value: it.value, status: it.status, conf: it.conf });
  }
  return out;
}

const ISSUE = { blurry: 'blurry', glare_reflection: 'reflection', finger_or_obstruction: 'finger in the frame', too_dark: 'too dark', overexposed: 'overexposed', cut_off: 'cut off' };
const rejectReason = issues => { const s = issues.map(i => ISSUE[i] || i.replace(/_/g, ' ')).join(', ') || 'poor quality'; return s[0].toUpperCase() + s.slice(1) + '. Not filed.'; };

// ---------- live visit ----------
export class LiveVisit {
  constructor({ set, get }) { this.set = set; this.get = get; this.reset(); }

  reset() {
    clearTimeout(this.timer); clearTimeout(this.postTimer); clearTimeout(this.upTimer); clearTimeout(this.patchTimer);
    this.gen = (this.gen || 0) + 1;
    Object.assign(this, {
      visitP: null, visitId: null, heard: new Set(), lastPosted: '', posting: false, postAgain: false,
      photos: new Map(), photoT: {}, pending: [], outbox: new Map(), patching: false, lastSig: '', timer: null, polling: false,
    });
  }

  online() { return !this.get().offline; }

  visit() {
    if (!this.visitP) {
      const gen = this.gen;
      this.visitP = createVisit()
        .then(id => { if (gen === this.gen) this.visitId = id; return id; })
        .catch(err => { if (gen === this.gen) this.visitP = null; throw err; });
    }
    return this.visitP;
  }

  async voiceNote(audio, language) {
    if (!this.online()) throw new Error('Voice notes need an online connection.');
    const gen = this.gen;
    const visitId = await this.visit();
    if (gen !== this.gen) return { id: '', text: '' };
    const response = await postVoiceNote(visitId, audio, language);
    if (gen !== this.gen) return { id: '', text: '' };

    let note = response?.note;
    let result = response?.result;
    let newVoiceQuotes = null;

    // Node backend queues voice notes asynchronously (HTTP 202 { visitId, voiceNoteId, jobId }).
    if (!result && response?.voiceNoteId) {
      for (let attempt = 0; attempt < 40; attempt++) {
        if (gen !== this.gen) return { id: response.voiceNoteId, text: '' };
        result = await getVisit(visitId);
        if (result.processingStatus !== 'processing') break;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      if (gen !== this.gen) return { id: response.voiceNoteId, text: '' };
      if (!result || result.processingStatus === 'failed') {
        throw new Error('Voice note processing failed on the backend.');
      }
      const prevQuotes = new Set(
        ORDER.flatMap(k => (this.get().items[k]?.ev || []).filter(e => e.k === 'quote').map(e => e.text)),
      );
      const voiceQuotes = ORDER.flatMap(k => (result.items[IDS[k].id]?.evidence || [])
        .filter(e => e.type === 'voice_note' && e.quote && !prevQuotes.has(e.quote))
        .map(e => e.quote));
      newVoiceQuotes = new Set(voiceQuotes);
      note = { id: response.voiceNoteId, text: [...newVoiceQuotes].join(' ') };
    }

    if (!result || !note) throw new Error('Unexpected response from voice note API.');

    const targets = ORDER.filter(k => (result.items[IDS[k].id]?.evidence || [])
      .some(e => e.type === 'voice_note' && (
        newVoiceQuotes ? newVoiceQuotes.has(e.quote) : e.file === note.id
      )));
    const id = `voice-${note.id}`;
    this.lastSig = JSON.stringify([result.processingStatus, result.items, result.flags, Object.keys(result.photos)]);
    this.set(n => {
      const before = Object.fromEntries(targets.map(k => [k, n.items[k]]));
      this.applyTo(n, result, [], true);
      const filed = targets.map(item => ({
        item,
        value: n.items[item].value,
        status: n.items[item].status,
        conf: n.items[item].conf,
      }));
      if (note.text || filed.length) {
        const card = {
          id, beat: Math.max(0, n.beat - 1), kind: 'speech', t: 'now',
          quote: { text: note.text || 'Voice note', who: 'Voice note', t: 'now' },
          targets: filed, before, state: 'done',
        };
        n.cards = [card, ...n.cards.filter(c => c.id !== id)];
      }
      if (filed.length) n.snack = id;
      n.fresh = {};
      filed.forEach(target => {
        n.fresh[target.item] = true;
        const m = META[target.item];
        n.open[m.bi + '-' + m.si] = true;
      });
    });
    return note;
  }

  async speak(language) {
    if (!this.online()) throw new Error('Offline');
    const visitId = await this.visit();
    return getSpeech(visitId, language);
  }

  // ---- captures (called inside a state update; network work is deferred) ----

  /** The microphone was on while beat i was the current moment. */
  heardBeat(i) { this.heard.add(i); this.later(() => this.scheduleTranscript()); }

  photo(i, id, key, instant) {
    this.photoT[key] = BEATS[i].t;
    if (!this.photos.has(key)) this.photos.set(key, 'queued');
    this.pending.push({ type: 'photo', i, id, key, instant });
    this.later(() => { this.scheduleUpload(); this.poll(); });
  }

  speech(i, id, instant) {
    this.pending.push({ type: 'speech', i, id, win: windowOf(i), instant, sent: false });
    this.later(() => this.poll());
  }

  /** User changes to these items go to the backend as overrides (latest value wins). */
  sync(n, keys) {
    for (const k of keys) {
      const m = META[k], it = n.items[k];
      if (it.status === 'na' || it.status === 'after') continue;
      for (const part of m.type === 'Image' ? it.value : []) for (const p of part) if (!this.photos.has(p)) this.photos.set(p, 'queued');
      this.outbox.set(k, toRemote(m, it.value));
    }
    if (keys.length) this.later(() => { this.scheduleUpload(); this.schedulePatch(); });
  }

  dirty(k) { return this.outbox.has(k); }

  /** Back online: send what waited. */
  flush() { this.later(() => { this.scheduleTranscript(); this.scheduleUpload(); this.schedulePatch(); this.poll(); }); }

  later(fn) { const gen = this.gen; setTimeout(() => { if (gen === this.gen) fn(); }, 0); }

  // ---- network ----

  transcript() {
    const wins = [...this.heard].sort((a, b) => a - b).map(windowOf);
    return { meetingName: transcript1.meetingName, segments: SEGS.filter(s => wins.some(w => inWindow(s.timeSeconds, w))) };
  }

  scheduleTranscript() { clearTimeout(this.postTimer); this.postTimer = setTimeout(() => this.sendTranscript(), 300); }

  async sendTranscript() {
    if (!this.online()) return;
    if (this.posting) { this.postAgain = true; return; }
    const t = this.transcript(), sig = JSON.stringify(t.segments.map(s => s.timeSeconds));
    const covered = this.pending.filter(p => p.type === 'speech' && this.heard.has(p.i));
    if (!t.segments.length || sig === this.lastPosted) { covered.forEach(p => { p.sent = true; }); this.poll(); return; }
    const gen = this.gen;
    this.posting = true;
    try {
      const visitId = await this.visit();
      await postTranscript(visitId, t);
      if (gen !== this.gen) return;
      this.lastPosted = sig;
      covered.forEach(p => { p.sent = true; });
    } catch (err) { console.warn('[live] transcript not sent', err); if (gen === this.gen) setTimeout(() => this.scheduleTranscript(), 3000); }
    finally {
      if (gen === this.gen) { this.posting = false; if (this.postAgain) { this.postAgain = false; this.scheduleTranscript(); } this.poll(); }
    }
  }

  scheduleUpload() { clearTimeout(this.upTimer); this.upTimer = setTimeout(() => this.upload(), 150); }

  async upload() {
    if (!this.online()) return;
    const keys = [...this.photos].filter(([, s]) => s === 'queued').map(([k]) => k);
    if (!keys.length) return;
    const gen = this.gen;
    keys.forEach(k => this.photos.set(k, 'uploading'));
    try {
      const visitId = await this.visit();
      await postPhotos(visitId, keys);
      if (gen !== this.gen) return;
      keys.forEach(k => this.photos.set(k, 'uploaded'));
    } catch (err) {
      if (gen !== this.gen) return;
      // 409: already on the server (e.g. a retry after a lost response).
      keys.forEach(k => this.photos.set(k, err.status === 409 ? 'uploaded' : 'queued'));
      if (err.status !== 409) { console.warn('[live] photos not uploaded', err); setTimeout(() => this.scheduleUpload(), 3000); }
    }
    this.schedulePatch(); this.poll();
  }

  schedulePatch() { clearTimeout(this.patchTimer); this.patchTimer = setTimeout(() => this.patch(), 100); }

  async patch() {
    if (this.patching || !this.online() || !this.outbox.size) return;
    // A photo must be on the server before it can be put into a slot.
    const ready = [...this.outbox].find(([k, v]) => META[k].type !== 'Image' || Object.values(v).flat().every(f => this.photos.get(keyOfFile(f)) === 'uploaded'));
    if (!ready) return;
    const [k, value] = ready;
    const gen = this.gen;
    this.patching = true;
    try {
      const visitId = await this.visit();
      const res = await patchItem(visitId, IDS[k].id, { value });
      if (gen !== this.gen) return;
      if (this.outbox.get(k) === value) this.outbox.delete(k);
      this.apply(res);
    } catch (err) {
      if (gen !== this.gen) return;
      console.warn('[live] change not saved', k, err);
      if (err.status >= 400 && err.status < 500) this.outbox.delete(k); // the backend refused this value; keep it on the phone
      else { this.patching = false; setTimeout(() => this.schedulePatch(), 3000); return; }
    }
    this.patching = false;
    if (this.outbox.size) this.schedulePatch();
  }

  /** Poll GET /visits/:id while captures are being processed. */
  poll() {
    if (this.polling || !this.pending.length) return;
    this.polling = true;
    const gen = this.gen;
    const tick = async () => {
      if (gen !== this.gen) return;
      if (!this.pending.length) { this.polling = false; return; }
      if (this.online() && this.visitP) {
        try { this.apply(await getVisit(await this.visit())); } catch (err) { console.warn('[live] visit not loaded', err); }
      }
      if (gen === this.gen) this.timer = setTimeout(tick, POLL_MS);
    };
    this.timer = setTimeout(tick, 200);
  }

  ready(p, res) {
    const busy = res.processingStatus === 'processing';
    if (p.type === 'photo') return this.photos.get(p.key) === 'uploaded' && (!!res.photos[photoFile(p.key)] || !busy);
    return p.sent && !this.posting && !busy;
  }

  apply(res) {
    const sig = JSON.stringify([res.processingStatus, res.items, res.flags, Object.keys(res.photos)]);
    const done = this.pending.filter(p => this.ready(p, res));
    if (sig === this.lastSig && !done.length) return;
    this.lastSig = sig;
    this.pending = this.pending.filter(p => !done.includes(p));
    const quiet = done.length > 0 && done.every(p => p.instant);
    this.set(n => this.applyTo(n, res, done, quiet));
  }

  applyTo(n, res, done, quiet) {
    const before = n.items;
    const items = { ...before };
    for (const k of ORDER) {
      const r = res.items[IDS[k].id], p = before[k];
      if (!r || this.dirty(k)) continue;
      if ((p.status === 'na' || p.status === 'after') && p.src === 'you') continue; // set on the phone only
      items[k] = mapItem(k, r, p, this.photoT);
    }
    n.items = items;

    const last = BEATS[Math.max(0, n.beat - 1)];
    const flags = mapFlags(n.flags, res.flags, last?.t);
    const fresh = Object.values(flags).filter(f => !n.flags[f.id]);
    n.flags = flags;
    if (!quiet) for (const f of fresh) {
      n.nudges = n.nudges.filter(x => x.id !== 'risk-' + f.id);
      n.nudges.unshift({ id: 'risk-' + f.id, risk: true, text: f.title + ': ' + f.text, action: 'Show', item: f.item, loc: last?.loc, dismissed: false });
    }

    let surfaced = null;
    for (const p of done.sort((a, b) => a.i - b.i)) {
      const b = BEATS[p.i];
      const targets = targetsOf(p, res, items);
      const flag = Object.values(flags).find(f => targets.some(t => t.item === f.item))?.id;
      const card = { id: p.id, beat: p.i, kind: b.kind, t: b.t, photo: b.photo, quote: b.ev || b.ev2, flag, targets, before: Object.fromEntries(targets.map(t => [t.item, before[t.item]])), state: 'done', test: b.test };
      if (p.type === 'photo') {
        const a = res.photos[photoFile(p.key)];
        if (a && a.qualityOk === false) Object.assign(card, { kind: 'reject', state: 'rejected', reason: rejectReason(a.qualityIssues || []), targets: [], before: {} });
        n.cards = n.cards.map(c => c.id === p.id ? card : c);
      } else {
        if (!targets.length) continue; // nothing was filed from what was said
        const at = n.cards.findIndex(c => c.beat < p.i);
        n.cards = at < 0 ? [...n.cards, card] : [...n.cards.slice(0, at), card, ...n.cards.slice(at)];
      }
      if (!p.instant) surfaced = card;
    }
    if (surfaced) {
      n.snack = surfaced.id;
      n.fresh = {};
      surfaced.targets.forEach(t => { n.fresh[t.item] = true; const m = META[t.item]; n.open[m.bi + '-' + m.si] = true; });
    }
  }
}
