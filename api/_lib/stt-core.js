// Cloud speech-to-text for the phone when the PC is off (web Request -> Response).
// Client: src/lib/cloudStt.js. A Vercel function takes at most ~4.5 MB per
// request and lectures are 10-300 MB, so audio reaches this function in pieces.
//
// 1. Raw audio, one clip or one piece <= 4.4 MB  (POST ?op=piece|raw|groq,
//    body = bytes, ?mime=&name=&lang=&engine=auto|groq|gemini)
//    -> Groq Whisper (exact timestamps) for formats Groq takes, else / on
//       failure Gemini inline. The phone cuts m4a/mp4 into AAC (ADTS) pieces and
//       mp3 at frame boundaries, with no re-encoding, so pieces have exact times.
//    Measured 2026-12-17 on a 23.7 min Arabic lesson: whole-file Gemini drifts
//    and loops (times past the end, repeated passages, 30% of words missing);
//    7-min pieces give the full text every time.
// 2. Big files the phone cannot cut (ogg, webm, ...): Gemini File API.
//    op:'start'      opens a resumable upload with the server's key and returns
//                    only the upload URL (an upload_id, never the key). Google
//                    allows the app's origins by CORS, so the phone sends 8 MiB
//                    chunks straight to Google.
//    op:'finish'     Google's reply to the last chunk has no CORS header, so the
//                    phone asks here; a 'query' on the upload URL returns the file.
//    op:'transcribe' audio: whole file, short answers, then "continue after
//                    these words" (best effort; Gemini cannot clip audio:
//                    "video_metadata is not supported for non-video MIME type").
//                    video: exact 10-min windows with videoMetadata offsets.
//    op:'youtube'    a public YouTube video by its link: Google reads it itself (its own
//                    documented feature: public videos only, 8 h a day free), 10-min windows.
//    op:'delete'     removes the file (Gemini also deletes it after 48 h).
// 3. JSON {url}: Groq fetches a public https URL itself (<= 25 MB on the free tier).
//
// Keys: GEMINI_API_KEY, GEMINI_API_KEY_2..9, GEMINI_API_KEY_OLD and the same for
// GROQ_API_KEY (as in claude-proxy.js). Nothing else is needed.

import { ear, earReady, earWhy, isOwner } from './ear.js';

const GEM = 'https://generativelanguage.googleapis.com';
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GEM_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
const GROQ_MODELS = ['whisper-large-v3', 'whisper-large-v3-turbo'];
const WINDOW = 600;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function envGet(name) { try { return globalThis.process?.env?.[name] || null; } catch { return null; } }
function keysFor(prefix) {
  const names = [prefix, ...Array.from({ length: 8 }, (_, i) => `${prefix}_${i + 2}`), `${prefix}_OLD`];
  const out = [];
  for (const n of names) { const v = envGet(n); if (v && !out.includes(v)) out.push(v); }
  return out;
}
const geminiKeys = () => keysFor('GEMINI_API_KEY').filter(k => k.startsWith('AIza') || k.startsWith('AQ.'));
const groqKeys = () => keysFor('GROQ_API_KEY');

// "1:02:03" | "02:03" | "123.4" | 123 -> seconds
export function toSec(v) {
  if (typeof v === 'number') return v;
  const s = String(v || '').trim().replace(/[^\d:.]/g, '');
  if (!s) return 0;
  const p = s.split(':').map(Number);
  return p.reduce((a, n) => a * 60 + (Number.isFinite(n) ? n : 0), 0);
}
export function langOf(text) {
  const ar = (text.match(/[؀-ۿ]/g) || []).length;
  const lat = (text.match(/[A-Za-z]/g) || []).length;
  if (ar > lat) return 'ar';
  if (!lat) return 'auto';
  const t = ` ${text.toLowerCase()} `;
  const fr = (t.match(/[éèêàçùœ]| (le|la|les|des|est|une|qui|que|pas|nous|vous|dans) /g) || []).length;
  const en = (t.match(/ (the|and|is|are|of|to|that|this|with|you) /g) || []).length;
  return fr > en ? 'fr' : 'en';
}

