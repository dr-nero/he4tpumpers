// Live backend mode: translates between the prototype's state and the GitHub backend contract
// (shared/contract.types.ts, src/routes/visits.ts, visit_sources.ts, public_upload.ts, visit_export.ts).
import checklistJson from '../../../fixtures/reonic/checklist/checklist.example.en.json';
import { CHECKLIST, VISITS, beatsOf, PHOTOS } from './data.js';
import { META, ORDER, schemaOf, metaOf, orderOf, segIdOfKey, canonicalKey, activeKeysOf, hasValue, imageStatus, sanitizeCopy, validateValue, syncSharedItem } from './engine.js';
import { transcriptOf, segsOf, sec, mmss, who } from './transcript.js';
import {
  API, createVisit, patchVisit, postTranscript, postPhotos, fetchVisitPhotoBlobUrl,
  patchItem, resolveVisitFlag, getVisit, postVoiceNote, postVisitMessage,
  createUploadLink, postSignatures, getVisitExport, getSpeech, photoFile,
} from './api.js';

/** Backend confidence at or above this shows as "Likely", below as "Unsure". */
export const LIKELY = 0.7;
const POLL_MS = 1000;

// ---------- checklist ids ----------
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

const idsFor = (S, k) => {
  const sch = schemaOf(S);
  if (!sch.isCustom) return IDS[k];
  const m = sch.meta[k] || sch.sigs.find(g => g.key === k);
  return m ? { id: m.id, parts: m.partIds || [] } : null;
};

const keyForRemoteId = (S, id) => {
  const sch = schemaOf(S);
  if (!sch.isCustom) return KEY_OF[id] || null;
  return sch.metaById[id]?.key || null;
};

// ---------- bidirectional photo filename ↔ local key lookup ----------
export function keyOfFile(f) {
  if (!f) return null;
  const raw = String(f);
  const low = raw.toLowerCase();
  const base = raw.replace(/\.(jpe?g|png|webp)$/i, '');
  if (PHOTOS[base]) return base;
  if (PHOTOS[base.toLowerCase()]) return base.toLowerCase();
  for (const [k, ph] of Object.entries(PHOTOS)) {
    if (ph?.file?.toLowerCase() === low || ph?.serverFile?.toLowerCase() === low) return k;
  }
  return null;
}

const serverFileOfKey = key => PHOTOS[key]?.serverFile || photoFile(key);

export function toLocal(m, v, S = null) {
  const info = S ? idsFor(S, m.key) : IDS[m.key];
  const parts = info?.parts || [];
  if (m.type === 'Radio') { const i = parts.indexOf(v); return i >= 0 ? m.opts[i] : ''; }
  if (m.type === 'Checkbox') return (Array.isArray(v) ? v : []).map(id => m.opts[parts.indexOf(id)]).filter(Boolean);
  if (m.type === 'Image') return m.parts.map((_, i) => ((v && v[parts[i]]) || []).map(keyOfFile).filter(Boolean));
  return typeof v === 'string' ? v : '';
}

export function toRemote(m, v, S = null) {
  const info = S ? idsFor(S, m.key) : IDS[m.key];
  const parts = info?.parts || [];
  if (m.type === 'Radio') { const i = m.opts.indexOf(v); return i >= 0 ? parts[i] : null; }
  if (m.type === 'Checkbox') return (v || []).map(o => parts[m.opts.indexOf(o)]).filter(Boolean);
  if (m.type === 'Image') return Object.fromEntries(parts.map((p, i) => [p, (v[i] || []).map(serverFileOfKey)]).filter(([, a]) => a.length));
  return v ? String(v) : null;
}

// ---------- transcript windows ----------
const bound = (B, i) => (i < 0 ? -1 : i >= B.length - 1 ? Infinity : sec(B[i].t) + 1);
export const windowOf = (B, i) => [bound(B, i - 1), bound(B, i)];
const inWindow = (t, [a, b]) => t > a && t <= b;

