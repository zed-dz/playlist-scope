// Cloud speech-to-text for the phone when the PC is off. Server: api/stt.js.
//
//   cloudTranscribe({ path | blob, name, mime, duration?, lang? }, onProgress)
//     -> { segments: [{ start, end, text }], text, duration, lang }
//   onProgress(fraction 0..1, label)
//
// How (all free, picked by measuring, see api/_lib/stt-core.js):
//  - Small clips (<= 3.8 MB): one request; Groq Whisper, Gemini if Groq fails.
//  - m4a / mp4 / mov (Telegram audio AND video): the MP4 sample tables are read
//    and the AAC audio is cut into real pieces of a few minutes (ADTS, no
//    re-encoding, exact times). A 300 MB video only sends its audio. Each piece
//    is one request (<= 3.5 MB, under Vercel's 4.5 MB cap) -> Gemini.
//  - mp3: cut at frame boundaries, same piece pipeline -> Groq, else Gemini.
//  - Anything else that is big (ogg, webm, ...): uploaded straight from the
//    phone to Gemini's File API in 8 MiB chunks (the server only opens the
//    upload; its key never reaches the phone), then read whole with short
//    continuing answers. Best effort: Gemini drifts on long audio, so times are
//    repaired by retime().
// Files on the phone are read with native.readChunk, so a big lecture never sits
// in JS memory as one Blob. "/api/..." goes to the cloud via src/lib/apiBase.js.
import { native } from './native.js';
import { cloudToken } from './cloudEngine.js';

// The owner's token lets the server use the free GPU (same quality as the PC).
const owner = () => { const t = cloudToken(); return t ? { Authorization: `Bearer ${t}` } : {}; };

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

const toU8 = async (x) => (x instanceof Uint8Array ? x : new Uint8Array(await x.arrayBuffer()));
const PIECE_BYTES = 3.4 * 1024 * 1024;
const PIECE_SECONDS = 8 * 60;

// One piece (raw bytes) -> segments in piece time.
async function sendPiece(bytes, { name, mime, lang, seconds, engine = 'auto' }, signal) {
  const q = new URLSearchParams({ op: 'piece', name, mime, engine, ...(lang ? { lang } : {}), ...(seconds ? { seconds: Math.ceil(seconds) } : {}) });
  for (let tries = 0; ; tries++) {
    try {
      const r = await fetch(`/api/stt?${q}`, { method: 'POST', headers: { 'Content-Type': mime, ...owner() }, body: bytes, signal });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(j.error || `Cloud listening failed (${r.status}).`), { status: r.status });
      return j;
    } catch (e) {
      if (signal?.aborted || e.status === 400 || e.status === 403 || tries >= 3) throw e;
      await new Promise(res => setTimeout(res, (e.status === 429 ? 15000 : 3000) * (tries + 1)));
    }
  }
}

// Run pieces in order, shift their times, report progress.
// Gemini sometimes drops part of a piece. Speech density (characters per second)
// is steady within one lecture, so a piece far below the others is asked again
// once and the longer answer is kept.
const charsOf = (j) => (j.segments || []).reduce((a, s) => a + s.text.length, 0);
const median = (xs) => { const v = xs.filter(x => x > 0).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 0; };