// ------------------------------------------------------------------ Gemini
async function startUpload({ name, mime, size }) {
  const keys = geminiKeys();
  if (!keys.length) return json({ error: 'Cloud listening is not set up (no GEMINI_API_KEY).' }, 503);
  let last = '';
  for (let k = 0; k < keys.length; k++) {
    const r = await fetch(`${GEM}/upload/v1beta/files`, {
      method: 'POST',
      headers: {
        'x-goog-api-key': keys[k], 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(size), 'X-Goog-Upload-Header-Content-Type': mime || 'application/octet-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: String(name || 'audio').slice(0, 120) } }),
    }).catch(e => ({ ok: false, status: 0, text: async () => e.message, headers: new Headers() }));
    const url = r.headers.get('x-goog-upload-url');
    if (r.ok && url) {
      return json({ upload: url, k, granularity: Number(r.headers.get('x-goog-upload-chunk-granularity')) || 8388608 });
    }
    last = `${r.status} ${(await r.text()).slice(0, 160)}`;
  }
  return json({ error: `Could not start the upload (${last}).` }, 502);
}

// Google's reply to the last chunk ("upload, finalize") carries no CORS header,
// so the browser cannot read it although the upload worked. The phone then asks
// here: a 'query' on the upload URL returns the finished file (no key needed).
async function finishUpload({ upload }) {
  let u;
  try { u = new URL(String(upload)); } catch { return json({ error: 'Bad upload URL.' }, 400); }
  if (u.protocol !== 'https:' || u.hostname !== 'generativelanguage.googleapis.com' || !u.pathname.startsWith('/upload/') || !u.searchParams.get('upload_id')) {
    return json({ error: 'Bad upload URL.' }, 400);
  }
  const r = await fetch(u, { method: 'POST', headers: { 'X-Goog-Upload-Command': 'query' } });
  const status = r.headers.get('x-goog-upload-status') || '';
  const received = Number(r.headers.get('x-goog-upload-size-received')) || 0;
  const t = await r.text();
  if (status === 'final') {
    try { const f = JSON.parse(t).file; return json({ file: { name: f.name, uri: f.uri, mimeType: f.mimeType, sizeBytes: Number(f.sizeBytes) || 0 } }); }
    catch { return json({ error: 'Upload finished but the file is unknown.' }, 502); }
  }
  return json({ pending: true, status, received }, r.ok ? 200 : 502);
}

async function waitActive(key, file, deadline) {
  for (;;) {
    const r = await fetch(`${GEM}/v1beta/${file}`, { headers: { 'x-goog-api-key': key } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j?.error?.message || `File check failed (${r.status}).`), { status: r.status });
    if (j.state === 'ACTIVE') return j;
    if (j.state === 'FAILED') throw new Error('Google could not read this file.');
    if (Date.now() > deadline) throw Object.assign(new Error('The file is still being prepared. Try again in a minute.'), { status: 425 });
    await new Promise(r2 => setTimeout(r2, 2500));
  }
}

const SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: { start: { type: 'STRING' }, text: { type: 'STRING' }, end: { type: 'STRING' } },
    required: ['start', 'text', 'end'],
    propertyOrdering: ['start', 'text', 'end'], // else keys come alphabetically (end first), which derails long answers
  },
};

