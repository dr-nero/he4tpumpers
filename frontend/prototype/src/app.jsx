import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { CHECKLIST, LOCS, PHOTOS, VF, beatsOf, VISITS, voiceSampleOf } from './data.js';
import { FOLLOW_UP_EMAILS, SITE_VOICE_MEMOS, CONDITIONAL_CHECKLIST_RAW, EXAMPLE_CHECKLIST_RAW } from './stretch_data.js';
import {
  META, ORDER, ALL_PRODUCTS, EXC_LABELS,
  schemaOf, metaOf, orderOf, compileChecklistTemplate, hiddenItemIdsOf,
  initState, initItemsForSchema, draft, setItem, addPhoto, removePhoto, setPartException, imageStatus,
  resolveBeat, applyBeatNudges, isDone, needsAttention, hasValue, valueText, photoLabel, photoLocations,
  validateValue, validateConflictCandidate, checkUploadedFile,
  defaultScopeOf, scopeTitleOf, activeSectionsOf, activeKeysOf, canonicalKey, segIdOfKey,
  activeSigsOf, outOfScopeFilledOf, productTagOfKey, effectiveLoc, inScopeFlagsOf,
  isRejectedCardSuperseded, rejectedPhotosFor, syncSharedItem, syncAllSharedOnScopeAdd, applySafetyGuardrails,
  ingestTextSource, autoSortPhotoToSlot, exportChecklistJson,
} from './engine.js';
import { LIVE, LiveVisit, IDS } from './remote.js';
import { audioBlobToWav } from './api.js';
import { segsOf, sec, mmss, segmentOf, who } from './transcript.js';
import { Icon } from './icons.jsx';

const cx = (...a) => a.filter(Boolean).join(' ');

const STATUS = {
  filled: ['Filled', 'ok'],
  open: ['Open', 'mute'],
  missing: ['Missing', 'warn'],
  conflict: ['Conflict', 'bad'],
  review: ['Needs review', 'info'],
  specialist: ['Ask specialist', 'info'],
  after: ['Send later', 'mute'],
  na: ["Doesn't apply", 'mute'],
  waiting: ['Waiting', 'mute'],
};

const visitOf = S => S.customVisitMeta || VISITS.find(v => v.id === S.visit) || VISITS[2];

// Browser Text-to-Speech helper (Stretch Goal 2: turn transcripts/notes into audio)
function speakUtterance(text, speaker = '') {
  if (typeof window === 'undefined' || !window.speechSynthesis) return false;
  window.speechSynthesis.cancel();
  if (!text) return false;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-GB';
  u.rate = 1.02;
  u.pitch = speaker === 'You' ? 0.96 : 1.06;
  window.speechSynthesis.speak(u);
  return true;
}

const shownStatus = (S, k, phase) => {
  const it = S.items[k], m = metaOf(S, k);
  if (!it || !m) return 'open';
  const B = beatsOf(S);
  const atEnd = B.length > 0 && S.beat > 0 && S.beat >= B.length - 1;
  if (it.status === 'open' && m.req && (S.marked[k] || phase === 'gaps' || atEnd)) return 'missing';
  return it.status;
};

const flagOf = (S, k) => {
  const ck = canonicalKey(S, k);
  return inScopeFlagsOf(S).find(f => canonicalKey(S, f.item) === ck);
};

const needsResolve = (S, k, phase = '') => {
  const it = S.items[k];
  return needsAttention(it) || shownStatus(S, k, phase) === 'missing';
};

const itemName = (S, k, part) => {
  const m = metaOf(S, k);
  if (!m) return k;
  return m.type === 'Image' && part != null && m.parts.length > 1 ? m.parts[part].title : m.title;
};

const DOT = {
  filled: ['ok', 'check', 'Filled'],
  open: ['open', null, 'Open'],
  missing: ['warn', '!', 'Missing'],
  conflict: ['bad', '!', 'Conflict'],
  review: ['info', '?', 'Needs review'],
  specialist: ['info', '?', 'Ask specialist'],
  na: ['mute', '–', "Doesn't apply"],
  after: ['mute', 'clock', 'Send later'],
};

function StatusDot({ status }) {
  const [tone, glyph, label] = DOT[status] || DOT.open;
  return <span className={'sdot ' + tone} role="img" aria-label={label} title={label}>{glyph && glyph.length > 1 ? <Icon n={glyph} s={13} /> : glyph}</span>;
}

const itemDot = (S, k) => shownStatus(S, k);
const segDot = (S, keys) => {
  if (!keys.length) return 'open';
  const st = keys.map(k => itemDot(S, k));
  for (const s of ['conflict', 'missing', 'review']) if (st.includes(s)) return s;
  return keys.every(k => isDone(S.items[k])) ? 'filled' : 'open';
};

function BlockIcon({ blk }) {
  const n = blk.icon || (blk.short === 'PV' ? 'sun' : blk.short === 'Heat pump' ? 'fan' : 'zap');
  const tone = blk.tone || (blk.short === 'PV' ? 'solar' : blk.short === 'Heat pump' ? 'hp' : 'grid');
  return <span className={'blk-ic ' + tone} aria-hidden="true"><Icon n={n} s={14} /></span>;
}

function Badge({ status }) {
  const [label, tone] = STATUS[status] || STATUS.open;
  return <span className={'badge ' + tone}>{label}</span>;
}

function ReqTag({ req }) { return req ? null : <span className="badge mute">Optional</span>; }

function SevPill({ level = 'medium' }) {
  const label = level === 'high' ? 'High' : level === 'low' ? 'Info' : 'Medium';
  return <span className={'sev ' + (level || 'medium')}>{label}</span>;
}

function ConfTag({ conf }) {
  return <span className={cx('ctag', conf === 'Unsure' && 'unsure')}><Icon n="spark" s={12} />{conf || 'AI'}</span>;
}

function AIValue({ it, m, compact, quietLikely }) {
  const text = valueText(m, it);
  if (!text) return null;
  const ai = it.src === 'ai' && !['na', 'after', 'specialist'].includes(it.status);
  return (
    <span className={cx('val', it.src === 'you' && 'you', compact && 'compact')}>
      {it.src === 'you' && !compact && <Icon n="check" s={14} />}
      <span className="vt">{text}</span>
      {ai && !(quietLikely && it.conf !== 'Unsure') && <ConfTag conf={it.conf} />}
    </span>
  );
}

function Thumb({ id, size = 48, alt }) {
  const ph = PHOTOS[id];
  if (!ph) return null;
  return <img className="thumb" src={ph.img} width={size} height={size} alt={alt ?? ph.label} style={{ width: size, height: size }} />;
}

