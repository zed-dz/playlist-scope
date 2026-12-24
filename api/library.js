// Vercel function: /api/library. The phone has no PC to ask the Dalail library for it, and Dalail refuses
// calls that come from a web page. This passes on the four read-only tools the lesson pack uses, nothing else.
import { guard } from './_lib/guard.js';

const DALAIL = 'https://mcp.dalail.ai/mcp';
const TOOLS = new Set(['search_text', 'get_page', 'study_ayah', 'study_hadith']);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const say = (status, body, extra = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...extra } });

export async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  let b = null;
  try { b = await req.json(); } catch { /* not JSON */ }
  const p = b?.params;
  if (b?.method !== 'tools/call' || !TOOLS.has(p?.name) || typeof p.arguments !== 'object' || JSON.stringify(p.arguments).length > 4000) return say(400, { error: 'Not a library question.' });
  try {
    const r = await fetch(DALAIL, {
      method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: p.name, arguments: p.arguments } }),
    });
    return say(r.ok ? 200 : 502, await r.text());
  } catch { return say(502, { error: 'The library did not answer.' }); }
}

const run = (req) => guard(req, { bucket: 'library', limit: 400 }) || handle(req);
export const POST = run;
export const OPTIONS = run;
