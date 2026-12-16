// Bot guard for the public endpoints. Two simple checks:
//   1. The call must come from the app's own pages (Origin or Referer), so
//      crawlers and other sites cannot spend our free quotas.
//      A request with the MCP token (Authorization: Bearer PS_MCP_TOKEN) passes.
//   2. A per-IP limit per minute. It lives in the function's memory, so it is
//      per instance: good enough to stop a loop, not a hard global cap.

const ALLOWED = [
  /^https:\/\/playlist-scope\.vercel\.app$/,
  /^https:\/\/playlist-scope-[a-z0-9-]+\.vercel\.app$/,
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https:\/\/appassets\.androidplatform\.net$/, // the phone app's bundled offline shell
];
const hits = new Map();

const deny = (status, error, extra = {}) => new Response(JSON.stringify({ error }), {
  status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', ...extra },
});

export function hasToken(req) {
  const token = globalThis.process?.env?.PS_MCP_TOKEN;
  return !!token && (req.headers.get('authorization') || '') === `Bearer ${token}`;
}

export function originOk(req) {
  let origin = req.headers.get('origin') || '';
  if (!origin) { try { origin = new URL(req.headers.get('referer') || '').origin; } catch { origin = ''; } }
  return ALLOWED.some(r => r.test(origin));
}

export function rateOk(req, bucket, limit, windowMs = 60_000) {
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'local';
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= limit) return false;
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) hits.clear();
  return true;
}

// Returns a Response to send back when the call is refused, else null.
export function guard(req, { bucket, limit = 60 } = {}) {
  if (req.method === 'OPTIONS') return null;
  if (hasToken(req)) return null;
  if (!originOk(req)) return deny(403, 'This endpoint only answers the Playlist Scope app.');
  if (!rateOk(req, bucket || 'api', limit)) return deny(429, 'Too many requests. Wait a minute.', { 'Retry-After': '60' });
  return null;
}
