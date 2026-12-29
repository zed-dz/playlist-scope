// Client for the local Playlist Scope engine (engine/server.py).
//
// The engine runs on the user's PC and does what a browser can't: download
// videos, read real YouTube captions, run Whisper on the GPU, and cut clips.
// When the app is served BY the engine (http://127.0.0.1:8775) calls are
// same-origin. When it runs elsewhere (vite dev, Netlify) we call the engine
// at 127.0.0.1:8775 directly; the engine allows those origins via CORS.

import { useEffect, useState } from 'react';
import { addPhone, canPhoneFiles, mediaUrl, needPhoneVideo, phoneClip, phoneVideo } from './phoneFiles.js';

const DEFAULT_PORT = 8775;

function computeBase() {
  try {
    const override = localStorage.getItem('ps_engine_url');
    if (override) return override.replace(/\/$/, '');
  } catch {}
  if (typeof window !== 'undefined' && window.location.port === String(DEFAULT_PORT)) return '';
  return `http://127.0.0.1:${DEFAULT_PORT}`;
}

export const ENGINE_BASE = computeBase();

// Access token for an engine running on a server (cloud mode). Empty on your PC.
function readToken() {
  try {
    // Phone mode: the PC shows a link like http://192.168.1.5:8775/?k=SECRET.
    // Keep the secret, then remove it from the address bar.
    const u = new URL(window.location.href);
    const k = u.searchParams.get('k');
    if (k && /^[\w-]{24,}$/.test(k)) {
      localStorage.setItem('ps_engine_token', k);
      u.searchParams.delete('k');
      window.history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
    return localStorage.getItem('ps_engine_token') || '';
  } catch { return ''; }
}
export const ENGINE_TOKEN = readToken();
export const isRemoteEngine = /^https:\/\//.test(ENGINE_BASE);
export function engineHeaders(extra = {}) {
  const h = { 'x-ps-client': '1', ...extra };
  if (ENGINE_TOKEN) h.Authorization = `Bearer ${ENGINE_TOKEN}`;
  return h;
}
// For <video src> and download links, which cannot send headers.
export function withToken(url) {
  return ENGINE_TOKEN ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(ENGINE_TOKEN)}` : url;
}
// Save a server engine (URL + token) and reload so every part of the app uses it.
export function connectRemoteEngine(url, token) {
  try {
    localStorage.setItem('ps_engine_url', url.trim().replace(/\/$/, ''));
    if (token) localStorage.setItem('ps_engine_token', token.trim()); else localStorage.removeItem('ps_engine_token');
  } catch {}
  window.location.reload();
}
export function disconnectEngine() {
  try { localStorage.removeItem('ps_engine_url'); localStorage.removeItem('ps_engine_token'); } catch {}
  window.location.reload();
}

// Only talk to the engine on its own page, or after the user chose to connect
// (otherwise every visitor of the public site would ping their own PC and get
// console errors).
function engineAllowed() {
  if (ENGINE_BASE === '') return true;
  try { return !!localStorage.getItem('ps_engine_url'); } catch { return false; }
}

// Called from the "Connect" button when the app runs outside the engine.
export function connectEngine(url = `http://127.0.0.1:${DEFAULT_PORT}`) {
  try { localStorage.setItem('ps_engine_url', url); } catch {}
  window.location.reload();
}
export const engineOpenUrl = `http://127.0.0.1:${DEFAULT_PORT}`;

// The page came from the engine itself: it is there. Two misses turn it off.
export const engineState = { online: ENGINE_BASE === '', health: null, checkedAt: 0, looking: engineAllowed() };
const listeners = new Set();

// The Vercel cloud engine stops by itself after its time is up: while the app is open on it,
// ask the website for 30 more minutes every 10 minutes.
let keptAt = 0;
function keepSandbox() {
  if (Date.now() - keptAt < 10 * 60 * 1000) return;
  keptAt = Date.now();
  fetch('https://playlist-scope.vercel.app/api/engine-cloud', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ENGINE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'keepalive', minutes: 30 }),
  }).catch(() => {});
}

