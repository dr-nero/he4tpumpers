import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { CHECKLIST, LOCS, PHOTOS, VF, BEATS, VISITS, VOICE } from './data.js';
import { META, ORDER, SIGS, TOTAL, initState, draft, setItem, addPhoto, removePhoto, resolveBeat, applyBeatNudges, isDone, needsAttention, hasValue, valueText, photoLabel, photoLocations } from './engine.js';
import { LIVE, LiveVisit } from './remote.js';
import { audioBlobToWav } from './api.js';
import { SEGS, sec, mmss, segmentOf, who } from './transcript.js';
import { Icon } from './icons.jsx';

const cx = (...a) => a.filter(Boolean).join(' ');
const STATUS = {
  filled: ['Filled', 'ok'], open: ['Open', 'mute'], missing: ['Missing', 'warn'], conflict: ['Conflict', 'bad'],
  review: ['Needs review', 'info'], na: ['Not applicable', 'mute'], after: ['After visit', 'mute'], waiting: ['Waiting', 'mute'],
};
const beatsOf = S => S.visit === 'becker' ? BEATS : [];
const visitOf = S => VISITS.find(v => v.id === S.visit) || VISITS[2];
const shownStatus = (S, k, phase) => {
  const it = S.items[k], m = META[k];
  if (it.status === 'open' && m.req && (S.marked[k] || phase === 'gaps')) return 'missing';
  return it.status;
};
const flagOf = (S, k) => Object.values(S.flags).find(f => f.item === k);
const attention = (S, k) => needsAttention(S.items[k]) || shownStatus(S, k) === 'missing' || !!flagOf(S, k);
const itemName = (k, part) => { const m = META[k]; return m.type === 'Image' && part != null && m.parts.length > 1 ? m.parts[part].title : m.title; };

// Round status icon in front of every segment and question. Each state has its own glyph, not just a color.
const DOT = {
  filled: ['ok', 'check', 'Filled'], open: ['open', null, 'Open'], missing: ['warn', '!', 'Missing'], conflict: ['bad', '!', 'Conflict'],
review: ['info', '?', 'Needs review'], na: ['mute', '–', 'Not applicable'], after: ['mute', 'clock', 'After the visit'],
};
function StatusDot({ status }) {
  const [tone, glyph, label] = DOT[status] || DOT.open;
  return <span className={'sdot ' + tone} role="img" aria-label={label} title={label}>{glyph && glyph.length > 1 ? <Icon n={glyph} s={13} /> : glyph}</span>;
}
// the icon shows the answer's status only; risk flags show as the warning box under the item
const itemDot = (S, k) => shownStatus(S, k);
const segDot = (S, keys) => {
  const st = keys.map(k => itemDot(S, k));
  for (const s of ['conflict', 'missing', 'review']) if (st.includes(s)) return s;
  return keys.every(k => isDone(S.items[k])) ? 'filled' : 'open';
};

// Block icon: what the block is about.
function BlockIcon({ blk }) {
  const n = blk.short === 'PV' ? 'sun' : blk.short === 'Heat pump' ? 'fan' : 'zap';
  return <span className="blk-ic" aria-hidden="true"><Icon n={n} s={18} /></span>;
}

function Badge({ status }) {
  const [label, tone] = STATUS[status] || STATUS.open;
  return <span className={'badge ' + tone}>{label}</span>;
}
// Only optional items are tagged: anything without a tag is required.
function ReqTag({ req }) { return req ? null : <span className="badge mute">Optional</span>; }

function ConfTag({ conf }) {
  return <span className={cx('ctag', conf === 'Unsure' && 'unsure')}><Icon n="spark" s={12} />{conf || 'AI'}</span>;
}

function AIValue({ it, m, compact, quietLikely }) {
  const text = valueText(m, it);
  if (!text) return null;
  const ai = it.src === 'ai' && !['na', 'after'].includes(it.status);
  return <span className={cx('val', it.src === 'you' && 'you', compact && 'compact')}>{it.src === 'you' && <Icon n="check" s={14} />}<span className="vt">{text}</span>{ai && !(quietLikely && it.conf !== 'Unsure') && <ConfTag conf={it.conf} />}</span>;
}

function Thumb({ id, size = 48, alt }) {
  const ph = PHOTOS[id];
  return <img className="thumb" src={ph.img} width={size} height={size} alt={alt ?? ph.label} style={{ width: size, height: size }} />;
}

function Evidence({ ev, onQuote }) {
  if (!ev?.length) return <p className="muted small">No evidence yet.</p>;
  return (
    <ul className="evlist">
      {ev.map((e, i) => e.k === 'photo' ? (
        <li key={i} className="ev"><Thumb id={e.photo} size={56} /><div><div className="body-m">{photoLabel(e.photo)}</div><div className="small muted">Photo{e.t ? ' · ' + e.t : ''}</div></div></li>
      ) : (
        onQuote && segmentOf(e.text) >= 0
          ? <li key={i}><button className="ev ev-link" onClick={() => onQuote(e)} aria-label={'Show in transcript: ' + e.text}><span className="qtile"><Icon n="quote" s={18} /></span><div className="grow"><div className="quote">“{e.text}”</div><div className="small muted">{e.who} · {e.t}</div></div><Icon n="right" s={18} className="muted" /></button></li>
          : <li key={i} className="ev"><span className="qtile"><Icon n="quote" s={18} /></span><div><div className="quote">“{e.text}”</div><div className="small muted">{e.who} · {e.t}</div></div></li>
      ))}
    </ul>
  );
}

function Header({ title, sub, onBack, backLabel = 'Back', right }) {
  return (
    <div className="hdr">
      {onBack ? <button className="icon-btn" aria-label={backLabel} onClick={onBack}><Icon n="left" /></button> : <span className="hdr-sp" />}
      <div className="grow hdr-t"><div className="title">{title}</div>{sub && <div className="small muted">{sub}</div>}</div>
      {right || <span className="hdr-sp" />}
    </div>
  );
}

const TAG = { PV: 'solar', Battery: 'storage', Wallbox: '', 'Heat pump': 'hp' };

// ---------------- start ----------------

