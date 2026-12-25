// Downloads and clips on the phone itself, with no PC: the app gets the video (Fetch.kt), joins it, and puts
// it in Downloads/Fahm. The list has the same shape as the PC's, so one screen shows both.
import { native } from './native.js';
import { grabError } from './links.js';

const KEY = 'ps:downloads', AT_ONCE = 2;
const subs = new Set();
const live = new Map();          // id -> the running native job
let jobs = null;

function load() {
  if (jobs) return jobs;
  try { jobs = JSON.parse(native.kvGet(KEY) || '[]'); } catch { jobs = []; }
  // the app was closed while these ran: their parts are kept, so they go on when you press Resume
  jobs = jobs.map(j => (['starting', 'queued', 'downloading', 'processing'].includes(j.status) ? { ...j, status: 'paused', speed: 0 } : j));
  return jobs;
}
const save = () => { native.kvSet(KEY, JSON.stringify(jobs.map(({ speed, eta, ...j }) => j))); };
const tell = () => { subs.forEach(f => f(jobs)); };
let t = 0;
function set(id, patch, now = true) {
  jobs = load().map(j => (j.id === id ? { ...j, ...patch } : j)); tell();
  if (now) { clearTimeout(t); save(); } else if (!t) t = setTimeout(() => { t = 0; save(); }, 3000);
}
const get = (id) => load().find(j => j.id === id);

export const canPhoneFiles = () => native.canFetch;
export function onPhoneFiles(f) { subs.add(f); f(load()); return () => subs.delete(f); }
export const phoneJobsList = () => load();