// A busy PC (Whisper on the GPU, a big download) can answer slowly. Only show
// "Engine off" after two misses in a row, so the dot does not flap.
let misses = 0;
export async function probeEngine(timeoutMs = 6000) {
  if (!engineAllowed()) {
    engineState.online = false;
    engineState.checkedAt = Date.now();
    return false;
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${ENGINE_BASE}/api/engine/health`, { signal: ctrl.signal, headers: ENGINE_TOKEN ? { Authorization: `Bearer ${ENGINE_TOKEN}` } : {} });
    const h = r.ok ? await r.json() : null;
    engineState.online = !!(h && h.ok);
    engineState.authFailed = r.status === 401;
    engineState.health = h;
    misses = 0; engineState.looking = false;
    if (h?.cloud === 'sandbox') keepSandbox();
  } catch {
    misses += 1;
    // The PC is known (this page came from it, or the phone is linked to it): say "looking", not "off", until it missed three times.
    if (misses >= 3) engineState.looking = false;
    else if (engineState.looking) setTimeout(probeEngine, 1200);
    if (!engineState.online || misses >= 2) {
      engineState.online = false;
      engineState.health = null;
    }
  } finally {
    clearTimeout(t);
    engineState.checkedAt = Date.now();
    listeners.forEach(fn => fn({ ...engineState }));
  }
  return engineState.online;
}

// React hook: live engine status. One check every 10 s for the whole app, however many parts use it.
let users = 0, clockId = null;
export function useEngine() {
  const [state, setState] = useState({ ...engineState });
  useEffect(() => {
    listeners.add(setState);
    setState({ ...engineState });
    if (!users && Date.now() - engineState.checkedAt > 3000) probeEngine();
    if (!users++) clockId = setInterval(() => probeEngine(), 10000);
    return () => { listeners.delete(setState); if (!--users) clearInterval(clockId); };
  }, []);
  return state;
}

export async function eFetch(path, { method = 'GET', body, signal } = {}) {
  const headers = engineHeaders();
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(`${ENGINE_BASE}${path}`, {
    method, headers, signal, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!r.ok) {
    const msg = data?.error?.message || data?.detail || data?.raw || `HTTP ${r.status}`;
    const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
    err.status = r.status;
    err.data = data;
    throw err;
  }
  return data;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Poll a job until it is done/error. onTick receives every snapshot.
export async function pollJob(path, { onTick, intervalMs = 1000, signal } = {}) {
  for (;;) {
    if (signal?.aborted) throw new Error('canceled');
    const j = await eFetch(path, { signal });
    onTick?.(j);
    if (['done', 'error', 'canceled'].includes(j.status)) {
      if (j.status === 'error') throw new Error(j.error || 'job failed');
      if (j.status === 'canceled') throw new Error('canceled');
      return j;
    }
    await sleep(intervalMs);
  }
}

// ---------------------------------------------------------------- features
export async function engineIngest(url, { maxVideos = 50, comments = 25, onProgress, signal } = {}) {
  const { id } = await eFetch('/api/ingest', { method: 'POST', body: { url, max_videos: maxVideos, comments } });
  const job = await pollJob(`/api/ingest/${id}`, { onTick: j => onProgress?.(j.progress || {}), signal, intervalMs: 800 });
  return job.result;
}

export const downloadsApi = {
  list: () => eFetch('/api/downloads'),
  add: (opts) => eFetch('/api/downloads', { method: 'POST', body: opts }),
  action: (id, action) => eFetch(`/api/downloads/${id}/${action}`, { method: 'POST' }),
  open: (body = {}) => eFetch('/api/open', { method: 'POST', body }),
};

// The PC when it is on, else the phone itself (lib/phoneFiles.js).
export const canDownload = (online) => online || canPhoneFiles();
export const addDownload = (opts) => (engineState.online ? downloadsApi.add(opts) : addPhone(opts));

export async function startTranscription({ videoId, url, language = 'auto', model, title }) {
  return eFetch('/api/transcribe', { method: 'POST', body: { video_id: videoId, url, language, model, title } });
}

export const transcribeJob = (id) => eFetch(`/api/transcribe/${id}`);
export const cancelTranscription = (id) => eFetch(`/api/transcribe/${id}/cancel`, { method: 'POST' });
export const transcriptFor = (videoId) => eFetch(`/api/transcript/${encodeURIComponent(videoId)}`);
export const pauseTranscription = (id, resume = false) => eFetch(`/api/transcribe/${id}/${resume ? 'resume' : 'pause'}`, { method: 'POST' });
export const listTranscriptions = () => eFetch('/api/transcribe');
// Pick the right word for a marked word (line = n-th non-empty line, i = word in the line).
export const fixWord = (videoId, body) => eFetch(`/api/transcript/${encodeURIComponent(videoId)}/fix`, { method: 'POST', body });
export const fixStats = () => eFetch('/api/fixes');

export async function polishLines(lines, title) {
  if (!engineState.online) return (await import('./aiLines.js')).polishLines(lines, title);
  return eFetch('/api/polish', { method: 'POST', body: { lines, title } });
}

export async function translateLines(lines, target, title) {
  if (!engineState.online) return (await import('./aiLines.js')).translateLines(lines, target, title);
  return eFetch('/api/translate-lines', { method: 'POST', body: { lines, target, title } });
}

/** -> {video, src, phone?}: a copy on the PC first, else one on this phone. */
export async function hasLocalVideo(videoId, url = '') {
  if (engineState.online) {
    try { const r = await eFetch(`/api/media/has/${encodeURIComponent(videoId)}`); if (r.video) return { ...r, src: localVideoUrl(videoId) }; } catch { /* the phone may have it */ }
  }
  const f = phoneVideo(videoId, url);
  return f ? { video: true, phone: true, src: mediaUrl(f.uri) } : { video: false };
}

export const localVideoUrl = (videoId) => withToken(`${ENGINE_BASE}/api/media/video/${encodeURIComponent(videoId)}`);
export const jobFileUrl = (jobId) => withToken(`${ENGINE_BASE}/api/media/job/${encodeURIComponent(jobId)}`);
export const clipUrl = (clipId) => (clipId.startsWith('phone:') ? mediaUrl(clipId.slice(6)) : withToken(`${ENGINE_BASE}/api/media/clip/${encodeURIComponent(clipId)}`));

export async function makeClip({ videoId, url, ranges, title, burn, segments, onProgress, onJob }) {
  if ((await hasLocalVideo(videoId, url)).phone) return phoneClip({ videoId, url, ranges, title, burn, segments, onProgress, onJob });
  const job = await eFetch('/api/clips', { method: 'POST', body: { video_id: videoId, ranges, title, burn, segments } });
  return pollJob(`/api/clips/${job.id}`, { onTick: onProgress, intervalMs: 1200 });
}

export const getSettings = () => eFetch('/api/engine/settings');
export const saveSettings = (patch) => eFetch('/api/engine/settings', { method: 'POST', body: patch });

// Download a video (if needed) and wait until the file exists.
export async function ensureLocalVideo(video, { quality = '720', onProgress, signal } = {}) {
  const has = await hasLocalVideo(video.id, video.url);
  if (has.video) return true;
  if (!engineState.online) {
    if (!canPhoneFiles()) throw new Error('This needs the Fahm app on the phone, or your PC.');
    return needPhoneVideo(video, { quality, onProgress, signal });
  }
  // Reuse a download that is already running for this video.
  const ACTIVE = ['starting', 'queued', 'downloading', 'processing'];
  const { jobs: current } = await downloadsApi.list();
  let jobId = current.find(x => x.video_id === video.id && x.kind !== 'audio' && ACTIVE.includes(x.status))?.id;
  if (!jobId) {
    const { jobs } = await downloadsApi.add({ urls: [video.url], kind: 'video', quality });
    jobId = jobs[0];
  }
  for (;;) {
    await sleep(1200);
    if (signal?.aborted) throw new Error('stopped');
    const { jobs: all } = await downloadsApi.list();
    const j = all.find(x => x.id === jobId);
    if (!j) throw new Error('download disappeared');
    onProgress?.(j);
    if (j.status === 'done') return true;
    if (j.status === 'paused') throw new Error('download paused (resume it in the Downloads tab)');
    if (['error', 'canceled'].includes(j.status)) throw new Error(j.error || 'download failed');
  }
}

// Upload one of your own audio/video files. The engine saves it, treats it
// like a download (player, clips, save) and starts a transcription.
export function uploadForTranscription(file, { language = 'auto', onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const q = new URLSearchParams({ name: file.name, language });
    xhr.open('POST', `${ENGINE_BASE}/api/upload?${q}`);
    const h = engineHeaders({ 'Content-Type': 'application/octet-stream' });
    for (const [k, v] of Object.entries(h)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && data) resolve(data);
      else reject(new Error(data?.detail || data?.error?.message || `Upload failed (HTTP ${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed: the engine did not answer.'));
    xhr.onabort = () => reject(new Error('stopped'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    window.__psUp = (window.__psUp || 0) + 1; xhr.onloadend = () => { window.__psUp--; };   // no reload during an upload
    xhr.send(file);
  });
}

// Phone mode: links that open this app on a phone on the same Wi-Fi (PC only).
export async function phoneLinks() {
  // Only the PC itself may show the secret link; skip the call everywhere else
  // (the cloud site, the phone) so no failed request shows up.
  const h = typeof window !== 'undefined' ? window.location.hostname : '';
  if (!(h === '127.0.0.1' || h === 'localhost') || !engineState.online) return { on: false };
  const r = await fetch(`${ENGINE_BASE}/api/engine/phone-link`, { headers: engineHeaders() });
  if (!r.ok) return { on: false };
  return r.json();
}

// ---------------------------------------------------------------- Telegram (engine/telegram_src.py)
export const studyApi = {
  list: () => eFetch('/api/study'),
  doc: (videoId) => eFetch(`/api/study/${encodeURIComponent(videoId)}`, { signal: AbortSignal.timeout(20000) }),
  source: (url, language = 'auto') => eFetch('/api/study/source', { method: 'POST', body: { url, language } }),
  files: (files, title = '') => eFetch('/api/study/files', { method: 'POST', body: { files, title } }),
  job: (id) => eFetch(`/api/study/jobs/${encodeURIComponent(id)}`),
  add: (body) => eFetch('/api/study/add', { method: 'POST', body }),
  remake: (videoId) => eFetch(`/api/study/${encodeURIComponent(videoId)}/remake`, { method: 'POST' }),
  // pause | resume | stop | delete (files: also the audio/video this app downloaded)
  control: (videoId, action, files = false) => eFetch(`/api/study/${encodeURIComponent(videoId)}/control`, { method: 'POST', body: { action, files } }),
  find: (q = '', kind = '') => eFetch(`/api/study/find?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}`),
  folders: () => eFetch('/api/engine/folders'),
  warm: () => eFetch('/api/engine/warm', { method: 'POST' }).catch(() => null),
  openFolder: (folder) => eFetch('/api/open', { method: 'POST', body: { folder } }),
  openFile: (video_id) => eFetch('/api/open', { method: 'POST', body: { video_id } }),
  pageUrl: (videoId) => withToken(`${ENGINE_BASE}/api/study/${encodeURIComponent(videoId)}.html`),
  seriesUrl: (name) => withToken(`${ENGINE_BASE}/api/study/series.html?series=${encodeURIComponent(name)}`),
};

// A second copy of the lessons (engine/backup.py) and the notes the phone made alone
export const storageApi = {
  get: () => eFetch('/api/storage'),
  clean: (keys) => eFetch('/api/storage/clean', { method: 'POST', body: { keys } }),
  sound: (id) => eFetch(`/api/storage/sound/${encodeURIComponent(id)}`, { method: 'POST' }),
};
export const backupApi = {
  status: () => eFetch('/api/backup'),
  run: () => eFetch('/api/backup/run', { method: 'POST' }),
  restore: (ids) => eFetch('/api/backup/restore', { method: 'POST', body: { ids } }),
  phone: () => eFetch('/api/backup/phone'),
  phoneNote: (id) => eFetch(`/api/backup/phone/${encodeURIComponent(id)}`),
  dropPhoneNote: (id) => eFetch(`/api/backup/phone/${encodeURIComponent(id)}/delete`, { method: 'POST' }),
  sendPhoneNote: (id, body) => eFetch(`/api/backup/phone/${encodeURIComponent(id)}`, { method: 'POST', body }),
  // the lesson page without the PC's address in it, to keep on the phone
  pageCopy: async (id) => {
    const r = await fetch(`${ENGINE_BASE}/api/study/${encodeURIComponent(id)}.html?copy=1`, { headers: engineHeaders() });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  },
};

// Lesson pack: one lesson -> slide deck + guidebook (PDF + Word) + proofreading report
export const packApi = {
  list: () => eFetch('/api/packs'),
  make: (body) => eFetch('/api/pack/make', { method: 'POST', body }),
  get: (id) => eFetch(`/api/pack/${encodeURIComponent(id)}`),
  stop: (id) => eFetch(`/api/pack/${encodeURIComponent(id)}/stop`, { method: 'POST' }),
  teach: (id) => eFetch(`/api/pack/${encodeURIComponent(id)}/teach`, { method: 'POST' }),
  remove: (id) => eFetch(`/api/pack/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  fileUrl: (id, name, download = false) => withToken(`${ENGINE_BASE}/api/pack/${encodeURIComponent(id)}/file/${encodeURIComponent(name)}${download ? '?download=1' : ''}`),
};

// تصوير المسائل: one question of the Sharia, laid out from the books
export const masailApi = {
  list: () => eFetch('/api/masail'),
  make: (text, id = '') => eFetch('/api/masail', { method: 'POST', body: { text, id } }),
  get: (id) => eFetch(`/api/masail/${encodeURIComponent(id)}`),
  take: (m) => eFetch('/api/masail/take', { method: 'POST', body: m }),
  stop: (job) => eFetch(`/api/masail/job/${encodeURIComponent(job)}/stop`, { method: 'POST' }),
  remove: (id) => eFetch(`/api/masail/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// Follow a Telegram channel or a YouTube channel / playlist: the PC checks for new uploads
export const followApi = {
  list: () => eFetch('/api/follow'),
  add: (link, every_h = 6, backfill = false) => eFetch('/api/follow', { method: 'POST', body: { link, every_h, backfill } }),
  check: (id) => eFetch(`/api/follow/${encodeURIComponent(id)}/check`, { method: 'POST' }),
  update: (id, body) => eFetch(`/api/follow/${encodeURIComponent(id)}`, { method: 'POST', body }),
  remove: (id) => eFetch(`/api/follow/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export const telegramApi = {
  status: () => eFetch('/api/telegram/status'),
  saveApp: (api_id, api_hash) => eFetch('/api/telegram/app', { method: 'POST', body: { api_id, api_hash } }),
  login: (body) => eFetch('/api/telegram/login', { method: 'POST', body }),
  logout: () => eFetch('/api/telegram/logout', { method: 'POST' }),
  scan: (link) => eFetch('/api/telegram/scan', { method: 'POST', body: { link } }),
  scanJob: (id) => eFetch(`/api/telegram/scan/${id}`),
  channels: () => eFetch('/api/telegram/channels'),
  channel: (id) => eFetch(`/api/telegram/channels/${encodeURIComponent(id)}`),
  process: (body) => eFetch('/api/telegram/process', { method: 'POST', body }),
  transcript: (videoId) => eFetch(`/api/transcript/${encodeURIComponent(videoId)}`),
};
