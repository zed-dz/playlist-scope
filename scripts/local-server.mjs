// Run the whole app on your PC: the built site (dist/) plus the api/ functions.
// From a home connection YouTube serves captions, so the free reader works
// here even when the hosted site is blocked.
//
//   npm run build && npm run local        -> http://localhost:4180
//
// Env: PORT (default 4180). Keys for /api/claude, /api/transcript etc. are read
// from the environment, same names as on Vercel.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const port = +process.env.PORT || 4180;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain',
};

async function callApi(name, req, res, url) {
  const file = path.join(root, 'api', `${name}.js`);
  try { await stat(file); } catch { res.writeHead(404).end('no such api'); return; }
  const mod = await import(pathToFileURL(file).href);
  const fn = mod[req.method] || mod.GET;
  if (!fn) { res.writeHead(405).end(); return; }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
  const out = await fn(new Request(url, { method: req.method, headers, body }));
  res.writeHead(out.status, Object.fromEntries(out.headers));
  res.end(Buffer.from(await out.arrayBuffer()));
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    const api = url.pathname.match(/^\/api\/([a-z0-9-]+)\/?$/);
    if (api) return await callApi(api[1], req, res, url);
    const share = url.pathname.match(/^\/v\/([a-z0-9]+)$/);
    if (share) { url.pathname = '/api/v'; url.searchParams.set('id', share[1]); return await callApi('v', req, res, url); }
    let file = path.join(dist, decodeURIComponent(url.pathname));
    if (!file.startsWith(dist)) { res.writeHead(403).end(); return; }
    let s = await stat(file).catch(() => null);
    if (!s || s.isDirectory()) file = path.join(dist, 'index.html');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Server error: ' + (e.message || e));
  }
}).listen(port, () => console.log(`Playlist Scope on http://localhost:${port}`));