async function runPieces(pieces, total, opts, onProgress, signal) {
  const res = [];
  let lang = opts.lang || 'auto';
  for (let i = 0; i < pieces.length; i++) {
    const pc = pieces[i];
    onProgress?.(0.05 + 0.9 * (i / pieces.length), total ? `Listening ${Math.round((pc.start / total) * 100)}%` : `Listening · part ${i + 1} of ${pieces.length}`);
    const j = await sendPiece(await pc.bytes(), { ...opts, lang: opts.lang || (lang !== 'auto' ? lang : undefined), name: pc.name, mime: pc.mime, seconds: pc.duration }, signal);
    if (j.lang && j.lang !== 'auto' && lang === 'auto') lang = j.lang;
    if (!pc.duration) pc.duration = j.duration || 0;
    if (pieces[i + 1] && !pieces[i + 1].fixed) pieces[i + 1].start = pc.start + (pc.duration || 0);
    res.push(j);
  }
  const dens = res.map((j, i) => (pieces[i].duration >= 60 ? charsOf(j) / pieces[i].duration : 0));
  const med = median(dens);
  for (let i = 0; i < pieces.length; i++) {
    if (/^free-gpu/.test(res[i].model || '')) continue; // it already listened again to what it missed
    for (let t = 0; t < 2 && pieces[i].duration >= 60 && med && charsOf(res[i]) / pieces[i].duration < 0.75 * med; t++) {
      onProgress?.(0.96, `Listening again · part ${i + 1}`);
      const j2 = await sendPiece(await pieces[i].bytes(), { ...opts, name: pieces[i].name, mime: pieces[i].mime }, signal).catch(() => null);
      if (j2 && charsOf(j2) > charsOf(res[i])) res[i] = j2;
    }
  }
  const segments = [];
  for (let i = 0; i < pieces.length; i++) {
    const pc = pieces[i], j = res[i];
    if (j.lang && j.lang !== 'auto') lang = j.lang;
    const len = pc.duration || j.duration || 0;
    let segs = j.segments || [];
    // Gemini's clock sometimes runs fast inside a piece (seen: times up to 2x the
    // piece length). The piece length is exact, so scale to fit, then keep order.
    const maxEnd = Math.max(0, ...segs.map(s => s.end || 0));
    if (len && maxEnd > len * 1.1) segs = segs.map(s => ({ ...s, start: (s.start * len) / maxEnd, end: (s.end * len) / maxEnd }));
    if (len) segs = retime(segs, len);
    for (const s of segs) segments.push({ start: Math.round((pc.start + s.start) * 10) / 10, end: Math.round((pc.start + s.end) * 10) / 10, text: s.text });
  }
  const end = pieces.at(-1);
  return { segments, lang, duration: total || Math.max(end ? end.start + (end.duration || 0) : 0, segments.at(-1)?.end || 0) };
}

// ---- MP4 / M4A / MOV: AAC samples -> ADTS pieces
function boxes(u8, from, to) {
  const out = [];
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  for (let o = from; o + 8 <= to;) {
    let size = dv.getUint32(o);
    const type = String.fromCharCode(u8[o + 4], u8[o + 5], u8[o + 6], u8[o + 7]);
    let head = 8;
    if (size === 1) { size = Number(dv.getBigUint64(o + 8)); head = 16; } else if (size === 0) size = to - o;
    if (size < head) break;
    out.push({ type, start: o + head, end: Math.min(to, o + size) });
    o += size;
  }
  return out;
}
const child = (u8, box, type) => boxes(u8, box.start, box.end).find(b => b.type === type);
const boxPath = (u8, box, ...types) => types.reduce((b, t) => (b ? child(u8, b, t) : null), box);

async function findTopBox(src, type) {
  for (let o = 0; o + 8 <= src.size;) {
    const h = await toU8(await src.read(o, 16));
    const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    let size = dv.getUint32(0);
    const t = String.fromCharCode(h[4], h[5], h[6], h[7]);
    if (size === 1) size = Number(dv.getBigUint64(8)); else if (size === 0) size = src.size - o;
    if (size < 8) return null;
    if (t === type) return { start: o, size };
    o += size;
  }
  return null;
}

const FREQS = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