function prompt(lang, { from, to, clipped, after }) {
  const lng = lang === 'ar' ? 'The speech is mostly Arabic (often classical/Islamic lessons). Write Arabic in Arabic script with no translation.'
    : lang === 'en' ? 'The speech is mostly English.' : 'Write each language in its own script, with no translation.';
  return [
    'Transcribe the speech in this recording word for word (a verbatim transcript, تفريغ).',
    lng,
    'Keep Quran verses, hadith and quotes exactly as spoken. Do not summarise, skip, or add anything.',
    'Split into segments of one or two sentences (about 5-20 seconds each).',
    'Return a JSON array of {"start","end","text"}; start and end are timestamps "MM:SS" (or "H:MM:SS") from the start of the whole recording.',
    'If there is no speech, return [].',
    clipped ? `Only the part from ${fmt(from)} to ${fmt(to)} is given.` : '',
    after ? `An earlier answer already transcribed the recording up to about ${fmt(after.time)}. Its last words were: «${after.text}». Continue right after those words and go on to the end of the recording. Do not repeat anything before those words. If nothing is said after them, return [].` : '',
  ].filter(Boolean).join(' ');
}
const fmt = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h ? h + ':' : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(x).padStart(2, '0')}`; };

async function transcribeWindow({ file, youtube, k = 0, mime, from = 0, to, lang = 'auto', video, after, duration }) {
  const keys = geminiKeys();
  if (youtube) {
    if (!keys.length) return json({ error: 'Cloud listening is not set up (no GEMINI_API_KEY).' }, 503);
    return askWindow({ keys, uri: `https://www.youtube.com/watch?v=${youtube}`, isVideo: true, from, to, lang, after, duration });
  }
  const key = keys[k];
  if (!key) return json({ error: 'Unknown key slot. Start the upload again.' }, 400);
  if (!/^files\/[\w-]+$/.test(String(file || ''))) return json({ error: 'Bad file id.' }, 400);
  const started = Date.now();
  let meta;
  try { meta = await waitActive(key, file, started + 90_000); }
  catch (e) { return json({ error: e.message }, e.status === 404 || e.status === 403 ? 410 : (e.status || 502)); }
  const isVideo = video ?? /^video\//.test(meta.mimeType || mime || '');
  return askWindow({ keys: [key], uri: meta.uri, mime: meta.mimeType || mime, isVideo, from, to, lang, after, duration });
}

