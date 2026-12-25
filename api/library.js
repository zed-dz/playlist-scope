// Vercel function: /api/library. The books, for the app on the phone and on the PC (lib: _lib/books.js).
// The Qaf key stays here, on the server. Only the read-only questions in TOOLS are answered.
import { guard } from './_lib/guard.js';
import { TOOLS } from './_lib/books.js';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const say = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

export async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  let b = null;
  try { b = await req.json(); } catch { /* not JSON */ }
  const f = b && Object.hasOwn(TOOLS, b.tool) ? TOOLS[b.tool] : null;
  if (!f || JSON.stringify(b).length > 6000) return say(400, { error: 'Not a library question.' });
  try {
    const out = await f(b);
    return out ? say(200, out) : say(400, { error: 'Not a library question.' });
  } catch { return say(502, { error: 'The library did not answer.' }); }
}

const run = (req) => guard(req, { bucket: 'library', limit: 400 }) || handle(req);
export const POST = run;
export const OPTIONS = run;