export async function mp4AudioTrack(src) {
  const moovAt = await findTopBox(src, 'moov');
  if (!moovAt || moovAt.size > 64 * 1024 * 1024) return null;
  const u8 = await toU8(await src.read(moovAt.start, moovAt.size));
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const moov = { start: 8, end: u8.length };
  for (const trak of boxes(u8, moov.start, moov.end).filter(b => b.type === 'trak')) {
    const mdia = child(u8, trak, 'mdia');
    const hdlr = mdia && child(u8, mdia, 'hdlr');
    if (!hdlr || String.fromCharCode(...u8.subarray(hdlr.start + 8, hdlr.start + 12)) !== 'soun') continue;
    const mdhd = child(u8, mdia, 'mdhd');
    const v = u8[mdhd.start];
    const timescale = dv.getUint32(mdhd.start + (v === 1 ? 20 : 12));
    const stbl = boxPath(u8, mdia, 'minf', 'stbl');
    const stsd = child(u8, stbl, 'stsd');
    const entry = boxes(u8, stsd.start + 8, stsd.end)[0];
    if (!entry || entry.type !== 'mp4a') return { unsupported: entry?.type || '?' };
    // mp4a: 28 bytes of sample entry fields, then child boxes (esds; or wave > esds in QuickTime).
    let esds = boxes(u8, entry.start + 28, entry.end).find(b => b.type === 'esds');
    if (!esds) { const wave = boxes(u8, entry.start + 28, entry.end).find(b => b.type === 'wave'); esds = wave && child(u8, wave, 'esds'); }
    if (!esds) return { unsupported: 'mp4a without esds' };
    // Find DecoderSpecificInfo (tag 0x05) inside the ES descriptor.
    let asc = null;
    for (let o = esds.start + 4; o < esds.end - 2; o++) {
      if (u8[o] !== 0x05) continue;
      let len = 0, p = o + 1;
      for (let k = 0; k < 4; k++) { const c = u8[p++]; len = (len << 7) | (c & 0x7f); if (!(c & 0x80)) break; }
      if (len >= 2 && len < 64 && p + len <= esds.end) { asc = u8.subarray(p, p + len); break; }
    }
    if (!asc) return { unsupported: 'no AudioSpecificConfig' };
    let objectType = asc[0] >> 3;
    let freqIdx = ((asc[0] & 7) << 1) | (asc[1] >> 7);
    let at = 9;
    if (freqIdx === 15) { const f = ((asc[1] & 0x7f) << 17) | (asc[2] << 9) | (asc[3] << 1) | (asc[4] >> 7); freqIdx = Math.max(0, FREQS.indexOf(f)); at = 33; }
    const bit = (n) => (asc[n >> 3] >> (7 - (n & 7))) & 1;
    let chan = 0; for (let k = 0; k < 4; k++) chan = (chan << 1) | bit(at + k);
    if (objectType === 5 || objectType === 29) objectType = 2; // HE-AAC: the core is AAC-LC (SBR is implicit in ADTS)
    if (objectType < 1 || objectType > 4) return { unsupported: `AAC object type ${objectType}` };
    // Sample tables.
    const u32 = (o) => dv.getUint32(o);
    const stts = child(u8, stbl, 'stts'), stsc = child(u8, stbl, 'stsc'), stsz = child(u8, stbl, 'stsz') || child(u8, stbl, 'stz2');
    const stco = child(u8, stbl, 'stco'), co64 = child(u8, stbl, 'co64');
    if (!stts || !stsc || !stsz || (!stco && !co64) || stsz.type !== 'stsz') return { unsupported: 'sample tables' };
    const fixed = u32(stsz.start + 4), count = u32(stsz.start + 8);
    const sizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || u32(stsz.start + 12 + i * 4);
    const nChunks = u32((co64 || stco).start + 4);
    const chunkOff = new Float64Array(nChunks);
    for (let i = 0; i < nChunks; i++) chunkOff[i] = co64 ? Number(dv.getBigUint64(co64.start + 8 + i * 8)) : u32(stco.start + 8 + i * 4);
    const offsets = new Float64Array(count);
    const nsc = u32(stsc.start + 4);
    let si = 0;
    for (let e = 0; e < nsc; e++) {
      const first = u32(stsc.start + 8 + e * 12) - 1, per = u32(stsc.start + 12 + e * 12);
      const last = e + 1 < nsc ? u32(stsc.start + 8 + (e + 1) * 12) - 1 : nChunks;
      for (let c = first; c < last && si < count; c++) {
        let o = chunkOff[c];
        for (let k = 0; k < per && si < count; k++) { offsets[si] = o; o += sizes[si]; si++; }
      }
    }
    const times = new Float64Array(count + 1);
    const nts = u32(stts.start + 4);
    let ti = 0, t = 0;
    for (let e = 0; e < nts; e++) {
      const n = u32(stts.start + 8 + e * 8), d = u32(stts.start + 12 + e * 8);
      for (let k = 0; k < n && ti < count; k++) { times[ti++] = t; t += d; }
    }
    while (ti <= count) times[ti++] = t;
    return { timescale, objectType, freqIdx, chan, sizes, offsets, times, count, duration: t / timescale };
  }
  return null;
}