// ---------- response → state ----------
function mapEvidence(evidence, photoT, visit) {
  const out = [];
  for (const e of evidence || []) {
    if (e.type === 'photo') {
      const k = keyOfFile(e.file);
      if (k) out.push({ k: 'photo', photo: k, t: photoT[k], caption: e.caption });
    } else if (e.type === 'transcript') {
      out.push({ k: 'quote', t: mmss(e.timeSeconds), who: who(e.speaker, visit, e.segmentIndex), text: e.quote, s: e.timeSeconds });
    } else if (e.type === 'voice_note') {
      out.push({ k: 'voice_note', file: e.file, t: e.timeSeconds != null ? mmss(e.timeSeconds) : 'now', who: 'Voice note', text: e.quote });
    } else if (e.type === 'external_rule') {
      out.push({ k: 'external_rule', title: e.title, url: e.url, snippet: e.snippet });
    }
  }
  return out;
}

const STATUS = { filled: 'filled', missing: 'open', conflict: 'conflict', needs_human: 'review' };

function conflictAlt(m, r, ev) {
  const said = /conversation says "([^"]*)"/.exec(r.note || '')?.[1];
  const quotes = ev.filter(e => e.k === 'quote' || e.k === 'voice_note');
  const value = said == null ? '' : m.type === 'Checkbox' ? said.split(', ') : said;
  return { value, ev: quotes.length ? quotes : [{ k: 'quote', who: 'Conversation', t: '', text: r.note || '' }] };
}

function mapItem(S, k, r, p, photoT, visit) {
  const m = metaOf(S, k);
  const value = validateValue(m, toLocal(m, r.value, S));
  const has = hasValue(m, value);
  const ev = mapEvidence(r.evidence, photoT, visit);
  let status = STATUS[r.status] || 'open';
  if (m.type === 'Image' && status === 'filled') status = imageStatus(m, value, p.partStatus, p.warn);
  if (status === 'filled' && !has) status = 'open';
  const src = r.userOverridden ? 'you' : has || status !== 'open' ? 'ai' : null;
  const conf = src === 'ai' ? (status === 'review' || r.confidence < LIKELY ? 'Unsure' : 'Likely') : null;
  const changed = JSON.stringify(p.value) !== JSON.stringify(value);
  const history = changed && hasValue(m, p.value) && has ? [...p.history, { value: p.value, t: p.t, src: p.src }] : p.history;
  const t = [...ev].reverse().find(e => e.t)?.t || p.t;
  const alt = status === 'conflict' && m.type !== 'Image' ? conflictAlt(m, r, ev) : null;
  const next = { ...p, status, value, src, conf, ev, why: sanitizeCopy(r.note || ''), alt, history, t };
  const same = ['status', 'value', 'src', 'conf', 'ev', 'why', 'alt'].every(f => JSON.stringify(p[f] ?? null) === JSON.stringify(next[f] ?? null));
  return same ? p : next;
}

const RISK = new Set(['hazard', 'overlooked', 'regulation']);

function mapFlags(S, prevFlags, flags, t) {
  const out = {};
  // Preserve manual consultant flags created locally on the phone
  for (const [fid, pf] of Object.entries(prevFlags || {})) {
    if (pf.manual) out[fid] = pf;
  }
  for (const f of flags || []) {
    if (f.resolved || !RISK.has(f.category)) continue;
    const item = (f.relatedItemIds || []).map(id => keyForRemoteId(S, id)).find(Boolean);
    const p = prevFlags[f.id];
    out[f.id] = { id: f.id, title: f.title, text: sanitizeCopy(f.text), item, level: f.level, t: p?.t || t, ack: p?.ack || false };
  }
  return out;
}

function targetsOf(S, p, res, items) {
  const out = [];
  for (const k of orderOf(S)) {
    const info = idsFor(S, k);
    if (!info) continue;
    const r = res.items[info.id], it = items[k];
    if (!r || r.userOverridden) continue;
    const hit = (r.evidence || []).some(e =>
      p.type === 'photo'
        ? e.type === 'photo' && (e.file === serverFileOfKey(p.key) || e.file === photoFile(p.key))
        : e.type === 'transcript' && inWindow(e.timeSeconds, p.win)
    );
    if (!hit) continue;
    if (metaOf(S, k).type === 'Image') {
      const part = it.value.findIndex(a => a.includes(p.key));
      if (part >= 0) out.push({ item: k, part, photo: p.key, status: it.status === 'filled' || it.status === 'open' ? 'filled' : it.status, conf: it.conf });
    } else {
      out.push({ item: k, value: it.value, status: it.status, conf: it.conf });
    }
  }
  return out;
}

