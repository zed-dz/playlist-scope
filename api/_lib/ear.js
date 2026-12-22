// The owner's free cloud GPU (a private Hugging Face ZeroGPU Space, cloud/hf_space) for the phone
// when no engine is on: the same Whisper turbo and the same missed-sentence check as the PC.
// Recited Quran, 2026-12-22: 4.6% wrong words here, 9.8% with Groq.
// Free: the account has no card. It gets 5 GPU minutes a day; after that the caller uses Groq/Gemini.
// Only the owner's phone may spend those minutes (Authorization: Bearer <PS_ACCESS_TOKEN>).
import { timingSafeEqual } from 'node:crypto';

const PROMPT = { ar: 'مرحبًا بكم. هذا نص عربي مكتوب بعلامات ترقيم صحيحة، ونقاط، وفواصل.' };
let offUntil = 0;
let lastErr = '';
let host = '';

const env = (k) => globalThis.process?.env?.[k] || '';
export function isOwner(req) {
  const want = env('PS_ACCESS_TOKEN');
  const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return !!want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
export const earReady = () => !!(env('HF_TOKEN') && env('FAHM_HF_SPACE') && env('FAHM_EAR_KEY')) && Date.now() >= offUntil;

export const earWhy = () => (Date.now() < offUntil ? `Free GPU: resting ${Math.ceil((offUntil - Date.now()) / 1000)} s after: ${lastErr}` : 'Free GPU: not set up');

// "Try again in 5:12:33" -> ms
export function quotaWait(msg) {
  const m = /in\s+(?:(\d+)\s+days?,\s*)?(\d+):(\d\d):(\d\d)/.exec(msg || '');
  return m ? Math.max(60, (+m[1] || 0) * 86400 + +m[2] * 3600 + +m[3] * 60 + +m[4]) * 1000 : 3600e3;
}

async function wake(auth, until) {
  let asked = false;
  for (;;) {
    const r = await fetch(`https://huggingface.co/api/spaces/${env('FAHM_HF_SPACE')}`, { headers: auth, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`Hugging Face ${r.status}`);
    const j = await r.json();
    const stage = j.runtime?.stage || '';
    if (/^RUNNING/.test(stage) && stage !== 'RUNNING_APP_STARTING' && j.host) return j.host.replace(/\/$/, '');
    if (/ERROR/.test(stage)) throw new Error(stage);
    if (Date.now() > until) throw new Error('still asleep');
    if (j.host && !asked) { asked = true; await fetch(j.host, { headers: auth, signal: AbortSignal.timeout(15000) }).catch(() => {}); }
    await new Promise(res => setTimeout(res, 4000));
  }
}

// One piece of audio -> { ok, data:{segments,text,duration,lang,model} } | { ok:false, error }
export async function ear(buf, { name, mime, lang, seconds }) {
  const auth = { Authorization: `Bearer ${env('HF_TOKEN')}` };
  try {
    host ||= await wake(auth, Date.now() + 100e3);
    const known = lang === 'ar' || lang === 'en' || lang === 'fr' ? lang : '';
    let m;
    for (let t = 0; t < 2; t++) {   // `null` = no free machine at Hugging Face for 60 s: try once more
      // (the Space deletes the sound after each try, so it is sent again)
      const fd = new FormData();
      fd.set('files', new Blob([buf], { type: mime }), name);
      const up = await fetch(`${host}/gradio_api/upload`, { method: 'POST', headers: auth, body: fd, signal: AbortSignal.timeout(60000) });
      if (!up.ok) throw new Error(`upload ${up.status}`);
      const [path] = await up.json();
      const call = await fetch(`${host}/gradio_api/call/transcribe`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ data: [{ path, meta: { _type: 'gradio.FileData' } }, known, PROMPT[known] || '', Number(seconds) || 600, env('FAHM_EAR_KEY')] }),
      });
      if (!call.ok) throw new Error(`call ${call.status}`);
      const { event_id: id } = await call.json();
      const res = await fetch(`${host}/gradio_api/call/transcribe/${id}`, { headers: auth, signal: AbortSignal.timeout(150000) });
      const text = await res.text();
      m = /event: (complete|error)\r?\ndata: (.*)/.exec(text);
      if (!m) throw new Error('no answer');
      if (m[1] !== 'error' || !/^(null)?$/.test(m[2].trim())) break;
    }
    if (m[1] === 'error') {
      if (/quota/i.test(m[2])) offUntil = Date.now() + quotaWait(m[2]);
      throw new Error(m[2].slice(0, 160));
    }
    const j = JSON.parse(JSON.parse(m[2])[0]);
    const segments = (j.lines || []).map(s => ({ start: s.start, end: s.end, text: s.text }));
    return { ok: true, data: { segments, text: segments.map(s => s.text).join(' '), duration: j.duration || 0, lang: j.lang || 'auto', model: 'free-gpu whisper turbo' } };
  } catch (e) {
    host = '';
    lastErr = e?.message || String(e);
    if (offUntil < Date.now()) offUntil = Date.now() + 60e3;  // do not make every piece wait again
    return { ok: false, status: 502, error: `Free GPU: ${e?.message || e}` };
  }
}