async function askWindow({ keys, uri, mime, isVideo, from, to, lang, after, duration }) {
  const part = { fileData: { ...(mime ? { mimeType: mime } : {}), fileUri: uri } };
  // Gemini clips only video with videoMetadata (audio: "not supported", and an
  // m4a declared as video/mp4 fails to process). Audio is read whole; when the
  // answer is cut off (MAX_TOKENS) the caller continues after the last words.
  const clip = to && isVideo ? { startOffset: `${Math.floor(from)}s`, endOffset: `${Math.ceil(to)}s` } : null;
  if (clip) part.videoMetadata = clip;
  const body = {
    contents: [{ role: 'user', parts: [part, { text: prompt(lang, { from, to, clipped: !!clip, after }) }] }],
    generationConfig: {
      ...(envGet('STT_TEMP') ? { temperature: Number(envGet('STT_TEMP')) } : {}),
      responseMimeType: 'application/json', responseSchema: SCHEMA,
      // Short answers: long generations over long audio drift and loop. The caller
      // continues after the last words until the recording is done.
      maxOutputTokens: Number(envGet('STT_MAX_OUT')) || 4000,
      ...(isVideo ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}),
    },
  };
  let last = '', status = 502;
  for (const model of GEM_MODELS) for (const key of keys) {
    const b = { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: { thinkingBudget: 0 } } };
    const r = await fetch(`${GEM}/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify(b),
    }).catch(e => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      last = j?.error?.message || `HTTP ${r.status}`; status = r.status || 502;
      // Past the end of the file: the caller stops asking for more windows.
      if (r.status === 400 && /offset|duration|exceed|beyond/i.test(last)) return json({ segments: [], text: '', from, to, end: true });
      if (r.status === 400 && !/API key|location/i.test(last)) return json({ error: `Cloud listening failed: ${last}` }, 400);
      continue; // next key, 429 / 5xx: try the lighter model
    }
    const raw = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
    let arr = [];
    try { arr = JSON.parse(raw); } catch { arr = salvage(raw); }
    let segs = (Array.isArray(arr) ? arr : []).map(s => ({ start: toSec(s.start), end: toSec(s.end), text: String(s.text || '').trim() }))
      .filter(s => s.text);
    // Gemini answers in clip time or in file time depending on the request; make it file time.
    if (clip && from > 0 && segs.length) {
      const span = to - from;
      const relative = segs[0].start < from - 5 && segs.every(s => s.end <= span + 15);
      if (relative) segs = segs.map(s => ({ ...s, start: s.start + from, end: s.end + from }));
    }
    segs = segs.map(s => ({ ...s, end: Math.max(s.end, s.start) }));
    let truncated = j.candidates?.[0]?.finishReason === 'MAX_TOKENS';
    if (truncated && segs.length > 1) segs.pop(); // the last one may be cut mid-sentence
    const clean = cleanSegments(segs, { duration, after });
    if (clean.cut) truncated = true; // stopped at a loop / jump: the caller continues from the last good line
    segs = clean.segs;
    const text = segs.map(s => s.text).join(' ');
    return json({ segments: segs, text, from, to: clip ? to : null, model, lang: langOf(text), truncated });
  }
  return json({ error: `Cloud listening failed: ${last}` }, status === 429 ? 429 : 502);
}

// Long audio can make the model drift: timestamps written into the text, the
// same lines again and again, time running backwards or past the end. Keep the
// good start and cut at the first sign of that.
const TS_PREFIX = /^\s*[\[(]?\d{1,2}:\d{2}(?::\d{2})?[\])]?\s*[-–—:.]?\s*/;
const normText = (t) => String(t).replace(/[\s،,.؟?!:«»"'ـ]+/g, ' ').trim();
export function cleanSegments(segs, { duration, after } = {}) {
  const out = [];
  const count = new Map();
  const keys = [];
  let cut = '';
  for (const s0 of segs) {
    const text = s0.text.replace(TS_PREFIX, '').trim();
    if (!text || /^[\d:.\s]+$/.test(text)) { if (out.length > 3 || s0.start > 5) { cut = 'timestamps as text'; break; } continue; }
    const s = { ...s0, text };
    const key = normText(text);
    const prev = out.at(-1);
    if (duration && s.start > duration + 10) { cut = 'past the end'; break; }
    if (prev && s.start < prev.start - 30) { cut = 'time ran backwards'; break; }
    // A loop: the same line a 3rd time, or the last 3 lines repeating an earlier run.
    // (Lecturers repeat phrases, so one repeat alone is normal.)
    const n = (count.get(key) || 0) + 1;
    if (key.length >= 10 && n >= 3) { cut = 'loop'; break; }
    if (keys.length >= 6) {
      const run = [keys.at(-2), keys.at(-1), key].join('|');
      for (let i = 0; i + 2 < keys.length - 2; i++) if ([keys[i], keys[i + 1], keys[i + 2]].join('|') === run) { cut = 'loop'; break; }
      if (cut) { out.splice(-2, 2); break; }
    }
    if (after && !out.length && s.start < (after.time || 0) - 60) { const d = s.end - s.start; s.start = after.time; s.end = after.time + Math.max(0, d); } // anchor drift on the first line
    count.set(key, n);
    keys.push(key);
    out.push(s);
  }
  return { segs: out, cut };
}

// A cut-off JSON array (MAX_TOKENS): keep the complete objects.
function salvage(raw) {
  const out = [];
  for (const m of String(raw).matchAll(/\{[^{}]*\}/g)) { try { out.push(JSON.parse(m[0])); } catch { /* skip */ } }
  return out;
}

async function deleteFile({ file, k = 0 }) {
  const key = geminiKeys()[k];
  if (key && /^files\/[\w-]+$/.test(String(file || ''))) {
    await fetch(`${GEM}/v1beta/${file}`, { method: 'DELETE', headers: { 'x-goog-api-key': key } }).catch(() => {});
  }
  return json({ ok: true });
}

// ------------------------------------------------------------------ Groq
// On music or silence Whisper makes up a line ("Thank you.", "you"). It then says itself: probably no speech.
const madeUp = (s) => s.no_speech_prob > 0.4 && s.avg_logprob < -0.35;
function sureness(segs = []) {
  const len = (s) => Math.max(0.1, s.end - s.start);
  const all = segs.reduce((n, s) => n + len(s), 0);
  return all ? segs.reduce((n, s) => n + (s.avg_logprob ?? 0) * len(s), 0) / all : 0;
}
// -> { ok: true, data } | { ok: false, status, error }
// Whisper large sometimes takes accented English for Arabic and writes a translation, not the words.
// It is unsure of itself then (score under -0.45; real lessons score -0.06 to -0.23). So a second model names
// the language, and the surer answer wins.
async function groq(build) {
  const first = await groqOnce(build, GROQ_MODELS);
  if (!first.ok || build().get('language') || !first.data.segments.length || first.data.score >= -0.45) return first;
  const second = await groqOnce(build, GROQ_MODELS.slice(1));
  if (!second.ok || second.data.lang === first.data.lang || second.data.score < first.data.score + 0.2) return first;
  const again = await groqOnce(() => { const fd = build(); if (['ar', 'en', 'fr'].includes(second.data.lang)) fd.set('language', second.data.lang); return fd; }, GROQ_MODELS.slice(0, 1));
  return again.ok && again.data.score >= second.data.score - 0.05 ? again : second;
}

async function groqOnce(build, models) {
  const keys = groqKeys();
  if (!keys.length) return { ok: false, status: 503, error: 'Groq is not set up (no GROQ_API_KEY).' };
  let last = '';
  let status = 502;
  for (const model of models) {
    for (const key of keys) {
      const fd = build();
      fd.set('model', model);
      fd.set('response_format', 'verbose_json');
      fd.set('temperature', '0');
      const r = await fetch(GROQ_URL, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd })
        .catch(e => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        const segments = (j.segments || []).filter(s => !madeUp(s)).map(s => ({ start: +s.start || 0, end: +s.end || 0, text: String(s.text || '').trim() })).filter(s => s.text);
        const text = (j.segments ? segments.map(s => s.text).join(' ') : j.text || '').trim();
        const lang = /arab/i.test(j.language || '') ? 'ar' : /engl/i.test(j.language || '') ? 'en' : /fren/i.test(j.language || '') ? 'fr' : langOf(text);
        return { ok: true, data: { segments, text, duration: +j.duration || (segments.at(-1)?.end ?? 0), lang, model, score: sureness(j.segments) } };
      }
      last = j?.error?.message || `HTTP ${r.status}`;
      status = r.status || 502;
      if (r.status === 400 || r.status === 413) return { ok: false, status: r.status, error: `Groq: ${last}` };
    }
  }
  return { ok: false, status, error: `Groq: ${last}` };
}

// ------------------------------------------------------------------ Gemini, inline (one short piece)
// The phone cuts long audio into pieces (cloudStt.js); each piece comes here.
// Inline data is not tied to one key's project, so every key can be tried.
async function geminiInline(buf, mime, lang) {
  const keys = geminiKeys();
  if (!keys.length) return { ok: false, status: 503, error: 'Cloud listening is not set up (no GEMINI_API_KEY).' };
  const data = Buffer.from(buf).toString('base64');
  const body = (model) => ({
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data } }, { text: prompt(lang, {}) }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, maxOutputTokens: 16000, thinkingConfig: { thinkingBudget: 0 } },
  });
  let last = '';
  let status = 502;
  for (const model of GEM_MODELS) {
    for (const key of keys) {
      const r = await fetch(`${GEM}/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify(body(model)),
      }).catch(e => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        last = j?.error?.message || `HTTP ${r.status}`; status = r.status || 502;
        if (r.status === 400 && !/API key|location/i.test(last)) return { ok: false, status: 400, error: `Gemini: ${last}` };
        continue;
      }
      const raw = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      let arr = [];
      try { arr = JSON.parse(raw); } catch { arr = salvage(raw); }
      const rawSegs = (Array.isArray(arr) ? arr : []).map(s => ({ start: toSec(s.start), end: toSec(s.end), text: String(s.text || '').trim() }))
        .filter(s => s.text).map(s => ({ ...s, end: Math.max(s.end, s.start) }));
      const { segs, cut } = cleanSegments(rawSegs);
      const text = segs.map(s => s.text).join(' ');
      return { ok: true, data: { segments: segs, text, duration: segs.at(-1)?.end || 0, lang: langOf(text), model, raw: rawSegs.length, cut: cut || undefined, finish: j.candidates?.[0]?.finishReason } };
    }
  }
  return { ok: false, status, error: `Gemini: ${last}` };
}

