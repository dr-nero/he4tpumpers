// HTTP client for the Site Visit Copilot backend on GitHub (dr-nero/he4tpumpers:
// src/routes/visits.ts, visit_sources.ts, public_upload.ts, visit_export.ts, prototype.ts, auth.ts).
//
// Live mode activates when:
//   - served by backend `/app/?mode=live` or `node serve.mjs` (injects `window.__SVC_API__ = { base: '', user }`), or
//   - opened with `?api=<backend origin>&user=<seed user>` or `?mode=live`.
import { PHOTOS } from './data.js';

function readConfig() {
  const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  const injected = typeof window !== 'undefined' ? window.__SVC_API__ : undefined;
  if (!q.has('api') && q.get('mode') !== 'live' && !injected) return null;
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

export function authHeaders() {
  let token = '';
  try {
    token = typeof localStorage !== 'undefined' ? localStorage.getItem('sessionToken') || '' : '';
  } catch {
    token = '';
  }
  return token ? { authorization: 'Bearer ' + token } : { 'x-user-id': API?.user || 'anna' };
}

async function request(path, { method = 'GET', json, body } = {}) {
  const headers = authHeaders();
  if (json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch((API?.base || '') + path, {
    method,
    headers,
    body: json !== undefined ? JSON.stringify(json) : body,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** POST /api/visits → visitId (supports customer metadata, projectTags, consent, and custom checklist JSON). */
export const createVisit = (meta = {}) =>
  request('/api/visits', { method: 'POST', json: meta }).then(r => r.visitId);

/** PATCH /api/visits/:id → VisitLiveMetadata (consent, projectTags, plannerNote, status: 'capturing'|'review'|'finalized'). */
export const patchVisit = (visitId, body) =>
  request(`/api/visits/${visitId}`, { method: 'PATCH', json: body });

/** POST /api/visits/:id/transcript (replaces transcript and enqueues extract_transcript). */
export const postTranscript = (visitId, transcript) =>
  request(`/api/visits/${visitId}/transcript`, { method: 'POST', json: transcript });

/** POST /api/visits/:id/transcript/segments (incremental transcript chunk append). */
export const postTranscriptSegments = (visitId, chunk) =>
  request(`/api/visits/${visitId}/transcript/segments`, { method: 'POST', json: chunk });

/** Filename the backend stores for a prototype photo key. */
export const photoFile = key => PHOTOS[key]?.file || (key + '.jpg');

/** POST /api/visits/:id/photos?autoRename=true (multipart field "photos", returns quickCheck per photo). */
export async function postPhotos(visitId, keys) {
  const form = new FormData();
  for (const key of keys) {
    const ph = PHOTOS[key];
    if (ph?.rawFile instanceof Blob) {
      form.append('photos', ph.rawFile, photoFile(key));
    } else {
      const res = await fetch(ph.img);
      if (!res.ok) throw new ApiError(res.status, { error: 'photo_not_found' });
      form.append('photos', new File([await res.blob()], photoFile(key), { type: 'image/jpeg' }));
    }
  }
  return request(`/api/visits/${visitId}/photos?autoRename=true`, { method: 'POST', body: form });
}

/** Fetch a backend-stored photo (e.g. uploaded via homeowner magic link) as a blob URL using authHeaders. */
export async function fetchVisitPhotoBlobUrl(visitId, filename) {
  const res = await fetch(
    `${API?.base || ''}/api/visits/${encodeURIComponent(visitId)}/photos/${encodeURIComponent(filename)}/file`,
    { headers: authHeaders() },
  );
  if (!res.ok) return null;
  return URL.createObjectURL(await res.blob());
}

/** PATCH /api/visits/:id/items/:itemId (ItemOverrideRequest) → SiteVisitCopilotResponse */
export const patchItem = (visitId, itemId, body) =>
  request(`/api/visits/${visitId}/items/${encodeURIComponent(itemId)}`, { method: 'PATCH', json: body });

/** POST /api/visits/:id/flags/:flagId/resolve → SiteVisitCopilotResponse */
export const resolveVisitFlag = (visitId, flagId, note) =>
  request(`/api/visits/${visitId}/flags/${encodeURIComponent(flagId)}/resolve`, { method: 'POST', json: note ? { note } : {} });

/** GET /api/visits/:id → SiteVisitCopilotResponse */
export const getVisit = visitId => request(`/api/visits/${visitId}`);

/** POST /api/visits/:id/voice-notes — supports BOTH multipart WAV audio AND JSON transcriptText! */
export function postVoiceNote(visitId, audioOrText, language = 'en', transcriptText = '') {
  if (typeof audioOrText === 'string') {
    return request(`/api/visits/${visitId}/voice-notes`, {
      method: 'POST',
      json: { filename: 'voice_note.wav', transcriptText: audioOrText },
    });
  }
  const form = new FormData();
  form.append('audio', audioOrText, audioOrText.name || 'voice.wav');
  if (language) form.append('language', language);
  if (transcriptText) form.append('transcriptText', transcriptText);
  return request(`/api/visits/${visitId}/voice-notes`, { method: 'POST', body: form });
}

/** POST /api/visits/:id/messages — follow-up email, SMS, WhatsApp, or text note (`EXTRACT_MESSAGE` job). */
export const postVisitMessage = (visitId, { sourceType = 'email', from, subject, body }) =>
  request(`/api/visits/${visitId}/messages`, {
    method: 'POST',
    json: { sourceType, from, sender: from, subject, body },
  });

/** POST /api/visits/:id/upload-links — creates `/public/upload/<token>` magic link + optional Vonage SMS. */
export const createUploadLink = (visitId, { requestedInfo, toPhoneNumber, maxFiles = 5 } = {}) => {
  const payload = { maxFiles };
  if (requestedInfo) payload.requestedInfo = String(requestedInfo).slice(0, 390);
  if (toPhoneNumber && /\d{7,}/.test(toPhoneNumber.replace(/\D/g, ''))) payload.toPhoneNumber = toPhoneNumber;
  if (typeof location !== 'undefined' && /^https?:\/\//i.test(location.origin)) payload.baseUrl = location.origin;
  return request(`/api/visits/${visitId}/upload-links`, { method: 'POST', json: payload });
};

/** POST /api/visits/:id/signatures — persists PNG/SVG data-URI signatures for User/Customer Signature items. */
export const postSignatures = (visitId, signatures) =>
  request(`/api/visits/${visitId}/signatures`, { method: 'POST', json: { signatures } });

/** GET /api/visits/:id/export?format=json|markdown — full audit & EUR risk handoff export. */
export async function getVisitExport(visitId, format = 'json') {
  const res = await fetch(
    `${API?.base || ''}/api/visits/${encodeURIComponent(visitId)}/export?format=${encodeURIComponent(format)}`,
    { headers: authHeaders() },
  );
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  return format === 'markdown' ? res.text() : res.json();
}

/** Decode a browser recording and resample it to mono 16 kHz PCM WAV (compatible with Node & Python STT backends). */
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

/** Speak summary via Python `/api/visits/:id/speak` or Node `/api/integrations/gradium/synthesize`, falling back cleanly. */
export async function getSpeech(visitId, language = 'en', fallbackText = '') {
  const res = await fetch(
    `${API?.base || ''}/api/visits/${encodeURIComponent(visitId)}/speak?language=${encodeURIComponent(language)}`,
    { headers: authHeaders() },
  );
  if (res.ok) {
    if ((res.headers.get('content-type') || '').startsWith('audio/')) {
      return { audio: await res.blob() };
    }
    return res.json();
  }
  if (fallbackText) {
    const tts = await request('/api/integrations/gradium/synthesize', {
      method: 'POST',
      json: { text: fallbackText, speaker: 'consultant' },
    }).catch(() => null);
    if (tts?.base64Audio && tts.provider === 'gradium') {
      const bin = atob(tts.base64Audio);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { audio: new Blob([bytes], { type: tts.mimeType || 'audio/wav' }) };
    }
  }
  return { text: fallbackText };
}