const isList = (u) => (/youtube\.com|youtu\.be/.test(u) ? !/[?&]v=|youtu\.be\/|\/shorts\//.test(u) && /[?&]list=|\/(@|channel\/|c\/|user\/|playlist)/.test(u) : /\/(playlists?|sets|albums?|showcase|channels?)\/[^/]+/.test(u));
const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Same options as the PC: {urls, kind, quality, subs, transcribe}. A playlist becomes one row for each video. */
export async function addPhone({ urls, kind = 'video', quality = kind === 'audio' ? 'm4a' : '1080', subs: withSubs = false, transcribe = false }) {
  const made = [];
  const row = (url, extra = {}) => { const j = { id: newId(), url, title: url, kind, quality, subs: withSubs, transcribe, status: 'queued', progress: 0, created: Date.now(), ...extra }; made.push(j.id); return j; };
  load();
  for (const url of urls) {
    if (!isList(url)) { jobs = [...jobs, row(url)]; continue; }
    const j = row(url, { status: 'starting', list: true });
    jobs = [...jobs, j]; tell();
    read(j);
  }
  save(); tell(); pump();
  return { jobs: made };
}
async function read(j) {
  try {
    const r = await native.fetchList(j.url, job => live.set(j.id, job));
    if (!get(j.id)) return;
    r.entries = (r.entries || []).filter(e => e.title || !/youtu/.test(e.url));   // YouTube gives no title for a deleted or private video
    if (!r.entries?.length) throw new Error('No videos were found behind this link.');
    const { id: _, list, ...same } = j;
    jobs = load().flatMap(x => (x.id !== j.id ? [x] : r.entries.map(e => ({ ...same, id: newId(), url: e.url, title: e.title || e.url, playlist: r.title || '', status: 'queued' }))));
    save(); tell(); pump();
  } catch (e) { if (get(j.id)?.status === 'starting') set(j.id, { status: 'error', error: said(j.url, e) }); } finally { live.delete(j.id); }
}
function said(url, e) {
  const m = String(e?.message || e).replace(/^ERROR:\s*/, '');
  if (/^(The phone|No videos)/.test(m)) return m;
  if (/timed out|resolve host|getaddrinfo|network|connection|unreachable/i.test(m) || navigator.onLine === false) return 'The internet stopped. Press Retry to go on from here.';
  return /no sound/i.test(m) ? 'This video has no sound.' : grabError(url, m).message;
}

function pump() {
  if (!canPhoneFiles()) return;
  while (load().filter(j => ['downloading', 'processing'].includes(j.status)).length < AT_ONCE) {
    const j = jobs.find(x => x.status === 'queued');
    if (!j) return;
    set(j.id, { status: 'downloading', error: '' });
    run(j);
  }
}
async function run(j) {
  try {
    const r = await native.fetchVideo(j.url, { key: j.id, kind: j.kind, quality: j.quality, subs: !!j.subs }, (e) => {
      if (get(j.id)?.status === 'paused') return;
      const save_ = e.step === 'save';
      set(j.id, { status: save_ || e.step === 'sound' ? 'processing' : 'downloading', ...(e.title ? { title: e.title } : {}),
        ...(e.step === 'get' ? { progress: e.progress, total: e.total || 0, downloaded: (e.total || 0) * e.progress, speed: e.speed || 0, eta: e.eta >= 0 ? e.eta : null } : {}) }, false);
    }, job => live.set(j.id, job));
    if (!get(j.id)) return;
    set(j.id, { status: 'done', progress: 1, title: r.title || j.title, video_id: r.id, link: r.link, duration: r.duration, uploader: r.uploader, files: r.files, total: r.files.reduce((n, f) => n + f.size, 0), done_at: Date.now() });
    window.dispatchEvent(new CustomEvent('ps-phone-file', { detail: r.id }));
    if (j.transcribe) { const { addLink } = await import('./phoneJobs.js'); addLink(j.url); }
  } catch (e) {
    if (get(j.id) && !['paused', 'canceled'].includes(get(j.id).status)) set(j.id, { status: 'error', speed: 0, error: said(j.url, e) });
  } finally { live.delete(j.id); pump(); }
}
const halt = (id) => { const job = live.get(id); if (job) { live.delete(id); native.stopJob(job); } };

/** pause | resume | cancel | remove, or for all: pause | resume | clear */
export function phoneAct(id, action) {
  load();
  if (id === 'all') {
    if (action === 'pause') jobs.filter(j => ['starting', 'queued', 'downloading', 'processing'].includes(j.status)).forEach(j => phoneAct(j.id, 'pause'));
    if (action === 'resume') jobs.filter(j => j.status === 'paused').forEach(j => phoneAct(j.id, 'resume'));
    if (action === 'clear') { jobs = jobs.map(j => (j.status === 'done' ? { ...j, hidden: true } : j)); save(); tell(); }
    return;
  }
  const j = get(id); if (!j) return;
  if (action === 'pause') { set(id, { status: 'paused', speed: 0 }); halt(id); pump(); }
  else if (action === 'resume') { if (j.list) { set(id, { status: 'starting', error: '' }); read(j); } else { set(id, { status: 'queued', error: '' }); pump(); } }
  else if (action === 'erase') {
    const left = (j.files || []).filter(f => native.fileThere(f.uri) && !native.fileRemove(f.uri));
    if (left.length) return 'The phone did not let Fahm delete this file. Delete it in the Files app, in Downloads/Fahm.';
    jobs = jobs.filter(x => x.id !== id); save(); tell();
  }
  else if (action === 'cancel') { set(id, { status: 'canceled', speed: 0, progress: 0 }); halt(id); setTimeout(() => native.fetchDrop(id), 1500); pump(); }
  else if (action === 'remove') { halt(id); native.fetchDrop(id); if (j.status === 'done') set(id, { hidden: true }); else { jobs = jobs.filter(x => x.id !== id); save(); tell(); } }
}

/** The video of this lesson in Downloads/Fahm, if it is still there. */
export function phoneVideo(videoId, url = '') {
  if (!canPhoneFiles()) return null;
  for (const j of [...load()].reverse()) {
    if (j.status !== 'done' || j.kind === 'audio' || !(j.video_id === videoId || (url && (j.url === url || j.link === url)))) continue;
    const f = (j.files || []).find(x => /^video\//.test(x.mime));
    if (f && native.fileThere(f.uri)) return f;
  }
  return null;
}
export const mediaUrl = (uri) => `https://appassets.androidplatform.net/fahm-media?u=${encodeURIComponent(uri)}`;

/** Downloads the video when it is not here yet, and waits for it. */
export function needPhoneVideo(video, { quality = '720', onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (phoneVideo(video.id, video.url)) { resolve(true); return; }
    let id = load().find(j => j.url === video.url && j.kind !== 'audio' && !['done', 'canceled'].includes(j.status))?.id;
    let off = () => {};
    const look = (list) => {
      const j = list.find(x => x.id === id); if (!id) return;
      if (signal?.aborted) { off(); reject(new Error('stopped')); return; }
      if (!j) { off(); reject(new Error('The download was removed.')); return; }
      onProgress?.(j);
      if (j.status === 'done') { off(); resolve(true); }
      else if (j.status === 'paused') { off(); reject(new Error('The download is paused. Resume it in Downloads.')); }
      else if (['error', 'canceled'].includes(j.status)) { off(); reject(new Error(j.error || 'The download stopped.')); }
    };
    const watch = () => { subs.add(look); off = () => subs.delete(look); look(load()); };
    if (id) { if (['paused', 'error'].includes(get(id).status)) phoneAct(id, 'resume'); watch(); }
    else addPhone({ urls: [video.url], kind: 'video', quality }).then(r => { id = r.jobs[0]; watch(); }, reject);
  });
}

/** A clip, a highlight video or a subtitled copy, made by the phone. */
export async function phoneClip({ videoId, url, ranges, title, burn, segments, onProgress, onJob }) {
  const v = phoneVideo(videoId, url);
  if (!v) throw new Error('Download the video first.');
  const cues = burn ? (segments || []).map((s, i) => ({ start: s.start, end: s.start + (s.duration || Math.max(1, ((segments[i + 1]?.start ?? s.start + 4) - s.start))), text: s.text }))
    .map((c, i, a) => ({ ...c, end: a[i + 1] ? Math.min(c.end, Math.max(c.start + 0.3, a[i + 1].start)) : c.end })) : [];
  const r = await native.cutVideo({ uri: v.uri, name: title, ranges: ranges || [], cues }, e => onProgress?.({ progress: e.progress }), onJob);
  return { id: `phone:${r.uri}`, uri: r.uri, mime: r.mime, output: `Downloads/Fahm/${r.name}`, phone: true };
}