const send = (r) => (r.ok ? json(r.data) : json({ error: r.error }, r.status || 502));
const GROQ_TYPES = /^(audio\/(mpeg|mp3|mp4|x-m4a|m4a|ogg|opus|wav|x-wav|flac|webm)|video\/(mp4|webm))$/;

// ------------------------------------------------------------------ entry
export default async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only.' }, 405);
  const u = new URL(req.url);
  const ctype = req.headers.get('content-type') || '';
  try {
    // Raw audio (one clip or one piece, <= ~4.4 MB): Groq Whisper, else Gemini inline.
    if (/^(groq|raw|piece)$/.test(u.searchParams.get('op') || '') || /^(audio|video)\/|octet-stream/.test(ctype)) {
      const buf = await req.arrayBuffer();
      if (!buf.byteLength) return json({ error: 'Empty audio.' }, 400);
      if (buf.byteLength > 4.4 * 1024 * 1024) return json({ error: 'Too big for one request. Use the upload path.' }, 413);
      const name = (u.searchParams.get('name') || 'audio.m4a').replace(/[^\w.\-]+/g, '_').slice(-80);
      const mime = (u.searchParams.get('mime') || ctype || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      const lang = u.searchParams.get('lang');
      const engine = u.searchParams.get('engine') || 'auto'; // auto | groq | gemini
      let r = null;
      let gpu = '';   // why the free GPU did not answer (only the owner sees it)
      // The owner's phone: the free GPU first (same quality as the PC), then the services below.
      if (engine === 'auto' && isOwner(req) && earReady()) {
        r = await ear(buf, { name, mime, lang, seconds: u.searchParams.get('seconds') });
        if (r.ok) return send(r);
        gpu = r.error;
      }
      else if (engine === 'auto' && isOwner(req)) gpu = earWhy();
      if (engine !== 'gemini' && GROQ_TYPES.test(mime)) {
        r = await groq(() => {
          const fd = new FormData();
          fd.set('file', new Blob([buf], { type: mime }), name);
          if (lang === 'ar' || lang === 'en') fd.set('language', lang);
          return fd;
        });
        if (r.ok && gpu) r.data = { ...r.data, gpu };
        if (r.ok || engine === 'groq') return send(r);
      }
      return send(await geminiInline(buf, /^(audio|video)\//.test(mime) ? mime : 'audio/mp4', lang));
    }
    const b = await req.json().catch(() => ({}));
    if (b.url && !b.op) {
      if (!/^https:\/\//.test(String(b.url))) return json({ error: 'The url must be https.' }, 400);
      return send(await groq(() => { const fd = new FormData(); fd.set('url', String(b.url)); if (b.lang === 'ar' || b.lang === 'en') fd.set('language', b.lang); return fd; }));
    }
    if (b.op === 'start') {
      const size = Number(b.size);
      if (!(size > 0) || size > 2e9) return json({ error: 'Bad size (max 2 GB).' }, 400);
      return startUpload({ name: b.name, mime: b.mime, size });
    }
    if (b.op === 'transcribe') {
      const from = Math.max(0, Number(b.from) || 0);
      const to = b.to == null ? (b.video ? from + WINDOW : undefined) : Number(b.to);
      const after = b.after && b.after.text ? { time: Number(b.after.time) || 0, text: String(b.after.text).slice(-300) } : null;
      return transcribeWindow({ file: b.file, k: Number(b.k) || 0, mime: b.mime, from, to, lang: b.lang, video: b.video, after, duration: Number(b.duration) || 0 });
    }
    if (b.op === 'youtube') {
      if (!/^[\w-]{11}$/.test(String(b.id || ''))) return json({ error: 'Bad YouTube id.' }, 400);
      const from = Math.max(0, Number(b.from) || 0);
      return transcribeWindow({ youtube: b.id, from, to: Math.min(from + WINDOW, Number(b.to) || Infinity), lang: b.lang, duration: Number(b.duration) || 0 });
    }
    if (b.op === 'finish') return finishUpload({ upload: b.upload });
    if (b.op === 'delete') return deleteFile({ file: b.file, k: Number(b.k) || 0 });
    return json({ error: 'Unknown op. Use start | finish | transcribe | delete, or send {url}, or raw audio.' }, 400);
  } catch (e) {
    return json({ error: e?.message || 'Speech-to-text failed.' }, 500);
  }
}