function StartScreen({ act }) {
  return (
    <div className="screen">
      <div className="scroll pad">
        <p className="small muted top-eyebrow">Today · 3 visits</p>
        <h1 className="h-lg">Your visits</h1>
        <ol className="visits">
          {VISITS.map(v => (
            <li key={v.id}>
              <button className="card visit" onClick={() => act.openVisit(v.id)}>
                <span className="vtime"><b>{v.time}</b></span>
                <span className="grow">
                  <span className="title block">{v.name}</span>
                  <span className="small muted block row-i"><Icon n="pin" s={14} />{v.place}</span>
                  <span className="chips">{v.tags.map(t => <span key={t} className={cx('chip', TAG[t])}>{t}</span>)}</span>
                </span>
                <Icon n="right" s={18} className="muted" />
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

// ---------------- permissions with device test ----------------

function PermScreen({ S, set, act }) {
  const v = visitOf(S);
  const blocked = S.mic !== 'granted';
  const [cam, setCam] = useState('testing');
  const [mic, setMic] = useState('listening');
  useEffect(() => { const t = setTimeout(() => setCam('ok'), 900); return () => clearTimeout(t); }, []);
  // the mic test runs by itself, like the camera: listen, then report
  useEffect(() => { setMic('listening'); const t = setTimeout(() => setMic(blocked ? 'fail' : 'ok'), 2200); return () => clearTimeout(t); }, [S.mic]);
  return (
    <div className="screen">
      <Header title="Check camera and microphone" sub={v.name + ' · ' + v.time} onBack={() => set(n => { n.screen = 'start'; })} />
      <div className="scroll pad-s">
        <section className="card test">
          <div className="test-h"><Icon n="camera" /><span className="grow body-m">Camera</span>
            {cam === 'ok' ? <span className="badge ok"><Icon n="check" s={12} />Works</span> : <span className="badge mute">Testing…</span>}</div>
          <div className="cam-test">
            <div className="preview" role="img" aria-label="Live camera preview" style={{ backgroundImage: `url(${VF.table})` }}>{cam !== 'ok' && <span className="spinner" aria-hidden="true" />}</div>
          </div>
        </section>
        <section className="card test">
          <div className="test-h"><Icon n={blocked ? 'micOff' : 'mic'} /><span className="grow body-m">Microphone</span>
            {mic === 'ok' && <span className="badge ok"><Icon n="check" s={12} />Works</span>}
            {mic === 'fail' && <span className="badge warn">No access</span>}
            {mic === 'listening' && <span className="badge mute">Testing…</span>}</div>
          <div className={cx('meter', mic !== 'fail' && 'on')} aria-hidden="true">{Array.from({ length: 24 }).map((_, i) => <i key={i} style={{ animationDelay: (i % 6) * 0.09 + 's' }} />)}</div>
          {mic === 'fail' && <p className="small" aria-live="polite">The browser blocks the microphone. Allow it in the browser settings, or continue with photos only.</p>}
        </section>
        <section className="card test">
          <div className="test-h"><Icon n="user" /><span className="grow body-m">Homeowner consent</span></div>
          <label className="check-row in-card">
            <input type="checkbox" checked={S.consent} onChange={e => { const c = e.target.checked; set(n => { n.consent = c; }); }} />
            <span>The homeowner agreed to recording photos and audio</span>
          </label>
        </section>
      </div>
      <div className="footer"><button className="btn primary wide" disabled={!S.consent} onClick={() => set(n => { n.screen = 'live'; })}><Icon n="mic" s={18} />Start capturing</button></div>
    </div>
  );
}

// ---------------- live: status panel + checklist ----------------

function StatusPanel({ S, set }) {
  const audioOn = S.mic === 'granted' && S.consent && !S.muted;
  return (
    <div className="status" role="region" aria-label="Recording status">
      <div className="st-main">
        <span className={cx('st-ind', !audioOn && 'off')} title={audioOn ? 'Audio is coming in' : 'No audio'}>
          {audioOn ? <span className="bars" aria-label="Audio level"><i /><i /><i /><i /></span> : <Icon n="micOff" s={18} title="Microphone off" />}
        </span>
        <div className="grow">
          <div className="body-m clamp1">{audioOn ? 'Recording' : S.muted ? 'Audio paused' : 'Photos only'}</div>
        </div>
      </div>
      <span className={cx('st-ind', S.offline && 'warn')} title={S.offline ? 'Offline' : 'Online'}>
        <Icon n={S.offline ? 'wifiOff' : 'wifi'} s={18} title={S.offline ? 'Offline' : 'Online'} />{S.offline && S.queue.length > 0 && <span className="caption">{S.queue.length}</span>}
      </span>
      <button className="btn primary sm finish" onClick={() => set(n => { n.screen = 'gaps'; })}>Finish</button>
    </div>
  );
}

function LiveScreen({ S, set, act, language, setLanguage }) {
  const nudge = S.nudges.find(x => !x.dismissed);
  const more = S.nudges.filter(x => !x.dismissed).length - 1;
  const audioOn = S.mic === 'granted' && S.consent;
  const readSummary = () => readVisitSummary(S, act, language);
  return (
    <div className="screen live">
      <StatusPanel S={S} set={set} />
      <div className="row-c" role="group" aria-label="Voice language">
        <span className="small muted">Voice</span>
        {['en', 'de'].map(lang => <button key={lang} className={cx('btn sm', language === lang && 'on')} aria-pressed={language === lang} onClick={() => setLanguage(lang)}>{lang.toUpperCase()}</button>)}
        <button className="btn sm push" onClick={readSummary}>Read summary</button>
      </div>
      {S.offline && language === 'de' && <div className="banner warn tight" role="status">German input: offline accuracy limited</div>}
      {S.offline && <div className="banner warn tight"><Icon n="wifiOff" s={18} /><div className="grow small"><b>Offline.</b> {S.queue.length ? `${S.queue.length} capture${S.queue.length > 1 ? 's' : ''} saved on the phone.` : 'Captures are saved on the phone.'} They're filed when you're back online.</div></div>}
      {!audioOn && <div className="banner warn tight"><Icon n="micOff" s={18} /><div className="grow small"><b>Mic off.</b> Photos still work. Spoken answers won't fill in.</div></div>}
      {nudge && (
        <div className={cx('nudge', nudge.risk && 'risk')} role="status">
          <Icon n={nudge.risk ? 'alert' : nudge.go ? 'flag' : 'help'} s={18} />
          <div className="grow small">{nudge.text}{more > 0 && <span className="muted"> · {more} more</span>}</div>
          <button className="btn sm" onClick={() => act.nudge(nudge)}>{nudge.action}</button>
          <button className="icon-btn" aria-label="Dismiss" onClick={() => set(n => { n.nudges = n.nudges.map(x => x.id === nudge.id ? { ...x, dismissed: true } : x); })}><Icon n="x" s={16} /></button>
        </div>
      )}
      <ChecklistView S={S} set={set} act={act} />
      <Snack S={S} set={set} act={act} />
      <div className="dock">
        <button className="dock-btn" aria-haspopup="dialog" onClick={() => set(n => { n.sheet = { type: 'timeline' }; })}>
          <span className="dock-ic"><Icon n="clock" /></span><span className="caption">Timeline</span>
        </button>
        <button className="cam-btn" aria-label="Open camera" onClick={() => set(n => { n.camera = true; })}><Icon n="camera" s={28} /></button>
        <button className={cx('dock-btn', S.muted && 'muted')} aria-pressed={S.muted} disabled={!audioOn} onClick={() => set(n => { n.muted = !n.muted; n.toast = { text: n.muted ? 'Audio recording paused.' : 'Audio recording on.' }; })}>
          <span className="dock-ic"><Icon n={S.muted || !audioOn ? 'micOff' : 'mic'} /></span><span className="caption">{S.muted ? 'Unmute' : 'Mute'}</span>
        </button>
      </div>
      {S.camera && <CameraView S={S} set={set} act={act} />}
    </div>
  );
}

async function readVisitSummary(S, act, language) {
  const done = ORDER.filter(k => isDone(S.items[k])).length;
  const open = ORDER.length - done;
  let text = language === 'de'
    ? `${done} von ${ORDER.length} Punkten ausgefüllt. ${open} Punkte offen. ${Object.keys(S.flags).length} Risiken für die Planung.`
    : `${done} of ${ORDER.length} items complete. ${open} items open. ${Object.keys(S.flags).length} risks for planning.`;
  if (LIVE && !S.offline) {
    try {
      const response = await act.speak(language);
      if (response.audio) {
        const url = URL.createObjectURL(response.audio);
        const audio = new Audio(url);
        audio.addEventListener('ended', () => URL.revokeObjectURL(url), { once: true });
        audio.addEventListener('error', () => URL.revokeObjectURL(url), { once: true });
        try { await audio.play(); }
        catch (error) { URL.revokeObjectURL(url); throw error; }
        return;
      }
      if (response.text) text = response.text;
    } catch (error) {
      console.warn('[live] summary speech unavailable; using browser voice', error);
    }
  }
  if (!window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = language === 'de' ? 'de-DE' : 'en-GB';
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function DeskLayout({ S, set, act, language, setLanguage }) {
  const [selected, setSelected] = useState(() => ORDER[0]);
  const item = META[selected], value = S.items[selected];
  const photos = [...new Set([
    ...(item.type === 'Image' ? value.value.flat() : []),
    ...value.ev.filter(e => e.k === 'photo').map(e => e.photo),
  ])];
  const flags = Object.values(S.flags);
  const costs = flags.flatMap(flag => [...flag.text.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{2})?\s*€/g)]
    .map(match => Number(match[1].replace(/[.,]/g, ''))));
  const estimate = costs.length ? costs.reduce((sum, amount) => sum + amount, 0) : null;
  const photoItem = ORDER.find(key => META[key].type === 'Image');

  return (
    <div className="desk">
      <header className="desk-head">
        <div><div className="title">Site Visit Copilot</div><div className="small muted">{visitOf(S).name} · {S.offline ? 'Offline' : 'Online'}</div></div>
        <div className="desk-head-actions">
          <div className="row-c" role="group" aria-label="Voice language">
            {['en', 'de'].map(lang => <button key={lang} className={cx('btn sm', language === lang && 'on')} aria-pressed={language === lang} onClick={() => setLanguage(lang)}>{lang.toUpperCase()}</button>)}
          </div>
          <button className="btn" onClick={() => readVisitSummary(S, act, language)}>Read summary</button>
          <button className="btn primary" onClick={() => set(n => { n.screen = 'handoff'; })}>Report / export</button>
        </div>
      </header>
      <div className="desk-toolbar" aria-label="Visit capture tools">
        <span className="small muted">Capture</span>
        <button className="btn sm" onClick={() => set(n => { n.sheet = { type: 'voice', k: selected }; })}><Icon n="mic" s={16} />Voice note</button>
        <button className="btn sm" onClick={() => set(n => { n.sheet = { type: 'add', k: photoItem, part: 0 }; })}><Icon n="upload" s={16} />Upload photo</button>
        <button className="btn sm" onClick={() => set(n => { n.sheet = { type: 'timeline' }; })}><Icon n="clock" s={16} />Timeline</button>
        <span className="grow" />
        <button className="btn sm" aria-pressed={S.muted} onClick={() => set(n => { n.muted = !n.muted; })}><Icon n={S.muted ? 'micOff' : 'mic'} s={16} />{S.muted ? 'Unmute' : 'Mute'}</button>
      </div>
      <div className="desk-columns">
        <section className="desk-panel desk-checklist">
          <h1 className="title">Checklist</h1>
          <div className="desk-table-wrap">
            <table className="desk-table">
              <thead><tr><th>Item</th><th>Status</th><th>Source</th><th>Note</th></tr></thead>
              <tbody>{ORDER.map(key => {
                const meta = META[key], it = S.items[key];
                const status = shownStatus(S, key);
                const source = it.src === 'ai' ? 'Copilot' : it.src === 'you' ? 'You' : '—';
                return <tr key={key} className={cx(key === selected && 'selected', S.fresh[key] && 'fresh')} onClick={() => setSelected(key)}>
                  <td><button className="desk-item" onClick={() => setSelected(key)}>{meta.title}{meta.req ? ' *' : ''}</button></td>
                  <td><Badge status={status} /></td>
                  <td>{source}</td>
                  <td className="desk-note">{it.why || it.reason || valueText(meta, it) || '—'}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </section>
        <aside className="desk-side">
          <section className="desk-panel">
            <div className="desk-panel-title"><h2 className="title">Photo evidence</h2><span className="small muted">{item.title}</span></div>
            {photos.length
              ? <div className="desk-photos">{photos.map(photo => <div key={photo}><Thumb id={photo} size={160} /><div className="caption muted">{photoLabel(photo)}</div></div>)}</div>
              : <p className="small muted">No photo evidence for this item yet.</p>}
          </section>
          <section className="desk-panel">
            <h2 className="title">Flags</h2>
            {flags.length ? <div className="desk-flags">{flags.map(flag => <div className="flagcard static" key={flag.id}><Icon n="alert" s={18} /><span><b>{flag.title}.</b> {flag.text}</span></div>)}</div> : <p className="small muted">No open flags.</p>}
          </section>
          <section className="desk-panel">
            <h2 className="title">Cost estimate</h2>
            <div className="desk-estimate">{estimate == null ? 'No quoted cost items' : `${estimate.toLocaleString(language === 'de' ? 'de-DE' : 'en-GB')} €`}</div>
            <p className="caption muted">Sum of amounts explicitly mentioned in the current flags.</p>
          </section>
        </aside>
      </div>
      <div className="desk-status"><StatusPanel S={S} set={set} /></div>
      <Snack S={S} set={set} act={act} />
      {S.camera && <CameraView S={S} set={set} act={act} />}
    </div>
  );
}

function ChecklistView({ S, set, act }) {
  const att = ORDER.filter(k => attention(S, k)).length;
  const show = k => S.filter === 'all' || attention(S, k);
  return (
    <div className="scroll list-area">
      <div className="seg-ctl" role="tablist" aria-label="Show">
        <button role="tab" aria-selected={S.filter === 'all'} onClick={() => set(n => { n.filter = 'all'; })}>All <span className="muted small">{ORDER.filter(k => isDone(S.items[k])).length}/{TOTAL}</span></button>
        <button role="tab" aria-selected={S.filter === 'attention'} onClick={() => set(n => { n.filter = 'attention'; })}>Needs attention {att > 0 && <span className="cnt">{att}</span>}</button>
      </div>
      {CHECKLIST.blocks.map((blk, bi) => {
        const segs = blk.segments.map((sg, si) => ({ sg, si, keys: ORDER.filter(k => META[k].bi === bi && META[k].si === si) })).filter(x => x.keys.some(show));
        if (!segs.length) return null;
        return (
          <div key={bi} className="blk">
            <h2 className="blk-h"><BlockIcon blk={blk} />{blk.short === 'PV' || blk.short === 'Heat pump' ? blk.short : 'Grid registration · ' + blk.segments[0].name}</h2>
            {segs.map(({ sg, si, keys }) => {
              const id = bi + '-' + si;
              const open = S.filter === 'attention' ? true : !!S.open[id];
              const vis = keys.filter(show);
              const doneN = keys.filter(k => isDone(S.items[k])).length;
              const segAtt = keys.filter(k => attention(S, k)).length;
              const fresh = keys.some(k => S.fresh[k]);
              return (
                <section key={si} className={cx('card segcard', fresh && 'fresh')}>
                  <button className="seghead" aria-expanded={open} onClick={() => set(n => { n.open[id] = !open; if (n.filter === 'attention') n.filter = 'all'; })}>
                    <StatusDot status={segDot(S, keys)} /><span className="grow title clamp1">{sg.name.replace(/^(PV|HP): /, '')}</span>
                    {segAtt > 0 && <span className="cnt">{segAtt}</span>}
                    <span className="small muted">{doneN}/{keys.length}</span><Icon n="down" s={18} className={open ? 'rot' : ''} />
                  </button>
                  {open && <ul className="rows">{vis.map(k => <ItemRow key={k} k={k} S={S} act={act} />)}</ul>}
                </section>
              );
            })}
          </div>
        );
      })}
      {S.filter === 'attention' && att === 0 && <div className="empty"><span className="tile ok big"><Icon n="check" s={24} /></span><div className="title">Nothing needs attention</div><p className="small muted">Conflicts, unsure answers and missing items show up here while you talk and take photos.</p></div>}
    </div>
  );
}

function ItemRow({ k, S, act }) {
  const m = META[k], it = S.items[k], st = shownStatus(S, k);
  const photos = m.type === 'Image' ? it.value.flat() : [];
  const flag = flagOf(S, k);
  return (
    <li>
      <button className={cx('irow', st, flag && 'risk', S.fresh[k] && 'fresh')} onClick={() => act.openItem(k)}>
        <StatusDot status={itemDot(S, k)} />
        <span className="grow">
          <span className="body-m block">{m.title}{m.req && <span className="req" aria-label="required"> *</span>}</span>
          {m.type !== 'Image' && hasValue(m, it.value) && <AIValue it={it} m={m} compact quietLikely />}
          {(it.status === 'na' || it.status === 'after') && <span className="small muted block">{it.reason}</span>}
          {photos.length > 0 && <span className="mini">{photos.slice(0, 4).map(p => <Thumb key={p} id={p} size={32} alt="" />)}{it.src === 'ai' && it.conf === 'Unsure' && <ConfTag conf={it.conf} />}</span>}
          {flag && <span className="riskline"><Icon n="alert" s={14} /><span><b>{flag.title}.</b> {flag.text}</span></span>}
        </span>
        {st !== 'open' && st !== 'filled' && <Badge status={st} />}
      </button>
    </li>
  );
}

function FeedCard({ c, S, set, act }) {
  if (c.state === 'processing') return <div className="fcard"><Thumb id={c.photo} size={56} alt="" /><div className="grow"><div className="body-m">Reading photo…</div><div className="skel" /><div className="skel short" /></div></div>;
  if (c.state === 'waiting') return (
    <div className="fcard"><div className="ftile">{c.photo ? <Thumb id={c.photo} size={56} alt="" /> : <span className="qtile"><Icon n="mic" s={18} /></span>}</div>
      <div className="grow"><div className="body-m">{c.photo ? 'Photo saved on the phone' : 'Audio saved on the phone'}</div><div className="small muted">Filed when you're back online · {c.t}</div></div><Badge status="waiting" /></div>
  );
  if (c.state === 'rejected') return (
    <div className="fcard rej"><Thumb id={c.photo} size={56} />
      <div className="grow"><div className="body-m">{c.reason}</div><div className="small muted">Photo · {c.t}</div>{c.test && <div className="caption muted">Test event (not in the transcript)</div>}</div>
      <button className="btn sm" onClick={() => set(n => { n.camera = true; n.sheet = null; })}>Retake</button>
    </div>
  );
  const undone = c.state === 'undone';
  const photoT = c.targets.find(t => t.photo);
  return (
    <div className={cx('fcard', undone && 'undone', c.flag && S.flags[c.flag] && 'flagged')}>
      <div className="ftile">{c.photo ? <Thumb id={c.photo} size={56} /> : <span className="qtile"><Icon n="quote" s={18} /></span>}</div>
      <div className="grow">
        {c.quote && c.kind === 'speech' && <div className="quote clamp2">“{c.quote.text}”<span className="small muted"> {c.quote.who} · {c.quote.t}</span></div>}
        {c.kind === 'photo' && <div className="small muted">Photo · {c.t}</div>}
        <ul className="targets">
          {c.targets.map((t, i) => {
            const m = META[t.item], it = S.items[t.item];
            return (
              <li key={i}><button className="tgt" onClick={() => set(n => { n.sheet = { type: 'item', k: t.item, back: 'timeline' }; })}>
                <span className="small tgt-t">→ {itemName(t.item, t.part)}</span>
                {t.status === 'review' ? <Badge status="review" /> : t.status === 'conflict' ? <Badge status="conflict" /> : t.status === 'na' || t.status === 'after' ? <span className="small muted">{STATUS[t.status][0]}</span>
                  : t.photo ? <span className="val compact"><span className="vt">Photo filed</span><ConfTag conf={t.conf} /></span> : <AIValue it={{ ...it, value: t.value, conf: t.conf, src: 'ai', status: 'filled' }} m={m} compact />}
              </button></li>
            );
          })}
        </ul>
        {c.flag && S.flags[c.flag] && <div className="flagline"><Icon n="alert" s={14} />{S.flags[c.flag].title}</div>}
        {c.test && <div className="caption muted">Test event (not in the transcript)</div>}
      </div>
      <div className="factions">
        {undone ? <span className="caption muted">Undone</span> : <>
          <button className="icon-btn" aria-label="Undo" onClick={() => act.undo(c)}><Icon n="undo" s={18} /></button>
          {photoT && <button className="icon-btn" aria-label="Move photo" onClick={() => set(n => { n.sheet = { type: 'move', photo: photoT.photo, from: { k: photoT.item, part: photoT.part } }; })}><Icon n="move" s={18} /></button>}
        </>}
      </div>
    </div>
  );
}

// Timeline opens as a sheet over the checklist, like the item details.
function TimelineSheet({ S, set, act, close }) {
  return (
    <Sheet title="Timeline" onClose={() => close()}>
      <p className="small muted mt0">Everything captured on this visit, newest first. Undo or move anything the copilot filed.</p>
      {!S.cards.length && <div className="empty"><span className="tile neutral big"><Icon n="clock" s={24} /></span><div className="title">Nothing captured yet</div><p className="small muted">Talk as usual and take photos. Each photo and answer shows up here and in the checklist.</p></div>}
      <div className="stack8">{S.cards.map(c => <FeedCard key={c.id} c={c} S={S} set={set} act={act} />)}</div>
    </Sheet>
  );
}

// small, non-blocking confirmation of the last thing the copilot filed
function Snack({ S, set, act }) {
  const c = S.cards.find(x => x.id === S.snack);
  if (!c || S.camera) return null;
  const t = c.targets?.[0];
  const many = (c.targets?.length || 0) - 1;
  let body;
  if (c.state === 'rejected') body = <><div className="grow small"><b>Not filed.</b> {c.reason.replace(' Not filed.', '')}</div><button className="btn sm white" onClick={() => set(n => { n.camera = true; n.snack = null; })}>Retake</button></>;
  else if (c.state === 'waiting') body = <div className="grow small">Saved on the phone. Filed when you're back online.</div>;
  else if (c.state === 'processing') body = <div className="grow small">Reading photo…</div>;
  else if (t) body = <>
    <button className="grow snack-t" onClick={() => act.openItem(t.item)}><span className="small block">Filed to <b>{itemName(t.item, t.part)}</b>{many > 0 ? ` +${many}` : ''}</span>
      {t.status === 'conflict' ? <span className="small snack-warn">Conflict with what was said</span> : t.status === 'review' ? <span className="small snack-warn">Needs review</span> : !t.photo && t.value ? <span className="small snack-v clamp1">{Array.isArray(t.value) ? t.value.join(', ') : t.value} · {t.conf}</span> : <span className="small snack-v">{t.conf || ''}</span>}</button>
    <button className="icon-btn inv" aria-label="Undo" onClick={() => act.undo(c)}><Icon n="undo" s={18} /></button>
    {t.photo && <button className="icon-btn inv" aria-label="Move photo" onClick={() => set(n => { n.sheet = { type: 'move', photo: t.photo, from: { k: t.item, part: t.part } }; })}><Icon n="move" s={18} /></button>}
  </>;
  else return null;
  return <div className="snack" role="status">{c.photo ? <Thumb id={c.photo} size={40} alt="" /> : <span className="qtile sm"><Icon n="quote" s={16} /></span>}{body}</div>;
}

function CameraView({ S, set, act }) {
  const b = beatsOf(S), last = b[Math.max(0, S.beat - 1)];
  const loc = S.beat && last ? last.loc : 'table';
  const lastPhoto = S.cards.find(c => c.photo);
  return (
    <div className="camview" role="dialog" aria-label="Camera">
      <div className="cam-vf" style={{ backgroundImage: `url(${VF[loc]})` }} />
      {S.flash > 0 && <div key={S.flash} className="cam-flash" aria-hidden="true" />}
      <div className="cam-top"><button className="icon-btn dark" aria-label="Close camera" onClick={() => set(n => { n.camera = false; })}><Icon n="x" /></button><span className="rec"><span className="dot" />{LOCS[loc]}</span><span className="hdr-sp" /></div>
      {lastPhoto && <div className="cam-res"><FeedCard c={lastPhoto} S={S} set={set} act={act} /></div>}
      <div className="cam-bot">
        <button className="shutter" aria-label="Take photo" onClick={act.shutter}><span /></button>
      </div>
    </div>
  );
}

// ---------------- before you leave ----------------

function GapsScreen({ S, set, act }) {
  // dismissed gaps leave this list but stay open in the report
  const open = k => ['open', 'missing'].includes(S.items[k].status) && !S.dismissed[k];
  const reqOpen = ORDER.filter(k => META[k].req && open(k));
  const review = ORDER.filter(k => S.items[k].status === 'review' && !S.dismissed[k]);
  const conflicts = ORDER.filter(k => S.items[k].status === 'conflict');
  const unsure = ORDER.filter(k => S.items[k].status === 'filled' && S.items[k].src === 'ai' && S.items[k].conf === 'Unsure');
  const likely = ORDER.filter(k => isDone(S.items[k]) && S.items[k].src === 'ai' && S.items[k].conf !== 'Unsure');
  const after = ORDER.filter(k => S.items[k].status === 'after');
  const optOpen = ORDER.filter(k => !META[k].req && open(k));
  const byLoc = {};
  [...review, ...reqOpen].forEach(k => { (byLoc[META[k].loc] = byLoc[META[k].loc] || []).push(k); });
  const left = reqOpen.length + conflicts.length + review.length;
  return (
    <div className="screen">
      <Header title="Before you leave" sub={left ? `${left} required to fix while you're still here` : 'All required items are done'} onBack={() => set(n => { n.screen = 'live'; })} backLabel="Back to the checklist" />
      <div className="scroll pad-s">
        {conflicts.length > 0 && <Sec title="Resolve conflicts" icon="alert">
          {conflicts.map(k => <div key={k} className="gap"><div className="grow"><div className="row-c"><span className="body-m">{META[k].title}</span><ReqTag req={META[k].req} /></div><div className="small muted">Photo and conversation disagree</div></div><button className="btn sm" onClick={() => act.openItem(k)}>Resolve</button></div>)}
        </Sec>}
        {Object.entries(byLoc).map(([loc, ks]) => (
          <Sec key={loc} title={loc === 'table' ? 'Ask the homeowner' : LOCS[loc]} icon={loc === 'table' ? 'help' : 'pin'} count={ks.length}>
            {ks.map(k => <GapRow key={k} k={k} S={S} act={act} set={set} />)}
          </Sec>
        ))}
        {unsure.length > 0 && <Sec title="Check unsure answers" icon="spark">
          {unsure.map(k => (
            <div key={k} className="gap">
              <div className="grow"><div className="row-c"><span className="small muted">{META[k].title}{META[k].bi > 1 ? ' · ' + META[k].block.short : ''}</span><ReqTag req={META[k].req} /></div><AIValue it={S.items[k]} m={META[k]} compact /></div>
              <button className="icon-btn line" aria-label={'Confirm ' + META[k].title} onClick={() => act.confirm(k)}><Icon n="check" s={18} /></button>
              <button className="icon-btn line" aria-label={'Edit ' + META[k].title} onClick={() => act.openItem(k)}><Icon n="pen" s={18} /></button>
            </div>
          ))}
        </Sec>}
        {likely.length > 0 && <Sec title={`Confirm ${likely.length} likely answers`} icon="check">
          <details className="small"><summary>Show all {likely.length}</summary>
            <ul className="plain">{likely.map(k => <li key={k}><span className="muted">{META[k].title}: </span>{valueText(META[k], S.items[k])}</li>)}</ul>
          </details>
          <button className="btn wide" onClick={act.confirmLikely}><Icon n="check" s={16} />Confirm all likely answers</button>
        </Sec>}
        {optOpen.length > 0 && <Sec title="Optional, still open" icon="list" count={optOpen.length}>
          {S.showOpt && optOpen.map(k => <GapRow key={k} k={k} S={S} act={act} set={set} />)}
          <button className="btn wide ghost" onClick={() => set(n => { n.showOpt = !n.showOpt; })}>{S.showOpt ? 'Hide optional items' : `Show ${optOpen.length} optional items`}</button>
        </Sec>}
        {after.length > 0 && <Sec title="After the visit" icon="clock">
          {after.map(k => <div key={k} className="gap"><div className="grow"><div className="row-c"><span className="body-m">{META[k].title}</span><ReqTag req={META[k].req} /></div><div className="small muted">{S.items[k].reason}</div></div></div>)}
        </Sec>}
      </div>
      <div className="footer"><button className="btn primary wide" onClick={() => set(n => { n.screen = 'handoff'; })}>{left ? `Continue with ${left} required open` : 'Continue to handoff'}</button></div>
    </div>
  );
}
function Sec({ title, icon, count, children }) {
  return <section className="gsec"><h2 className="gsec-h"><Icon n={icon} s={16} />{title}{count ? <span className="cnt mute">{count}</span> : null}</h2><div className="card list">{children}</div></section>;
}
function GapRow({ k, S, act, set }) {
  const m = META[k], it = S.items[k];
  const why = it.status === 'review' ? it.why : m.type === 'Image' ? 'Photo missing: ' + m.parts.filter((p, i) => (p.req || !m.req) && !it.value[i].length).map(p => p.title).join(', ') : 'Not mentioned yet';
  return (
    <div className="gap">
      <div className="grow"><div className="row-c"><span className="body-m">{m.title}</span><ReqTag req={m.req} /></div><div className="small muted">{why}</div></div>
      {m.type === 'Image'
        ? <button className="btn sm" onClick={() => set(n => { n.sheet = { type: 'item', k }; })}><Icon n="camera" s={16} />Add</button>
        : <><button className="icon-btn line" aria-label={'Answer: ' + m.title} onClick={() => act.openItem(k)}><Icon n="pen" s={18} /></button>
          <button className="icon-btn line" aria-label={'Dismiss: ' + m.title} title="Dismiss" onClick={() => act.dismissGap(k)}><Icon n="x" s={18} /></button></>}
    </div>
  );
}

// ---------------- handoff: report + one signature ----------------

function HandoffScreen({ S, set, act }) {
  const flags = Object.values(S.flags);
  const unresolved = k => { const st = shownStatus(S, k, 'gaps'); return ['missing', 'conflict', 'review'].includes(st); };
  const nUn = ORDER.filter(unresolved).length;
  const user = SIGS.filter(g => g.who === 'User'), cust = SIGS.filter(g => g.who === 'Customer');
  const [uSig, setU] = useState(false), [cSig, setC] = useState(false);
  const done = uSig && cSig;
  return (
    <div className="screen">
      <Header title="Hand off to planning" sub={visitOf(S).name} onBack={() => set(n => { n.screen = 'gaps'; })} />
      <div className="scroll pad-s">
        {flags.length > 0 && <section className="gsec"><h2 className="gsec-h bad"><Icon n="alert" s={16} />Tell the planner</h2><div className="flags">{flags.map(f => <div key={f.id} className="flagcard static"><Icon n="alert" s={18} /><span><b>{f.title}.</b> {f.text}</span></div>)}</div></section>}
        {nUn > 0 && <div className="banner warn"><Icon n="alert" s={18} /><div className="small"><b>{nUn} unresolved.</b> They are highlighted below and go to the planner as open.</div></div>}
        <h2 className="title sec">Report</h2>
        {CHECKLIST.blocks.map((blk, bi) => (
          <div key={bi} className="rep-blk">
            <h3 className="blk-h"><BlockIcon blk={blk} />{blk.short === 'PV' || blk.short === 'Heat pump' ? blk.short : 'Grid registration · ' + blk.segments[0].name}</h3>
            {blk.segments.map((sg, si) => (
              <section key={si} className="card rep-seg">
                <div className="rep-sh title">{sg.name}</div>
                {ORDER.filter(k => META[k].bi === bi && META[k].si === si).map(k => {
                  const m = META[k], it = S.items[k], un = unresolved(k), st = shownStatus(S, k, 'gaps');
                  const txt = valueText(m, it);
                  return (
                    <button key={k} className={cx('rep-row', un && 'un', st)} onClick={() => act.openItem(k)}>
                      <span className="rep-q small muted">{m.title}</span>
                      <span className="rep-a">
                        {m.type === 'Image' && it.value.flat().length > 0 && it.status !== 'na' ? <span className="rep-ph">{it.value.flat().map(p => <Thumb key={p} id={p} size={64} />)}</span>
                          : txt ? <span className={cx('small', it.src === 'ai' && 'ai-ink')}>{it.src === 'ai' && <Icon n="spark" s={12} />} {txt}</span>
                          : <span className="small muted">{m.req ? '' : 'Not answered (optional)'}</span>}
                        {un && <Badge status={st} />}
                      </span>
                    </button>
                  );
                })}
              </section>
            ))}
          </div>
        ))}
        <label className="field"><span className="small muted">Note for the planner (optional)</span>
          <textarea rows={3} value={S.note} onChange={e => { const v = e.target.value; set(n => { n.note = v; }); }} placeholder="Anything the checklist doesn't cover" /></label>
        <section className="card signbox" id="signatures" tabIndex={-1}>
          <div className="title">Your signature</div>
          <p className="small muted">I hereby confirm that the information documented above is correct. Signs and locks all {user.length} segments you're responsible for.</p>
          <SignPad onChange={setU} label="Consultant signature pad" />
          <div className="title mt12">Homeowner signature</div>
          <p className="small muted">This checklist also asks the homeowner to sign: {cust.map(g => g.seg).join(', ')}. Hand them the phone.</p>
          <SignPad onChange={setC} label="Homeowner signature pad" />
          <p className="small muted">The copilot never signs.</p>
        </section>
      </div>
      <div className="footer">{done
        ? <button className="btn primary wide" onClick={() => set(n => { SIGS.forEach(g => { n.sigs[g.key] = true; }); n.screen = 'sent'; })}><Icon n="send" s={18} />Sign and send to planning</button>
        : <button className="btn primary wide" onClick={() => { const el = document.getElementById('signatures'); el?.scrollIntoView({ behavior: 'smooth', block: 'start' }); el?.focus({ preventScroll: true }); }}><Icon n="sign" s={18} />Sign to send</button>}</div>
    </div>
  );
}

function SignPad({ onChange, label }) {
  const cv = useRef(null), drawing = useRef(false);
  const [has, setHas] = useState(false);
  useEffect(() => { const c = cv.current, r = c.getBoundingClientRect(); c.width = r.width * 2; c.height = r.height * 2; const g = c.getContext('2d'); g.scale(2, 2); g.lineWidth = 2.2; g.lineCap = 'round'; g.strokeStyle = '#111318'; }, []);
  const pos = e => { const r = cv.current.getBoundingClientRect(), s = r.width / cv.current.offsetWidth; return [(e.clientX - r.left) / s, (e.clientY - r.top) / s]; };
  const down = e => { drawing.current = true; const g = cv.current.getContext('2d'); g.beginPath(); g.moveTo(...pos(e)); cv.current.setPointerCapture(e.pointerId); };
  const move = e => { if (!drawing.current) return; const g = cv.current.getContext('2d'); g.lineTo(...pos(e)); g.stroke(); if (!has) { setHas(true); onChange(true); } };
  const clear = () => { const c = cv.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); setHas(false); onChange(false); };
  return (
    <div className="padwrap">
      <canvas ref={cv} className="pad-sign" aria-label={label + '. Draw with your finger.'} onPointerDown={down} onPointerMove={move} onPointerUp={() => { drawing.current = false; }} />
      {!has && <span className="pad-hint small muted" aria-hidden="true">Sign here</span>}
      {has && <button className="btn sm ghost pad-clear" onClick={clear}>Clear</button>}
    </div>
  );
}

function SentScreen({ S, act, dashboardUrl }) {
  return (
    <div className="screen">
      <div className="scroll pad center-col">
        <span className="tile ok huge"><Icon n="check" s={32} /></span>
        <h1 className="h-lg">Sent to planning</h1>
        <p className="muted">{visitOf(S).name} · {CHECKLIST.name}</p>
        <div className="card list left">
          <div className="gap"><div className="grow small">Checklist filled during the visit</div><b className="small">{ORDER.filter(k => isDone(S.items[k])).length} of {TOTAL}</b></div>
          <div className="gap"><div className="grow small">Risk flags sent</div><b className="small">{Object.keys(S.flags).length}</b></div>
        </div>
      </div>
      <div className="footer stack8">
        <a className="btn primary wide" href={dashboardUrl}><Icon n="right" s={18} />Open Post-Interview Dashboard</a>
        <button className="btn wide" onClick={act.reset}>Back to today</button>
      </div>
    </div>
  );
}

// ---------------- sheets ----------------

function Sheet({ title, sub, onClose, children, footer }) {
  const ref = useRef(null);
  useEffect(() => { ref.current?.querySelector('.sheet-b button, .sheet-b textarea, .sheet-b input, button')?.focus(); const h = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);
  return (
    <div className="scrim" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="grab" aria-hidden="true" />
        <div className="sheet-h"><div className="grow">{sub && <div className="small muted">{sub}</div>}<div className="title">{title}</div></div><button className="icon-btn" aria-label="Close" onClick={onClose}><Icon n="x" /></button></div>
        <div className="sheet-b">{children}</div>
        {footer && <div className="sheet-f">{footer}</div>}
      </div>
    </div>
  );
}

function ItemSheet({ k, S, set, act, close }) {
  const m = META[k], it = S.items[k], st = shownStatus(S, k, S.screen === 'live' ? '' : 'gaps');
  const [text, setText] = useState(m.type === 'Freetext' ? it.value : '');
  const [naOpen, setNaOpen] = useState(false);
  useEffect(() => { if (m.type === 'Freetext') setText(it.value); }, [it.value]);
  const aiUnconfirmed = it.src === 'ai' && ['filled', 'conflict'].includes(it.status);
  const canVoice = m.type === 'Freetext' && it.status !== 'conflict';
  const footer = (
    <div className="row2">
      {m.type === 'Freetext' && text !== it.value
        ? <button className="btn primary grow" onClick={() => { act.setValue(k, text); close(); }}>Save</button>
        : aiUnconfirmed && it.status === 'filled' ? <button className="btn primary grow" onClick={() => { act.confirm(k); close(); }}><Icon n="check" s={18} />Confirm</button>
        : <button className="btn primary grow" onClick={close}>Done</button>}
    </div>
  );
  return (
    <Sheet title={m.title} sub={m.seg} onClose={close} footer={footer}>
      <div className="row-c mb12"><Badge status={st} /><ReqTag req={m.req} /></div>
      {m.desc && <p className="small muted mt0">{m.desc}</p>}
      {it.status === 'conflict' && (
        <div className="conflict">
          <p className="body-m">Photo and conversation disagree. Which is right?</p>
          <button className="opt-card sug" onClick={() => act.resolve(k, it.value)}>
            {it.ev.find(e => e.k === 'photo') && <Thumb id={it.ev.find(e => e.k === 'photo').photo} size={64} />}
            <span className="grow"><span className="caption ai-ink block"><Icon n="spark" s={12} /> Copilot suggests · from photo</span><span className="title block">{it.value}</span><span className="small muted block">{it.why}</span></span>
          </button>
          <button className="opt-card" onClick={() => act.resolve(k, it.alt.value)}>
            <span className="qtile"><Icon n="quote" s={18} /></span>
            <span className="grow"><span className="caption muted block">From conversation · {it.alt.ev[0].who} · {it.alt.ev[0].t}</span><span className="title block">{it.alt.value}</span><span className="small muted block">“{it.alt.ev[0].text}”</span></span>
          </button>
        </div>
      )}
      {flagOf(S, k) && <div className="banner bad"><Icon n="alert" s={18} /><div className="small"><b>{flagOf(S, k).title}.</b> {flagOf(S, k).text}</div></div>}
      {it.status === 'review' && <div className="banner info"><Icon n="help" s={18} /><div className="small"><b>The copilot is unsure.</b> {it.why}</div></div>}
      {aiUnconfirmed && it.status === 'filled' && it.why && <div className="why"><ConfTag conf={it.conf} /><span className="small">{it.why}</span></div>}
      {(it.status === 'na' || it.status === 'after') && <div className="banner"><div className="grow small"><b>{STATUS[it.status][0]}.</b> {it.reason}</div><button className="btn sm" onClick={() => act.clearNa(k)}>Undo</button></div>}
      {m.type === 'Radio' && it.status !== 'conflict' && (
        <div role="radiogroup" aria-label={m.title} className="opts">
          {m.opts.map(o => (
            <button key={o} role="radio" aria-checked={it.value === o} className={cx('choice', it.value === o && 'on', it.value === o && it.src === 'ai' && 'aion')} onClick={() => act.answer(k, o)}>
              <span className="radio" aria-hidden="true" /><span className="grow body-m">{o}</span>
              {it.value === o && it.src === 'ai' && <ConfTag conf={it.conf} />}
            </button>
          ))}
        </div>
      )}
      {m.type === 'Checkbox' && (
        <div className="opts">{m.opts.map(o => { const on = it.value.includes(o); return (
          <button key={o} role="checkbox" aria-checked={on} className={cx('choice', on && 'on', on && it.src === 'ai' && 'aion')} onClick={() => act.toggle(k, o)}>
            <span className="cbx" aria-hidden="true">{on && <Icon n="check" s={14} />}</span><span className="grow body-m">{o}</span>
          </button>); })}</div>
      )}
      {m.type === 'Freetext' && <label className="field"><span className="sr">Answer</span><textarea className={cx(it.src === 'ai' && text === it.value && 'ai-text')} rows={4} value={text} onChange={e => setText(e.target.value)} placeholder="Type the answer, or use voice" /></label>}
      {canVoice && <button className="btn sm ghost voice-btn" onClick={() => set(n => { n.sheet = { type: 'voice', k, back: true }; })}><Icon n="mic" s={16} />Answer by voice</button>}
      {m.type === 'Image' && m.parts.map((p, pi) => (
        <div key={pi} className="slot">
          <div className="row-c"><span className="body-m grow">{p.title}{p.req && <span className="req"> *</span>}</span><span className="small muted">{it.value[pi].length} photo{it.value[pi].length === 1 ? '' : 's'}</span></div>
          <div className="pgrid">
            {it.value[pi].map(ph => (
              <div key={ph} className="pcell"><Thumb id={ph} size={96} />
                <div className="pact">
                  <button className="icon-btn white" aria-label="Move photo" onClick={() => set(n => { n.sheet = { type: 'move', photo: ph, from: { k, part: pi }, back: k }; })}><Icon n="move" s={16} /></button>
                  <button className="icon-btn white" aria-label="Remove photo" onClick={() => act.removePhoto(k, pi, ph)}><Icon n="trash" s={16} /></button>
                </div></div>
            ))}
            <button className="pcell add" onClick={() => set(n => { n.sheet = { type: 'add', k, part: pi }; })}><Icon n="plus" /><span className="caption">Add photo</span></button>
          </div>
          {it.warn && it.warn.part === pi && (
            <div className="banner info"><Icon n="spark" s={18} /><div className="grow small">{it.warn.text}
              <div className="quick"><button className="btn sm" onClick={() => act.moveWarn(k)}>Move it there</button><button className="btn sm ghost" onClick={() => act.dropWarn(k)}>Keep it here</button></div></div></div>
          )}
        </div>
      ))}
      {!naOpen && !['na', 'after', 'conflict'].includes(it.status) && (
        <button className="choice na-opt" onClick={() => setNaOpen(true)}><Icon n="x" s={16} /><span className="grow">Not applicable</span></button>
      )}
      {naOpen && (
        <div className="na"><div className="body-m mb8">Why is it not applicable?</div>
          <div className="quick">{(k === 'i_heat' ? ['Nameplate read aloud instead', 'Not accessible', 'Not present'] : ['Not accessible', 'Not present', 'Homeowner will send it']).map(r => (
            <button key={r} className="btn sm" onClick={() => { act.na(k, r); setNaOpen(false); close(); }}>{r}</button>))}</div></div>
      )}
      {!['open', 'missing'].includes(it.status) && <><h3 className="caption muted up">Evidence</h3>
      <Evidence ev={it.ev} onQuote={e => set(n => { n.sheet = { type: 'transcript', quote: e.text, back: k }; })} /></>}
      {it.history.length > 0 && <><h3 className="caption muted up">Earlier</h3>
        <ul className="plain small">{it.history.map((h, i) => <li key={i}><s className="muted">{Array.isArray(h.value) ? h.value.join(', ') : typeof h.value === 'string' ? h.value : 'photos'}</s> {h.t && <span className="muted">({h.t}{h.src === 'you' ? ', you' : ''})</span>}</li>)}</ul></>}
    </Sheet>
  );
}

function VoiceSheet({ sh, S, act, close, language }) {
  const m = META[sh.k];
  const sample = VOICE[sh.k] || (m.type === 'Radio' ? { text: m.opts[0] + '.', value: m.opts[0] } : { text: 'Nothing else to add.', value: 'Nothing else to add.' });
  const blocked = S.mic !== 'granted' || !S.consent || S.muted;
  const [phase, setPhase] = useState(blocked ? 'blocked' : 'listening');
  const [text, setText] = useState('');
  const [val, setVal] = useState(null);
  useEffect(() => { if (phase !== 'listening') return; const t = setTimeout(() => { setText(sample.text); setVal(sample.value); setPhase('review'); }, 2200); return () => clearTimeout(t); }, [phase]);
  const confirm = () => { act.voice(sh.k, m.type === 'Freetext' ? text : val, text); close(); };
  const back = () => close(sh.back ? sh.k : null);
  return (
    <Sheet title={m.title} sub={`Answer by voice · ${language.toUpperCase()}`} onClose={back}
      footer={phase === 'review' && <div className="row2"><button className="btn" onClick={() => setPhase('listening')}><Icon n="mic" s={16} />Record again</button><button className="btn primary grow" disabled={m.type === 'Radio' && !val} onClick={confirm}><Icon n="check" s={18} />Confirm</button></div>}>
      {phase === 'blocked' && <div className="banner warn"><Icon n="micOff" s={18} /><div className="small">The microphone is off. Type the answer instead.</div></div>}
      {phase === 'listening' && <div className="listen">
        <div className="meter on big" aria-hidden="true">{Array.from({ length: 24 }).map((_, i) => <i key={i} style={{ animationDelay: (i % 6) * 0.09 + 's' }} />)}</div>
        <p className="body-m center" aria-live="polite">Listening… say the answer</p>
        <p className="small muted center">Ask the homeowner, or say it yourself.</p>
      </div>}
      {phase === 'review' && <>
        <label className="field"><span className="small muted">What we heard (edit if needed)</span><textarea rows={3} value={text} onChange={e => setText(e.target.value)} /></label>
        {m.type === 'Radio' && <>
          <div className="small muted mt12">Answer</div>
          <div className="quick">{m.opts.map(o => <button key={o} className={cx('btn sm', val === o && 'on')} aria-pressed={val === o} onClick={() => setVal(o)}>{o}</button>)}</div>
          {!val && <p className="small warn-t">No option matched what was said. Pick one, or record again.</p>}
        </>}
        <p className="caption muted mt12">Demo: this voice answer is simulated.</p>
      </>}
    </Sheet>
  );
}

function LiveVoiceSheet({ sh, S, act, close, language }) {
  const m = META[sh.k];
  const fileRef = useRef(null);
  const recorder = useRef(null);
  const stream = useRef(null);
  const chunks = useRef([]);
  const mounted = useRef(true);
  const [phase, setPhase] = useState('idle');
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState('');
  const back = () => close(sh.back ? sh.k : null);

  const upload = async audio => {
    setError('');
    setPhase('processing');
    try {
      const file = await audioBlobToWav(audio);
      const note = await act.voiceNote(file, language);
      if (!mounted.current) return;
      setTranscript(note?.text || '');
      setPhase('done');
    } catch (err) {
      if (!mounted.current) return;
      setError(err.message || 'The voice note could not be processed.');
      setPhase('error');
    }
  };

  useEffect(() => () => {
    mounted.current = false;
    if (recorder.current && recorder.current.state !== 'inactive') {
      recorder.current.onstop = null;
      recorder.current.stop();
    }
    recorder.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
  }, []);

  const start = async () => {
    setError('');
    if (!S.consent) {
      setError('Homeowner consent is required before recording.');
      setPhase('error');
      return;
    }
    if (S.offline) {
      setError('Voice notes need an online connection.');
      setPhase('error');
      return;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('This browser cannot record audio. Choose a recording file instead.');
      }
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
        .find(type => MediaRecorder.isTypeSupported?.(type));
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) {
        media.getTracks().forEach(track => track.stop());
        return;
      }
      stream.current = media;
      const current = mimeType ? new MediaRecorder(media, { mimeType }) : new MediaRecorder(media);
      recorder.current = current;
      chunks.current = [];
      current.ondataavailable = event => { if (event.data.size) chunks.current.push(event.data); };
      current.onstop = () => {
        media.getTracks().forEach(track => track.stop());
        stream.current = null;
        recorder.current = null;
        if (!mounted.current) return;
        const recording = new Blob(chunks.current, { type: current.mimeType || mimeType || 'audio/webm' });
        if (recording.size) void upload(recording);
        else {
          setError('No audio was recorded. Try again or choose a recording file.');
          setPhase('error');
        }
      };
      current.start();
      setPhase('recording');
    } catch (err) {
      stream.current?.getTracks().forEach(track => track.stop());
      stream.current = null;
      recorder.current = null;
      if (!mounted.current) return;
      setError(err.message || 'Microphone access was blocked. Choose a recording file instead.');
      setPhase('error');
    }
  };

  const stop = () => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };
  const selectFile = event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void upload(file);
  };

  return (
    <Sheet title={m.title} sub={`Answer by voice · ${language.toUpperCase()}`} onClose={back}
      footer={<div className="row2">
        {phase === 'done'
          ? <button className="btn primary grow" onClick={back}>Done</button>
          : <button className="btn grow" disabled={phase === 'processing' || phase === 'recording' || !S.consent} onClick={() => fileRef.current?.click()}><Icon n="upload" s={16} />Choose audio file</button>}
        {phase === 'recording'
          ? <button className="btn primary grow" onClick={stop}>Stop and send</button>
          : phase !== 'processing' && phase !== 'done' && <button className="btn primary grow" disabled={!S.consent} onClick={start}><Icon n="mic" s={16} />Record</button>}
      </div>}>
      <input ref={fileRef} type="file" accept="audio/*,.wav,.webm,.mp3,.m4a,.ogg" hidden onChange={selectFile} />
      {!S.consent && <div className="banner warn"><Icon n="micOff" s={18} /><div className="small">Homeowner consent is required before recording or uploading audio.</div></div>}
      {phase === 'idle' && <p className="small muted">Record a short answer. The transcript will be added to this visit and used to update the checklist.</p>}
      {phase === 'recording' && <div className="listen"><div className="meter on big" aria-hidden="true">{Array.from({ length: 24 }).map((_, i) => <i key={i} style={{ animationDelay: (i % 6) * 0.09 + 's' }} />)}</div><p className="body-m center" role="status">Recording…</p></div>}
      {phase === 'processing' && <p className="small" role="status">Transcribing and updating the checklist…</p>}
      {error && <div className="banner warn" role="alert"><Icon n="micOff" s={18} /><div className="small">{error}</div></div>}
      {transcript && <div className="card soft" aria-live="polite"><div className="caption muted">Transcript · Voice note</div><div className="quote">“{transcript}”</div></div>}
      {phase === 'done' && !transcript && <p className="small muted" aria-live="polite">Voice note processed and checklist updated.</p>}
      {phase === 'error' && <p className="small muted">You can choose an audio file instead, or try recording again.</p>}
    </Sheet>
  );
}

// The conversation so far, opened from a quote in the evidence and scrolled to it.
function TranscriptSheet({ sh, S, close }) {
  const at = segmentOf(sh.quote);
  const B = beatsOf(S), now = S.beat >= B.length ? Infinity : S.beat ? sec(B[S.beat - 1].t) + 1 : 0;
  const segs = SEGS.map((s, i) => ({ ...s, i })).filter(s => s.timeSeconds <= now || s.i === at);
  const hit = useRef(null);
  useEffect(() => { hit.current?.scrollIntoView({ block: 'center' }); }, []);
  return (
    <Sheet title="Transcript" sub={visitOf(S).name} onClose={() => close(sh.back)}>
      <ol className="tr-list">{segs.map(s => (
        <li key={s.i} ref={s.i === at ? hit : null} className={cx('tr-seg', s.i === at && 'hit')}>
          <div className="caption muted"><span className="tnum">{mmss(s.timeSeconds)}</span> · {who(s.speaker)}</div>
          <div className="small">{s.text}</div>
        </li>))}
      </ol>
    </Sheet>
  );
}

function MoveSheet({ sh, act, close }) {
  const [q, setQ] = useState('');
  const from = META[sh.from.k];
  const slots = [];
  ORDER.forEach(k => { const m = META[k]; if (m.type !== 'Image') return; m.parts.forEach((p, part) => { if (k === sh.from.k && part === sh.from.part) return; slots.push({ k, part, title: m.parts.length > 1 ? p.title : m.title, seg: m.seg, loc: m.loc }); }); });
  const sug = slots.filter(s => s.k === sh.from.k || s.loc === from.loc).slice(0, 4);
  const rest = slots.filter(s => !sug.includes(s) && (s.title + s.seg).toLowerCase().includes(q.toLowerCase()));
  const Row = s => <button key={s.k + s.part} className="choice" onClick={() => { act.move(sh.photo, sh.from, s); close(sh.back); }}><span className="grow"><span className="body-m block">{s.title}</span><span className="small muted block">{s.seg}</span></span><Icon n="right" s={18} /></button>;
  return (
    <Sheet title="Move photo" sub={'Now in: ' + itemName(sh.from.k, sh.from.part)} onClose={() => close(sh.back)}>
      <div className="row-c mb12"><Thumb id={sh.photo} size={64} /><span className="small muted">{photoLabel(sh.photo)}</span></div>
      <h3 className="caption muted up">Suggested · {LOCS[from.loc]}</h3>
      <div className="stack8">{sug.map(Row)}</div>
      <h3 className="caption muted up">All photo slots</h3>
      <label className="field"><span className="sr">Search slots</span><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search, for example roof" /></label>
      <div className="stack8">{rest.map(Row)}</div>
    </Sheet>
  );
}

function AddSheet({ sh, S, act, close }) {
  const locs = photoLocations(S.items);
  const taken = [...new Set(S.cards.filter(c => c.photo && c.state === 'done').map(c => c.photo))];
  const fileRef = useRef(null);
  return (
    <Sheet title="Add photo" sub={META[sh.k].parts[sh.part].title} onClose={() => close(sh.k)}>
      <button className="btn primary wide mb8" onClick={() => { act.add(sh.k, sh.part, 'closeup'); close(sh.k); }}><Icon n="camera" s={18} />Take photo</button>
      <button className="btn wide mb12" onClick={() => fileRef.current?.click()}><Icon n="upload" s={18} />Upload from device</button>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => {
        const f = e.target.files?.[0]; if (!f) return;
        const key = 'upload' + Date.now(); // a photo picked from the phone's gallery or files
        PHOTOS[key] = { img: URL.createObjectURL(f), label: 'Uploaded photo' };
        act.add(sh.k, sh.part, key); close(sh.k);
      }} />
      <h3 className="caption muted up">From this visit</h3>
      {!taken.length && <p className="small muted">No photos yet.</p>}
      <div className="pgrid">{taken.map(p => <button key={p} className="pcell pick" onClick={() => { act.add(sh.k, sh.part, p); close(sh.k); }} aria-label={photoLabel(p)}><Thumb id={p} size={96} alt="" />{locs[p] && <span className="caption pin">{locs[p].length > 1 ? `In ${locs[p].length} slots` : 'Filed'}</span>}</button>)}</div>
    </Sheet>
  );
}

// ---------------- presenter (not part of the product) ----------------

function Presenter({ S, set, act, open, setOpen, dashboardUrl }) {
  const B = beatsOf(S), next = B[S.beat];
  const listRef = useRef(null);
  useEffect(() => { listRef.current?.querySelector('.cur')?.scrollIntoView({ block: 'nearest' }); }, [S.beat]);
  const desc = b => b.kind === 'photo' ? 'Photo: ' + photoLabel(b.photo) : b.kind === 'end' ? 'Visit ends' : (b.ev?.who || '') + ': ' + (b.ev?.text || '');
  const go = s => set(n => { n.screen = s; n.sheet = null; n.camera = false; });
  return (
    <aside className={cx('presenter', open && 'open')} aria-label="Demo controls">
      <div className="p-head"><div><div className="title">Demo controls</div><div className="caption muted">Not part of the app</div></div><button className="icon-btn p-close" aria-label="Close demo controls" onClick={() => setOpen(false)}><Icon n="x" /></button></div>
      <div className="row2">
        <a className="btn sm grow" style={{ minHeight: 36, fontSize: 12, padding: '0 8px', whiteSpace: 'nowrap' }} href="/"><Icon n="left" s={13} />Pitch overview</a>
        <a className="btn sm on grow" style={{ minHeight: 36, fontSize: 12, padding: '0 8px', whiteSpace: 'nowrap' }} href={dashboardUrl}>After interview<Icon n="right" s={13} /></a>
      </div>
      <button className="btn primary wide p-step" disabled={!next} onClick={act.step}><Icon n="step" s={18} /><span className="grow left">{next ? <>Step<span className="caption block">{next.t} · {desc(next).slice(0, 46)}{desc(next).length > 46 ? '…' : ''}</span></> : S.visit === 'becker' ? 'End of script' : 'No script for this visit yet'}</span></button>
      <div className="row2">
        <button className="btn grow" onClick={() => set(n => { n.playing = !n.playing; })} disabled={!next}><Icon n={S.playing ? 'pause' : 'play'} s={16} />{S.playing ? 'Pause' : 'Play'}</button>
        <button className="btn grow" onClick={act.reset}><Icon n="reset" s={16} />Reset</button>
      </div>
      <div className="caption muted">Event {S.beat} of {B.length} · Space or → steps</div>
      <div className="p-sec">States</div>
      <Toggle label="Offline" on={S.offline} onClick={act.toggleOffline} />
      <Toggle label="Microphone blocked" on={S.mic !== 'granted'} onClick={() => set(n => { n.mic = n.mic === 'granted' ? 'denied' : 'granted'; })} />
      <Toggle label="Slow processing" on={S.slow} onClick={() => set(n => { n.slow = !n.slow; })} />
      <div className="p-sec">Screens</div>
      <div className="p-screens">{[['start', 'Visits'], ['perm', 'Device check'], ['live', 'Live checklist'], ['gaps', 'Before you leave'], ['handoff', 'Handoff']].map(([s, l]) => <button key={s} className={cx('btn sm', S.screen === s && 'on')} onClick={() => go(s)}>{l}</button>)}</div>
      <div className="p-sec">Script (transcript 1, Becker visit)</div>
      <ol className="p-list" ref={listRef}>{BEATS.map((b, i) => <li key={i}><button className={cx(S.visit === 'becker' && i < S.beat && 'past', S.visit === 'becker' && i === S.beat && 'cur')} onClick={() => act.jump(i + 1)}><span className="caption">{b.t}</span> {desc(b)}{b.test ? ' (test event)' : ''}</button></li>)}</ol>
      <p className="caption muted">Quotes and times from transcript-1. Photos from the example set, not linked to this visit. The asbestos garage roof, the blurry photo and the voice answers are simulated. Visit times and addresses are sample data.</p>
    </aside>
  );
}
function Toggle({ label, on, onClick }) {
  return <button role="switch" aria-checked={on} className="toggle" onClick={onClick}><span className="grow left small">{label}</span><span className={cx('sw', on && 'on')}><i /></span></button>;
}

// ---------------- app ----------------

const fresh0 = () => ({});

function App() {
  const [S, setS] = useState(() => ({ ...initState(), visit: 'becker', view: 'checklist', camera: false, muted: false, snack: null, fresh: fresh0(), showOpt: false }));
  const [language, setLanguage] = useState('en');
  const desktop = useMediaQuery('(min-width: 900px)');
  const [pOpen, setPOpen] = useState(false);
  const seq = useRef(1);
  const set = useCallback(fn => setS(s => { const n = draft(s); n.open = { ...s.open }; n.fresh = { ...s.fresh }; fn(n); return n; }), []);
  const Sref = useRef(S); Sref.current = S;
  // Live backend mode (see api.js): captures go to the backend, the checklist comes back from it.
  const live = useRef(null);
  if (LIVE && !live.current) live.current = new LiveVisit({ set, get: () => Sref.current });
  // user changes: in live mode, items the user set are saved to the backend
  const edit = useCallback(fn => set(n => { const was = { ...n.items }; fn(n); live.current?.sync(n, ORDER.filter(k => n.items[k] !== was[k] && n.items[k].src === 'you')); }), [set]);

  // resolve a beat and surface it: snack, row highlight, open the segment
  const resolveLive = (n, i, id) => {
    resolveBeat(n, i, id);
    const c = n.cards.find(x => x.id === id);
    if (!c) return;
    n.snack = id;
    n.fresh = {};
    c.targets.forEach(t => { n.fresh[t.item] = true; const m = META[t.item]; n.open[m.bi + '-' + m.si] = true; });
    const b = BEATS[i];
    if (b.flag) { n.nudges = n.nudges.filter(x => x.id !== 'risk-' + b.flag.id); n.nudges.unshift({ id: 'risk-' + b.flag.id, risk: true, text: b.flag.title + ': ' + b.flag.text, action: 'Show', item: b.flag.item, loc: b.loc, dismissed: false }); }
  };

  // live mode: hand the capture to the backend; its card resolves when the backend has processed it
  const liveCapture = (n, i, id, instant) => {
    const b = BEATS[i], L = live.current;
    applyBeatNudges(n, b, true);
    if (b.kind === 'photo') {
      const card = { id, beat: i, state: 'processing', photo: b.photo, t: b.t, targets: [] };
      const at = n.cards.findIndex(c => c.id === id);
      if (at >= 0) n.cards[at] = card; else n.cards.unshift(card);
      if (!instant) n.snack = id;
      L.photo(i, id, b.photo, instant);
    } else { n.cards = n.cards.filter(c => c.id !== id); L.speech(i, id, instant); }
  };

  const runBeat = useCallback((i, n, instant) => {
    const b = beatsOf(n)[i]; if (!b) return;
    const id = 'c' + (seq.current++);
    const L = live.current, audio = n.mic === 'granted' && n.consent && !n.muted;
    if (L && audio) L.heardBeat(i);
    if (b.kind === 'end') { resolveBeat(n, i, id); n.cards = n.cards.filter(c => c.id !== id); return; }
    if (b.kind === 'speech' && !audio) return;
    if (n.offline) { n.queue.push({ i, id }); n.cards.unshift({ id, beat: i, state: 'waiting', photo: b.photo, t: b.t, targets: [] }); n.snack = id; return; }
    if (L) { liveCapture(n, i, id, instant); return; }
    if (b.kind === 'photo' && !instant) {
      n.cards.unshift({ id, beat: i, state: 'processing', photo: b.photo, t: b.t, targets: [] }); n.snack = id;
      setTimeout(() => set(x => resolveLive(x, i, id)), Sref.current.slow ? 2600 : 900);
      return;
    }
    if (instant) resolveBeat(n, i, id); else resolveLive(n, i, id);
  }, [set]);

  const fresh = () => ({ ...initState(), view: 'checklist', camera: false, muted: false, snack: null, fresh: {}, showOpt: false });
  const act = {
    // reopening the visit that is already running goes straight back to it
    openVisit: id => set(n => { if (n.visit === id && (n.beat > 0 || n.cards.length)) { n.screen = 'live'; return; } live.current?.reset(); const keep = { mic: n.mic, slow: n.slow }; Object.assign(n, fresh(), keep, { visit: id, screen: 'perm' }); }),
    step: () => set(n => { if (n.beat >= beatsOf(n).length) return; if (!['live'].includes(n.screen)) n.screen = 'live'; n.sheet = null; runBeat(n.beat, n, false); n.beat++; }),
    jump: to => set(n => { live.current?.reset(); const keep = { mic: n.mic, slow: n.slow }; Object.assign(n, fresh(), keep, { visit: 'becker', screen: 'live', consent: true }); for (let i = 0; i < to; i++) runBeat(i, n, true); n.beat = to; }),
    reset: () => { live.current?.reset(); seq.current = 1; setS({ ...fresh(), visit: 'becker' }); },
    shutter: () => { const S0 = Sref.current; if (beatsOf(S0)[S0.beat]?.kind === 'photo') { set(n => { n.sheet = null; runBeat(n.beat, n, false); n.beat++; }); } else set(n => { n.flash = (n.flash || 0) + 1; }); },
    toggleOffline: () => set(n => {
      n.offline = !n.offline;
      if (!n.offline) { const q = n.queue; n.queue = []; q.forEach(({ i, id }) => live.current ? liveCapture(n, i, id, false) : resolveLive(n, i, id)); live.current?.flush(); if (q.length) n.toast = { text: `Back online. ${q.length} capture${q.length > 1 ? 's' : ''} filed.` }; }
    }),
    openItem: k => set(n => { n.sheet = { type: 'item', k }; }),
    nudge: x => set(n => { if (x.go) n.screen = x.go; else if (x.item) n.sheet = { type: 'item', k: x.item }; n.nudges = n.nudges.map(y => y.id === x.id ? { ...y, dismissed: true } : y); }),
    undo: c => set(n => { Object.entries(c.before || {}).forEach(([k, v]) => { n.items[k] = v; }); live.current?.sync(n, Object.keys(c.before || {})); n.cards = n.cards.map(x => x.id === c.id ? { ...x, state: 'undone' } : x); n.snack = null; n.fresh = {}; n.toast = { text: 'Undone. The checklist is back to how it was.' }; }),
    answer: (k, v) => edit(n => { const it = n.items[k]; const history = it.value && it.value !== v ? [...it.history, { value: it.value, t: it.t, src: it.src }] : it.history; setItem(n, k, { value: v, status: 'filled', src: 'you', conf: null, history, alt: null }); }),
    voice: (k, v, text) => edit(n => { const it = n.items[k]; setItem(n, k, { value: v, status: v ? 'filled' : 'open', src: 'you', conf: null, ev: [...it.ev, { k: 'quote', who: 'Voice answer', t: 'now', text }] }); n.toast = { text: `Saved: ${META[k].title}` }; }),
    voiceNote: (audio, lang) => live.current.voiceNote(audio, lang),
    speak: lang => live.current.speak(lang),
    resolve: (k, v) => edit(n => { const it = n.items[k]; setItem(n, k, { value: v, status: 'filled', src: 'you', conf: null, ev: [...it.ev, ...(it.alt?.ev || [])], alt: null, history: [...it.history, { value: 'Conflict resolved by you', t: null }] }); n.toast = { text: `${META[k].title} set to ${v}.` }; }),
    confirm: k => edit(n => { setItem(n, k, { src: 'you', conf: null }); }),
    confirmLikely: () => edit(n => { let c = 0; ORDER.forEach(k => { const it = n.items[k]; if (isDone(it) && it.src === 'ai' && it.conf !== 'Unsure') { setItem(n, k, { src: 'you', conf: null }); c++; } }); n.toast = { text: `${c} answers confirmed.` }; }),
    setValue: (k, v) => edit(n => { const it = n.items[k]; setItem(n, k, { value: v, status: v ? 'filled' : 'open', src: 'you', conf: null, history: it.value && it.value !== v ? [...it.history, { value: it.value, t: it.t, src: it.src }] : it.history }); }),
    toggle: (k, o) => edit(n => { const it = n.items[k]; const v = it.value.includes(o) ? it.value.filter(x => x !== o) : [...it.value, o]; setItem(n, k, { value: v, status: v.length ? 'filled' : 'open', src: 'you', conf: null }); }),
    dismissGap: k => set(n => { n.dismissed[k] = true; n.toast = { text: `Dismissed “${META[k].title}”. It stays open in the report.` }; }),
    na: (k, r) => set(n => { setItem(n, k, { status: 'na', reason: r, src: 'you' }); }),
    clearNa: k => set(n => { const m = META[k], it = n.items[k]; setItem(n, k, { status: hasValue(m, it.value) ? 'filled' : 'open', reason: '' }); }),
    removePhoto: (k, part, p) => edit(n => { removePhoto(n, k, part, p); }),
    add: (k, part, p) => edit(n => {
      addPhoto(n, k, part, p, 'you');
      if (p === 'closeup' && !live.current) { // scripted check of the new photo; in live mode the backend analyses it
        if (!n.cards.some(c => c.photo === 'closeup')) n.cards.unshift({ id: 'c' + (seq.current++), state: 'done', kind: 'photo', photo: 'closeup', t: 'now', targets: [{ item: k, part, photo: 'closeup', conf: 'Unsure' }], before: {} });
        if (k === 'i_heat' && part === 1) setItem(n, k, { warn: { part: 1, text: 'I can\'t see a nameplate in this photo. It shows the boiler front, which fits "Current heating system" better. The nameplate is often on the side.' } });
      }
    }),
    moveWarn: k => edit(n => { removePhoto(n, k, 1, 'closeup'); addPhoto(n, k, 0, 'closeup', 'you'); setItem(n, k, { warn: null }); }),
    dropWarn: k => set(n => { setItem(n, k, { warn: null }); }),
    move: (p, from, to) => edit(n => { removePhoto(n, from.k, from.part, p); addPhoto(n, to.k, to.part, p, 'you'); n.toast = { text: 'Photo moved to ' + itemName(to.k, to.part) + '.' }; }),
  };

  useEffect(() => {
    if (!S.playing) return;
    if (S.beat >= beatsOf(S).length) { set(n => { n.playing = false; }); return; }
    const t = setTimeout(act.step, 2800);
    return () => clearTimeout(t);
  }, [S.playing, S.beat]);

  useEffect(() => {
    const h = e => { if (['INPUT', 'TEXTAREA', 'BUTTON', 'CANVAS'].includes(e.target.tagName) && e.key === ' ') return; if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return; if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); act.step(); } };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, []);

  useEffect(() => { if (!S.toast) return; const t = setTimeout(() => set(n => { n.toast = null; }), 3000); return () => clearTimeout(t); }, [S.toast]);
  useEffect(() => { if (!S.snack) return; const c = S.cards.find(x => x.id === S.snack); if (c && c.state === 'processing') return; const t = setTimeout(() => set(n => { n.snack = null; n.fresh = {}; }), 5000); return () => clearTimeout(t); }, [S.snack, S.cards]);

  useEffect(() => {
    const fit = () => document.documentElement.style.setProperty('--s', Math.min(1, (window.innerHeight - 32) / 844).toFixed(3));
    fit(); window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit);
  }, []);

  const close = back => set(n => { n.sheet = back === 'timeline' ? { type: 'timeline' } : back ? { type: 'item', k: back } : null; });
  const last = S.cards.find(c => c.state === 'done');
  const announce = last && last.targets.length ? `Filed: ${last.targets.map(t => META[t.item].title).join(', ')}` : '';
  const screens = { start: StartScreen, perm: PermScreen, live: LiveScreen, gaps: GapsScreen, handoff: HandoffScreen, sent: SentScreen };
  const Scr = screens[S.screen] || LiveScreen;

  const liveVisitId = live.current?.visitId;
  const dashboardUrl = liveVisitId
    ? `/dashboard/?visit=${encodeURIComponent(liveVisitId)}&user=${encodeURIComponent(LIVE?.user || 'anna')}`
    : S.visit === 'fischer'
      ? '/dashboard/?visit=demo-fischer'
      : '/dashboard/?visit=demo-becker';

  return (
    <div className={cx('stage', desktop && 'desk-mode')}>
      <div className="phone-wrap">
        <div className="phone">
          {desktop && S.screen === 'live'
            ? <DeskLayout S={S} set={set} act={act} language={language} setLanguage={setLanguage} />
            : <Scr key={S.screen} S={S} set={set} act={act} language={language} setLanguage={setLanguage} dashboardUrl={dashboardUrl} />}
          {S.sheet?.type === 'item' && <ItemSheet key={S.sheet.k} k={S.sheet.k} S={S} set={set} act={act} close={() => close(S.sheet.back === 'timeline' ? 'timeline' : null)} />}
          {S.sheet?.type === 'timeline' && <TimelineSheet S={S} set={set} act={act} close={close} />}
          {S.sheet?.type === 'voice' && (LIVE
            ? <LiveVoiceSheet key={'v' + S.sheet.k} sh={S.sheet} S={S} act={act} close={close} language={language} />
            : <VoiceSheet key={'v' + S.sheet.k} sh={S.sheet} S={S} act={act} close={close} language={language} />)}
          {S.sheet?.type === 'move' && <MoveSheet sh={S.sheet} act={act} close={close} />}
          {S.sheet?.type === 'transcript' && <TranscriptSheet sh={S.sheet} S={S} close={close} />}
          {S.sheet?.type === 'add' && <AddSheet sh={S.sheet} S={S} act={act} close={close} />}
          {S.toast && <div className="toast" role="status">{S.toast.text}</div>}
          <div className="sr" aria-live="polite">{announce}</div>
        </div>
      </div>
      <button className="p-fab" onClick={() => setPOpen(true)} aria-label="Open demo controls" title="Demo controls"><Icon n="step" s={16} /></button>
      <Presenter S={S} set={set} act={act} open={pOpen} setOpen={setPOpen} dashboardUrl={dashboardUrl} />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
