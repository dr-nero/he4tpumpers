// Visit transcripts: transcript-1 & transcript-2 are copied by the root Dockerfile;
// transcript-3, scenarios A–C and Brandt live in ./fixtures/ so Docker/Cloud Run builds always resolve them.
import transcript1 from '../../../fixtures/reonic/transcripts/transcript-1.json';
import transcript2 from '../../../fixtures/reonic/transcripts/transcript-2.json';
import transcript3 from './fixtures/transcript-3.json';
import transcriptA from './fixtures/scenario-a-transcript.json';
import transcriptB from './fixtures/scenario-b-transcript.json';
import transcriptC from './fixtures/scenario-c-transcript.json';
import { BRANDT_TRANSCRIPT } from './stretch_data.js';
import { SCRIPTS } from './data.js';

export const TRANSCRIPT = transcript1;
export const SEGS = transcript1.segments;

export const TRANSCRIPTS = {
  becker: transcript1,
  fischer: transcript2,
  hoffmann: transcript3,
  scenario_a: transcriptA,
  scenario_b: transcriptB,
  scenario_c: transcriptC,
  brandt: BRANDT_TRANSCRIPT,
};

export const transcriptOf = (visit = 'becker', customTr = null) => customTr || TRANSCRIPTS[visit] || transcript1;
export const segsOf = (visit = 'becker', customTr = null) => transcriptOf(visit, customTr).segments || [];

export const sec = t => { const [m, s] = t.split(':').map(Number); return m * 60 + s; };
export const mmss = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Index of the segment that contains this quote, or -1. */
export const segmentOf = (text, visit = 'becker') => (text ? segsOf(visit).findIndex(s => norm(s.text).includes(norm(text))) : -1);

// Speaker labels ("Speaker 1") → the names each visit's script uses, with fallbacks per visit.
const DEFAULT_WHO = {
  becker: { 'Speaker 1': 'You', 'Speaker 2': 'Mr. Becker', 'Speaker 3': 'Mrs. Becker' },
  fischer: { 'Speaker 1': 'You', 'Speaker 2': 'Mr. Fischer', 'Speaker 3': 'Mrs. Fischer', 'Speaker 4': 'Reference video' },
  hoffmann: { 'Speaker 1': 'You', 'Speaker 2': 'Mr. Hoffmann' },
  scenario_a: { 'Speaker 1': 'You', 'Speaker 2': 'Mr. Hoffmann' },
  scenario_b: { 'Speaker 1': 'You', 'Speaker 2': 'Son (Wagner)', 'Speaker 3': 'Mrs. Wagner' },
  scenario_c: { 'Speaker 1': 'You', 'Speaker 2': 'Mrs. Keller', 'Speaker 3': 'Mr. Keller' },
  brandt: { 'Speaker 1': 'You', 'Speaker 2': 'Mr. Brandt' },
};

const WHO = {};
for (const [vid, beats] of Object.entries(SCRIPTS)) {
  WHO[vid] = { ...(DEFAULT_WHO[vid] || { 'Speaker 1': 'You' }) };
  const segs = segsOf(vid);
  for (const b of beats) {
    const quotes = [b.ev, b.ev2, ...(b.results || []).flatMap(r => [...(r.ev || []), ...(r.alt?.ev || [])])].filter(q => q && q.k === 'quote');
    for (const q of quotes) {
      const i = segmentOf(q.text, vid);
      if (i >= 0 && !WHO[vid][segs[i].speaker]) WHO[vid][segs[i].speaker] = q.who;
    }
  }
}
export const who = (speaker, visit = 'becker', segIndex = -1) => {
  if (visit === 'scenario_c' && segIndex === 86) return 'You';
  return WHO[visit]?.[speaker] || DEFAULT_WHO[visit]?.[speaker] || speaker;
};
