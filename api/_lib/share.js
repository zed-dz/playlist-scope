// Share pages: a transcript saved to Vercel Blob and shown at /v/<id>.
// Needs BLOB_READ_WRITE_TOKEN (set by Vercel when the Blob store is linked).
import { put, head } from '@vercel/blob';

export const SHARE_ID = /^[a-z0-9]{10}$/;
const MAX_BYTES = 3_000_000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function newId() {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, b => abc[b % abc.length]).join('');
}

const clip = (s, n) => String(s ?? '').slice(0, n);

export async function getShared(id) {
  if (!SHARE_ID.test(id || '')) return null;
  try {
    const meta = await head(`share/${id}.json`);
    const r = await fetch(meta.url);
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

export default async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!globalThis.process?.env?.BLOB_READ_WRITE_TOKEN) return json({ error: 'Sharing is not set up on this server.' }, 503);
  const raw = await req.text();
  if (raw.length > MAX_BYTES) return json({ error: 'This transcript is too big to share (3 MB max).' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Body must be JSON' }, 400); }
  const v = body.video || {};
  const t = body.transcript || {};
  const segments = Array.isArray(t.segments) ? t.segments.slice(0, 20000).map(s => ({
    start: +(+s.start || 0).toFixed(2), text: clip(s.text, 2000),
  })).filter(s => s.text) : [];
  const text = segments.length ? '' : clip(t.text, MAX_BYTES);
  if (!segments.length && !text) return json({ error: 'Nothing to share: the transcript is empty.' }, 400);
  const doc = {
    v: 1,
    created: new Date().toISOString(),
    video: {
      id: clip(v.id, 64), title: clip(v.title, 300), uploader: clip(v.uploader, 200),
      url: /^https?:\/\//.test(v.url || '') ? clip(v.url, 500) : '',
      duration_hms: clip(v.duration_hms, 20),
    },
    transcript: { lang: clip(t.lang, 12), source: clip(t.source, 40), segments, text },
  };
  const id = newId();
  await put(`share/${id}.json`, JSON.stringify(doc), {
    access: 'public', addRandomSuffix: false, contentType: 'application/json',
  });
  const origin = new URL(req.url).origin;
  return json({ ok: true, id, url: `${origin}/v/${id}` });
}
