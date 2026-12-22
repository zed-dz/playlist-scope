// Any video link -> its words, with no PC.
//   1. Phone app: the app's own video reader (yt-dlp) gets the sound with the phone's internet.
//      Online the cloud listens to it; offline-ready models on the phone are the fallback.
//   2. Browser, or an older app: the cloud gets the sound and listens (short videos only).
import { native } from './native.js';
import { cloudToken } from './cloudEngine.js';
import { siteName } from './links.js';

const LOGIN = /log.?in|logged.?in|empty media|sign.?in|cookies|authentication|private|not available|unsupported url|\b403\b|blocked/i;
export function grabError(url, msg) {
  const site = siteName(url);
  if (/age|confirm your age/i.test(msg) && !/page/i.test(msg)) return new Error('This video is for adults only. Fahm does not open it.');
  if (/no sound/i.test(msg)) return new Error(`This ${site} video has no sound, so there are no words to write.`);
  if (LOGIN.test(msg)) return new Error(`${site} did not give this video (private, or it wants a login). Save the video on the phone, then share the file to Fahm.`);
  return new Error(`This ${site} link did not give a video. ${String(msg).replace(/^ERROR:\s*/, '').slice(0, 140)}`);
}

export const canGrab = () => native.canGrab;

// -> {path, name, mime, title, uploader, duration, description, link, id}
export async function grabFile(url, say) {
  say?.(`Getting the sound from ${siteName(url)}…`);
  try {
    return await native.grab(url, (p) => say?.(`Getting the sound from ${siteName(url)}…${p.progress > 0 ? ` ${Math.round(p.progress * 100)}%` : ''}`, p.progress > 0 ? p.progress : null));
  } catch (e) { throw grabError(url, e.message || ''); }
}

// -> grabFile's facts + {segments, text, lang}
export async function grabMedia(url, say) {
  if (native.canGrab) {
    const f = await grabFile(url, say);
    try {
      const { transcript } = await import('./phoneJobs.js');
      return { ...f, ...(await transcript({ path: f.path, name: f.name, mime: f.mime, duration: f.duration }, (s, p) => say?.(s, p))), duration: f.duration };
    } finally { native.deleteFile(f.path); }
  }
  return grabInCloud(url, say);
}

export async function grabInCloud(url, say) {
  say?.(`Listening to the ${siteName(url)} video in the cloud…`);
  const t = cloudToken();
  const r = await fetch('/api/grab', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify({ url }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw grabError(url, j?.error?.message || `The cloud answered ${r.status}.`);
  if (!(j.text || '').trim()) throw new Error(`No speech was found in this ${siteName(url)} video.`);
  return j;
}
