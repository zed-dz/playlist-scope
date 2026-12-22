// Vercel function: /api/engine-cloud. The phone asks for a full engine when the PC is off.
//   GET                      -> the free GPU and the cloud engine { gpu: true|false, sandbox: {status, url, spent, cap} }
//   POST {action:"start", gpu} -> wake the Vercel Sandbox engine, answers its URL when it is ready
//   POST {action:"keepalive"} / {action:"stop"}
// Only the owner can call it: Authorization: Bearer <PS_ACCESS_TOKEN> (the same secret the engine checks).
import { timingSafeEqual } from 'node:crypto';
import { start, stop, keepAlive, status } from './_lib/sandbox-engine.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-ps-client',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

function owner(req) {
  const want = process.env.PS_ACCESS_TOKEN || '';
  const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!want || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

async function run(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (!owner(req)) return json({ error: 'not allowed' }, 401);
  const token = process.env.PS_ACCESS_TOKEN;
  try {
    if (req.method === 'GET') {
      return json({ gpu: !!(process.env.HF_TOKEN && process.env.FAHM_HF_SPACE), sandbox: await status() });
    }
    const body = await req.json().catch(() => ({}));
    if (body.action === 'start') return json(await start({ token, minutes: Math.min(240, Number(body.minutes) || 60), waitSec: 240, cpus: body.gpu ? 4 : 8 }));
    if (body.action === 'keepalive') return json(await keepAlive(Math.min(120, Number(body.minutes) || 30)));
    if (body.action === 'stop') return json(await stop());
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    return json({ error: String(e?.message || e).slice(0, 300) }, e?.status === 402 ? 402 : 502);
  }
}

export const GET = run;
export const POST = run;
export const OPTIONS = run;
