// Cloud speech-to-text for the phone when the PC is off. Server: api/stt.js.
//
//   cloudTranscribe({ path | blob, name, mime, duration?, lang? }, onProgress)
//     -> { segments: [{ start, end, text }], text, duration, lang }
//   onProgress(fraction 0..1, label)
//
// Small clips (<= 3.8 MB) go in one request to Groq Whisper.
// Anything bigger is uploaded straight from the phone to Google's Gemini File
// API in 8 MiB chunks (the server only opens the upload, so its key never
// reaches the phone and no file passes through Vercel's 4.5 MB request cap),
// then transcribed 10 minutes per call. Files on the phone are read with
// native.readChunk, so a 300 MB lecture never sits in JS memory as one Blob.
// "/api/..." is sent to the cloud by src/lib/apiBase.js in the bundled shell.
import { native } from './native.js';

const SMALL = 3.8 * 1024 * 1024;
const WINDOW = 600;
const READ = 2 * 1024 * 1024; // bridge read size (base64 ~2.7 MB a call)

async function post(body, { signal } = {}) {
  const r = await fetch('/api/stt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Cloud listening failed (${r.status}).`), { status: r.status });
  return j;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// A reader over a Blob or a phone file: size + read(offset, length) -> Uint8Array|Blob.
function sourceOf({ path, blob }) {
  if (blob) return { size: blob.size, read: async (o, n) => blob.slice(o, o + n) };
  if (path && native.ok) {
    const info = native.fileInfo(path) || {};
    const size = Number(info.size ?? info.length) || 0;
    if (!size) throw new Error('Could not read the file on the phone.');
    return {
      size, info,
      read: async (o, n) => {
        const end = Math.min(size, o + n);
        const parts = [];
        for (let p = o; p < end; p += READ) parts.push(b64ToBytes(native.readChunk(path, p, Math.min(READ, end - p))));
        if (parts.length === 1) return parts[0];
        const all = new Uint8Array(end - o);
        let at = 0;
        for (const x of parts) { all.set(x, at); at += x.length; }
        return all;
      },
    };
  }
  throw new Error('Nothing to listen to (no file).');
}

// Duration of a Blob from the browser's own media decoder (metadata only).
function blobDuration(blob) {
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(blob);
      const el = document.createElement(/^video\//.test(blob.type) ? 'video' : 'audio');
      const done = (v) => { URL.revokeObjectURL(url); resolve(Number.isFinite(v) && v > 0 ? v : 0); };
      el.preload = 'metadata';
      el.onloadedmetadata = () => done(el.duration);
      el.onerror = () => done(0);
      setTimeout(() => done(0), 8000);
      el.src = url;
    } catch { resolve(0); }
  });
}

