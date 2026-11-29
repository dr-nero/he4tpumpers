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
    super(`API ${status}${body?.error ? ': ' + (body.error.code || body.error) : ''}`);
    this.status = status;
    this.body = body;
  }
}

async function request(path, { method = 'GET', json, body } = {}) {
  let token = '';
  try {
    token = typeof localStorage !== 'undefined' ? localStorage.getItem('sessionToken') || '' : '';
  } catch {
    token = '';
  }
  const headers = token ? { authorization: 'Bearer ' + token } : { 'x-user-id': API.user };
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
