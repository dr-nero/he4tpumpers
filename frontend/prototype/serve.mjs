// Serves the built prototype in live backend mode: dist/ plus a proxy for /api to the backend,
// so the page and the API share one origin (no CORS needed).
//   node serve.mjs                 → http://localhost:5173, backend http://localhost:3000, user anna
//   BACKEND=http://host:3000 USER_ID=ben PORT=8080 node serve.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 5173);
const BACKEND = new URL(process.env.BACKEND || 'http://localhost:3000');
const USER = process.env.USER_ID || 'anna';
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.js': 'text/javascript', '.css': 'text/css' };

function proxy(req, res) {
  const up = http.request({ host: BACKEND.hostname, port: BACKEND.port || 80, path: req.url, method: req.method, headers: { ...req.headers, host: BACKEND.host } }, r => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'backend_unreachable' } })); });
  req.pipe(up);
}

function file(req, res) {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  const p = path.join(DIST, rel);
  if (!p.startsWith(DIST + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end('Not found'); return; }
  let body = fs.readFileSync(p);
  if (rel === 'index.html') {
    const cfg = `<script>window.__SVC_API__=${JSON.stringify({ base: '', user: USER })}</script>`;
    body = body.toString('utf8').replace('<head>', () => '<head>' + cfg);
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}

http.createServer((req, res) => (req.url.startsWith('/api/') ? proxy(req, res) : file(req, res)))
  .listen(PORT, () => console.log(`Prototype (live mode) on http://localhost:${PORT} → backend ${BACKEND.origin} as "${USER}"`));
