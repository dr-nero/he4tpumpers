// The Becker visit's transcript (transcript-1.json) and helpers shared by the UI and live mode.
import transcript1 from '../../../fixtures/reonic/transcripts/transcript-1.json';
import { BEATS } from './data.js';

export const TRANSCRIPT = transcript1;
export const SEGS = transcript1.segments;

export const sec = t => { const [m, s] = t.split(':').map(Number); return m * 60 + s; };
export const mmss = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Index of the segment that contains this quote, or -1. */
export const segmentOf = text => (text ? SEGS.findIndex(s => norm(s.text).includes(norm(text))) : -1);

// Speaker labels ("Speaker 1") → the names the script uses, learned from the script's verbatim quotes.
const WHO = {};
for (const b of BEATS) {
  const quotes = [b.ev, b.ev2, ...(b.results || []).flatMap(r => [...(r.ev || []), ...(r.alt?.ev || [])])].filter(q => q && q.k === 'quote');
  for (const q of quotes) {
    const i = segmentOf(q.text);
    if (i >= 0 && !WHO[SEGS[i].speaker]) WHO[SEGS[i].speaker] = q.who;
  }
}
export const who = speaker => WHO[speaker] || speaker;
