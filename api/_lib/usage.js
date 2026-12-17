// /api/usage: what is left of each limit the app depends on.
//   supadata  credits used / max this month (Supadata /v1/me, free to call)
//   youtube   can this server read YouTube captions for free right now?
//   ai        how many free AI keys are set up (the app moves to the next when one runs out)
//   limits    the per-minute caps of the bot guard
import { getVideo } from './youtube-free.js';

const env = (n) => globalThis.process?.env?.[n];
const AI = [
  ['Gemini', 'GEMINI_API_KEY'], ['Groq', 'GROQ_API_KEY'], ['Mistral', 'MISTRAL_API_KEY'],
  ['OpenRouter', 'OPENROUTER_API_KEY'], ['Z.ai', 'ZAI_API_KEY'], ['NVIDIA', 'NVIDIA_API_KEY'],
  ['DeepSeek', 'DEEPSEEK_API_KEY'], ['Cerebras', 'CEREBRAS_API_KEY'], ['Anthropic (paid)', 'ANTHROPIC_API_KEY'],
];
function countKeys(prefix) {
  const names = [prefix, ...Array.from({ length: 8 }, (_, i) => `${prefix}_${i + 2}`), `${prefix}_OLD`];
  return new Set(names.map(env).filter(Boolean)).size;
}

let ytCache = null;
async function youtubeStatus() {
  if (ytCache && Date.now() - ytCache.at < 10 * 60 * 1000) return ytCache.value;
  let value;
  try {
    const d = await getVideo('jNQXAC9IVRw');
    value = d.segments?.length ? { free: true, note: 'Free YouTube captions work on this server.' }
      : { free: false, note: 'YouTube blocks free captions from this server. Supadata is used instead.' };
  } catch { value = { free: false, note: 'Could not check YouTube.' }; }
  ytCache = { at: Date.now(), value };
  return value;
}

async function supadataStatus(key = env('SUPADATA_API_KEY')) {
  if (!key) return { configured: false };
  try {
    const r = await fetch('https://api.supadata.ai/v1/me', { headers: { 'x-api-key': key } });
    if (!r.ok) return { configured: true, error: r.status === 401 || r.status === 403 ? 'key not working' : r.status === 402 || r.status === 429 ? 'no reads left' : `Supadata answered ${r.status}` };
    const j = await r.json();
    const max = +j.maxCredits || 0, used = +j.usedCredits || 0;
    return { configured: true, plan: j.plan || '', max, used, left: Math.max(0, max - used) };
  } catch (e) { return { configured: true, error: String(e.message || e).slice(0, 100) }; }
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, x-user-api-key' };

export default async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const own = req.headers.get('x-user-api-key');
  const [supadata, youtube, supadata_own] = await Promise.all([
    supadataStatus(), youtubeStatus(), own && /^sd_\w+$/.test(own) ? supadataStatus(own) : null,
  ]);
  const providers = AI.map(([name, prefix]) => ({ name, keys: countKeys(prefix) })).filter(p => p.keys);
  const body = {
    at: new Date().toISOString(),
    supadata,
    supadata_own,
    // TranscriptAPI.com has no free balance check: we only say if it is set up.
    transcriptapi: { configured: !!env('TRANSCRIPTAPI_KEY') },
    youtube,
    ai: { providers, keys: providers.reduce((n, p) => n + p.keys, 0) },
    limits: { youtube_per_min: 300, supadata_per_min: 40, ai_per_min: 90, share_per_min: 10 },
  };
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS },
  });
}
