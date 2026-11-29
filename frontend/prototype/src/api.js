// HTTP client for the Site Visit Copilot backend (src/routes/visits.ts, shared/contract.types.ts).
//
// Live mode is off unless the page is configured, so the published demo keeps its scripted timeline:
//   - `node serve.mjs` injects window.__SVC_API__ = { base: '', user } and proxies /api to the backend, or
//   - open the page with ?api=<backend origin>&user=<seed user> (the backend must then allow CORS).
import { PHOTOS } from './data.js';

function readConfig() {
  const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  const injected = typeof window !== 'undefined' ? window.__SVC_API__ : undefined;
  if (!q.has('api') && !injected) return null;
  const base = (q.get('api') ?? injected?.base ?? '').replace(/\/+$/, '');
  return { base, user: q.get('user') || injected?.user || 'anna' };
}

export const API = readConfig();

export class ApiError extends Error {
  constructor(status, body) {
    const detail = typeof body?.detail === 'string' ? body.detail
      : body?.error ? (body.error.message || body.error.code || body.error) : '';
    super(`API ${status}${detail ? ': ' + detail : ''}`);
    this.status = status;
    this.body = body;
  }
}

function authHeaders() {
  let token = '';
  try {
    token = typeof localStorage !== 'undefined' ? localStorage.getItem('sessionToken') || '' : '';
  } catch {
    token = '';
  }
  return token ? { authorization: 'Bearer ' + token } : { 'x-user-id': API.user };
}

async function request(path, { method = 'GET', json, body } = {}) {
  const headers = authHeaders();
  if (json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(API.base + path, { method, headers, body: json !== undefined ? JSON.stringify(json) : body });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** POST /api/visits → visitId */
export const createVisit = () => request('/api/visits', { method: 'POST', json: {} }).then(r => r.visitId);

/** POST /api/visits/:id/transcript (replaces the transcript and re-runs extraction) */
export const postTranscript = (visitId, transcript) => request(`/api/visits/${visitId}/transcript`, { method: 'POST', json: transcript });

/** Filename the backend stores for a prototype photo key. */
export const photoFile = key => key + '.jpg';

/** POST /api/visits/:id/photos with the prototype's own image files (multipart field "photos"). */
export async function postPhotos(visitId, keys) {
  const form = new FormData();
  for (const key of keys) {
    const res = await fetch(PHOTOS[key].img);
    if (!res.ok) throw new ApiError(res.status, { error: 'photo_not_found' });
    form.append('photos', new File([await res.blob()], photoFile(key), { type: 'image/jpeg' }));
  }
  return request(`/api/visits/${visitId}/photos`, { method: 'POST', body: form });
}

/** PATCH /api/visits/:id/items/:itemId (ItemOverrideRequest) → SiteVisitCopilotResponse */
export const patchItem = (visitId, itemId, body) => request(`/api/visits/${visitId}/items/${itemId}`, { method: 'PATCH', json: body });

/** GET /api/visits/:id → SiteVisitCopilotResponse */
export const getVisit = visitId => request(`/api/visits/${visitId}`);

/** POST /api/visits/:id/voice-notes (audio + language) → transcript note or queued job. */
export function postVoiceNote(visitId, audio, language) {
  const form = new FormData();
  form.append('audio', audio, 'voice.wav');
  form.append('language', language);
  return request(`/api/visits/${visitId}/voice-notes`, { method: 'POST', body: form });
}

/** Decode a browser recording and resample it to mono 16 kHz PCM WAV. */
export async function audioBlobToWav(blob) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const OfflineContextClass = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AudioContextClass || !OfflineContextClass) throw new Error('This browser cannot convert audio to WAV.');
  const decoder = new AudioContextClass();
  try {
    const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
    const frames = Math.ceil(decoded.duration * 16000);
    if (!(frames > 0)) throw new Error('The audio recording is empty.');
    const renderer = new OfflineContextClass(1, frames, 16000);
    const source = renderer.createBufferSource();
    source.buffer = decoded;
    source.connect(renderer.destination);
    source.start();
    const pcm = await renderer.startRendering();
    const samples = pcm.getChannelData(0);
    const dataBytes = samples.length * 2;
    const bytes = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(bytes);
    const write = (offset, value) => {
      for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    write(8, 'WAVE');
    write(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true);
    view.setUint32(28, 32000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, dataBytes, true);
    for (let i = 0; i < samples.length; i++) {
      const sample = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    return new File([bytes], 'voice.wav', { type: 'audio/wav' });
  } finally {
    await decoder.close().catch(() => {});
  }
}

/** GET /api/visits/:id/speak?language=... → Gradium audio or browser-voice text. */
export async function getSpeech(visitId, language) {
  const res = await fetch(
    `${API.base}/api/visits/${visitId}/speak?language=${encodeURIComponent(language)}`,
    { headers: authHeaders() },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body);
  }
  if ((res.headers.get('content-type') || '').startsWith('audio/')) {
    return { audio: await res.blob() };
  }
  return res.json();
}