function adtsHeader(tr, len) {
  const L = len + 7;
  return [0xff, 0xf1, (((tr.objectType - 1) & 3) << 6) | ((tr.freqIdx & 15) << 2) | ((tr.chan >> 2) & 1),
    ((tr.chan & 3) << 6) | ((L >> 11) & 3), (L >> 3) & 0xff, ((L & 7) << 5) | 0x1f, 0xfc];
}

export function mp4Pieces(src, tr) {
  const pieces = [];
  let i = 0;
  while (i < tr.count) {
    let bytes = 0, j = i;
    const t0 = tr.times[i];
    while (j < tr.count && bytes + tr.sizes[j] + 7 <= PIECE_BYTES && (tr.times[j] - t0) / tr.timescale < PIECE_SECONDS) { bytes += tr.sizes[j] + 7; j++; }
    if (j === i) j = i + 1;
    const a = i, b = j;
    pieces.push({
      fixed: true, start: t0 / tr.timescale, duration: (tr.times[b] - t0) / tr.timescale,
      name: `part${pieces.length + 1}.aac`, mime: 'audio/aac',
      bytes: async () => {
        // Read runs of samples that sit next to each other in the file (one read per run).
        const out = new Uint8Array(bytes || 0);
        let w = 0;
        for (let k = a; k < b;) {
          let m = k + 1;
          while (m < b && tr.offsets[m] === tr.offsets[m - 1] + tr.sizes[m - 1] && tr.offsets[m] + tr.sizes[m] - tr.offsets[k] <= 4 * 1024 * 1024) m++;
          const span = tr.offsets[m - 1] + tr.sizes[m - 1] - tr.offsets[k];
          const run = await toU8(await src.read(tr.offsets[k], span));
          let r = 0;
          for (let x = k; x < m; x++) {
            out.set(adtsHeader(tr, tr.sizes[x]), w); w += 7;
            out.set(run.subarray(r, r + tr.sizes[x]), w); w += tr.sizes[x]; r += tr.sizes[x];
          }
          k = m;
        }
        return out;
      },
    });
    i = j;
  }
  return pieces;
}

// ---- MP3: cut at frame boundaries
const MP3_BR = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
const mp3Ok = (h, i) => h[i] === 0xff && (h[i + 1] & 0xe0) === 0xe0 && ((h[i + 1] >> 3) & 3) !== 1 && ((h[i + 1] >> 1) & 3) === 1
  && (h[i + 2] >> 4) !== 0 && (h[i + 2] >> 4) !== 15 && ((h[i + 2] >> 2) & 3) !== 3;
const mp3FrameLen = (h, i) => {
  const ver = (h[i + 1] >> 3) & 3; // 3 = MPEG1
  const br = MP3_BR[ver === 3 ? 1 : 2][h[i + 2] >> 4] * 1000;
  const sr = [[11025, 12000, 8000], null, [22050, 24000, 16000], [44100, 48000, 32000]][ver][(h[i + 2] >> 2) & 3];
  return Math.floor(((ver === 3 ? 144 : 72) * br) / sr) + ((h[i + 2] >> 1) & 1);
};

