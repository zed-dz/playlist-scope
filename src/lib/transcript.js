// Helpers for timestamped transcripts: [{start, end, text}] in seconds.

import { blobToB64 } from './native.js';

export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

// "1:02:03" | "02:03" | "123" → seconds
export function parseTime(str) {
  if (str == null) return null;
  const parts = String(str).trim().split(':').map(Number);
  if (parts.some(n => Number.isNaN(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function srtTs(sec, sep = ',') {
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  let s = Math.floor(sec) + (ms === 1000 ? 1 : 0);
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms === 1000 ? 0 : ms, 3)}`;
}

export function toSRT(segments) {
  return segments.map((s, i) => `${i + 1}\n${srtTs(s.start)} --> ${srtTs(s.end)}\n${s.text}\n`).join('\n');
}

export function toVTT(segments) {
  return 'WEBVTT\n\n' + segments.map(s => `${srtTs(s.start, '.')} --> ${srtTs(s.end, '.')}\n${s.text}\n`).join('\n');
}

// Compact transcript for the AI: one line per ~blockSec seconds, each
// prefixed with [m:ss] so answers can cite exact moments.
export function timestampedText(segments, blockSec = 20, maxChars = 120000) {
  if (!segments?.length) return '';
  const lines = [];
  let cur = null;
  for (const s of segments) {
    if (!cur || s.start - cur.start >= blockSec) {
      if (cur) lines.push(`[${fmtTime(cur.start)}] ${cur.text}`);
      cur = { start: s.start, text: s.text };
    } else {
      cur.text += ' ' + s.text;
    }
  }
  if (cur) lines.push(`[${fmtTime(cur.start)}] ${cur.text}`);
  let out = lines.join('\n');
  if (out.length > maxChars) out = out.slice(0, maxChars) + '\n…[transcript truncated]';
  return out;
}

// Index of the segment playing at time t (binary search).
export function activeIndex(segments, t) {
  let lo = 0, hi = segments.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export function download(filename, text, type = 'text/plain') {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  // The phone app cannot save a blob link: hand it the bytes (they go to Downloads/Fahm).
  if (window.PSNative?.saveBase64) { blobToB64(blob).then(b => window.PSNative.saveBase64(filename, type, b)); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const SOURCE_LABELS = {
  whisper: { label: 'Whisper large-v3 (GPU)', tone: 'success' },
  phone: { label: 'Heard on this phone (check the hard words)', tone: 'info' },
  gemini: { label: 'Heard by Google (check the hard words)', tone: 'info' },
  youtube_manual: { label: 'YouTube captions (human)', tone: 'success' },
  youtube_auto: { label: 'YouTube auto-captions', tone: 'warn' },
  supadata: { label: 'Supadata', tone: 'info' },
  web: { label: 'Found via web search (may be incomplete)', tone: 'warn' },
  none: { label: 'No transcript', tone: 'warn' },
};

// Text of a transcript object, whatever shape it came in.
export function transcriptText(t) {
  if (!t) return '';
  if (t.text) return t.text;
  if (t.segments?.length) return t.segments.map(s => s.text).join(' ');
  return '';
}