const ISSUE = { blurry: 'blurry', glare_reflection: 'reflection', finger_or_obstruction: 'finger in the frame', too_dark: 'too dark', overexposed: 'overexposed', cut_off: 'cut off' };
const rejectReason = issues => {
  const s = (issues || []).map(i => ISSUE[i] || i.replace(/_/g, ' ')).join(', ') || 'poor quality';
  return s[0].toUpperCase() + s.slice(1) + '. Not filed.';
};

// ---------- live visit controller ----------
export class LiveVisit {
  constructor({ set, get }) { this.set = set; this.get = get; this.reset(); }

  reset() {
    clearTimeout(this.timer); clearTimeout(this.postTimer); clearTimeout(this.upTimer); clearTimeout(this.patchTimer);
    this.gen = (this.gen || 0) + 1;
    Object.assign(this, {
      visitP: null, visitId: null, heard: new Set(), lastPosted: '', posting: false, postAgain: false,
      photos: new Map(), photoT: {}, fetchingFiles: new Set(), pending: [], outbox: new Map(), patching: false, lastSig: '', timer: null, polling: false,
    });
  }

  online() { return !this.get().offline; }

  visit() {
    if (!this.visitP) {
      const gen = this.gen;
      const S = this.get();
      const vMeta = S.customVisitMeta || VISITS.find(v => v.id === S.visit);
      const sch = schemaOf(S);
      const initPayload = {
        checklistType: sch.type || 'h360Offer',
        ...(sch.isCustom && sch.rawJson ? { checklist: sch.rawJson } : {}),
        ...(vMeta?.name ? { customerName: vMeta.name } : {}),
        ...(vMeta?.place ? { siteAddress: vMeta.place } : {}),
        ...(vMeta?.phone ? { customerPhone: vMeta.phone } : {}),
        ...(vMeta?.email ? { customerEmail: vMeta.email } : {}),
        ...(S.scope?.length ? { projectTags: S.scope } : {}),
        recordingConsent: Boolean(S.consent),
        meetingName: transcriptOf(S.visit, S.customTranscript)?.meetingName || vMeta?.title || sch.name,
      };
      this.visitP = createVisit(initPayload)
        .then(id => { if (gen === this.gen) this.visitId = id; return id; })
        .catch(err => { if (gen === this.gen) this.visitP = null; throw err; });
    }
    return this.visitP;
  }

  async syncMeta(body) {
    if (!this.online()) return null;
    try {
      const visitId = await this.visit();
      return await patchVisit(visitId, body);
    } catch (err) {
      console.warn('[live] visit metadata sync skipped', err);
      return null;
    }
  }

  // Register any externally uploaded photo (e.g. homeowner magic-link upload `/public/upload/:token`)
  async ensureExternalPhotos(res) {
    if (!this.visitId || !res?.photos) return;
    let added = false;
    for (const file of Object.keys(res.photos)) {
      if (keyOfFile(file) || this.fetchingFiles.has(file)) continue;
      this.fetchingFiles.add(file);
      const blobUrl = await fetchVisitPhotoBlobUrl(this.visitId, file).catch(() => null);
      if (blobUrl) {
        const dynKey = 'remote_' + file.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
        PHOTOS[dynKey] = { img: blobUrl, file, serverFile: file, label: `Uploaded: ${file}` };
        this.photos.set(dynKey, 'uploaded');
        added = true;
      }
    }
    if (added) {
      this.lastSig = '';
      this.apply(res);
    }
  }