async function mp3Pieces(src, duration) {
  const cuts = [0];
  for (let o = PIECE_BYTES; o < src.size - 64 * 1024; o += PIECE_BYTES) {
    const win = await toU8(await src.read(o, 16384));
    let at = -1;
    for (let k = 0; k + 4 < win.length; k++) {
      if (!mp3Ok(win, k)) continue;
      const n = k + mp3FrameLen(win, k);
      if (n + 4 < win.length && mp3Ok(win, n)) { at = o + k; break; } // two frames in a row: a real boundary
    }
    if (at > cuts.at(-1)) cuts.push(at);
  }
  cuts.push(src.size);
  return cuts.slice(0, -1).map((a, i) => {
    const b = cuts[i + 1];
    return {
      fixed: !!duration, start: duration ? (a / src.size) * duration : 0, duration: duration ? ((b - a) / src.size) * duration : 0,
      name: `part${i + 1}.mp3`, mime: 'audio/mpeg', bytes: async () => toU8(await src.read(a, b - a)),
    };
  });
}

async function sniff(src) {
  const h = await toU8(await src.read(0, 12));
  const t = String.fromCharCode(...h.subarray(4, 8));
  if (t === 'ftyp' || t === 'moov' || t === 'mdat' || t === 'wide' || t === 'free') return 'mp4';
  if ((h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33) || mp3Ok(h, 0)) return 'mp3';
  if (String.fromCharCode(...h.subarray(0, 4)) === 'OggS') return 'ogg';
  if (h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3) return 'webm';
  return 'other';
}