function Evidence({ ev, S, onQuote, onOpenSources }) {
  if (!ev?.length) return <p className="muted small">No evidence yet.</p>;
  return (
    <ul className="evlist">
      {ev.map((e, i) => {
        if (e.k === 'photo') {
          return (
            <li key={i} className="ev">
              <Thumb id={e.photo} size={56} />
              <div><div className="body-m">{photoLabel(e.photo)}</div><div className="small muted">Photo{e.t ? ' · ' + e.t : ''}</div></div>
            </li>
          );
        }
        if (e.k === 'voice_note') {
          return (
            <li key={i} className="ev">
              <span className="qtile"><Icon n="mic" s={18} /></span>
              <div className="grow">
                <div className="quote">“{e.text}”</div>
                <div className="row-c mt6">
                  <span className="caption muted">{e.who} · {e.duration || '0:14'}</span>
                  <button type="button" className="tts-btn" onClick={() => {
                    if (e.audioUrl) { new Audio(e.audioUrl).play(); } else { speakUtterance(e.text, 'You'); }
                  }}><Icon n="volume" s={12} />Listen</button>
                </div>
              </div>
            </li>
          );
        }
        if (e.k === 'email') {
          return (
            <li key={i} className="ev">
              <span className="qtile"><Icon n="mail" s={18} /></span>
              <div className="grow">
                <div className="body-m small">{e.subject || 'Homeowner email'}</div>
                <div className="caption muted">{e.who}</div>
                <div className="quote clamp2 mt6">{e.text}</div>
                {onOpenSources && <button type="button" className="tts-btn mt6" onClick={onOpenSources}>View in Sources</button>}
              </div>
            </li>
          );
        }
        if (e.k === 'external_rule') {
          return (
            <li key={i} className="ev">
              <span className="qtile"><Icon n="file" s={18} /></span>
              <div className="grow">
                <a className="body-m small" href={e.url} target="_blank" rel="noreferrer">{e.title}</a>
                <div className="small muted mt6">{e.snippet}</div>
              </div>
            </li>
          );
        }
        const canJump = onQuote && segmentOf(e.text, S.visit) >= 0;
        return (
          <li key={i} className="ev">
            <span className="qtile"><Icon n="quote" s={18} /></span>
            <div className="grow">
              <div className="quote">“{e.text}”</div>
              <div className="row-c mt6">
                <span className="small muted">{e.who} · {e.t}</span>
                <button type="button" className="tts-btn" onClick={() => speakUtterance(e.text, e.who)}><Icon n="volume" s={12} />Play</button>
                {canJump && <button type="button" className="tts-btn" onClick={() => onQuote(e)}>Transcript →</button>}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Header({ title, sub, onBack, backLabel = 'Back', right }) {
  return (
    <div className="hdr">
      {onBack ? <button className="icon-btn" aria-label={backLabel} onClick={onBack}><Icon n="left" /></button> : <span className="hdr-sp" />}
      <div className="grow hdr-t"><div className="title clamp1">{title}</div>{sub && <div className="small muted clamp1">{sub}</div>}</div>
      {right || <span className="hdr-sp" />}
    </div>
  );
}

const TAG = { PV: 'solar', Battery: 'storage', Wallbox: '', 'Heat pump': 'hp', 'Custom schema': '' };
const PROD_ICON = { PV: 'sun', Battery: 'battery', 'Heat pump': 'fan', Wallbox: 'car' };

const TILE_GUIDES = {
  'Beaver tail': {
    cue: 'Flat shingle with rounded lower edge',
    svg: <svg width="26" height="20" viewBox="0 0 26 20" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 3h8v8a4 4 0 0 1-8 0V3Z" /><path d="M14 3h8v8a4 4 0 0 1-8 0V3Z" /><path d="M9 11v3a4 4 0 0 0 8 0v-3" /></svg>,
  },
  'Flat tile': {
    cue: 'Smooth flat interlocking modern tile',
    svg: <svg width="26" height="20" viewBox="0 0 26 20" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="5" width="9" height="5" rx="1" /><rect x="13" y="5" width="10" height="5" rx="1" /><rect x="6" y="11" width="10" height="5" rx="1" /><path d="M17 11h6v5h-6" /></svg>,
  },
  Pantile: {
    cue: 'Single S-curve wave (typically clay)',
    svg: <svg width="26" height="20" viewBox="0 0 26 20" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M2 13c3-6 6-6 9 0s6 6 9 0 3-4 4-2" /></svg>,
  },
  'Frankfurt pan tile': {
    cue: 'Double-wave concrete pan with flat trough',
    svg: <svg width="26" height="20" viewBox="0 0 26 20" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M2 14h4c1.5-5 4-5 5.5 0h3c1.5-5 4-5 5.5 0h4" /></svg>,
  },
  Other: {
    cue: 'Corrugated sheet, slate, metal or bitumen',
    svg: <svg width="26" height="20" viewBox="0 0 26 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeDasharray="2.5 2"><path d="M3 13l4-6 4 6 4-6 4 6 4-6" /></svg>,
  },
};

const OPTION_CUES = {
  g_14a: {
    above: 'German § 14a EnWG grid-fee discount for controllable heat pumps, batteries & wallboxes:',
    opts: {
      'Module 1': 'Flat ~110–190 €/yr grid refund · Works on 1 shared household meter',
      'Module 2': 'Percentage kWh tariff reduction · Requires a separate second meter',
    },
  },
  gh_14a: {
    above: 'German § 14a EnWG grid-fee discount for controllable heat pumps:',
    opts: {
      'Module 1': 'Flat ~110–190 €/yr grid refund · Works on 1 shared household meter',
      'Module 2': 'Percentage kWh tariff reduction · Requires a separate second meter',
    },
  },
  g_ctrl: {
    above: 'How the smart-meter control box dims power during rare grid peaks (use Ask specialist if unsure):',
    opts: {
      'EEBUS (digital)': 'Digital data connection via energy manager / inverter (standard modern setup)',
      'Relay contact': 'Classic 2-wire switching contact (SG-Ready / dry relay)',
    },
  },
  gh_ctrl: {
    above: 'How the smart-meter control box communicates with the heat pump (use Ask specialist if unsure):',
    opts: {
      'EEBUS (digital)': 'Digital data connection via energy manager / heat pump controller',
      'Relay contact': 'Classic 2-wire switching contact (SG-Ready / EVU relay)',
    },
  },
};

// ---------------- start ----------------

function VisitCard({ v, S, act }) {
  const comp = (S.completedVisits || {})[v.id];
  const activeHere = !comp && S.visit === v.id && (S.beat > 0 || S.cards.length > 0);
  return (
    <li>
      <button className="card visit" onClick={() => act.openVisit(v.id)}>
        <span className="vtime"><b>{v.time}</b></span>
        <span className="grow">
          <span className="row-c">
            <span className="title">{v.name}</span>
            {comp?.mode === 'signed' && <span className="badge ok"><Icon n="check" s={12} />Sent</span>}
            {comp?.mode === 'link' && <span className="badge info">Awaiting sign-off</span>}
            {activeHere && <span className="badge mute">In progress</span>}
          </span>
          <span className="small muted block mt6">{v.place}</span>
          <span className="chips">{v.tags.map(t => <span key={t} className={cx('chip', TAG[t])}>{t}</span>)}</span>
        </span>
        <Icon n="right" s={18} className="muted" />
      </button>
    </li>
  );
}

function StartScreen({ S, set, act }) {
  const scheduledIds = ['fischer', 'hoffmann', 'becker'];
  const scheduled = VISITS.filter(v => scheduledIds.includes(v.id));
  const scenarios = VISITS.filter(v => !scheduledIds.includes(v.id));
  return (
    <div className="screen">
      <div className="scroll pad">
        <p className="small muted top-eyebrow">Today · {scheduled.length} appointments</p>
        <h1 className="h-lg">Your visits</h1>
        <ol className="visits">
          {scheduled.map(v => <VisitCard key={v.id} v={v} S={S} act={act} />)}
        </ol>

        <div className="row-c" style={{ justifyContent: 'space-between', margin: '28px 0 10px' }}>
          <h2 className="title" style={{ margin: 0 }}>Practice & test scenarios</h2>
          <button className="btn sm" onClick={() => set(n => { n.sheet = { type: 'customVisit' }; })}>
            <Icon n="plus" s={14} />Custom checklist
          </button>
        </div>
        <ol className="visits">
          {scenarios.map(v => <VisitCard key={v.id} v={v} S={S} act={act} />)}
        </ol>
      </div>
    </div>
  );
}

// ---------------- permissions with progressive device check ----------------

function PermScreen({ S, set }) {
  const v = visitOf(S);
  const blocked = S.mic !== 'granted';
  const [cam, setCam] = useState('testing');
  const [mic, setMic] = useState('listening');
  const [showDiag, setShowDiag] = useState(false);
  const [nudgeConsent, setNudgeConsent] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const consentRef = useRef(null);

  useEffect(() => { const t = setTimeout(() => setCam('ok'), 500); return () => clearTimeout(t); }, []);
  useEffect(() => {
    setMic('listening');
    const t = setTimeout(() => setMic(blocked ? 'fail' : 'ok'), 850);
    return () => clearTimeout(t);
  }, [S.mic, retryTick]);

  const startCapture = () => {
    if (!S.consent) {
      setNudgeConsent(true);
      consentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    set(n => { n.screen = 'live'; });
  };

  return (
    <div className="screen">
      <Header title="Start site visit" sub={v.name + (v.time ? ' · ' + v.time : '')} onBack={() => set(n => { n.screen = 'start'; })} />
      <div className="scroll pad-s">
        <section className="card mb12">
          <div className="dev-strip">
            <span className="dev-pill">
              <Icon n={cam === 'ok' ? 'check' : 'camera'} s={16} className={cam === 'ok' ? 'ok-c' : 'muted'} />
              <span>Camera {cam === 'ok' ? 'ready' : 'checking…'}</span>
            </span>
            <span className="dev-pill">
              <Icon n={mic === 'ok' ? 'check' : blocked ? 'micOff' : 'mic'} s={16} className={mic === 'ok' ? 'ok-c' : mic === 'fail' ? 'warn-t' : 'muted'} />
              <span>Mic {mic === 'ok' ? 'ready' : mic === 'fail' ? 'blocked' : 'checking…'}</span>
            </span>
            <button type="button" className="btn sm ghost push" style={{ minHeight: 32, padding: '0 8px' }} onClick={() => setShowDiag(x => !x)}>
              {showDiag ? 'Hide test' : 'Test'}
            </button>
          </div>
          {showDiag && (
            <div style={{ padding: '0 14px 14px', borderTop: '1px solid var(--line-soft)' }}>
              <div className="cam-test mt12">
                <div className="preview" role="img" aria-label="Live camera preview" style={{ backgroundImage: `url(${VF.table})` }}>{cam !== 'ok' && <span className="spinner" aria-hidden="true" />}</div>
              </div>
              <div className={cx('meter mt12', mic !== 'fail' && 'on')} aria-hidden="true">{Array.from({ length: 20 }).map((_, i) => <i key={i} style={{ animationDelay: (i % 5) * 0.09 + 's' }} />)}</div>
            </div>
          )}
          {mic === 'fail' && (
            <div style={{ padding: '10px 14px 14px', borderTop: '1px solid var(--line-soft)' }}>
              <p className="small muted mt0">Microphone access is turned off. Allow it in browser settings to auto-fill spoken answers, or continue with photos only.</p>
              <button className="btn sm" onClick={() => setRetryTick(x => x + 1)}><Icon n="reset" s={14} />Check microphone again</button>
            </div>
          )}
        </section>

        <section ref={consentRef} className={cx('card test', nudgeConsent && !S.consent && 'consent-alert')}>
          <div className="title mb8">On-site consent</div>
          <div className="caption muted">Who is present on site?</div>
          <div className="pill-tabs" role="radiogroup" aria-label="Consent given by">
            {['Homeowner', 'Family / representative'].map(role => (
              <button key={role} type="button" className={cx(S.consentBy === role && 'on')} aria-checked={S.consentBy === role} role="radio"
                onClick={() => set(n => { n.consentBy = role; })}>{role}</button>
            ))}
          </div>
          {S.consentBy === 'Family / representative' && (
            <label className="field"><span className="caption muted">Representative name (optional)</span>
              <input value={S.consentName || ''} onChange={e => { const val = e.target.value; set(n => { n.consentName = val; }); }} placeholder="e.g. Son (Mr. Wagner)" />
            </label>
          )}
          <label className="check-row in-card mt6">
            <input type="checkbox" checked={S.consent} onChange={e => { const c = e.target.checked; setNudgeConsent(false); set(n => { n.consent = c; }); }} />
            <span>{blocked
              ? `The ${S.consentBy === 'Homeowner' ? 'homeowner' : 'representative'} agreed to taking site photos`
              : `The ${S.consentBy === 'Homeowner' ? 'homeowner' : 'representative'} agreed to recording site photos and conversation audio`}</span>
          </label>
          <p className="caption muted" style={{ margin: '6px 0 0 34px' }}>Used only to populate this project's planning checklist.</p>
          {nudgeConsent && !S.consent && <p className="small warn-t mt6">Tick the consent box above to begin.</p>}
        </section>
      </div>
      <div className="footer">
        <button className="btn primary wide" onClick={startCapture}>
          <Icon n={blocked ? 'camera' : 'mic'} s={18} />
          {blocked ? 'Start with photos only' : 'Start site visit'}
        </button>
      </div>
    </div>
  );
}

// ---------------- live: unified header + checklist ----------------

function LiveHeader({ S, set, audioOpen, setAudioOpen, readyToWrap }) {
  const audioOn = S.mic === 'granted' && S.consent && !S.muted;
  const v = visitOf(S);
  const shortName = v.name.replace(/ — .*$/, '');
  return (
    <div className="status" role="region" aria-label="Visit header">
      <button className="icon-btn" aria-label="Back to visits" onClick={() => set(n => { n.screen = 'start'; })}>
        <Icon n="left" />
      </button>
      <div className="grow">
        <div className="title clamp1">{shortName}</div>
      </div>
      {S.offline && (
        <span className="badge warn" title="Offline — captures saved locally">
          <Icon n="wifiOff" s={12} />{S.queue.length ? S.queue.length : 'Offline'}
        </span>
      )}
      <button type="button" className={cx('rec-pill', !audioOn && 'off')} aria-expanded={audioOpen} onClick={() => setAudioOpen(x => !x)} title="Audio and voice controls">
        {audioOn ? <span className="bars" aria-hidden="true"><i /><i /><i /><i /></span> : <Icon n="micOff" s={14} />}
        <span>{audioOn ? 'Recording' : S.muted ? 'Paused' : 'Mic off'}</span>
      </button>
      <button className={cx('btn sm finish', readyToWrap && 'primary')} onClick={() => set(n => { n.screen = 'gaps'; })}>
        Review
      </button>
    </div>
  );
}

function LiveScreen({ S, set, act, language, setLanguage }) {
  const [audioOpen, setAudioOpen] = useState(false);
  const nudge = S.nudges.find(x => !x.dismissed);
  const more = S.nudges.filter(x => !x.dismissed).length - 1;
  const canMic = S.mic === 'granted' && S.consent;
  const evCount = (S.sitePhotos?.length || 0) + (S.ingestedSources?.length || 0);
  const activeKeys = activeKeysOf(S);
  const doneN = activeKeys.filter(k => isDone(S.items[k])).length;
  const toResolveN = activeKeys.filter(k => needsResolve(S, k)).length;
  const B = beatsOf(S);
  const readyToWrap = (B.length > 0 && S.beat >= B.length - 1) || (doneN > 0 && toResolveN === 0);

  const readSummary = async () => {
    const openN = activeKeys.length - doneN;
    const riskN = inScopeFlagsOf(S).length;
    let text = language === 'de'
      ? `${doneN} von ${activeKeys.length} Punkten ausgefüllt. ${openN} Punkte offen. ${riskN} Risiken für die Planung.`
      : `${doneN} of ${activeKeys.length} items complete. ${openN} items open. ${riskN} risks for planning.`;
    if (LIVE && !S.offline) {
      try {
        const response = await act.speak(language, text);
        if (response?.audio) {
          const url = URL.createObjectURL(response.audio);
          const audio = new Audio(url);
          audio.addEventListener('ended', () => URL.revokeObjectURL(url), { once: true });
          audio.addEventListener('error', () => URL.revokeObjectURL(url), { once: true });
          await audio.play();
          return;
        }
        if (response?.text) text = response.text;
      } catch (err) {
        console.warn('[live] summary speech fallback to browser TTS', err);
      }
    }
    speakUtterance(text, 'You');
  };

  return (
    <div className="screen live">
      <LiveHeader S={S} set={set} audioOpen={audioOpen} setAudioOpen={setAudioOpen} readyToWrap={readyToWrap} />
      {audioOpen && (
        <div className="audio-drawer" role="group" aria-label="Audio and voice controls">
          {canMic && (
            <button type="button" className="tts-btn" onClick={() => set(n => { n.muted = !n.muted; })}>
              <Icon n={S.muted ? 'mic' : 'pause'} s={12} />{S.muted ? 'Resume mic' : 'Pause mic'}
            </button>
          )}
          <span className="caption muted">Lang</span>
          {['en', 'de'].map(lang => (
            <button key={lang} type="button" className={cx('tts-btn', language === lang && 'on')} aria-pressed={language === lang} onClick={() => setLanguage(lang)}>
              {lang.toUpperCase()}
            </button>
          ))}
          {LIVE && <span className="badge info">Live API</span>}
          <button type="button" className="tts-btn push" onClick={readSummary}><Icon n="volume" s={12} />Read summary</button>
        </div>
      )}
      {S.offline && language === 'de' && <div className="banner warn tight" role="status"><div className="small">German input: offline accuracy limited</div></div>}
      {S.offline && <div className="banner warn tight"><Icon n="wifiOff" s={18} /><div className="grow small"><b>Offline.</b> {S.queue.length ? `${S.queue.length} capture${S.queue.length > 1 ? 's' : ''} saved on phone` : 'Captures save on phone'} and sync when back online.</div></div>}
      {!canMic && <div className="banner warn tight"><Icon n="micOff" s={18} /><div className="grow small"><b>Mic off.</b> Photos still file automatically; answer spoken questions manually.</div></div>}
      {nudge && (
        <div className={cx('nudge', nudge.risk && 'risk')} role="status">
          <Icon n={nudge.risk ? 'alert' : nudge.go ? 'flag' : 'help'} s={18} />
          <div className="grow small">{nudge.text}{more > 0 && <span className="muted"> · +{more}</span>}</div>
          <button className="btn sm" onClick={() => act.nudge(nudge)}>{nudge.action}</button>
          <button className="icon-btn" aria-label="Dismiss notification" onClick={() => set(n => { n.nudges = n.nudges.map(x => x.id === nudge.id ? { ...x, dismissed: true } : x); })}><Icon n="x" s={16} /></button>
        </div>
      )}
      <ChecklistView S={S} set={set} act={act} />
      <Snack S={S} set={set} act={act} />
      <div className="dock">
        <button className="dock-btn" aria-haspopup="dialog" onClick={() => set(n => { n.sheet = { type: 'evidence', tab: 'activity' }; })}>
          <span className="dock-ic"><Icon n="file" />{evCount > 0 && <span className="count neutral">{evCount}</span>}</span>
          <span className="caption">Evidence</span>
        </button>
        <button className="cam-btn" aria-label="Open camera" onClick={() => set(n => { n.camera = true; })}><Icon n="camera" s={28} /></button>
        <button className="dock-btn" aria-haspopup="dialog" onClick={() => set(n => { n.sheet = { type: 'evidence', tab: 'sources' }; })}>
          <span className="dock-ic"><Icon n="mic" /></span>
          <span className="caption">Voice & Mail</span>
        </button>
      </div>
      {S.camera && <CameraView S={S} set={set} act={act} />}
    </div>
  );
}

function ScopeBar({ S, set, act }) {
  const sch = schemaOf(S);
  if (sch.isCustom) {
    const hidden = hiddenItemIdsOf(S);
    return (
      <div className="scope-note">
        <span><b>{sch.name}</b> · {hidden.length} conditional field{hidden.length === 1 ? '' : 's'} hidden</span>
        <button className="btn sm" onClick={() => set(n => { n.sheet = { type: 'customVisit' }; })}>Switch</button>
      </div>
    );
  }
  const scope = S.scope || defaultScopeOf(S.visit);
  const extraSaved = outOfScopeFilledOf(S);
  return (
    <>
      <div className="scope-bar" role="group" aria-label="Visit product scope">
        {ALL_PRODUCTS.map(p => {
          const on = scope.includes(p);
          return (
            <button key={p} type="button" className={cx('scope-pill', TAG[p], on ? 'on' : 'add')} aria-pressed={on} onClick={() => act.toggleScope(p)}>
              <Icon n={on ? PROD_ICON[p] : 'plus'} s={12} />
              <span>{p}</span>
            </button>
          );
        })}
      </div>
      {extraSaved.length > 0 && !scope.includes('PV') && (
        <div className="scope-note">
          <span>{extraSaved.length} roof/building detail{extraSaved.length === 1 ? '' : 's'} saved in background</span>
          <button className="btn sm" onClick={() => act.toggleScope('PV')}>+ Include PV</button>
        </div>
      )}
    </>
  );
}

function AddonCard({ addons, S, set, act }) {
  if (!addons?.length) return null;
  return (
    <div className="addon-strip">
      <span className="grow clamp1">{addons.join(' & ')} placement & wishes</span>
      <button className="tts-btn" onClick={() => act.openItem('pv_wishes')}><Icon n="pen" s={12} />Notes</button>
      <button className="tts-btn" onClick={() => set(n => { n.sheet = { type: 'evidence', tab: 'photos' }; })}><Icon n="camera" s={12} />Photos ({S.sitePhotos.length})</button>
    </div>
  );
}

function ChecklistView({ S, set, act }) {
  const sections = activeSectionsOf(S);
  const activeKeys = sections.flatMap(b => b.segments.flatMap(s => s.keys));
  const doneCount = activeKeys.filter(k => isDone(S.items[k])).length;
  const toResolve = activeKeys.filter(k => needsResolve(S, k));
  const flags = inScopeFlagsOf(S);

  const showKey = k => S.filter === 'all' || (S.filter === 'attention' && needsResolve(S, k));

  return (
    <div className="scroll list-area">
      <ScopeBar S={S} set={set} act={act} />
      <div className="seg-ctl three" role="tablist" aria-label="Checklist filter">
        <button role="tab" aria-selected={S.filter === 'all'} onClick={() => set(n => { n.filter = 'all'; })}>
          All <span className="muted caption">{doneCount}/{activeKeys.length}</span>
        </button>
        <button role="tab" aria-selected={S.filter === 'attention'} onClick={() => set(n => { n.filter = 'attention'; })}>
          To resolve {toResolve.length > 0 && <span className="cnt warn">{toResolve.length}</span>}
        </button>
        <button role="tab" aria-selected={S.filter === 'risks'} onClick={() => set(n => { n.filter = 'risks'; })}>
          Risks {flags.length > 0 && <span className="cnt">{flags.length}</span>}
        </button>
      </div>

      {S.filter === 'risks' ? (
        <div className="mt6">
          {!flags.length && (
            <div className="empty">
              <span className="tile ok big"><Icon n="check" s={24} /></span>
              <div className="title">No risk flags recorded</div>
              <p className="small muted">Cost surcharges, tight clearances and technical hazards appear here for planning.</p>
            </div>
          )}
          <div className="flags">
            {flags.map(f => (
              <div key={f.id} className="flagcard">
                <Icon n="alert" s={18} />
                <div className="grow">
                  <div className="row-c"><SevPill level={f.level} /><b>{f.title}</b></div>
                  <div className="small mt6">{f.text}</div>
                  {f.item && metaOf(S, canonicalKey(S, f.item)) && (
                    <div className="quick">
                      <button className="btn sm white" onClick={() => act.openItem(canonicalKey(S, f.item))}>Open {metaOf(S, canonicalKey(S, f.item))?.title}</button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          {sections.map(blk => {
            const segs = blk.segments.filter(sg => sg.keys.some(showKey));
            if (!segs.length) return null;
            return (
              <div key={blk.id} className="blk">
                <h2 className="blk-h">
                  <BlockIcon blk={blk} />
                  <span className="grow">{blk.name}</span>
                  {blk.badge && <span className="badge mute">{blk.badge}</span>}
                </h2>
                {segs.map(sg => {
                  const open = S.filter === 'attention' || schemaOf(S).isCustom ? (S.open[sg.id] ?? true) : !!S.open[sg.id];
                  const vis = sg.keys.filter(showKey);
                  const doneN = sg.keys.filter(k => isDone(S.items[k])).length;
                  const segAtt = sg.keys.filter(k => needsResolve(S, k)).length;
                  const fresh = sg.keys.some(k => S.fresh[k]);
                  return (
                    <section key={sg.id} className={cx('card segcard', fresh && 'fresh')}>
                      <button className="seghead" aria-expanded={open} onClick={() => set(n => { n.open[sg.id] = !open; if (n.filter === 'attention') n.filter = 'all'; })}>
                        <StatusDot status={segDot(S, sg.keys)} />
                        <span className="grow title clamp1">{sg.name}</span>
                        {segAtt > 0 && <span className="cnt warn">{segAtt}</span>}
                        <span className="small muted">{doneN}/{sg.keys.length}</span>
                        <Icon n="down" s={18} className={open ? 'rot' : ''} />
                      </button>
                      {open && (
                        <>
                          {sg.addons?.length > 0 && S.filter === 'all' && <AddonCard addons={sg.addons} S={S} set={set} act={act} />}
                          {sg.elements && S.filter === 'all'
                            ? <ul className="rows">{sg.elements.map(el => el.kind === 'display'
                                ? <li key={el.key} className="disp-desc"><b>{el.title}</b>{el.desc ? ` — ${el.desc}` : ''}</li>
                                : <ItemRow key={el.key} k={el.key} S={S} act={act} />)}</ul>
                            : <ul className="rows">{vis.map(k => <ItemRow key={k} k={k} S={S} act={act} />)}</ul>}
                        </>
                      )}
                    </section>
                  );
                })}
              </div>
            );
          })}
          {S.filter === 'attention' && toResolve.length === 0 && (
            <div className="empty">
              <span className="tile ok big"><Icon n="check" s={24} /></span>
              <div className="title">0 items left to resolve</div>
              <p className="small muted">All conflicts, uncertain answers and open required fields in scope are resolved.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ItemRow({ k, S, act }) {
  const m = metaOf(S, k), it = S.items[k];
  if (!m || !it) return null;
  const st = shownStatus(S, k);
  const photos = m.type === 'Image' ? it.value.flat() : [];
  const flag = flagOf(S, k);
  const updated = it.history.length > 0;
  const showBadge = ['conflict', 'review', 'missing'].includes(st);
  return (
    <li>
      <button className={cx('irow', st, flag && 'risk', S.fresh[k] && 'fresh')} onClick={() => act.openItem(k)}>
        <StatusDot status={itemDot(S, k)} />
        <span className="grow">
          <span className="body-m block">
            {m.title}
            {!m.req && <span className="opt-tag">Optional</span>}
            {updated && <span className="upd-pill">Updated</span>}
          </span>
          {m.type !== 'Image' && (hasValue(m, it.value) || ['na', 'after', 'specialist'].includes(it.status)) && <AIValue it={it} m={m} compact quietLikely />}
          {m.type === 'Image' && valueText(m, it) && <span className="small muted block mt6">{valueText(m, it)}</span>}
          {photos.length > 0 && (
            <span className="mini">
              {photos.slice(0, 4).map(p => <Thumb key={p} id={p} size={36} alt="" />)}
              {it.src === 'ai' && it.conf === 'Unsure' && <ConfTag conf={it.conf} />}
            </span>
          )}
          {flag && (
            <span className="riskline">
              <Icon n="alert" s={13} />
              <span className="clamp1"><b>{flag.level === 'high' ? 'High risk:' : 'Planner note:'}</b> {flag.title}</span>
            </span>
          )}
        </span>
        {showBadge ? <Badge status={st} /> : st === 'open' ? <Icon n="right" s={16} className="muted" /> : null}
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
  if (c.state === 'rejected') {
    const superseded = isRejectedCardSuperseded(S, c);
    return (
      <div className="fcard rej"><Thumb id={c.photo} size={56} />
        <div className="grow"><div className="body-m">{c.reason}</div><div className="small muted">Photo · {c.t}</div></div>
        {superseded
          ? <span className="badge mute">Retaken</span>
          : <button className="btn sm" onClick={() => set(n => { n.camera = true; n.sheet = null; })}>Retake</button>}
      </div>
    );
  }
  const undone = c.state === 'undone';
  const photoT = c.targets?.find(t => t.photo);
  const cardIcon = c.kind === 'voice_note' ? 'mic' : c.kind === 'email' || c.kind === 'request' ? 'mail' : 'quote';
  return (
    <div className={cx('fcard', undone && 'undone', c.flag && S.flags[c.flag] && 'flagged')}>
      <div className="ftile">{c.photo ? <Thumb id={c.photo} size={56} /> : <span className="qtile"><Icon n={cardIcon} s={18} /></span>}</div>
      <div className="grow">
        {c.quote && c.kind !== 'photo' && <div className="quote clamp2">“{c.quote.text}”<span className="small muted"> {c.quote.who}{c.quote.t ? ' · ' + c.quote.t : ''}</span></div>}
        {c.kind === 'photo' && <div className="small muted">Photo · {c.t}</div>}
        <ul className="targets">
          {(c.targets || []).map((t, i) => {
            const ck = canonicalKey(S, t.item);
            const m = metaOf(S, ck), it = S.items[ck];
            if (!m || !it) return null;
            return (
              <li key={i}><button className="tgt" onClick={() => set(n => { n.sheet = { type: 'item', k: ck, back: 'evidence' }; })}>
                <span className="small tgt-t">→ {itemName(S, ck, t.part)}</span>
                {t.status === 'review' ? <Badge status="review" /> : t.status === 'conflict' ? <Badge status="conflict" /> : ['na', 'after', 'specialist'].includes(t.status) ? <span className="small muted">{STATUS[t.status][0]}</span>
                  : t.photo ? <span className="val compact"><span className="vt">Photo filed</span><ConfTag conf={t.conf} /></span> : <AIValue it={{ ...it, value: t.value, conf: t.conf, src: c.kind === 'voice_note' ? 'you' : 'ai', status: 'filled' }} m={m} compact />}
              </button></li>
            );
          })}
        </ul>
        {c.flag && S.flags[c.flag] && <div className="flagline"><Icon n="alert" s={14} />{S.flags[c.flag].title}</div>}
      </div>
      <div className="factions">
        {undone ? <span className="caption muted">Undone</span> : <>
          {c.before && Object.keys(c.before).length > 0 && <button className="icon-btn" aria-label="Undo" onClick={() => act.undo(c)}><Icon n="undo" s={18} /></button>}
          {photoT && <button className="icon-btn" aria-label="Move photo" onClick={() => set(n => { n.sheet = { type: 'move', photo: photoT.photo, from: { k: canonicalKey(S, photoT.item), part: photoT.part }, back: 'evidence' }; })}><Icon n="move" s={18} /></button>}
        </>}
      </div>
    </div>
  );
}

// 4-Tab Evidence Hub: Activity | Photos | Transcript | Voice & Mail
function EvidenceSheet({ sh, S, set, act, close, language = 'en' }) {
  const [tab, setTab] = useState(sh.tab || 'activity');
  const [search, setSearch] = useState('');
  const [recording, setRecording] = useState(false);
  const [memoText, setMemoText] = useState('');
  const [memoAudioUrl, setMemoAudioUrl] = useState(null);
  const [memoAudioBlob, setMemoAudioBlob] = useState(null);
  const [customMailFrom, setCustomMailFrom] = useState(visitOf(S).email || 'homeowner@example.de');
  const [customMailBody, setCustomMailBody] = useState('');
  const recRef = useRef(null);
  const mediaRecRef = useRef(null);
  const fileRef = useRef(null);
  const hit = useRef(null);

  useEffect(() => { if (sh.tab) setTab(sh.tab); }, [sh.tab]);
  useEffect(() => { if (tab === 'transcript') setTimeout(() => hit.current?.scrollIntoView({ block: 'center' }), 50); }, [tab, sh.quote]);

  const startSiteMemo = async () => {
    setRecording(true);
    const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (SR) {
      try {
        const sr = new SR();
        sr.continuous = true;
        sr.interimResults = true;
        sr.lang = language === 'de' ? 'de-DE' : 'en-US';
        sr.onresult = ev => {
          const transcript = Array.from(ev.results).map(r => r[0].transcript).join(' ');
          setMemoText(transcript);
        };
        sr.onerror = () => {};
        sr.start();
        recRef.current = sr;
      } catch (_) {}
    }
    if (navigator?.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream);
        const chunks = [];
        mr.ondataavailable = e => chunks.push(e.data);
        mr.onstop = () => {
          stream.getTracks().forEach(t => t.stop());
          if (chunks.length) {
            const b = new Blob(chunks, { type: 'audio/webm' });
            setMemoAudioBlob(b);
            setMemoAudioUrl(URL.createObjectURL(b));
          }
        };
        mr.start();
        mediaRecRef.current = mr;
      } catch (_) {}
    }
  };

  const stopSiteMemo = () => {
    setRecording(false);
    try { recRef.current?.stop(); } catch (_) {}
    try { mediaRecRef.current?.stop(); } catch (_) {}
    if (!memoText.trim()) {
      const sample = SITE_VOICE_MEMOS[S.visit] || SITE_VOICE_MEMOS.becker;
      setMemoText(sample.text);
    }
  };

  const sampleEmail = FOLLOW_UP_EMAILS[S.visit];
  const sampleEmailApplied = sampleEmail && S.ingestedSources.some(s => s.id === sampleEmail.id);

  const at = sh.quote ? segmentOf(sh.quote, S.visit) : -1;
  const B = beatsOf(S), now = !B.length || S.beat >= B.length ? Infinity : S.beat ? sec(B[S.beat - 1].t) + 1 : 0;
  const segs = segsOf(S.visit, S.customTranscript)
    .map((s, i) => ({ ...s, i }))
    .filter(s => (s.timeSeconds <= now || s.i === at) && (!search || s.text.toLowerCase().includes(search.toLowerCase())));

  return (
    <Sheet title="Evidence & Sources" sub={visitOf(S).name} onClose={() => close(sh.back)}>
      <div className="ev-tabs" role="tablist" aria-label="Evidence views">
        <button role="tab" className={cx(tab === 'activity' && 'on')} aria-selected={tab === 'activity'} onClick={() => setTab('activity')}>
          Activity {S.cards.length > 0 && <span className="caption muted">({S.cards.length})</span>}
        </button>
        <button role="tab" className={cx(tab === 'photos' && 'on')} aria-selected={tab === 'photos'} onClick={() => setTab('photos')}>
          Photos {S.sitePhotos.length > 0 && <span className="caption muted">({S.sitePhotos.length})</span>}
        </button>
        <button role="tab" className={cx(tab === 'transcript' && 'on')} aria-selected={tab === 'transcript'} onClick={() => setTab('transcript')}>
          Transcript
        </button>
        <button role="tab" className={cx(tab === 'sources' && 'on')} aria-selected={tab === 'sources'} onClick={() => setTab('sources')}>
          Voice & Mail {S.ingestedSources.length > 0 && <span className="caption muted">({S.ingestedSources.length})</span>}
        </button>
      </div>

      {tab === 'activity' && (
        <>
          {!S.cards.length && <div className="empty"><span className="tile neutral big"><Icon n="clock" s={24} /></span><div className="title">Nothing captured yet</div><p className="small muted">Captures, voice memos, emails and homeowner requests appear here as you go.</p></div>}
          <div className="stack8">{S.cards.map(c => <FeedCard key={c.id} c={c} S={S} set={set} act={act} />)}</div>
        </>
      )}

      {tab === 'photos' && (
        <>
          <p className="small muted mt0">Save extra context photos (wallbox spot, narrow doorway, tank room) for planning.</p>
          <div className="row2 mb12">
            <button className="btn primary grow" onClick={() => fileRef.current?.click()}><Icon n="upload" s={16} />Upload photo</button>
            <button className="btn" onClick={() => act.addSitePhoto('hploc', 'Extra site photo')}><Icon n="camera" s={16} />Quick snap</button>
          </div>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={async e => {
            const f = e.target.files?.[0]; if (!f) return;
            await act.uploadDevicePhoto(f, null, null);
          }} />
          {!S.sitePhotos.length && <div className="empty"><span className="tile neutral big"><Icon n="image" s={24} /></span><div className="title">No extra site photos yet</div><p className="small muted">Photos without a specific checklist slot attach directly to your planner report.</p></div>}
          <div className="stack8">
            {S.sitePhotos.map(sp => (
              <div key={sp.id} className="fcard">
                <Thumb id={sp.photo} size={64} />
                <div className="grow">
                  <input className="small" style={{ width: '100%', border: '1px solid var(--line)', borderRadius: 6, padding: '6px 8px' }}
                    value={sp.note || ''} placeholder="Add note for planner (e.g. Garage wallbox spot)"
                    onChange={e => act.noteSitePhoto(sp.id, e.target.value)} />
                  <div className="caption muted mt6">Attached to planner report{sp.t ? ' · ' + sp.t : ''}</div>
                </div>
                <button className="icon-btn" aria-label="Remove site photo" onClick={() => act.removeSitePhoto(sp.id)}><Icon n="trash" s={16} /></button>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'transcript' && (
        <>
          <div className="row2 mb8">
            <input className="small grow" style={{ border: '1px solid var(--line-strong)', borderRadius: 8, padding: '8px 10px' }}
              value={search} onChange={e => setSearch(e.target.value)} placeholder="Search conversation…" />
            {typeof window !== 'undefined' && window.speechSynthesis && (
              <button className="btn sm" onClick={() => window.speechSynthesis.cancel()}>Stop</button>
            )}
          </div>
          {!segs.length && <p className="small muted center">No spoken segments recorded yet.</p>}
          <ol className="tr-list">
            {segs.map(s => {
              const spk = who(s.speaker, S.visit, s.i);
              return (
                <li key={s.i} ref={s.i === at ? hit : null} className={cx('tr-seg', s.i === at && 'hit')}>
                  <div className="row-c" style={{ justifyContent: 'space-between' }}>
                    <span className="caption muted"><span className="tnum">{mmss(s.timeSeconds)}</span> · {spk}</span>
                    <button type="button" className="tts-btn" onClick={() => speakUtterance(s.text, spk)}><Icon n="volume" s={11} />Listen</button>
                  </div>
                  <div className="small mt6">{s.text}</div>
                </li>
              );
            })}
          </ol>
        </>
      )}

      {tab === 'sources' && (
        <>
          <div className="src-card">
            <div className="title"><Icon n="mic" s={16} /> Voice memo</div>
            <p className="small muted mt6 mb8">Dictate remaining details — fills matching checklist fields at once.</p>
            {recording ? (
              <div className="mb8">
                <div className="meter on" aria-hidden="true">{Array.from({ length: 20 }).map((_, i) => <i key={i} style={{ animationDelay: (i % 5) * 0.09 + 's' }} />)}</div>
                <button className="btn primary wide mt6" onClick={stopSiteMemo}><Icon n="stop" s={16} />Stop recording</button>
              </div>
            ) : (
              <div className="row2 mb8">
                <button className="btn grow" onClick={startSiteMemo}><Icon n="mic" s={16} />Record memo</button>
                <button className="btn sm" onClick={() => { const sm = SITE_VOICE_MEMOS[S.visit] || SITE_VOICE_MEMOS.becker; setMemoText(sm.text); }}>Try sample</button>
              </div>
            )}
            <textarea className="small" style={{ width: '100%', border: '1px solid var(--line-strong)', borderRadius: 8, padding: '8px 10px' }}
              rows={3} value={memoText} onChange={e => setMemoText(e.target.value)}
              placeholder="Spoken or typed site notes…" />
            {memoText.trim() && (
              <div className="row2 mt6">
                <button className="btn sm" onClick={() => speakUtterance(memoText, 'You')}><Icon n="volume" s={14} />Listen</button>
                <button className="btn sm primary grow" onClick={() => { act.ingestSource({ kind: 'voice_note', text: memoText, audioUrl: memoAudioUrl, audioBlob: memoAudioBlob }); setMemoText(''); setMemoAudioBlob(null); }}>
                  <Icon n="spark" s={14} />Fill checklist fields
                </button>
              </div>
            )}
          </div>

          {sampleEmail && (
            <div className="src-card">
              <div className="row-c" style={{ justifyContent: 'space-between' }}>
                <span className="title"><Icon n="mail" s={16} /> Homeowner email</span>
                {sampleEmailApplied ? <span className="badge ok">Applied</span> : <span className="badge warn">New</span>}
              </div>
              <div className="caption muted mt6">{sampleEmail.from} · {sampleEmail.sentAt}</div>
              <div className="caption body-m">{sampleEmail.subject}</div>
              <div className="src-pre">{sampleEmail.body}</div>
              <button className="btn primary wide" disabled={sampleEmailApplied}
                onClick={() => act.ingestSource({ kind: 'email', cardId: sampleEmail.id, from: sampleEmail.from, subject: sampleEmail.subject, text: sampleEmail.body, photo: sampleEmail.photo })}>
                <Icon n="check" s={16} />{sampleEmailApplied ? 'Applied to checklist' : 'Apply email to checklist'}
              </button>
            </div>
          )}

          <details className="quiet-fold" open={!sampleEmail}>
            <summary><Icon n="plus" s={16} /><span className="grow">Paste message or WhatsApp reply</span><Icon n="down" s={16} className="muted" /></summary>
            <div style={{ padding: 12 }}>
              <label className="field mt0"><span className="caption muted">From</span>
                <input value={customMailFrom} onChange={e => setCustomMailFrom(e.target.value)} />
              </label>
              <label className="field"><span className="caption muted">Message</span>
                <textarea rows={3} value={customMailBody} onChange={e => setCustomMailBody(e.target.value)}
                  placeholder="e.g. Date of birth: 04.09.1974, Meter number: 1ISK0048312790, Cabinet label: Z417" />
              </label>
              <button className="btn wide" disabled={!customMailBody.trim()}
                onClick={() => { act.ingestSource({ kind: 'email', from: customMailFrom, subject: 'Customer message', text: customMailBody }); setCustomMailBody(''); }}>
                <Icon n="spark" s={16} />Apply message to checklist
              </button>
            </div>
          </details>
        </>
      )}
    </Sheet>
  );
}

function Snack({ S, set, act }) {
  const c = S.cards.find(x => x.id === S.snack);
  if (!c || S.camera) return null;
  const rawT = c.targets?.[0];
  const ck = rawT ? canonicalKey(S, rawT.item) : null;
  const many = (c.targets?.length || 0) - 1;
  let body;
  if (c.state === 'rejected') body = <><div className="grow small"><b>Not filed.</b> {c.reason.replace(' Not filed.', '')}</div><button className="btn sm white" onClick={() => set(n => { n.camera = true; n.snack = null; })}>Retake</button></>;
  else if (c.state === 'waiting') body = <div className="grow small">Saved on the phone. Filed when you're back online.</div>;
  else if (c.state === 'processing') body = <div className="grow small">Reading photo…</div>;
  else if (rawT && ck && metaOf(S, ck)) body = <>
    <button className="grow snack-t" onClick={() => act.openItem(ck)}><span className="small block">Filed to <b>{itemName(S, ck, rawT.part)}</b>{many > 0 ? ` +${many}` : ''}</span>
      {rawT.status === 'conflict' ? <span className="small snack-warn">Conflict with what was said</span> : rawT.status === 'review' ? <span className="small snack-warn">Needs review</span> : !rawT.photo && rawT.value ? <span className="small snack-v clamp1">{Array.isArray(rawT.value) ? rawT.value.join(', ') : rawT.value} · {rawT.conf}</span> : <span className="small snack-v">{rawT.conf || ''}</span>}</button>
    <button className="icon-btn inv" aria-label="Undo" onClick={() => act.undo(c)}><Icon n="undo" s={18} /></button>
    {rawT.photo && <button className="icon-btn inv" aria-label="Move photo" onClick={() => set(n => { n.sheet = { type: 'move', photo: rawT.photo, from: { k: ck, part: rawT.part } }; })}><Icon n="move" s={18} /></button>}
  </>;
  else return null;
  return <div className="snack" role="status">{c.photo ? <Thumb id={c.photo} size={40} alt="" /> : <span className="qtile sm"><Icon n={c.kind === 'email' ? 'mail' : c.kind === 'voice_note' ? 'mic' : 'quote'} s={16} /></span>}{body}</div>;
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
  const activeKeys = activeKeysOf(S);
  const reqKeys = activeKeys.filter(k => metaOf(S, k)?.req);
  const doneReq = reqKeys.filter(k => isDone(S.items[k])).length;
  const open = k => ['open', 'missing'].includes(S.items[k]?.status);
  const reqOpen = reqKeys.filter(open);
  const review = activeKeys.filter(k => S.items[k]?.status === 'review');
  const conflicts = activeKeys.filter(k => S.items[k]?.status === 'conflict');
  const unsure = activeKeys.filter(k => S.items[k]?.status === 'filled' && S.items[k].src === 'ai' && S.items[k].conf === 'Unsure');

  const allLikely = activeKeys.filter(k => isDone(S.items[k]) && S.items[k].src === 'ai' && S.items[k].conf !== 'Unsure');
  const verifyUpdated = allLikely.filter(k => S.items[k].history.length > 0 || !!flagOf(S, k));
  const quietAuto = allLikely.filter(k => !verifyUpdated.includes(k));
  const quickCheck = [...unsure, ...verifyUpdated];

  const deferred = activeKeys.filter(k => ['after', 'specialist'].includes(S.items[k]?.status));
  const optOpen = activeKeys.filter(k => !metaOf(S, k)?.req && open(k));

  const byLoc = {};
  [...review, ...reqOpen].forEach(k => {
    const loc = effectiveLoc(S, k);
    (byLoc[loc] = byLoc[loc] || []).push(k);
  });
  const left = reqOpen.length + conflicts.length + review.length;
  const askable = [...reqOpen, ...review, ...optOpen.slice(0, 4)];
  const pct = reqKeys.length ? Math.round((doneReq / reqKeys.length) * 100) : 100;

  return (
    <div className="screen">
      <Header title="Before you leave" sub={visitOf(S).name} onBack={() => set(n => { n.screen = 'live'; })} backLabel="Back to checklist" />
      <div className="scroll pad-s">
        <section className="card test mb12">
          <div className="row-c" style={{ justifyContent: 'space-between' }}>
            <span className="body-m">{left === 0 ? 'All required checks complete' : `${left} required to resolve on site`}</span>
            <span className="small muted tnum">{doneReq}/{reqKeys.length}</span>
          </div>
          <div className="bar" style={{ marginTop: 8 }}><span style={{ width: pct + '%', background: left === 0 ? 'var(--ok)' : 'var(--primary)' }} /></div>
          <div className="row2 mt12">
            {askable.length > 0 && (
              <button className="btn sm grow" onClick={() => set(n => { n.sheet = { type: 'askOwner', items: askable }; })}>
                <Icon n="send" s={14} />Ask homeowner ({askable.length})
              </button>
            )}
            <button className="btn sm grow" onClick={() => set(n => { n.sheet = { type: 'evidence', tab: 'sources' }; })}>
              <Icon n="mic" s={14} />Add voice or email
            </button>
          </div>
        </section>

        {S.sentRequests.length > 0 && (
          <div className="banner info">
            <Icon n="mail" s={18} />
            <div className="grow small">
              <b>Requested {S.sentRequests[0].keys.length} item{S.sentRequests[0].keys.length === 1 ? '' : 's'} via {S.sentRequests[0].channel}.</b>
              {S.sentRequests[0].uploadUrl && (
                <div className="mt6"><a href={S.sentRequests[0].uploadUrl} target="_blank" rel="noreferrer" className="body-m">Open homeowner upload link →</a></div>
              )}
              {!S.sentRequests[0].replied && (
                <div className="quick">
                  <button className="btn sm white" onClick={() => act.simulateOwnerReply(S.sentRequests[0].id)}>Simulate homeowner reply</button>
                </div>
              )}
            </div>
          </div>
        )}

        {conflicts.length > 0 && (
          <Sec title="Resolve conflicts" icon="alert" count={conflicts.length}>
            {conflicts.map(k => (
              <div key={k} className="gap">
                <div className="grow">
                  <div className="body-m">{metaOf(S, k).title}</div>
                  <div className="small muted">Photo and conversation disagree · {productTagOfKey(S, k)}</div>
                </div>
                <button className="btn sm primary" onClick={() => act.openItem(k)}>Resolve</button>
              </div>
            ))}
          </Sec>
        )}

        {Object.entries(byLoc).map(([loc, ks]) => (
          <Sec key={loc} title={loc === 'table' ? 'Ask at the table' : LOCS[loc]} icon={loc === 'table' ? 'help' : 'pin'} count={ks.length}>
            {ks.map(k => <GapRow key={k} k={k} S={S} act={act} />)}
          </Sec>
        ))}

        {quickCheck.length > 0 && (
          <Sec title="Quick AI check" icon="spark" count={quickCheck.length}>
            {quickCheck.map(k => {
              const fl = flagOf(S, k);
              const isUnsure = S.items[k].conf === 'Unsure';
              return (
                <div key={k} className="gap">
                  <button className="grow left" style={{ border: 0, background: 'none', padding: 0 }} onClick={() => act.openItem(k)}>
                    <div className="row-c">
                      <span className="body-m">{metaOf(S, k).title}</span>
                      {S.items[k].history.length > 0 && <span className="upd-pill">Updated</span>}
                      {fl && <SevPill level={fl.level} />}
                    </div>
                    <AIValue it={S.items[k]} m={metaOf(S, k)} compact quietLikely={!isUnsure} />
                  </button>
                  <button className="icon-btn line" aria-label={'Confirm ' + metaOf(S, k).title} title="Confirm answer" onClick={() => act.confirm(k)}><Icon n="check" s={18} /></button>
                </div>
              );
            })}
            {allLikely.length > 0 && (
              <div style={{ padding: 12 }}>
                <button className="btn sm wide" onClick={act.confirmLikely}><Icon n="check" s={15} />Mark all {allLikely.length} AI answers verified</button>
              </div>
            )}
          </Sec>
        )}

        {quietAuto.length > 0 && (
          <details className="quiet-fold">
            <summary><Icon n="check" s={16} /><span className="grow">Auto-filled from visit</span><span className="caption muted tnum">{quietAuto.length}</span><Icon n="down" s={16} className="muted" /></summary>
            <div>
              {quietAuto.map(k => (
                <button key={k} className="tappable-row" onClick={() => act.openItem(k)}>
                  <span className="grow small"><span className="muted">{metaOf(S, k).title}: </span><b>{valueText(metaOf(S, k), S.items[k])}</b></span>
                  <Icon n="pen" s={14} className="muted" />
                </button>
              ))}
              {quickCheck.length === 0 && allLikely.length > 0 && (
                <div style={{ padding: 12, borderTop: '1px solid var(--line-soft)' }}>
                  <button className="btn sm wide" onClick={act.confirmLikely}><Icon n="check" s={15} />Mark all {allLikely.length} AI answers verified</button>
                </div>
              )}
            </div>
          </details>
        )}

        {deferred.length > 0 && (
          <details className="quiet-fold">
            <summary><Icon n="clock" s={16} /><span className="grow">Follow-up & specialist items</span><span className="caption muted tnum">{deferred.length}</span><Icon n="down" s={16} className="muted" /></summary>
            <div>
              {deferred.map(k => (
                <button key={k} className="tappable-row" onClick={() => act.openItem(k)}>
                  <div className="grow">
                    <div className="row-c"><span className="body-m small">{metaOf(S, k).title}</span><Badge status={S.items[k].status} /></div>
                    <div className="caption muted">{S.items[k].reason}</div>
                  </div>
                  <Icon n="right" s={16} className="muted" />
                </button>
              ))}
            </div>
          </details>
        )}

        {optOpen.length > 0 && (
          <details className="quiet-fold">
            <summary><Icon n="list" s={16} /><span className="grow">Optional items still open</span><span className="caption muted tnum">{optOpen.length}</span><Icon n="down" s={16} className="muted" /></summary>
            <div className="card list" style={{ border: 0, borderRadius: 0, boxShadow: 'none' }}>
              {optOpen.map(k => <GapRow key={k} k={k} S={S} act={act} />)}
            </div>
          </details>
        )}
      </div>
      <div className="footer">
        <button className="btn primary wide" onClick={() => set(n => { n.screen = 'handoff'; })}>
          {left ? `Continue to handoff (${left} open)` : 'Continue to handoff'}
        </button>
      </div>
    </div>
  );
}

function Sec({ title, icon, count, children }) {
  return <section className="gsec"><h2 className="gsec-h"><Icon n={icon} s={16} />{title}{count ? <span className="cnt mute">{count}</span> : null}</h2><div className="card list">{children}</div></section>;
}

function GapRow({ k, S, act }) {
  const m = metaOf(S, k), it = S.items[k];
  const ps = it.partStatus || [];
  const why = it.status === 'review'
    ? (it.warn?.text || it.why || 'Needs your confirmation')
    : m.type === 'Image'
    ? 'Photo needed: ' + m.parts.filter((p, i) => (p.req || !m.req) && !it.value[i].length && !ps[i]).map(p => p.title).join(', ')
    : 'Not answered yet';
  return (
    <div className="gap">
      <div className="grow">
        <div className="body-m">{m.title}{!m.req && <span className="opt-tag">Optional</span>}</div>
        <div className="small muted">{why}</div>
      </div>
      <button className="btn sm" onClick={() => act.openItem(k)}>
        <Icon n={m.type === 'Image' ? 'camera' : 'pen'} s={15} />
        {m.type === 'Image' ? 'Add' : 'Answer'}
      </button>
    </div>
  );
}

// ---------------- handoff ----------------

function HandoffScreen({ S, set, act }) {
  const flags = inScopeFlagsOf(S);
  const sections = activeSectionsOf(S);
  const activeKeys = sections.flatMap(b => b.segments.flatMap(s => s.keys));
  const unresolved = k => { const st = shownStatus(S, k, 'gaps'); return ['missing', 'conflict', 'review'].includes(st); };
  const nUn = activeKeys.filter(unresolved).length;

  const activeSigs = activeSigsOf(S);
  const userSigs = activeSigs.filter(g => g.who === 'User');
  const custSigs = activeSigs.filter(g => g.who === 'Customer' || g.who === 'Other');
  const needsOwnerSig = custSigs.length > 0;

  const [uSig, setU] = useState(!!S.sigs._consultant);
  const [signAlert, setSignAlert] = useState('');
  const cSig = !!S.sigs._customer;
  const mode = S.handoffMode || (S.visit === 'scenario_b' && S.consentBy === 'Family / representative' ? 'absent' : 'present');

  const scrollToSign = msg => {
    setSignAlert(msg);
    const el = document.getElementById('signatures');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el?.focus({ preventScroll: true });
  };

  const handlePrimary = () => {
    if (!uSig) {
      scrollToSign('Add your consultant signature below before sending.');
      return;
    }
    if (mode === 'absent' && needsOwnerSig) {
      act.finishHandoff('link');
      return;
    }
    if (needsOwnerSig && !cSig) {
      set(n => { n.sigs._consultant = true; n.sheet = { type: 'custSign' }; });
      return;
    }
    act.finishHandoff('signed');
  };

  return (
    <div className="screen">
      <Header
        title="Hand off to planning"
        sub={`${visitOf(S).name} · ${scopeTitleOf(S.scope, S)}`}
        onBack={() => set(n => { n.screen = 'gaps'; })}
        right={<button className="icon-btn" aria-label="Export JSON" title="View structured JSON output" onClick={() => set(n => { n.sheet = { type: 'json' }; })}><Icon n="code" s={18} /></button>}
      />
      <div className="scroll pad-s">
        {flags.length > 0 && (
          <section className="gsec">
            <h2 className="gsec-h bad"><Icon n="alert" s={16} />Planner risks ({flags.length})</h2>
            <div className="flags">
              {flags.map(f => (
                <div key={f.id} className="flagcard static">
                  <SevPill level={f.level} />
                  <span className="grow"><b>{f.title}.</b> {f.text}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <label className="field mt0 mb12">
          <span className="body-m">Note for the planner</span>
          <textarea rows={2} value={S.note} onChange={e => { const v = e.target.value; set(n => { n.note = v; }); }} placeholder="Access notes, surcharges, or context for technical planning…" />
        </label>

        {S.sitePhotos.length > 0 && (
          <section className="gsec">
            <h2 className="gsec-h"><Icon n="image" s={16} />Extra site photos ({S.sitePhotos.length})</h2>
            <div className="card pad-s">
              <div className="rep-ph">
                {S.sitePhotos.map(sp => (
                  <div key={sp.id} style={{ width: 84 }}>
                    <Thumb id={sp.photo} size={84} />
                    <div className="caption muted clamp1 mt6">{sp.note || photoLabel(sp.photo)}</div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {nUn > 0 && (
          <div className="banner warn">
            <Icon n="alert" s={18} />
            <div className="grow small">
              <b>{nUn} open item{nUn === 1 ? '' : 's'} in scope.</b> Expand a section below to review, or request from the homeowner.
              <div className="quick">
                <button className="btn sm white" onClick={() => set(n => { n.sheet = { type: 'askOwner', items: activeKeys.filter(unresolved) }; })}>
                  <Icon n="send" s={14} />Request from homeowner
                </button>
              </div>
            </div>
          </div>
        )}

        <h2 className="gsec-h" style={{ marginTop: 8 }}>
          <Icon n="list" s={16} />
          <span className="grow">Scoped answers</span>
          <span className="caption muted tnum">{activeKeys.filter(k => isDone(S.items[k])).length}/{activeKeys.length}</span>
        </h2>

        {sections.map(blk => {
          const blkKeys = blk.segments.flatMap(sg => sg.keys);
          const blkDone = blkKeys.filter(k => isDone(S.items[k])).length;
          const blkUn = blkKeys.filter(unresolved).length;
          return (
            <details key={blk.id} className="quiet-fold" open={blkUn > 0}>
              <summary>
                <BlockIcon blk={blk} />
                <span className="grow title">{blk.name}</span>
                {blkUn > 0 && <span className="cnt warn">{blkUn} open</span>}
                <span className="caption muted tnum">{blkDone}/{blkKeys.length}</span>
                <Icon n="down" s={16} className="muted" />
              </summary>
              <div style={{ padding: '8px 10px', background: 'var(--bg)' }}>
                {blk.segments.map(sg => (
                  <section key={sg.id} className="card rep-seg">
                    <div className="rep-sh title">{sg.name}</div>
                    {sg.keys.map(k => {
                      const m = metaOf(S, k), it = S.items[k], un = unresolved(k), st = shownStatus(S, k, 'gaps');
                      const txt = valueText(m, it);
                      const photos = m.type === 'Image' ? it.value.flat() : [];
                      return (
                        <button key={k} className={cx('rep-row', un && 'un', st)} onClick={() => act.openItem(k)}>
                          <span className="rep-q small muted">{m.title}</span>
                          <span className="rep-a">
                            <span className="grow">
                              {photos.length > 0 && <span className="rep-ph mb8">{photos.map(p => <Thumb key={p} id={p} size={52} />)}</span>}
                              {txt ? (
                                <span className={cx('small', it.src === 'ai' && 'ai-ink')}>
                                  {it.src === 'ai' && !['na', 'after', 'specialist'].includes(it.status) && <Icon n="spark" s={12} />} {txt}
                                  {it.src === 'ai' && it.conf === 'Unsure' && <> <ConfTag conf="Unsure" /></>}
                                </span>
                              ) : (
                                <span className="small muted">{m.req ? 'Open (required)' : 'Not answered (optional)'}</span>
                              )}
                            </span>
                            {(un || ['specialist', 'after', 'na'].includes(it.status)) && <Badge status={st} />}
                          </span>
                        </button>
                      );
                    })}
                  </section>
                ))}
              </div>
            </details>
          );
        })}

        <section className={cx('card signbox', signAlert && !uSig && 'consent-alert')} id="signatures" tabIndex={-1}>
          <div className="title">1. Consultant signature</div>
          <p className="small muted">Confirms the site documentation above ({userSigs.length} segment{userSigs.length === 1 ? '' : 's'}).</p>
          <SignPad onChange={(ok, dataUrl) => { setU(ok); setSignAlert(''); set(n => { n.sigs._consultant = ok; n.sigs._consultantPng = dataUrl || null; }); }} label="Consultant signature pad" />
          {signAlert && !uSig && <p className="small warn-t">{signAlert}</p>}

          {needsOwnerSig ? (
            <div className="mt12">
              <div className="title">2. Homeowner sign-off</div>
              <div className="pill-tabs" role="tablist" aria-label="Homeowner sign-off method">
                <button type="button" className={cx(mode === 'present' && 'on')} onClick={() => set(n => { n.handoffMode = 'present'; })}>Homeowner is here</button>
                <button type="button" className={cx(mode === 'absent' && 'on')} onClick={() => set(n => { n.handoffMode = 'absent'; })}>Send remote link</button>
              </div>

              {mode === 'present' ? (
                cSig ? (
                  <div className="banner">
                    <Icon n="check" s={18} />
                    <div className="grow small"><b>Signed by {S.signedBy?.name || visitOf(S).name}</b> ({S.signedBy?.role || 'Homeowner'})</div>
                    <button className="btn sm" onClick={() => set(n => { n.sheet = { type: 'custSign' }; })}>View / redo</button>
                  </div>
                ) : (
                  <div className="mt6">
                    <p className="small muted">Opens a clean customer summary with internal risk notes hidden.</p>
                    <button className="btn wide" onClick={() => set(n => { n.sheet = { type: 'custSign' }; })}><Icon n="lock" s={16} />Hand phone to homeowner to sign</button>
                  </div>
                )
              ) : (
                <div className="mt6">
                  <p className="small muted">Sends your site report to planning now and emails a signature link to the homeowner.</p>
                  <label className="field">
                    <span className="caption muted">Homeowner email or mobile</span>
                    <input value={S.ownerEmail || ''} onChange={e => { const val = e.target.value; set(n => { n.ownerEmail = val; }); }} placeholder="e.g. homeowner@email.de" />
                  </label>
                </div>
              )}
            </div>
          ) : (
            <div className="mt12">
              <div className="small muted">No customer signature required for {scopeTitleOf(S.scope, S)}.</div>
              <button className="btn sm ghost mt6" onClick={() => set(n => { n.sheet = { type: 'custSign' }; })}><Icon n="lock" s={14} />Show customer summary</button>
            </div>
          )}
        </section>
      </div>

      <div className="footer">
        <button className="btn primary wide" onClick={handlePrimary}>
          <Icon n={!uSig ? 'sign' : mode === 'absent' && needsOwnerSig ? 'mail' : needsOwnerSig && !cSig ? 'lock' : 'send'} s={18} />
          {!uSig
            ? 'Sign to send'
            : mode === 'absent' && needsOwnerSig
            ? 'Send draft & signature link'
            : needsOwnerSig && !cSig
            ? 'Hand phone to homeowner to sign'
            : 'Sign and send to planning'}
        </button>
      </div>
    </div>
  );
}

function CustomerSignSheet({ S, set, close }) {
  const v = visitOf(S);
  const defaultName = S.signedBy?.name || (v.id === 'scenario_b' ? 'Mrs. Wagner' : v.name.replace(/ · .*$/, ''));
  const [name, setName] = useState(defaultName);
  const [role, setRole] = useState(S.signedBy?.role || 'Homeowner');
  const [drawn, setDrawn] = useState(!!S.sigs._customer);
  const [sigPng, setSigPng] = useState(S.sigs._customerPng || null);

  const safeKeys = activeKeysOf(S)
    .filter(k => !['pv_comp', 'g_qc', 'gh_qc'].includes(k) && metaOf(S, k)?.type !== 'Image' && hasValue(metaOf(S, k), S.items[k].value))
    .slice(0, 6);

  const saveCustomerSig = () => {
    set(n => {
      n.sigs._customer = true;
      n.sigs._customerPng = sigPng;
      n.signedBy = { name: name.trim() || defaultName, role };
      n.sheet = null;
      n.toast = { text: `Signed by ${name.trim() || defaultName}.` };
    });
  };

  return (
    <Sheet title={scopeTitleOf(S.scope, S)} sub={`${v.name}${v.place ? ' · ' + v.place : ''}`} onClose={() => close()}
      footer={
        <div className="row2">
          <button className="btn" onClick={() => close()}>Back to rep</button>
          <button className="btn primary grow" disabled={!drawn || !name.trim()} onClick={saveCustomerSig}><Icon n="check" s={18} />Confirm signature</button>
        </div>
      }>
      <div className="cust-lock"><Icon n="lock" s={16} /><span>Customer confirmation view · Internal notes hidden</span></div>
      <p className="small muted mt0">Please review the recorded property details below and sign to confirm the walkthrough.</p>

      {safeKeys.length > 0 && (
        <div className="card list mb12">
          {safeKeys.map(k => (
            <div key={k} className="gap">
              <div className="grow">
                <div className="caption muted">{metaOf(S, k).title}</div>
                <div className="small body-m">{valueText(metaOf(S, k), S.items[k])}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="caption muted">Signer role</div>
      <div className="pill-tabs" role="radiogroup" aria-label="Signer role">
        {['Homeowner', 'Authorized representative'].map(r => (
          <button key={r} type="button" role="radio" aria-checked={role === r} className={cx(role === r && 'on')} onClick={() => setRole(r)}>{r}</button>
        ))}
      </div>

      <label className="field">
        <span className="caption muted">Signed by (full name) *</span>
        <input value={name} onChange={e => setName(e.target.value)} placeholder="Enter full name" />
      </label>

      <div className="caption muted mt6">Customer signature *</div>
      <SignPad onChange={(ok, png) => { setDrawn(ok); setSigPng(png || null); }} label="Customer signature pad" />
    </Sheet>
  );
}

function SignPad({ onChange, label }) {
  const cv = useRef(null), drawing = useRef(false);
  const [has, setHas] = useState(false);
  useEffect(() => {
    const c = cv.current; if (!c) return;
    const r = c.getBoundingClientRect();
    c.width = Math.max(280, r.width) * 2;
    c.height = Math.max(150, r.height) * 2;
    const g = c.getContext('2d');
    g.scale(2, 2); g.lineWidth = 2.2; g.lineCap = 'round'; g.strokeStyle = '#111318';
  }, []);
  const emitPng = () => { try { return cv.current?.toDataURL('image/png') || null; } catch { return null; } };
  const pos = e => { const r = cv.current.getBoundingClientRect(), s = r.width / cv.current.offsetWidth; return [(e.clientX - r.left) / s, (e.clientY - r.top) / s]; };
  const down = e => { drawing.current = true; const g = cv.current.getContext('2d'); g.beginPath(); g.moveTo(...pos(e)); cv.current.setPointerCapture?.(e.pointerId); if (!has) { setHas(true); onChange(true, emitPng()); } };
  const move = e => { if (!drawing.current) return; const g = cv.current.getContext('2d'); g.lineTo(...pos(e)); g.stroke(); if (!has) { setHas(true); } };
  const up = () => { if (!drawing.current) return; drawing.current = false; onChange(true, emitPng()); };
  const clear = () => { const c = cv.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); setHas(false); onChange(false, null); };
  return (
    <div className="padwrap">
      <canvas ref={cv} className="pad-sign" aria-label={label + '. Draw with your finger.'} onPointerDown={down} onPointerMove={move} onPointerUp={up} />
      {!has && <span className="pad-hint small muted" aria-hidden="true">Sign here</span>}
      {has && <button type="button" className="btn sm ghost pad-clear" onClick={clear}>Clear</button>}
    </div>
  );
}

function SentScreen({ S, set, act, dashboardUrl }) {
  const activeKeys = activeKeysOf(S);
  const comp = S.completedVisits?.[S.visit];
  const isLink = comp?.mode === 'link';
  return (
    <div className="screen">
      <div className="scroll pad center-col">
        <span className="tile ok huge"><Icon n={isLink ? 'mail' : 'check'} s={32} /></span>
        <h1 className="h-lg">{isLink ? 'Draft sent · Awaiting owner signature' : 'Sent to planning'}</h1>
        <p className="muted">{visitOf(S).name} · {scopeTitleOf(S.scope, S)}</p>
        <div className="card list left">
          <div className="gap"><div className="grow small">Scoped checklist resolved</div><b className="small">{activeKeys.filter(k => isDone(S.items[k])).length} of {activeKeys.length}</b></div>
          <div className="gap"><div className="grow small">Risk flags highlighted</div><b className="small">{inScopeFlagsOf(S).length}</b></div>
          {S.ingestedSources.length > 0 && <div className="gap"><div className="grow small">Voice notes & emails merged</div><b className="small">{S.ingestedSources.length}</b></div>}
          {S.sitePhotos.length > 0 && <div className="gap"><div className="grow small">Extra site photos attached</div><b className="small">{S.sitePhotos.length}</b></div>}
          {comp?.by?.name && <div className="gap"><div className="grow small">Customer sign-off</div><b className="small">{comp.by.name} ({comp.by.role})</b></div>}
          {isLink && <div className="gap"><div className="grow small">Owner signature link</div><b className="small">{S.ownerEmail || 'Queued for homeowner'}</b></div>}
        </div>
        <button className="btn sm mt12" onClick={() => set(n => { n.sheet = { type: 'json' }; })}><Icon n="code" s={15} />View / download JSON output</button>
      </div>
      <div className="footer stack8">
        <a className="btn primary wide" href={dashboardUrl}><Icon n="right" s={18} />Open Post-Interview Dashboard</a>
        <button className="btn wide" onClick={act.reset}>Back to your visits</button>
      </div>
    </div>
  );
}

// ---------------- sheets ----------------

function Sheet({ title, sub, onClose, children, footer }) {
  const ref = useRef(null);
  useEffect(() => {
    const h = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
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

// Stretch Goal 4: Ask Homeowner for Missing Photos or Answers (SMS / WhatsApp / Email / Call)
function AskHomeownerSheet({ sh, S, act, close }) {
  const v = visitOf(S);
  const candidates = sh.items?.length ? sh.items : activeKeysOf(S).filter(k => ['open', 'missing', 'review'].includes(shownStatus(S, k, 'gaps')));
  const [selected, setSelected] = useState(() => candidates.slice(0, 6));
  const [channel, setChannel] = useState('SMS / WhatsApp');
  const [to, setTo] = useState(channel === 'Email' ? (v.email || 'homeowner@example.de') : (v.phone || '+49 170 8841209'));

  const handleChannel = ch => {
    setChannel(ch);
    setTo(ch === 'Email' ? (v.email || 'homeowner@example.de') : (v.phone || '+49 170 8841209'));
  };

  const toggleKey = k => setSelected(prev => (prev.includes(k) ? prev.filter(x => x !== k) : [...prev, k]));

  const bulletLines = selected.map(k => {
    const m = metaOf(S, k);
    return m?.type === 'Image' ? `• Clear photo: ${m.title} (steady, no flash glare)` : `• ${m?.title}`;
  }).join('\n');

  const draftMsg = channel === 'Call script'
    ? `Hi ${v.name}, quick 1-minute follow-up from our energy visit today — could we quickly confirm:\n${bulletLines}`
    : `Hi ${v.name},\nThanks for hosting our site visit today! Could you reply or upload the following remaining ${selected.length === 1 ? 'item' : 'items'} so we can finalize your offer?\n${bulletLines}\n\nSecure upload & reply link: https://reonic.app/visit/${S.visit}`;

  const [msg, setMsg] = useState(draftMsg);
  useEffect(() => { setMsg(draftMsg); }, [channel, selected.length]);

  return (
    <Sheet title="Ask homeowner for missing info" sub={v.name} onClose={() => close(sh.back)}
      footer={
        <div className="row2">
          <button className="btn" onClick={() => close(sh.back)}>Cancel</button>
          <button className="btn primary grow" disabled={!selected.length} onClick={() => { act.sendOwnerRequest({ channel, to, keys: selected, msg }); close(null); }}>
            <Icon n={channel === 'Call script' ? 'phone' : 'send'} s={16} />
            {channel === 'Call script' ? 'Log call & mark requested' : `Send via ${channel.split(' ')[0]}`}
          </button>
        </div>
      }>
      <div className="pill-tabs three" role="tablist" aria-label="Outreach channel">
        {['SMS / WhatsApp', 'Email', 'Call script'].map(ch => (
          <button key={ch} type="button" className={cx(channel === ch && 'on')} onClick={() => handleChannel(ch)}>{ch}</button>
        ))}
      </div>

      <label className="field">
        <span className="caption muted">{channel === 'Email' ? 'Homeowner email' : 'Homeowner phone'}</span>
        <input value={to} onChange={e => setTo(e.target.value)} />
      </label>

      <div className="caption body-m mt6 mb8">Missing items to request ({selected.length})</div>
      <div className="stack8 mb12">
        {candidates.map(k => {
          const on = selected.includes(k);
          const m = metaOf(S, k);
          return (
            <button key={k} type="button" className={cx('choice', on && 'on')} style={{ minHeight: 44, padding: '8px 10px' }} onClick={() => toggleKey(k)}>
              <span className="cbx">{on && <Icon n="check" s={13} />}</span>
              <span className="grow small">{m?.title}</span>
              <span className="badge mute">{m?.type === 'Image' ? 'Photo' : 'Answer'}</span>
            </button>
          );
        })}
      </div>

      <label className="field">
        <span className="caption muted">{channel === 'Call script' ? 'Call checklist' : 'Message preview'}</span>
        <textarea rows={5} value={msg} onChange={e => setMsg(e.target.value)} />
      </label>
    </Sheet>
  );
}

// Stretch Goal 5: Any Checklist — Load Conditional Template or Upload Arbitrary Reonic Checklist JSON + Unsorted Photos/Transcript
function CustomVisitSheet({ S, act, close }) {
  const [tpl, setTpl] = useState('conditional');
  const [uploadedSchema, setUploadedSchema] = useState(null);
  const [schemaErr, setSchemaErr] = useState('');
  const [notesText, setNotesText] = useState(
    'Solar PV only, no heat pump needed. No existing PV system. Roof type is Flat roof (gravel / membrane). Modern Hager meter cabinet — replacement required: No.'
  );
  const [queuedPhotos, setQueuedPhotos] = useState([]);
  const schemaFileRef = useRef(null);
  const photoFileRef = useRef(null);

  const handleSchemaUpload = async e => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const json = JSON.parse(await f.text());
      if (!Array.isArray(json.blocks)) throw new Error('JSON must have a top-level "blocks" array (checklist.types.ts).');
      const compiled = compileChecklistTemplate(json, 'uploaded_' + Date.now());
      setUploadedSchema(compiled);
      setTpl('uploaded');
      setSchemaErr('');
    } catch (err) {
      setSchemaErr(err.message);
    }
  };

  const handlePhotos = e => {
    const files = Array.from(e.target.files || []);
    if (files.length) setQueuedPhotos(prev => [...prev, ...files]);
  };

  const launchCustom = async () => {
    const chosenSchema = tpl === 'uploaded' && uploadedSchema
      ? uploadedSchema
      : tpl === 'conditional'
      ? compileChecklistTemplate(CONDITIONAL_CHECKLIST_RAW, 'conditional')
      : null; // null = Reonic Example Checklist (55 items)
    await act.startCustomRun({ schema: chosenSchema, text: notesText, files: queuedPhotos });
    close();
  };

  return (
    <Sheet title="Run on any Reonic checklist" sub="checklist.types.ts + conditionalAction" onClose={() => close()}
      footer={
        <div className="row2">
          <button className="btn" onClick={() => close()}>Cancel</button>
          <button className="btn primary grow" onClick={launchCustom}><Icon n="spark" s={16} />Run copilot on checklist</button>
        </div>
      }>
      <p className="small muted mt0">Works with any checklist built from Reonic's building blocks (`Radio`, `Checkbox`, `Freetext`, `Image`, `Signature`, `Title`, `Description`, and `conditionalAction` `show`/`hide` rules).</p>

      <div className="caption body-m mb8">1. Select or upload checklist template</div>
      <div className="stack8 mb12">
        <button type="button" className={cx('choice', tpl === 'conditional' && 'on')} onClick={() => setTpl('conditional')}>
          <span className="radio" />
          <span className="grow">
            <span className="body-m block">Conditional Offer Checklist (PV + Optional HP)</span>
            <span className="caption muted block">Demonstrates block & item conditionalAction show/hide rules</span>
          </span>
        </button>
        <button type="button" className={cx('choice', tpl === 'example' && 'on')} onClick={() => setTpl('example')}>
          <span className="radio" />
          <span className="grow">
            <span className="body-m block">Reonic Example Checklist (55 items)</span>
            <span className="caption muted block">Full PV + Heat pump + Grid registration template</span>
          </span>
        </button>
        {uploadedSchema && (
          <button type="button" className={cx('choice', tpl === 'uploaded' && 'on')} onClick={() => setTpl('uploaded')}>
            <span className="radio" />
            <span className="grow">
              <span className="body-m block">{uploadedSchema.name}</span>
              <span className="caption muted block">Uploaded JSON · {uploadedSchema.order.length} fields</span>
            </span>
          </button>
        )}
        <button type="button" className="btn sm" onClick={() => schemaFileRef.current?.click()}>
          <Icon n="upload" s={14} />Upload custom Reonic checklist (.json)
        </button>
        <input ref={schemaFileRef} type="file" accept=".json,application/json" hidden onChange={handleSchemaUpload} />
        {schemaErr && <div className="rej-hint">{schemaErr}</div>}
      </div>

      <div className="caption body-m mb8">2. Unsorted photos & transcript / notes (optional)</div>
      <button type="button" className="btn wide mb8" onClick={() => photoFileRef.current?.click()}>
        <Icon n="camera" s={16} />Select unsorted site photos ({queuedPhotos.length} queued)
      </button>
      <input ref={photoFileRef} type="file" accept="image/*" multiple hidden onChange={handlePhotos} />

      <label className="field">
        <span className="caption muted">Paste transcript, voice note, or site summary</span>
        <textarea rows={4} value={notesText} onChange={e => setNotesText(e.target.value)} />
      </label>
    </Sheet>
  );
}

// Structured JSON Output Sheet (Reonic.txt Section 6 format)
function JsonExportSheet({ S, close }) {
  const payload = JSON.stringify(exportChecklistJson(S), null, 2);
  const [copied, setCopied] = useState(false);

  const copyJson = () => {
    navigator.clipboard?.writeText(payload);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const downloadJson = () => {
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `reonic_checklist_${S.visit}.json`;
    a.click();
  };

  return (
    <Sheet title="Filled checklist JSON" sub={`${scopeTitleOf(S.scope, S)} · Evidence & flags`} onClose={() => close()}
      footer={
        <div className="row2">
          <button className="btn grow" onClick={downloadJson}><Icon n="upload" s={16} />Download .json</button>
          <button className="btn primary grow" onClick={copyJson}><Icon n="check" s={16} />{copied ? 'Copied!' : 'Copy JSON'}</button>
        </div>
      }>
      <p className="small muted mt0">Structured pipeline output with item UUIDs, values, statuses, confidence, grounded evidence, hidden conditional IDs, and planner flags.</p>
      <pre className="json-pre">{payload}</pre>
    </Sheet>
  );
}

const EXC_PRESETS = {
  specialist: k => (k === 'b_listed'
    ? ['Verify with city heritage office', 'Ask project planner']
    : ['Electrician checks on site', 'Ask technical planner']),
  after: k => (k === 'i_heat'
    ? ['Nameplate read aloud instead', 'Blocked — homeowner sends photo']
    : ['Homeowner will send by email', 'Locked / inaccessible today', 'Too dark — send photo later']),
  na: () => ['Not present on this property', 'Not required for this setup'],
};

function ItemSheet({ k, S, set, act, close }) {
  const m = metaOf(S, k), it = S.items[k], st = shownStatus(S, k, S.screen === 'live' ? '' : 'gaps');
  const [text, setText] = useState(m.type === 'Freetext' ? it.value : '');
  const [otherText, setOtherText] = useState(it.otherText || '');
  const [excType, setExcType] = useState(null);
  const [excNote, setExcNote] = useState('');
  const [partExc, setPartExc] = useState(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [flagOpen, setFlagOpen] = useState(false);
  const [flagTitle, setFlagTitle] = useState('');
  const [flagText, setFlagText] = useState('');
  const [flagLevel, setFlagLevel] = useState('high');

  useEffect(() => { if (m.type === 'Freetext') setText(it.value); }, [it.value, m.type]);
  useEffect(() => { setOtherText(it.otherText || ''); }, [it.otherText]);

  const aiUnconfirmed = it.src === 'ai' && ['filled', 'conflict'].includes(it.status);
  const reviewWithVal = it.status === 'review' && m.type !== 'Image' && hasValue(m, it.value);
  const canVoice = ['Freetext', 'Radio', 'Checkbox'].includes(m.type) && it.status !== 'conflict';
  const fl = flagOf(S, k);
  const guide = OPTION_CUES[k];
  const priorRej = m.type === 'Image' ? rejectedPhotosFor(S, k) : [];
  const alreadyDone = isDone(it);

  const candPrimary = it.status === 'conflict' ? validateConflictCandidate(m, it.value) : null;
  const candAlt = it.status === 'conflict' && it.alt ? validateConflictCandidate(m, it.alt.value) : null;

  const footer = (
    <div className="row2">
      {m.type === 'Freetext' && text !== it.value ? (
        <button className="btn primary grow" onClick={() => { act.setValue(k, text); close(); }}>Save answer</button>
      ) : m.key === 'r_tile' && it.value === 'Other' && otherText !== (it.otherText || '') ? (
        <button className="btn primary grow" onClick={() => { act.setOtherTile(k, otherText); close(); }}>Save tile details</button>
      ) : reviewWithVal ? (
        <button className="btn primary grow" onClick={() => { act.confirmReview(k); close(); }}>
          <Icon n="check" s={18} />Confirm “{Array.isArray(it.value) ? it.value.join(', ') : it.value}”
        </button>
      ) : aiUnconfirmed && it.status === 'filled' ? (
        <button className="btn primary grow" onClick={() => { act.confirm(k); close(); }}><Icon n="check" s={18} />Confirm answer</button>
      ) : (
        <button className="btn primary grow" onClick={close}>Close</button>
      )}
    </div>
  );

  const secondaryTools = (
    <>
      {!['na', 'after', 'specialist', 'conflict'].includes(it.status) && (
        <>
          <div className="up" style={{ marginTop: alreadyDone ? 8 : 20 }}>Can't answer on site?</div>
          <div className="exc-grid">
            {[['specialist', 'Ask specialist'], ['after', 'Send later'], ['na', "Doesn't apply"]].map(([code, label]) => (
              <button key={code} type="button" className={cx('exc-btn', excType === code && 'on')} onClick={() => { setExcType(excType === code ? null : code); setExcNote(''); }}>
                {label}
              </button>
            ))}
          </div>
          {excType && (
            <div className="na">
              <div className="caption body-m mb8">{EXC_LABELS[excType]} — select or add a note:</div>
              <div className="quick">
                {EXC_PRESETS[excType](k).map(r => (
                  <button key={r} className="btn sm" onClick={() => { act.setException(k, excType, r); setExcType(null); close(); }}>{r}</button>
                ))}
              </div>
              <div className="row2 mt12">
                <input className="small grow" style={{ border: '1px solid var(--line-strong)', borderRadius: 6, padding: '8px 10px' }}
                  value={excNote} onChange={e => setExcNote(e.target.value)} placeholder="Optional note…" />
                <button className="btn sm primary" onClick={() => { act.setException(k, excType, excNote.trim() || EXC_LABELS[excType]); setExcType(null); close(); }}>Save</button>
              </div>
            </div>
          )}
        </>
      )}

      <div className="row-c mt12">
        <button className="btn sm ghost" onClick={() => set(n => { n.sheet = { type: 'askOwner', items: [k], back: k }; })}>
          <Icon n="send" s={15} />Request from homeowner
        </button>
        {!fl && !flagOpen && (
          <button className="btn sm ghost" onClick={() => { setFlagOpen(true); setFlagTitle(m.title); }}>
            <Icon n="flag" s={15} />Flag risk for planner
          </button>
        )}
      </div>

      {!fl && flagOpen && (
        <div className="na mt12">
          <div className="body-m mb8">Flag for planner</div>
          <div className="pill-tabs">
            {[['high', 'High cost / safety'], ['medium', 'Medium note']].map(([lv, lb]) => (
              <button key={lv} type="button" className={cx(flagLevel === lv && 'on')} onClick={() => setFlagLevel(lv)}>{lb}</button>
            ))}
          </div>
          <label className="field"><span className="caption muted">Short title</span>
            <input value={flagTitle} onChange={e => setFlagTitle(e.target.value)} placeholder="e.g. Narrow 68 cm stair turn" />
          </label>
          <label className="field"><span className="caption muted">Details for planning</span>
            <textarea rows={2} value={flagText} onChange={e => setFlagText(e.target.value)} placeholder="What does the planner or installer need to know?" />
          </label>
          <div className="row2">
            <button className="btn sm" onClick={() => setFlagOpen(false)}>Cancel</button>
            <button className="btn sm primary grow" onClick={() => { act.addFlag(k, flagLevel, flagTitle || m.title, flagText || 'Flagged on site by consultant.'); setFlagOpen(false); }}>Save flag</button>
          </div>
        </div>
      )}
    </>
  );

  const subMeta = `${m.seg} · ${productTagOfKey(S, k)}${!m.req ? ' · Optional' : ''}`;

  return (
    <Sheet title={m.title} sub={subMeta} onClose={close} footer={footer}>
      {st === 'missing' && <div className="mb12"><Badge status="missing" /></div>}
      {m.desc && <p className="small muted mt0">{m.desc}</p>}

      {it.status === 'conflict' && it.alt && (
        <div className="conflict">
          <p className="body-m">Sources disagree. Choose which answer to use:</p>
          {candPrimary?.ok && (
            <button className="opt-card sug" onClick={() => { act.resolve(k, candPrimary.value); close(); }}>
              {it.ev.find(e => e.k === 'photo') && <Thumb id={it.ev.find(e => e.k === 'photo').photo} size={64} />}
              <span className="grow">
                <span className="caption ai-ink block"><Icon n="spark" s={12} /> Copilot suggests · from photo</span>
                <span className="title block">{Array.isArray(candPrimary.value) ? candPrimary.value.join(', ') : candPrimary.value}</span>
                {it.subtitle && <span className="caption body-m block">{it.subtitle}</span>}
                <span className="small muted block mt6">{it.why}</span>
              </span>
            </button>
          )}
          {candAlt?.ok && (
            <button className="opt-card" onClick={() => { act.resolve(k, candAlt.value); close(); }}>
              <span className="qtile"><Icon n="quote" s={18} /></span>
              <span className="grow">
                <span className="caption muted block">Spoken in conversation · {it.alt.ev[0]?.who} {it.alt.ev[0]?.t ? '· ' + it.alt.ev[0].t : ''}</span>
                <span className="title block">{Array.isArray(candAlt.value) ? candAlt.value.join(', ') : candAlt.value}</span>
                {it.alt.ev[0]?.text && <span className="small muted block mt6">“{it.alt.ev[0].text}”</span>}
              </span>
            </button>
          )}
        </div>
      )}

      {fl && (
        <div className="banner bad">
          <SevPill level={fl.level} />
          <div className="grow small"><b>{fl.title}.</b> {fl.text}</div>
          {fl.manual && <button className="icon-btn" aria-label="Remove flag" onClick={() => act.removeFlag(fl.id)}><Icon n="trash" s={16} /></button>}
        </div>
      )}

      {it.status === 'review' && !it.warn && <div className="banner info"><Icon n="help" s={18} /><div className="small"><b>Needs your check.</b> {it.why}</div></div>}
      {aiUnconfirmed && it.status === 'filled' && it.why && <div className="why"><ConfTag conf={it.conf} /><span className="small">{it.why}</span></div>}

      {['na', 'after', 'specialist'].includes(it.status) && (
        <div className="banner">
          <div className="grow small"><b>{EXC_LABELS[it.status]}.</b> {it.reason}</div>
          <button className="btn sm" onClick={() => act.clearNa(k)}>Undo</button>
        </div>
      )}

      {guide && it.status !== 'conflict' && <div className="guide-box">{guide.above}</div>}

      {m.type === 'Radio' && it.status !== 'conflict' && (
        m.isDropdown ? (
          <select className="select-in" aria-label={m.title} value={it.value || ''} onChange={e => act.answer(k, e.target.value)}>
            <option value="">Select an option…</option>
            {m.opts.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : (
          <>
            <div role="radiogroup" aria-label={m.title} className="opts">
              {m.opts.map(o => {
                const tg = m.key === 'r_tile' ? TILE_GUIDES[o] : null;
                const sub = tg?.cue || guide?.opts?.[o];
                return (
                  <button key={o} role="radio" aria-checked={it.value === o} className={cx('choice', it.value === o && 'on', it.value === o && it.src === 'ai' && 'aion')} onClick={() => act.answer(k, o)}>
                    <span className="radio" aria-hidden="true" />
                    {tg && <span className="tile-svg" aria-hidden="true">{tg.svg}</span>}
                    <span className="grow">
                      <span className="body-m block">{o}</span>
                      {sub && <span className="caption muted block">{sub}</span>}
                    </span>
                    {it.value === o && it.src === 'ai' && <ConfTag conf={it.conf} />}
                  </button>
                );
              })}
            </div>
            {m.key === 'r_tile' && it.value === 'Other' && (
              <label className="field mt6">
                <span className="caption muted">Specify roof covering</span>
                <input value={otherText} onChange={e => setOtherText(e.target.value)} onBlur={() => act.setOtherTile(k, otherText)} placeholder="e.g. Corrugated Eternit sheets, standing-seam metal…" />
              </label>
            )}
          </>
        )
      )}

      {m.type === 'Checkbox' && it.status !== 'conflict' && (
        <div className="opts">
          {m.opts.map(o => {
            const on = it.value.includes(o);
            return (
              <button key={o} role="checkbox" aria-checked={on} className={cx('choice', on && 'on', on && it.src === 'ai' && 'aion')} onClick={() => act.toggle(k, o)}>
                <span className="cbx" aria-hidden="true">{on && <Icon n="check" s={14} />}</span>
                <span className="grow body-m">{o}</span>
              </button>
            );
          })}
        </div>
      )}

      {m.type === 'Freetext' && (
        <label className="field">
          <span className="sr">Answer</span>
          {m.isSingleLine
            ? <input className={cx(it.src === 'ai' && text === it.value && 'ai-text')} value={text} onChange={e => setText(e.target.value)} placeholder="Type the answer, or dictate below" />
            : <textarea className={cx(it.src === 'ai' && text === it.value && 'ai-text')} rows={m.rows || 4} value={text} onChange={e => setText(e.target.value)} placeholder="Type the answer, or dictate below" />}
        </label>
      )}

      {canVoice && (
        <div className="mt6">
          <button className="btn sm ghost voice-btn" onClick={() => set(n => { n.sheet = { type: 'voice', k, back: k }; })}>
            <Icon n="mic" s={15} />Answer by voice
          </button>
        </div>
      )}

      {m.type === 'Image' && m.parts.map((p, pi) => {
        const ps = it.partStatus?.[pi];
        return (
          <div key={pi} className="slot">
            <div className="row-c">
              <span className="body-m grow">{p.title}{!p.req && <span className="opt-tag">Optional</span>}</span>
              <span className="small muted">{it.value[pi].length} photo{it.value[pi].length === 1 ? '' : 's'}</span>
            </div>

            {!it.value[pi].length && priorRej.length > 0 && (
              <div className="rej-hint">
                <b>Earlier photo not filed ({priorRej[0].t || 'now'}):</b> {priorRej[0].reason.replace(' Not filed.', '')}
              </div>
            )}

            <div className="pgrid">
              {it.value[pi].map(ph => (
                <div key={ph} className="pcell"><Thumb id={ph} size={96} />
                  <div className="pact">
                    <button className="icon-btn white" aria-label="Move photo" onClick={() => set(n => { n.sheet = { type: 'move', photo: ph, from: { k, part: pi }, back: k }; })}><Icon n="move" s={16} /></button>
                    <button className="icon-btn white" aria-label="Remove photo" onClick={() => act.removePhoto(k, pi, ph)}><Icon n="trash" s={16} /></button>
                  </div>
                </div>
              ))}
              <button className="pcell add" onClick={() => set(n => { n.sheet = { type: 'add', k, part: pi }; })}>
                <Icon n="plus" /><span className="caption">Add photo</span>
              </button>
            </div>

            {ps && !it.value[pi].length && (
              <div className="sub-exc">
                <span className="small"><b>{EXC_LABELS[ps.status]}:</b> {ps.reason}</span>
                <button className="btn sm" onClick={() => act.partExc(k, pi, null, '')}>Undo</button>
              </div>
            )}

            {m.parts.length > 1 && !it.value[pi].length && !ps && (
              partExc?.pi === pi ? (
                <div className="na">
                  <div className="caption body-m mb8">Mark only “{p.title}”:</div>
                  <div className="quick">
                    {(pi === 1 && k === 'i_heat'
                      ? [['after', 'Nameplate read aloud instead'], ['after', 'Inaccessible — send later'], ['specialist', 'Ask specialist']]
                      : [['after', 'Blocked / send later'], ['na', 'No second surface / N/A'], ['specialist', 'Ask specialist']]
                    ).map(([stCode, label]) => (
                      <button key={label} className="btn sm" onClick={() => { act.partExc(k, pi, stCode, label); setPartExc(null); }}>{label}</button>
                    ))}
                    <button className="btn sm ghost" onClick={() => setPartExc(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <button className="btn sm ghost mt6" onClick={() => setPartExc({ pi })}>Can't photograph this slot?</button>
              )
            )}

            {it.warn && it.warn.part === pi && (
              <div className="banner info">
                <Icon n="spark" s={18} />
                <div className="grow small">
                  {it.warn.text}
                  <div className="quick">
                    <button className="btn sm primary" onClick={() => act.moveWarn(k)}>Move to Current heating system</button>
                    <button className="btn sm ghost" onClick={() => act.dropWarn(k)}>Keep here anyway</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {!['open', 'missing'].includes(it.status) && it.ev?.length > 0 && (
        <>
          <h3 className="up">Source evidence</h3>
          <Evidence
            ev={it.ev}
            S={S}
            onQuote={e => set(n => { n.sheet = { type: 'evidence', tab: 'transcript', quote: e.text, back: k }; })}
            onOpenSources={() => set(n => { n.sheet = { type: 'evidence', tab: 'sources', back: k }; })}
          />
        </>
      )}

      {it.history.length > 0 && (
        <>
          <h3 className="up">Earlier values</h3>
          <ul className="plain small">
            {it.history.map((h, i) => (
              <li key={i}><s className="muted">{Array.isArray(h.value) ? h.value.join(', ') : typeof h.value === 'string' ? h.value : 'photos'}</s> {h.t && <span className="muted">({h.t}{h.src === 'you' ? ', you' : ''})</span>}</li>
            ))}
          </ul>
        </>
      )}

      {alreadyDone && it.status !== 'conflict' ? (
        <>
          <button type="button" className="disc-btn" aria-expanded={moreOpen} onClick={() => setMoreOpen(x => !x)}>
            <span>More options · defer, N/A, or flag risk</span>
            <Icon n="down" s={16} className={moreOpen ? 'rot' : ''} />
          </button>
          {moreOpen && secondaryTools}
        </>
      ) : (
        secondaryTools
      )}
    </Sheet>
  );
}

function VoiceSheet({ sh, S, act, close, language = 'en' }) {
  const m = metaOf(S, sh.k);
  const sample = voiceSampleOf(S.visit, sh.k, m);
  const blocked = S.mic !== 'granted' || !S.consent || S.muted;
  const [phase, setPhase] = useState(blocked ? 'blocked' : 'listening');
  const [heard, setHeard] = useState('');
  const [val, setVal] = useState(m.type === 'Checkbox' ? [] : '');
  const srRef = useRef(null);

  const finishListening = useCallback(() => {
    try { srRef.current?.stop(); } catch (_) {}
    setHeard(prev => prev || sample.text);
    setVal(prev => {
      if (m.type === 'Checkbox' ? prev.length > 0 : !!prev) return prev;
      return sample.value != null ? (Array.isArray(sample.value) ? [...sample.value] : sample.value) : (m.type === 'Checkbox' ? [] : '');
    });
    setPhase('review');
  }, [sample, m.type]);

  useEffect(() => {
    if (phase !== 'listening') return;
    const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (SR) {
      try {
        const sr = new SR();
        sr.lang = language === 'de' ? 'de-DE' : 'en-US';
        sr.interimResults = true;
        sr.onresult = ev => {
          const txt = Array.from(ev.results).map(r => r[0].transcript).join(' ');
          setHeard(txt);
          if (m.type === 'Radio') {
            const hitOpt = m.opts.find(o => txt.toLowerCase().includes(o.toLowerCase()));
            if (hitOpt) setVal(hitOpt);
          } else if (m.type === 'Freetext') {
            setVal(txt);
          }
        };
        sr.onerror = () => {};
        sr.start();
        srRef.current = sr;
      } catch (_) {}
    }
    const t = setTimeout(finishListening, 2400);
    return () => { clearTimeout(t); try { srRef.current?.stop(); } catch (_) {} };
  }, [phase, finishListening, m]);

  const back = () => close(sh.back || sh.k);
  const canSave = m.type === 'Radio' ? !!val : m.type === 'Checkbox' ? val.length > 0 : !!(val || heard);

  const save = () => {
    const clean = m.type === 'Freetext' ? (val || heard) : val;
    act.voice(sh.k, clean, heard);
    close(null);
  };

  return (
    <Sheet title={m.title} sub="Answer by voice" onClose={back}
      footer={
        phase === 'listening' ? (
          <button className="btn primary wide" onClick={finishListening}><Icon n="stop" s={16} />Done speaking</button>
        ) : phase === 'review' ? (
          <div className="row2">
            <button className="btn" onClick={() => { setHeard(''); setVal(m.type === 'Checkbox' ? [] : ''); setPhase('listening'); }}><Icon n="mic" s={16} />Record again</button>
            <button className="btn primary grow" disabled={!canSave} onClick={save}><Icon n="check" s={18} />Save answer</button>
          </div>
        ) : null
      }>
      {phase === 'blocked' && <div className="banner warn"><Icon n="micOff" s={18} /><div className="small">Microphone is off or muted. Unmute or type the answer instead.</div></div>}
      {phase === 'listening' && (
        <div className="listen">
          <div className="meter on big" aria-hidden="true">{Array.from({ length: 24 }).map((_, i) => <i key={i} style={{ animationDelay: (i % 6) * 0.09 + 's' }} />)}</div>
          <p className="body-m center" aria-live="polite">{heard ? `“${heard}”` : 'Listening… tap “Done speaking” anytime'}</p>
          <p className="small muted center">Say the answer naturally, or let the homeowner answer.</p>
        </div>
      )}
      {phase === 'review' && (
        <>
          <label className="field">
            <span className="caption muted">Heard in conversation</span>
            <textarea rows={2} value={heard} onChange={e => setHeard(e.target.value)} />
          </label>

          {m.type === 'Freetext' && (
            <label className="field mt12">
              <span className="caption body-m">Extracted value to save (edit if needed)</span>
              <input value={val} onChange={e => setVal(e.target.value)} placeholder="Clean extracted value" />
            </label>
          )}

          {m.type === 'Radio' && (
            <>
              <div className="caption body-m mt12">Matched option</div>
              <div className="quick">
                {m.opts.map(o => <button key={o} type="button" className={cx('btn sm', val === o && 'on')} aria-pressed={val === o} onClick={() => setVal(o)}>{o}</button>)}
              </div>
              {!val && <p className="small warn-t">Spoken answer is uncertain — pick an option above, or mark “Ask specialist” on the item.</p>}
            </>
          )}

          {m.type === 'Checkbox' && (
            <>
              <div className="caption body-m mt12">Matched options</div>
              <div className="quick">
                {m.opts.map(o => {
                  const on = Array.isArray(val) && val.includes(o);
                  return (
                    <button key={o} type="button" className={cx('btn sm', on && 'on')} aria-pressed={on}
                      onClick={() => setVal(prev => (prev.includes(o) ? prev.filter(x => x !== o) : [...prev, o]))}>{o}</button>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}

function MoveSheet({ sh, S, act, close }) {
  const [q, setQ] = useState('');
  const activeSet = new Set(activeKeysOf(S));
  const slots = [];
  orderOf(S).forEach(k => {
    if (!activeSet.has(k)) return;
    const m = metaOf(S, k);
    if (!m || m.type !== 'Image') return;
    m.parts.forEach((p, part) => {
      if (k === sh.from.k && part === sh.from.part) return;
      slots.push({ k, part, title: m.parts.length > 1 ? p.title : m.title, seg: m.seg, loc: effectiveLoc(S, k) });
    });
  });
  const fromLoc = effectiveLoc(S, sh.from.k);
  const sug = slots.filter(s => s.k === sh.from.k || s.loc === fromLoc).slice(0, 4);
  const rest = slots.filter(s => !sug.includes(s) && (s.title + s.seg).toLowerCase().includes(q.toLowerCase()));
  const Row = s => (
    <button key={s.k + s.part} className="choice" onClick={() => { act.move(sh.photo, sh.from, s); close(sh.back); }}>
      <span className="grow"><span className="body-m block">{s.title}</span><span className="small muted block">{s.seg}</span></span>
      <Icon n="right" s={18} />
    </button>
  );
  return (
    <Sheet title="Move photo" sub={'Now in: ' + itemName(S, sh.from.k, sh.from.part)} onClose={() => close(sh.back)}>
      <div className="row-c mb12"><Thumb id={sh.photo} size={64} /><span className="small muted">{photoLabel(sh.photo)}</span></div>
      <button className="choice mb12" onClick={() => { act.moveToSitePhotos(sh.photo, sh.from); close(sh.back); }}>
        <Icon n="image" s={18} />
        <span className="grow">
          <span className="body-m block">Move to general Site Photos</span>
          <span className="caption muted block">Keep attached to planner report without a specific slot</span>
        </span>
        <Icon n="right" s={18} />
      </button>
      {sug.length > 0 && (
        <>
          <h3 className="caption muted up">Suggested · {LOCS[fromLoc]}</h3>
          <div className="stack8">{sug.map(Row)}</div>
        </>
      )}
      <h3 className="caption muted up">In-scope photo slots</h3>
      <label className="field"><span className="sr">Search slots</span><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search in-scope slots…" /></label>
      <div className="stack8">{rest.map(Row)}</div>
    </Sheet>
  );
}

function AddSheet({ sh, S, act, close }) {
  const activeKeys = activeKeysOf(S);
  const locs = photoLocations(S.items, activeKeys, S);
  const taken = [...new Set([
    ...S.cards.filter(c => c.photo && c.state === 'done').map(c => c.photo),
    ...S.sitePhotos.map(sp => sp.photo),
  ])];
  const [rejErr, setRejErr] = useState('');
  const fileRef = useRef(null);
  const m = metaOf(S, sh.k);

  return (
    <Sheet title="Add photo" sub={m.parts[sh.part].title} onClose={() => close(sh.k)}>
      <button className="btn primary wide mb8" onClick={() => { act.add(sh.k, sh.part, 'closeup'); close(sh.k); }}><Icon n="camera" s={18} />Take photo</button>
      <button className="btn wide mb12" onClick={() => fileRef.current?.click()}><Icon n="upload" s={18} />Upload from device</button>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={async e => {
        const f = e.target.files?.[0]; if (!f) return;
        const ok = await act.uploadDevicePhoto(f, sh.k, sh.part);
        if (ok) close(sh.k);
        else setRejErr('Photo failed quality check (glare, blur, obstruction or too dark) and was not filed into this slot.');
      }} />
      {rejErr && <div className="banner warn"><Icon n="alert" s={18} /><div className="small">{rejErr}</div></div>}
      <h3 className="caption muted up">Captured on this visit</h3>
      {!taken.length && <p className="small muted">No photos captured yet.</p>}
      <div className="pgrid">
        {taken.map(p => (
          <button key={p} className="pcell pick" onClick={() => { act.add(sh.k, sh.part, p); close(sh.k); }} aria-label={photoLabel(p)}>
            <Thumb id={p} size={96} alt="" />
            {locs[p] && <span className="caption pin">{locs[p].length > 1 ? `In ${locs[p].length} slots` : 'Filed'}</span>}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

// ---------------- presenter (demo controls) ----------------

function Presenter({ S, set, act, open, setOpen, dashboardUrl }) {
  const B = beatsOf(S), next = B[S.beat];
  const listRef = useRef(null);
  useEffect(() => { listRef.current?.querySelector('.cur')?.scrollIntoView({ block: 'nearest' }); }, [S.beat]);
  const desc = b => b.kind === 'photo' ? 'Photo: ' + photoLabel(b.photo) : b.kind === 'end' ? 'Visit ends' : (b.ev?.who || '') + ': ' + (b.ev?.text || '');
  const go = s => set(n => { n.screen = s; n.sheet = null; n.camera = false; });
  return (
    <aside className={cx('presenter', open && 'open')} aria-label="Demo controls">
      <div className="p-head"><div><div className="title">Walkthrough simulator</div><div className="caption muted">Demo harness · outside phone UI</div></div><button className="icon-btn p-close" aria-label="Close demo controls" onClick={() => setOpen(false)}><Icon n="x" /></button></div>
      <div className="row2">
        <a className="btn sm grow" style={{ minHeight: 34, fontSize: 12, padding: '0 8px', whiteSpace: 'nowrap' }} href="/"><Icon n="left" s={13} />Overview</a>
        <a className="btn sm on grow" style={{ minHeight: 34, fontSize: 12, padding: '0 8px', whiteSpace: 'nowrap' }} href={dashboardUrl}>Planner view<Icon n="right" s={13} /></a>
      </div>
      <button className="btn primary wide p-step" disabled={!next} onClick={act.step}><Icon n="step" s={18} /><span className="grow left">{next ? <>Next event<span className="caption block">{next.t} · {desc(next).slice(0, 44)}{desc(next).length > 44 ? '…' : ''}</span></> : B.length ? 'Walkthrough complete' : 'Custom live run'}</span></button>
      <div className="row2">
        <button className="btn sm grow" onClick={() => set(n => { n.playing = !n.playing; })} disabled={!next}><Icon n={S.playing ? 'pause' : 'play'} s={15} />{S.playing ? 'Pause' : 'Auto-play'}</button>
        <button className="btn sm grow" onClick={act.reset}><Icon n="reset" s={15} />Reset</button>
      </div>
      <div className="caption muted tnum">Step {S.beat} of {B.length} · Space or →</div>
      <div className="p-screens">{[['start', 'Visits'], ['perm', 'Start'], ['live', 'Checklist'], ['gaps', 'Review'], ['handoff', 'Handoff']].map(([s, l]) => <button key={s} className={cx('btn sm', S.screen === s && 'on')} style={{ minHeight: 32, padding: '0 9px', fontSize: 12 }} onClick={() => go(s)}>{l}</button>)}</div>

      <details className="p-fold">
        <summary><span>Simulate states & tools</span><Icon n="down" s={14} className="muted" /></summary>
        <div className="mt6">
          <Toggle label="Offline mode" on={S.offline} onClick={act.toggleOffline} />
          <Toggle label="Microphone blocked" on={S.mic !== 'granted'} onClick={() => set(n => { n.mic = n.mic === 'granted' ? 'denied' : 'granted'; })} />
          <Toggle label="Slow photo check" on={S.slow} onClick={() => set(n => { n.slow = !n.slow; })} />
          <div className="p-screens mt6">
            <button className="btn sm" style={{ minHeight: 32, fontSize: 12 }} onClick={() => set(n => { if (n.screen === 'start' || n.screen === 'perm') n.screen = 'live'; n.sheet = { type: 'evidence', tab: 'sources' }; })}>Voice & Mail</button>
            <button className="btn sm" style={{ minHeight: 32, fontSize: 12 }} onClick={() => set(n => { if (n.screen === 'start' || n.screen === 'perm') n.screen = 'live'; n.sheet = { type: 'askOwner' }; })}>Ask owner</button>
            <button className="btn sm" style={{ minHeight: 32, fontSize: 12 }} onClick={() => set(n => { n.sheet = { type: 'customVisit' }; })}>Custom JSON</button>
            <button className="btn sm" style={{ minHeight: 32, fontSize: 12 }} onClick={() => set(n => { n.sheet = { type: 'json' }; })}>Export JSON</button>
          </div>
        </div>
      </details>

      <div className="p-sec">Timeline ({visitOf(S).name.replace(/ — .*$/, '')})</div>
      <ol className="p-list" ref={listRef}>{B.map((b, i) => <li key={i}><button className={cx(i < S.beat && 'past', i === S.beat && 'cur')} onClick={() => act.jump(i + 1)}><span className="caption">{b.t}</span> {desc(b)}</button></li>)}</ol>
    </aside>
  );
}

function Toggle({ label, on, onClick }) {
  return <button role="switch" aria-checked={on} className="toggle" onClick={onClick}><span className="grow left small">{label}</span><span className={cx('sw', on && 'on')}><i /></span></button>;
}

// ---------------- app ----------------

function App() {
  const [S, setS] = useState(() => ({ ...initState('becker'), view: 'checklist', camera: false, muted: false, snack: null, fresh: {}, showOpt: false }));
  const [language, setLanguage] = useState('en');
  const [pOpen, setPOpen] = useState(false);
  const seq = useRef(1);
  const set = useCallback(fn => setS(s => { const n = draft(s); n.open = { ...s.open }; n.fresh = { ...s.fresh }; fn(n); return n; }), []);
  const Sref = useRef(S); Sref.current = S;

  const live = useRef(null);
  if (LIVE && !live.current) live.current = new LiveVisit({ set, get: () => Sref.current });
  const edit = useCallback(fn => set(n => {
    const was = { ...n.items };
    fn(n);
    live.current?.sync(n, orderOf(n).filter(k => n.items[k] !== was[k] && n.items[k]?.src === 'you'));
  }), [set]);

  const resolveLive = (n, i, id) => {
    resolveBeat(n, i, id);
    const c = n.cards.find(x => x.id === id);
    if (!c) return;
    n.snack = id;
    n.fresh = {};
    const activeSet = new Set(activeKeysOf(n));
    c.targets.forEach(t => {
      const ck = canonicalKey(n, t.item);
      if (!activeSet.has(ck)) return;
      n.fresh[ck] = true;
      n.open[segIdOfKey(n, ck)] = true;
    });
    const b = beatsOf(n)[i];
    const bFlags = b?.flags || (b?.flag ? [b.flag] : []);
    bFlags.forEach(fl => {
      const ck = fl.item ? canonicalKey(n, fl.item) : null;
      if (ck && !activeSet.has(ck)) return;
      n.nudges = n.nudges.filter(x => x.id !== 'risk-' + fl.id);
      n.nudges.unshift({ id: 'risk-' + fl.id, risk: true, text: fl.title + ': ' + fl.text, action: 'Show', item: ck || fl.item, loc: b.loc, dismissed: false });
    });
  };

  const liveCapture = (n, i, id, instant) => {
    const b = beatsOf(n)[i], L = live.current;
    applyBeatNudges(n, b, true);
    if (b.kind === 'photo') {
      const card = { id, beat: i, state: 'processing', photo: b.photo, t: b.t, targets: [] };
      const at = n.cards.findIndex(c => c.id === id);
      if (at >= 0) n.cards[at] = card; else n.cards.unshift(card);
      if (!instant) n.snack = id;
      L.photo(i, id, b.photo, instant);
    } else {
      n.cards = n.cards.filter(c => c.id !== id);
      L.speech(i, id, instant);
    }
  };

  const runBeat = useCallback((i, n, instant) => {
    const b = beatsOf(n)[i]; if (!b) return;
    const id = 'c' + (seq.current++);
    const L = live.current;
    const audio = n.mic === 'granted' && n.consent && !n.muted;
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

  const fresh = (visitId, customSchema = null) => ({ ...initState(visitId, customSchema), view: 'checklist', camera: false, muted: false, snack: null, fresh: {}, showOpt: false });

  const act = {
    openVisit: id => set(n => {
      if (n.visit === id && !n.customSchema && !n.completedVisits?.[id] && (n.beat > 0 || n.cards.length)) { n.screen = 'live'; return; }
      live.current?.reset();
      const keep = { mic: n.mic, slow: n.slow, completedVisits: n.completedVisits };
      Object.assign(n, fresh(id), keep, {
        visit: id,
        scope: defaultScopeOf(id),
        consentBy: id === 'scenario_b' ? 'Family / representative' : 'Homeowner',
        screen: 'perm',
      });
    }),
    startCustomRun: async ({ schema, text, files }) => {
      live.current?.reset();
      const checkedFiles = [];
      for (const f of files || []) {
        const res = await checkUploadedFile(f);
        const key = 'custom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        PHOTOS[key] = { img: res.url, file: f.name, label: res.label };
        checkedFiles.push({ file: f, key, res });
      }
      set(n => {
        const keep = { mic: n.mic, slow: n.slow, completedVisits: n.completedVisits };
        Object.assign(n, fresh('custom', schema), keep, {
          visit: 'custom',
          consent: true,
          screen: 'live',
          customBeats: [],
          customVisitMeta: { id: 'custom', name: schema ? schema.name : 'Custom Site Visit', place: 'Imported unsorted inputs', email: 'homeowner@example.de', phone: '+49 170 0000000' },
        });
        if (text?.trim()) {
          ingestTextSource(n, { kind: 'voice_note', from: 'Imported transcript / note', subject: 'Initial site input', text, cardId: 'c_init_txt' });
        }
        for (const { file, key, res } of checkedFiles) {
          if (!res.ok) {
            n.cards.unshift({ id: 'c_' + key, state: 'rejected', kind: 'reject', photo: key, t: 'now', reason: res.reason, targets: [] });
          } else {
            const slot = autoSortPhotoToSlot(n, file.name);
            if (slot) {
              addPhoto(n, slot.k, slot.part, key, 'ai');
              n.cards.unshift({ id: 'c_' + key, state: 'done', kind: 'photo', photo: key, t: 'now', targets: [{ item: slot.k, part: slot.part, photo: key, status: 'filled', conf: 'Likely' }], before: {} });
            } else {
              n.sitePhotos.unshift({ id: 'sp_' + key, photo: key, t: 'now', note: file.name });
            }
          }
        }
        n.toast = { text: `Checklist populated (${activeKeysOf(n).filter(k => isDone(n.items[k])).length} fields filled).` };
      });
    },
    ingestSource: async payload => {
      // In live mode, send voice notes (WAV or JSON transcript) and emails/messages to the real GitHub backend
      if (live.current && !Sref.current.offline) {
        try {
          if (payload.kind === 'voice_note') {
            let audioPayload = payload.text;
            if (payload.audioBlob) {
              audioPayload = await audioBlobToWav(payload.audioBlob).catch(() => payload.text);
            }
            await live.current.voiceNote(audioPayload, language, payload.text);
            set(n => { n.toast = { text: 'Voice note processed by live backend.' }; });
            return;
          }
          const updated = await live.current.ingestMessage({
            sourceType: 'email',
            from: payload.from,
            subject: payload.subject,
            body: payload.text,
          });
          set(n => { n.toast = { text: `Message processed by backend (${updated} field${updated === 1 ? '' : 's'} updated).` }; });
          return;
        } catch (err) {
          console.warn('[live] falling back to client extractor', err);
        }
      }
      edit(n => {
        const count = ingestTextSource(n, { ...payload, cardId: payload.cardId || ('c' + (seq.current++)) });
        n.toast = { text: count > 0 ? `Updated ${count} checklist item${count === 1 ? '' : 's'} from ${payload.kind === 'voice_note' ? 'voice note' : 'email'}.` : 'Saved source note (no new matching fields).' };
      });
    },
    sendOwnerRequest: async ({ channel, to, keys, msg }) => {
      let uploadUrl = null;
      if (live.current && !Sref.current.offline) {
        try {
          const summary = keys.map(k => metaOf(Sref.current, k)?.title).filter(Boolean).slice(0, 3).join('; ');
          const linkRes = await live.current.requestMissingFromOwner({
            requestedInfo: summary || 'Missing site visit photo / detail',
            toPhoneNumber: channel !== 'Email' ? to : undefined,
          });
          uploadUrl = linkRes?.uploadUrl || null;
        } catch (err) {
          console.warn('[live] upload-link fallback', err);
        }
      }
      set(n => {
        const id = 'req_' + Date.now();
        keys.forEach(k => {
          if (!isDone(n.items[k])) {
            setItem(n, k, { status: 'after', reason: `Requested from homeowner via ${channel} (${to})`, src: 'you' });
            syncSharedItem(n, k);
          }
        });
        n.sentRequests.unshift({ id, channel, to, keys, msg, uploadUrl, replied: false, at: 'now' });
        n.cards.unshift({
          id: 'c_' + id,
          kind: 'request',
          t: 'now',
          quote: { k: 'request', who: `Sent via ${channel} → ${to}`, t: 'now', text: `Requested ${keys.length} missing item${keys.length === 1 ? '' : 's'}` },
          targets: keys.map(k => ({ item: k, status: 'after' })),
          before: {},
          state: 'done',
        });
        n.toast = { text: uploadUrl ? `Magic upload link created & sent to ${to}.` : `Sent ${channel} request to ${to}.` };
      });
    },
    simulateOwnerReply: reqId => edit(n => {
      const req = n.sentRequests.find(r => r.id === reqId);
      if (req) req.replied = true;
      const sample = FOLLOW_UP_EMAILS[n.visit];
      let filled = 0;
      if (sample) {
        filled = ingestTextSource(n, { kind: 'email', from: sample.from, subject: 'Homeowner reply link submission', text: sample.body, photo: sample.photo, cardId: 'reply_' + Date.now() });
      }
      // Also fill any requested image/text items that weren't in sample email
      (req?.keys || []).forEach(k => {
        const m = metaOf(n, k), it = n.items[k];
        if (!m || it.status === 'filled') return;
        if (m.type === 'Image' && !it.value[0].length) {
          const fallbackPhoto = k.includes('hak') ? 'hak' : k.includes('m18') ? 'meter' : k.includes('poa') ? 'meter' : 'roof';
          if (PHOTOS[fallbackPhoto]) { addPhoto(n, k, 0, fallbackPhoto, 'ai'); filled++; }
        } else if (m.type === 'Freetext' && !it.value) {
          setItem(n, k, { value: 'Confirmed by homeowner via reply link', status: 'filled', src: 'ai', conf: 'Likely', ev: [{ k: 'email', who: visitOf(n).name, subject: 'Reply link', text: 'Confirmed via homeowner upload link.' }] });
          syncSharedItem(n, k);
          filled++;
        }
      });
      n.toast = { text: `Homeowner reply received — ${filled} item${filled === 1 ? '' : 's'} filled!` };
    }),
    toggleScope: prod => edit(n => {
      const cur = n.scope || defaultScopeOf(n.visit);
      const has = cur.includes(prod);
      if (has) {
        const next = cur.filter(x => x !== prod);
        if (!next.includes('PV') && !next.includes('Heat pump')) {
          n.toast = { text: 'Keep at least PV or Heat pump active for the visit.' };
          return;
        }
        n.scope = next;
      } else {
        n.scope = [...cur, prod];
        syncAllSharedOnScopeAdd(n);
      }
      n.toast = { text: `Scope updated: ${scopeTitleOf(n.scope, n)}` };
    }),
    step: () => set(n => { if (n.beat >= beatsOf(n).length) return; if (!['live'].includes(n.screen)) n.screen = 'live'; n.sheet = null; runBeat(n.beat, n, false); n.beat++; }),
    jump: to => set(n => {
      live.current?.reset();
      const keep = { mic: n.mic, slow: n.slow, completedVisits: n.completedVisits, scope: n.scope };
      Object.assign(n, fresh(n.visit, n.customSchema), keep, { visit: n.visit, screen: 'live', consent: true });
      for (let i = 0; i < to; i++) runBeat(i, n, true);
      n.beat = to;
    }),
    reset: () => {
      live.current?.reset();
      seq.current = 1;
      setS(s => ({ ...fresh(s.visit === 'custom' ? 'becker' : s.visit), completedVisits: s.completedVisits || {} }));
    },
    shutter: () => {
      const S0 = Sref.current;
      if (beatsOf(S0)[S0.beat]?.kind === 'photo') {
        set(n => { n.sheet = null; runBeat(n.beat, n, false); n.beat++; });
      } else {
        set(n => { n.flash = (n.flash || 0) + 1; });
      }
    },
    toggleOffline: () => set(n => {
      n.offline = !n.offline;
      if (!n.offline) {
        const q = n.queue; n.queue = [];
        q.forEach(({ i, id }) => (live.current && !schemaOf(n).isCustom) ? liveCapture(n, i, id, false) : resolveLive(n, i, id));
        live.current?.flush();
        if (q.length) n.toast = { text: `Back online. ${q.length} capture${q.length > 1 ? 's' : ''} filed.` };
      }
    }),
    openItem: k => set(n => { n.sheet = { type: 'item', k: canonicalKey(n, k) }; }),
    nudge: x => set(n => {
      if (x.go) n.screen = x.go;
      else if (x.item) n.sheet = { type: 'item', k: canonicalKey(n, x.item) };
      n.nudges = n.nudges.map(y => y.id === x.id ? { ...y, dismissed: true } : y);
    }),
    undo: c => set(n => {
      Object.entries(c.before || {}).forEach(([k, v]) => { n.items[k] = v; });
      if (!schemaOf(n).isCustom) live.current?.sync(n, Object.keys(c.before || {}));
      n.cards = n.cards.map(x => x.id === c.id ? { ...x, state: 'undone' } : x);
      n.snack = null; n.fresh = {};
      n.toast = { text: 'Undone. Restored previous checklist value.' };
    }),
    answer: (k, v) => edit(n => {
      const m = metaOf(n, k), clean = validateValue(m, v);
      if (!clean) return;
      const it = n.items[k];
      const history = hasValue(m, it.value) && it.value !== clean ? [...it.history, { value: it.value, t: it.t, src: it.src }] : it.history;
      setItem(n, k, { value: clean, status: 'filled', src: 'you', conf: null, history, alt: null, reason: '' });
      syncSharedItem(n, k);
      applySafetyGuardrails(n, k, 'now');
    }),
    setOtherTile: (k, otherText) => edit(n => {
      setItem(n, k, { otherText: otherText.trim(), src: 'you', conf: null });
    }),
    voice: (k, v, heardText) => edit(n => {
      const m = metaOf(n, k), it = n.items[k];
      const clean = m.type === 'Freetext' ? String(v || '') : validateValue(m, v);
      const ok = hasValue(m, clean);
      setItem(n, k, {
        value: clean,
        status: ok ? 'filled' : 'open',
        src: 'you',
        conf: null,
        ev: [...it.ev, { k: 'voice_note', who: 'Voice note', duration: '0:06', t: 'now', text: heardText }],
      });
      syncSharedItem(n, k);
      applySafetyGuardrails(n, k, 'now');
      n.toast = { text: ok ? `Saved: ${m.title}` : 'Recorded note saved.' };
    }),
    resolve: (k, v) => edit(n => {
      const m = metaOf(n, k);
      const { ok, value } = validateConflictCandidate(m, v);
      if (!ok) { n.toast = { text: 'Invalid option for this field — choose an option below.' }; return; }
      const it = n.items[k];
      setItem(n, k, {
        value,
        status: 'filled',
        src: 'you',
        conf: null,
        ev: [...it.ev, ...(it.alt?.ev || [])],
        alt: null,
        history: [...it.history, { value: 'Conflict resolved by you', t: null }],
      });
      syncSharedItem(n, k);
      const label = Array.isArray(value) ? value.join(', ') : value;
      n.toast = { text: `${m.title} set to ${label}.` };
    }),
    confirm: k => edit(n => {
      setItem(n, k, { src: 'you', conf: null });
      syncSharedItem(n, k);
    }),
    confirmReview: k => edit(n => {
      const m = metaOf(n, k), it = n.items[k];
      setItem(n, k, { status: hasValue(m, it.value) ? 'filled' : 'open', src: 'you', conf: null });
      syncSharedItem(n, k);
      n.toast = { text: `Confirmed: ${m.title}` };
    }),
    confirmLikely: () => edit(n => {
      let c = 0;
      activeKeysOf(n).forEach(k => {
        const it = n.items[k];
        if (isDone(it) && it.src === 'ai' && it.conf !== 'Unsure') {
          setItem(n, k, { src: 'you', conf: null });
          syncSharedItem(n, k);
          c++;
        }
      });
      n.toast = { text: `${c} AI answers marked verified.` };
    }),
    setValue: (k, v) => edit(n => {
      const it = n.items[k];
      setItem(n, k, {
        value: v,
        status: v ? 'filled' : 'open',
        src: 'you',
        conf: null,
        reason: '',
        history: it.value && it.value !== v ? [...it.history, { value: it.value, t: it.t, src: it.src }] : it.history,
      });
      syncSharedItem(n, k);
      applySafetyGuardrails(n, k, 'now');
    }),
    toggle: (k, o) => edit(n => {
      const it = n.items[k];
      const v = it.value.includes(o) ? it.value.filter(x => x !== o) : [...it.value, o];
      setItem(n, k, { value: v, status: v.length ? 'filled' : 'open', src: 'you', conf: null, reason: '' });
      syncSharedItem(n, k);
    }),
    setException: (k, status, reason) => set(n => {
      setItem(n, k, { status, reason, src: 'you', conf: null });
      syncSharedItem(n, k);
      n.toast = { text: `${metaOf(n, k).title}: ${EXC_LABELS[status]}` };
    }),
    partExc: (k, part, status, reason) => set(n => {
      setPartException(n, k, part, status, reason);
    }),
    clearNa: k => set(n => {
      const m = metaOf(n, k), it = n.items[k];
      setItem(n, k, { status: m.type === 'Image' ? imageStatus(m, it.value, it.partStatus, it.warn) : (hasValue(m, it.value) ? 'filled' : 'open'), reason: '' });
      syncSharedItem(n, k);
    }),
    addFlag: (k, level, title, text) => set(n => {
      const id = 'manual_' + Date.now();
      n.flags[id] = { id, item: k, level, title, text, t: 'now', manual: true, ack: true };
      n.toast = { text: 'Flagged for planner.' };
    }),
    removeFlag: id => set(n => {
      delete n.flags[id];
      n.toast = { text: 'Planner flag removed.' };
    }),
    removePhoto: (k, part, p) => edit(n => { removePhoto(n, k, part, p); }),
    add: (k, part, p) => edit(n => {
      addPhoto(n, k, part, p, 'you');
      if (p === 'closeup' && !live.current) {
        if (!n.cards.some(c => c.photo === 'closeup')) {
          n.cards.unshift({ id: 'c' + (seq.current++), state: 'done', kind: 'photo', photo: 'closeup', t: 'now', targets: [{ item: k, part, photo: 'closeup', status: k === 'i_heat' && part === 1 ? 'review' : 'filled', conf: 'Unsure' }], before: {} });
        }
        if (k === 'i_heat' && part === 1) {
          const warn = { part: 1, photo: 'closeup', text: 'No readable nameplate detected. This shows the boiler front ("Current heating system"). Move it there or keep here.' };
          setItem(n, k, { warn, status: 'review' });
        }
      }
    }),
    uploadDevicePhoto: async (file, k, part) => {
      const res = await checkUploadedFile(file);
      const key = 'upload_' + Date.now();
      PHOTOS[key] = { img: res.url, file: file.name, rawFile: file, label: res.label };
      if (!res.ok) {
        set(n => {
          const id = 'c' + (seq.current++);
          n.cards.unshift({ id, state: 'rejected', kind: 'reject', photo: key, t: 'now', reason: res.reason, targetItem: k, targets: [] });
          n.snack = id;
          n.toast = { text: res.reason };
        });
        return false;
      }
      if (k != null && part != null) {
        edit(n => {
          addPhoto(n, k, part, key, 'you');
          n.cards.unshift({ id: 'c' + (seq.current++), state: 'done', kind: 'photo', photo: key, t: 'now', targets: [{ item: k, part, photo: key, status: 'filled', conf: 'Likely' }], before: {} });
          n.toast = { text: 'Photo checked and added.' };
        });
      } else {
        set(n => {
          n.sitePhotos.unshift({ id: 'sp_' + key, photo: key, t: 'now', note: file.name.replace(/\.[^.]+$/, '') });
          n.toast = { text: 'Added to Site Photos.' };
        });
      }
      return true;
    },
    addSitePhoto: (photoKey, note) => set(n => {
      n.sitePhotos.unshift({ id: 'sp_' + Date.now(), photo: photoKey, t: 'now', note });
      n.toast = { text: 'Saved to Site Photos.' };
    }),
    noteSitePhoto: (id, note) => set(n => {
      n.sitePhotos = n.sitePhotos.map(sp => (sp.id === id ? { ...sp, note } : sp));
    }),
    removeSitePhoto: id => set(n => {
      n.sitePhotos = n.sitePhotos.filter(sp => sp.id !== id);
    }),
    moveWarn: k => edit(n => {
      removePhoto(n, k, 1, 'closeup');
      setItem(n, k, { warn: null });
      addPhoto(n, k, 0, 'closeup', 'you');
      n.cards = n.cards.map(c => (c.photo === 'closeup' ? { ...c, targets: [{ item: k, part: 0, photo: 'closeup', status: 'filled', conf: 'Likely' }] } : c));
      n.toast = { text: 'Moved to Current heating system.' };
    }),
    dropWarn: k => set(n => {
      const m = metaOf(n, k), it = n.items[k];
      setItem(n, k, { warn: null, status: imageStatus(m, it.value, it.partStatus, null) });
    }),
    move: (p, from, to) => edit(n => {
      removePhoto(n, from.k, from.part, p);
      addPhoto(n, to.k, to.part, p, 'you');
      n.cards = n.cards.map(c => (c.photo === p ? { ...c, targets: (c.targets || []).map(t => (canonicalKey(n, t.item) === from.k && t.part === from.part ? { ...t, item: to.k, part: to.part, status: 'filled' } : t)) } : c));
      n.toast = { text: 'Photo moved to ' + itemName(n, to.k, to.part) + '.' };
    }),
    moveToSitePhotos: (p, from) => edit(n => {
      removePhoto(n, from.k, from.part, p);
      if (!n.sitePhotos.some(sp => sp.photo === p)) {
        n.sitePhotos.unshift({ id: 'sp_' + p, photo: p, t: 'now', note: photoLabel(p) });
      }
      n.toast = { text: 'Moved to general Site Photos.' };
    }),
    speak: (lang, fallbackText) => live.current?.speak(lang, fallbackText),
    voiceNote: (audio, lang, txt) => live.current?.voiceNote(audio, lang, txt),
    finishHandoff: mode => {
      const S0 = Sref.current;
      if (live.current && !S0.offline) {
        const fallbackPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const cPng = S0.sigs._consultantPng || fallbackPng;
        const oPng = S0.sigs._customerPng || fallbackPng;
        const sigsPayload = activeSigsOf(S0)
          .filter(g => g.who === 'User' || mode === 'signed')
          .map(g => ({
            itemId: IDS[g.key]?.id || g.id || g.key,
            signerRole: g.who === 'User' ? 'User' : 'Customer',
            signerName: g.who === 'User' ? (LIVE?.user || 'Consultant') : (S0.signedBy?.name || visitOf(S0).name),
            signatureData: g.who === 'User' ? cPng : oPng,
          }));
        void live.current.finalizeSignatures({ signatures: sigsPayload, plannerNote: S0.note });
      }
      set(n => {
        activeSigsOf(n).forEach(g => {
          if (g.who === 'User' || mode === 'signed') n.sigs[g.key] = true;
        });
        n.completedVisits[n.visit] = { mode, by: mode === 'signed' ? n.signedBy : null, at: 'now' };
        n.screen = 'sent';
      });
    },
  };

  useEffect(() => {
    if (!S.playing) return;
    if (S.beat >= beatsOf(S).length) { set(n => { n.playing = false; }); return; }
    const t = setTimeout(act.step, 2800);
    return () => clearTimeout(t);
  }, [S.playing, S.beat]);

  useEffect(() => {
    const h = e => {
      if (['INPUT', 'TEXTAREA', 'BUTTON', 'CANVAS', 'SELECT'].includes(e.target.tagName) && e.key === ' ') return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); act.step(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  useEffect(() => { if (!S.toast) return; const t = setTimeout(() => set(n => { n.toast = null; }), 3200); return () => clearTimeout(t); }, [S.toast]);
  useEffect(() => { if (!S.snack) return; const c = S.cards.find(x => x.id === S.snack); if (c && c.state === 'processing') return; const t = setTimeout(() => set(n => { n.snack = null; n.fresh = {}; }), 5000); return () => clearTimeout(t); }, [S.snack, S.cards]);

  useEffect(() => {
    const fit = () => document.documentElement.style.setProperty('--s', Math.min(1, (window.innerHeight - 32) / 844).toFixed(3));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const close = back => set(n => {
    if (back === 'evidence' || back === 'timeline') n.sheet = { type: 'evidence', tab: 'activity' };
    else if (typeof back === 'string' && metaOf(n, back)) n.sheet = { type: 'item', k: back };
    else n.sheet = null;
  });

  const last = S.cards.find(c => c.state === 'done');
  const announce = last && last.targets?.length ? `Filed: ${last.targets.map(t => metaOf(S, t.item)?.title).filter(Boolean).join(', ')}` : '';
  const screens = { start: StartScreen, perm: PermScreen, live: LiveScreen, gaps: GapsScreen, handoff: HandoffScreen, sent: SentScreen };
  const Scr = screens[S.screen] || LiveScreen;

  const liveVisitId = live.current?.visitId;
  const dashboardUrl = liveVisitId
    ? `/dashboard/?visit=${encodeURIComponent(liveVisitId)}&user=${encodeURIComponent(LIVE?.user || 'anna')}`
    : S.visit === 'fischer'
      ? '/dashboard/?visit=demo-fischer'
      : '/dashboard/?visit=demo-becker';

  return (
    <div className="stage">
      <div className="phone-wrap">
        <div className="phone">
          <Scr key={S.screen} S={S} set={set} act={act} language={language} setLanguage={setLanguage} dashboardUrl={dashboardUrl} />
          {S.sheet?.type === 'item' && <ItemSheet key={S.sheet.k} k={S.sheet.k} S={S} set={set} act={act} close={() => close(S.sheet.back)} />}
          {(S.sheet?.type === 'evidence' || S.sheet?.type === 'timeline') && <EvidenceSheet sh={S.sheet} S={S} set={set} act={act} close={close} language={language} />}
          {S.sheet?.type === 'voice' && <VoiceSheet key={'v' + S.sheet.k} sh={S.sheet} S={S} act={act} close={close} language={language} />}
          {S.sheet?.type === 'move' && <MoveSheet sh={S.sheet} S={S} act={act} close={close} />}
          {S.sheet?.type === 'add' && <AddSheet sh={S.sheet} S={S} act={act} close={close} />}
          {S.sheet?.type === 'custSign' && <CustomerSignSheet S={S} set={set} close={close} />}
          {S.sheet?.type === 'askOwner' && <AskHomeownerSheet sh={S.sheet} S={S} act={act} close={close} />}
          {S.sheet?.type === 'customVisit' && <CustomVisitSheet S={S} act={act} close={close} />}
          {S.sheet?.type === 'json' && <JsonExportSheet S={S} close={close} />}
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