  async waitUntilProcessed(visitId, gen, maxPolls = 45) {
    let result = null;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      if (gen !== this.gen) return null;
      result = await getVisit(visitId);
      if (result.processingStatus !== 'processing') break;
      await new Promise(r => setTimeout(r, 500));
    }
    return result;
  }

  async voiceNote(audioOrText, language = 'en', transcriptText = '') {
    if (!this.online()) throw new Error('Voice notes need an online connection in live mode.');
    const gen = this.gen;
    const visitId = await this.visit();
    if (gen !== this.gen) return { id: '', text: '' };
    const response = await postVoiceNote(visitId, audioOrText, language, transcriptText);
    if (gen !== this.gen) return { id: '', text: '' };

    let note = response?.note;
    let result = response?.result;
    let newVoiceQuotes = null;

    if (!result && response?.voiceNoteId) {
      result = await this.waitUntilProcessed(visitId, gen);
      if (gen !== this.gen) return { id: response.voiceNoteId, text: '' };
      if (!result || result.processingStatus === 'failed') {
        throw new Error('Voice note processing failed on the backend.');
      }
      const S = this.get();
      const prevQuotes = new Set(
        orderOf(S).flatMap(k => (S.items[k]?.ev || []).filter(e => e.k === 'quote' || e.k === 'voice_note').map(e => e.text)),
      );
      const voiceQuotes = orderOf(S).flatMap(k => {
        const info = idsFor(S, k);
        return (result.items[info?.id]?.evidence || [])
          .filter(e => e.type === 'voice_note' && e.quote && !prevQuotes.has(e.quote))
          .map(e => e.quote);
      });
      newVoiceQuotes = new Set(voiceQuotes);
      note = { id: response.voiceNoteId, text: [...newVoiceQuotes].join(' ') || (typeof audioOrText === 'string' ? audioOrText : transcriptText) };
    }

    if (!result || !note) throw new Error('Unexpected response from voice note API.');

    const S0 = this.get();
    const targets = orderOf(S0).filter(k => {
      const info = idsFor(S0, k);
      return (result.items[info?.id]?.evidence || []).some(e => e.type === 'voice_note' && (
        newVoiceQuotes ? newVoiceQuotes.has(e.quote) : e.file === note.id
      ));
    });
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
      const textShown = note.text || 'Voice note processed';
      n.ingestedSources.unshift({
        id, kind: 'voice_note', from: 'On-site voice note (backend)', subject: `Voice note (${language.toUpperCase()})`,
        text: textShown, appliedCount: filed.length, at: 'now',
      });
      const card = {
        id, beat: Math.max(0, n.beat - 1), kind: 'voice_note', t: 'now',
        quote: { k: 'voice_note', text: textShown, who: 'Voice note', t: 'now' },
        targets: filed, before, state: 'done',
      };
      n.cards = [card, ...n.cards.filter(c => c.id !== id)];
      if (filed.length) n.snack = id;
      n.fresh = {};
      filed.forEach(target => {
        const ck = canonicalKey(n, target.item);
        n.fresh[ck] = true;
        n.open[segIdOfKey(n, ck)] = true;
      });
    });
    return note;
  }

  async ingestMessage({ sourceType = 'email', from, subject, body }) {
    if (!this.online()) throw new Error('Offline');
    const gen = this.gen;
    const visitId = await this.visit();
    const resp = await postVisitMessage(visitId, { sourceType, from, subject, body });
    const result = await this.waitUntilProcessed(visitId, gen);
    if (gen !== this.gen || !result) return 0;
    let changedCount = 0;
    this.set(n => {
      const prev = { ...n.items };
      this.applyTo(n, result, [], false);
      changedCount = orderOf(n).filter(k => JSON.stringify(prev[k]?.value) !== JSON.stringify(n.items[k]?.value)).length;
      n.ingestedSources.unshift({
        id: resp?.messageId || ('msg_' + Date.now()),
        kind: 'email', from: from || 'Homeowner', subject: subject || 'Follow-up message',
        text: body, appliedCount: changedCount, at: 'now',
      });
    });
    return changedCount;
  }

  async requestMissingFromOwner({ requestedInfo, toPhoneNumber }) {
    const visitId = await this.visit();
    return createUploadLink(visitId, { requestedInfo, toPhoneNumber });
  }

  async finalizeSignatures({ signatures, plannerNote }) {
    if (!this.online()) return;
    const visitId = await this.visit();
    if (signatures?.length) {
      await postSignatures(visitId, signatures).catch(err => console.warn('[live] signature save skipped', err));
    }
    await patchVisit(visitId, { status: 'finalized', plannerNote: plannerNote || null }).catch(err => console.warn('[live] finalize patch skipped', err));
  }

  async fetchExport(format = 'json') {
    const visitId = await this.visit();
    return getVisitExport(visitId, format);
  }

  async resolveFlag(flagId, note) {
    if (!this.online()) return;
    const visitId = await this.visit();
    const res = await resolveVisitFlag(visitId, flagId, note);
    this.apply(res);
  }

  async speak(language, fallbackText = '') {
    if (!this.online()) throw new Error('Offline');
    const visitId = await this.visit();
    return getSpeech(visitId, language, fallbackText);
  }

  // ---- captures ----
  heardBeat(i) { this.heard.add(i); this.later(() => this.scheduleTranscript()); }

  photo(i, id, key, instant) {
    this.photoT[key] = beatsOf(this.get())[i]?.t;
    if (!this.photos.has(key)) this.photos.set(key, 'queued');
    this.pending.push({ type: 'photo', i, id, key, instant });
    this.later(() => { this.scheduleUpload(); this.poll(); });
  }

  speech(i, id, instant) {
    this.pending.push({ type: 'speech', i, id, win: windowOf(beatsOf(this.get()), i), instant, sent: false });
    this.later(() => this.poll());
  }

  sync(n, keys) {
    for (const k of keys) {
      const m = metaOf(n, k), it = n.items[k];
      if (!m || !it || ['na', 'after', 'specialist'].includes(it.status)) continue;
      for (const part of m.type === 'Image' ? it.value : []) for (const p of part) if (!this.photos.has(p)) this.photos.set(p, 'queued');
      this.outbox.set(k, toRemote(m, it.value, n));
    }
    if (keys.length) this.later(() => { this.scheduleUpload(); this.schedulePatch(); });
  }

  dirty(k) { return this.outbox.has(k); }

  flush() { this.later(() => { this.scheduleTranscript(); this.scheduleUpload(); this.schedulePatch(); this.poll(); }); }

  later(fn) { const gen = this.gen; setTimeout(() => { if (gen === this.gen) fn(); }, 0); }

  // ---- network ----
  transcript() {
    const S = this.get(), B = beatsOf(S), wins = [...this.heard].sort((a, b) => a - b).map(i => windowOf(B, i));
    const tr = transcriptOf(S.visit, S.customTranscript);
    return { meetingName: tr.meetingName, segments: segsOf(S.visit, S.customTranscript).filter(s => wins.some(w => inWindow(s.timeSeconds, w))) };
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
    } catch (err) {
      console.warn('[live] transcript not sent', err);
      if (gen === this.gen) setTimeout(() => this.scheduleTranscript(), 3000);
    } finally {
      if (gen === this.gen) {
        this.posting = false;
        if (this.postAgain) { this.postAgain = false; this.scheduleTranscript(); }
        this.poll();
      }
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
      const resp = await postPhotos(visitId, keys);
      if (gen !== this.gen) return;
      keys.forEach((k, idx) => {
        const meta = resp?.photos?.[idx];
        if (meta?.filename && PHOTOS[k]) PHOTOS[k].serverFile = meta.filename;
        this.photos.set(k, 'uploaded');
      });
    } catch (err) {
      if (gen !== this.gen) return;
      keys.forEach(k => this.photos.set(k, err.status === 409 ? 'uploaded' : 'queued'));
      if (err.status !== 409) {
        console.warn('[live] photos not uploaded', err);
        setTimeout(() => this.scheduleUpload(), 3000);
      }
    }
    this.schedulePatch();
    this.poll();
  }

  schedulePatch() { clearTimeout(this.patchTimer); this.patchTimer = setTimeout(() => this.patch(), 100); }

  async patch() {
    if (this.patching || !this.online() || !this.outbox.size) return;
    const S = this.get();
    const ready = [...this.outbox].find(([k, v]) =>
      metaOf(S, k)?.type !== 'Image' || Object.values(v || {}).flat().every(f => this.photos.get(keyOfFile(f)) === 'uploaded')
    );
    if (!ready) return;
    const [k, value] = ready;
    const info = idsFor(S, k);
    if (!info) { this.outbox.delete(k); return; }
    const gen = this.gen;
    this.patching = true;
    try {
      const visitId = await this.visit();
      const res = await patchItem(visitId, info.id, { value });
      if (gen !== this.gen) return;
      if (this.outbox.get(k) === value) this.outbox.delete(k);
      this.apply(res);
    } catch (err) {
      if (gen !== this.gen) return;
      console.warn('[live] change not saved', k, err);
      if (err.status >= 400 && err.status < 500) this.outbox.delete(k);
      else { this.patching = false; setTimeout(() => this.schedulePatch(), 3000); return; }
    }
    this.patching = false;
    if (this.outbox.size) this.schedulePatch();
  }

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
    if (p.type === 'photo') {
      const sf = serverFileOfKey(p.key);
      return this.photos.get(p.key) === 'uploaded' && (!!res.photos[sf] || !!res.photos[photoFile(p.key)] || !busy);
    }
    return p.sent && !this.posting && !busy;
  }

  apply(res) {
    void this.ensureExternalPhotos(res);
    const sig = JSON.stringify([res.processingStatus, res.items, res.flags, Object.keys(res.photos || {})]);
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
    for (const k of orderOf(n)) {
      const info = idsFor(n, k);
      if (!info) continue;
      const r = res.items?.[info.id], p = before[k];
      if (!r || !p || this.dirty(k)) continue;
      if (['na', 'after', 'specialist'].includes(p.status) && p.src === 'you') continue;
      items[k] = mapItem(n, k, r, p, this.photoT, n.visit);
    }
    n.items = items;

    const B = beatsOf(n), last = B[Math.max(0, n.beat - 1)];
    const flags = mapFlags(n, n.flags, res.flags, last?.t);
    const fresh = Object.values(flags).filter(f => !n.flags[f.id]);
    n.flags = flags;
    const activeSet = new Set(activeKeysOf(n));
    if (!quiet) for (const f of fresh) {
      const ck = f.item ? canonicalKey(n, f.item) : null;
      if (ck && !activeSet.has(ck)) continue;
      n.nudges = n.nudges.filter(x => x.id !== 'risk-' + f.id);
      n.nudges.unshift({ id: 'risk-' + f.id, risk: true, text: f.title + ': ' + f.text, action: 'Show', item: ck || f.item, loc: last?.loc, dismissed: false });
    }

    let surfaced = null;
    for (const p of done.sort((a, b) => a.i - b.i)) {
      const b = B[p.i];
      if (!b) continue;
      const targets = targetsOf(n, p, res, items);
      const flag = Object.values(flags).find(f => targets.some(t => t.item === f.item))?.id;
      const card = { id: p.id, beat: p.i, kind: b.kind, t: b.t, photo: b.photo, quote: b.ev || b.ev2, flag, targets, before: Object.fromEntries(targets.map(t => [t.item, before[t.item]])), state: 'done', test: b.test };
      if (p.type === 'photo') {
        const a = res.photos?.[serverFileOfKey(p.key)] || res.photos?.[photoFile(p.key)];
        const failedQuality = a && (a.qualityOk === false || a.retake?.needed === true);
        if (failedQuality) {
          const reason = a.retake?.message ? a.retake.message.replace(/\.?$/, '. Not filed.') : rejectReason(a.qualityIssues || a.retake?.reasons || []);
          Object.assign(card, { kind: 'reject', state: 'rejected', reason, targets: [], before: {} });
        }
        n.cards = n.cards.map(c => (c.id === p.id ? card : c));
      } else {
        if (!targets.length) continue;
        const at = n.cards.findIndex(c => c.beat < p.i);
        n.cards = at < 0 ? [...n.cards, card] : [...n.cards.slice(0, at), card, ...n.cards.slice(at)];
      }
      if (!p.instant) surfaced = card;
    }
    if (surfaced) {
      n.snack = surfaced.id;
      n.fresh = {};
      surfaced.targets.forEach(t => {
        const ck = canonicalKey(n, t.item);
        if (!activeSet.has(ck)) return;
        n.fresh[ck] = true;
        n.open[segIdOfKey(n, ck)] = true;
      });
    }
  }
}