async function viaGroq(src, { name, mime, lang, duration }, onProgress, signal) {
  onProgress?.(0.1, 'Sending the audio');
  const data = await src.read(0, src.size);
  const q = new URLSearchParams({ op: 'groq', name: name || 'audio.m4a', mime: mime || 'application/octet-stream', ...(lang ? { lang } : {}), ...(duration ? { seconds: Math.ceil(duration) } : {}) });
  onProgress?.(0.35, 'Listening');
  const r = await fetch(`/api/stt?${q}`, { method: 'POST', headers: { 'Content-Type': mime || 'application/octet-stream', ...owner() }, body: data, signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Cloud listening failed (${r.status}).`), { status: r.status });
  onProgress?.(1, 'Done');
  return { segments: j.segments || [], text: j.text || '', duration: j.duration || 0, lang: j.lang || lang || 'auto' };
}

async function uploadToGemini(src, { name, mime }, onProgress, signal) {
  const start = await post({ op: 'start', name, mime, size: src.size }, { signal });
  const step = start.granularity || 8388608;
  let file = null;
  const sendChunk = async (o, last) => {
    const chunk = await src.read(o, Math.min(step, src.size - o));
    for (let tries = 0; ; tries++) {
      try {
        const r = await fetch(start.upload, {
          method: 'POST',
          headers: { 'X-Goog-Upload-Command': last ? 'upload, finalize' : 'upload', 'X-Goog-Upload-Offset': String(o) },
          body: chunk, signal,
        });
        if (!r.ok) throw new Error(`Upload failed (${r.status}).`);
        if (last) file = (await r.json().catch(() => ({}))).file || null;
        return;
      } catch (e) {
        if (signal?.aborted) throw e;
        // Google's reply to the last chunk has no CORS header: the browser calls it a
        // network error although the upload worked. op:'finish' tells us for sure.
        if (last) return;
        if (tries >= 3) throw e;
        await new Promise(res => setTimeout(res, 1500 * (tries + 1)));
      }
    }
  };
  for (let o = 0; o < src.size; o += step) {
    const last = o + step >= src.size;
    await sendChunk(o, last);
    onProgress?.(0.4 * Math.min(1, (o + step) / src.size), `Uploading ${Math.round(Math.min(1, (o + step) / src.size) * 100)}%`);
  }
  const lastAt = Math.floor((src.size - 1) / step) * step;
  for (let i = 0; !file?.name && i < 10; i++) {
    const f = await post({ op: 'finish', upload: start.upload }, { signal }).catch(() => ({}));
    if (f.file?.name) { file = f.file; break; }
    if (f.pending && f.received <= lastAt && i === 2) await sendChunk(lastAt, true); // the last chunk really was lost
    await new Promise(res => setTimeout(res, 1500));
  }
  if (!file?.name) throw new Error('Upload did not finish.');
  return { file: file.name, k: start.k, mime: file.mimeType || mime };
}

export async function cloudTranscribe(input, onProgress, { signal } = {}) {
  const { name = 'audio', mime = input.blob?.type || 'application/octet-stream', lang } = input;
  const src = sourceOf(input);
  if (src.size <= SMALL) {
    try { return await viaGroq(src, { name, mime, lang, duration: Number(input.duration) || 0 }, onProgress, signal); }
    catch (e) { if (signal?.aborted || e.status === 403) throw e; /* else try Gemini */ }
  }
  let duration = Number(input.duration) || Number(src.info?.duration) || 0;

  // Real pieces when the container allows it (exact times, no long-audio drift).
  const kind = await sniff(src).catch(() => 'other');
  if (kind === 'mp4') {
    const tr = await mp4AudioTrack(src).catch(() => null);
    if (tr && tr.count) {
      const r = await runPieces(mp4Pieces(src, tr), tr.duration, { lang }, onProgress, signal);
      onProgress?.(1, 'Done');
      return { segments: r.segments, text: r.segments.map(s => s.text).join(' '), duration: tr.duration, lang: r.lang };
    }
    if (tr === null || tr?.unsupported) console.warn('cloudStt: no AAC track to cut', tr?.unsupported || '');
  } else if (kind === 'mp3') {
    const r = await runPieces(await mp3Pieces(src, duration), duration, { lang }, onProgress, signal);
    onProgress?.(1, 'Done');
    return { segments: r.segments, text: r.segments.map(s => s.text).join(' '), duration: duration || r.duration, lang: r.lang };
  }

  if (!duration && input.blob) duration = await blobDuration(input.blob);

  onProgress?.(0.01, 'Uploading');
  const up = await uploadToGemini(src, { name, mime }, onProgress, signal);
  const video = /^video\//.test(up.mime || '');
  const segments = [];
  let outLang = lang || 'auto';
  const ask = async (body) => {
    for (let tries = 0; ; tries++) {
      try { return await post({ op: 'transcribe', file: up.file, k: up.k, mime: up.mime, lang, video, duration: duration || undefined, ...body }, { signal }); }
      catch (e) {
        if (signal?.aborted || e.status === 400 || e.status === 410 || tries >= 2) throw e;
        await new Promise(res => setTimeout(res, (e.status === 429 ? 20000 : 3000) * (tries + 1)));
      }
    }
  };
  const listening = (at, n) => onProgress?.(0.4 + 0.6 * (duration ? Math.min(0.97, at / duration) : Math.min(0.95, n / (n + 2))),
    duration ? `Listening ${Math.round(Math.min(1, at / duration) * 100)}%` : `Listening · ${Math.round(at / 60)} min`);
  const recent = new Set();
  const norm = (t) => t.replace(/[\s،,.؟?!:«»"]+/g, ' ').trim();
  // Merge by text, not by time: Gemini's clock can drift on a continuation.
  // New lines that come back stamped before the last one are moved after it.
  const add = (list) => {
    const fresh = (list || []).filter(s => !recent.has(norm(s.text)));
    if (!fresh.length) return 0;
    const lastEnd = segments.at(-1)?.end ?? 0;
    const shift = segments.length && fresh[0].start < lastEnd - 3 ? lastEnd + 0.5 - fresh[0].start : 0;
    for (const s of fresh) {
      const seg = shift ? { ...s, start: s.start + shift, end: s.end + shift } : s;
      segments.push(seg); recent.add(norm(s.text));
    }
    return fresh.length;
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
      let stalls = 0;
      for (let round = 0; round < 25; round++) {
        listening(segments.at(-1)?.end || 0, round);
        const tail = segments.slice(-2);
        const j = await ask(tail.length ? { after: { time: tail.at(-1).end, text: tail.map(s => s.text).join(' ') } } : {});
        if (j.lang && j.lang !== 'auto') outLang = j.lang;
        const added = add(j.segments);
        // Stopped early while the known length says there is more: ask again (twice at most).
        const short = duration && (segments.at(-1)?.end || 0) < duration - 90;
        if (j.truncated && added) continue;
        if (short && stalls++ < 2) continue;
        break;
      }
    }
  } finally {
    post({ op: 'delete', file: up.file, k: up.k }).catch(() => {});
  }
  onProgress?.(1, 'Done');
  const fixed = video ? segments : retime(segments, duration);
  const text = fixed.map(s => s.text).join(' ');
  return { segments: fixed, text, duration: duration || fixed.at(-1)?.end || 0, lang: outLang };
}

const PART = 300;   // 5 min at a time
// A public YouTube video, when neither the phone nor the cloud can get its sound: Google reads
// its own video from the link (an official Gemini feature, free for 8 hours of video a day).
export async function hearYouTube(id, { duration = 0, lang, say } = {}) {
  const segments = [];
  let outLang = 'auto', from = 0;
  for (let i = 0; i < 90 && (!duration || from < duration - 1); i++) {
    const to = Math.min((Math.floor(from / PART) + 1) * PART, duration || Infinity);
    say?.(`Google listens to the video… ${duration ? `${Math.round((from / duration) * 100)}%` : `${Math.round(from / 60)} min`}`, duration ? from / duration : null);
    let j;
    for (let tries = 0; ; tries++) {
      try { j = await post({ op: 'youtube', id, from, to, lang, duration: duration || undefined }); break; }
      catch (e) {
        if (e.status === 400 && segments.length && !duration) { j = { segments: [], end: true }; break; }
        if (e.status === 400 || e.status === 403 || tries >= 2) throw e;
        await new Promise(res => setTimeout(res, (e.status === 429 ? 20000 : 3000) * (tries + 1)));
      }
    }
    const last = segments.at(-1);
    const fresh = (j.segments || []).filter(s => s.start >= from - 2 && s.start < to && !(last && s.text === last.text));
    segments.push(...fresh);
    if (j.lang && j.lang !== 'auto') outLang = j.lang;
    if (j.end || (!duration && !fresh.length)) break;
    // a cut-off answer: go on from its last good line, else the next 10 minutes
    const end = fresh.at(-1)?.end || 0;
    from = j.truncated && end > from + 5 ? Math.min(end, to) : to;
  }
  return { segments, text: segments.map(s => s.text).join(' '), duration: duration || segments.at(-1)?.end || 0, lang: outLang, heardBy: 'google' };
}

// Gemini's clock can wobble over long audio while the words stay right. Make
// times always move forward: keep its time when it is in order and close to
// where the text says we are (share of characters x length), else use that estimate.
export function retime(segs, duration) {
  if (!segs.length) return segs;
  const total = duration || Math.max(...segs.map(s => s.end || 0)) || 0;
  const chars = segs.reduce((a, s) => a + s.text.length, 0) || 1;
  let acc = 0;
  let prevEnd = 0;
  return segs.map((s) => {
    const est = total ? (acc / chars) * total : s.start;
    const estEnd = total ? ((acc + s.text.length) / chars) * total : s.end;
    acc += s.text.length;
    const ok = s.start >= prevEnd - 1 && (!total || (Math.abs(s.start - est) <= 90 && s.start <= total + 5));
    let start = ok ? s.start : Math.max(prevEnd, est);
    let end = ok ? Math.max(s.end, start) : Math.max(start, estEnd);
    if (total) { start = Math.min(start, total); end = Math.min(Math.max(end, start), total); }
    prevEnd = Math.max(prevEnd, end);
    return { ...s, start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10 };
  });
}

export default cloudTranscribe;