async function viaGroq(src, { name, mime, lang }, onProgress, signal) {
  onProgress?.(0.1, 'Sending the audio');
  const data = await src.read(0, src.size);
  const q = new URLSearchParams({ op: 'groq', name: name || 'audio.m4a', mime: mime || 'application/octet-stream', ...(lang ? { lang } : {}) });
  onProgress?.(0.35, 'Listening');
  const r = await fetch(`/api/stt?${q}`, { method: 'POST', headers: { 'Content-Type': mime || 'application/octet-stream' }, body: data, signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Cloud listening failed (${r.status}).`), { status: r.status });
  onProgress?.(1, 'Done');
  return { segments: j.segments || [], text: j.text || '', duration: j.duration || 0, lang: j.lang || lang || 'auto' };
}

async function uploadToGemini(src, { name, mime }, onProgress, signal) {
  const start = await post({ op: 'start', name, mime, size: src.size }, { signal });
  const step = start.granularity || 8388608;
  let file = null;
  for (let o = 0; o < src.size; o += step) {
    const last = o + step >= src.size;
    const chunk = await src.read(o, Math.min(step, src.size - o));
    let tries = 0;
    for (;;) {
      try {
        const r = await fetch(start.upload, {
          method: 'POST',
          headers: { 'X-Goog-Upload-Command': last ? 'upload, finalize' : 'upload', 'X-Goog-Upload-Offset': String(o) },
          body: chunk, signal,
        });
        if (!r.ok) throw new Error(`Upload failed (${r.status}).`);
        if (last) file = (await r.json()).file;
        break;
      } catch (e) {
        if (signal?.aborted || ++tries >= 4) throw e;
        await new Promise(res => setTimeout(res, 1500 * tries));
      }
    }
    onProgress?.(0.4 * Math.min(1, (o + step) / src.size), `Uploading ${Math.round(Math.min(1, (o + step) / src.size) * 100)}%`);
  }
  if (!file?.name) throw new Error('Upload did not finish.');
  return { file: file.name, k: start.k, mime: file.mimeType || mime };
}

export async function cloudTranscribe(input, onProgress, { signal } = {}) {
  const { name = 'audio', mime = input.blob?.type || 'application/octet-stream', lang } = input;
  const src = sourceOf(input);
  if (src.size <= SMALL) {
    try { return await viaGroq(src, { name, mime, lang }, onProgress, signal); }
    catch (e) { if (signal?.aborted || e.status === 403) throw e; /* else try Gemini */ }
  }
  let duration = Number(input.duration) || Number(src.info?.duration) || 0;
  if (!duration && input.blob) duration = await blobDuration(input.blob);

  onProgress?.(0.01, 'Uploading');
  const up = await uploadToGemini(src, { name, mime }, onProgress, signal);
  const video = /^video\//.test(up.mime || '');
  const segments = [];
  let outLang = lang || 'auto';
  const ask = async (body) => {
    for (let tries = 0; ; tries++) {
      try { return await post({ op: 'transcribe', file: up.file, k: up.k, mime: up.mime, lang, video, ...body }, { signal }); }
      catch (e) {
        if (signal?.aborted || e.status === 400 || e.status === 410 || tries >= 2) throw e;
        await new Promise(res => setTimeout(res, (e.status === 429 ? 20000 : 3000) * (tries + 1)));
      }
    }
  };
  const listening = (at, n) => onProgress?.(0.4 + 0.6 * (duration ? Math.min(0.97, at / duration) : Math.min(0.95, n / (n + 2))),
    duration ? `Listening ${Math.round(Math.min(1, at / duration) * 100)}%` : `Listening · ${Math.round(at / 60)} min`);
  const recent = new Set();
  const add = (list) => {
    let added = 0;
    for (const s of list || []) {
      const lastEnd = segments.at(-1)?.end ?? -1;
      const key = s.text.replace(/\s+/g, ' ').trim();
      if (recent.has(key) || s.start < lastEnd - 3) continue; // a repeat of what we have
      segments.push(s); recent.add(key); added++;
    }
    return added;
  };
  try {
    if (video) {
      // Video: Gemini clips exact 10-min windows (videoMetadata offsets).
      const max = duration ? Math.ceil(duration / WINDOW) : 60;
      for (let w = 0; w < max; w++) {
        const from = w * WINDOW;
        const to = duration ? Math.min(duration, from + WINDOW) : from + WINDOW;
        if (duration && to - from < 1) break;
        listening(from, w);
        const j = await ask({ from, to, video: true });
        if (j.lang && j.lang !== 'auto') outLang = j.lang;
        add(j.segments);
        if (j.end || (!duration && !(j.segments || []).length)) break;
      }
    } else {
      // Audio: Gemini cannot clip audio, so read it whole; when an answer is cut
      // off (MAX_TOKENS) ask again to continue after the last words.
      for (let round = 0; round < 25; round++) {
        listening(segments.at(-1)?.end || 0, round);
        const tail = segments.slice(-2);
        const j = await ask(tail.length ? { after: { time: tail.at(-1).end, text: tail.map(s => s.text).join(' ') } } : {});
        if (j.lang && j.lang !== 'auto') outLang = j.lang;
        const added = add(j.segments);
        if (!j.truncated || !added) break;
      }
    }
  } finally {
    post({ op: 'delete', file: up.file, k: up.k }).catch(() => {});
  }
  onProgress?.(1, 'Done');
  const text = segments.map(s => s.text).join(' ');
  return { segments, text, duration: duration || segments.at(-1)?.end || 0, lang: outLang };
}

export default cloudTranscribe;
