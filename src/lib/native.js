// Promise wrapper over the phone app's PSNative bridge (android/BRIDGE.md).
// In a normal browser `native.ok` is false and every job call throws.

import { forPaper } from './paper.js';

const N = () => (typeof window !== 'undefined' ? window.PSNative : undefined);
const handlers = new Map();      // job -> {onEvent}
const shareListeners = new Set();

function install() {
  if (typeof window === 'undefined' || window.__psNativeInstalled) return;
  window.__psNativeInstalled = true;
  const prev = window.PSNativeEvent;
  window.PSNativeEvent = (ev) => {
    try {
      const e = typeof ev === 'string' ? JSON.parse(ev) : ev;
      if (e?.job === 'share') { shareListeners.forEach(f => f(e)); return; }
      const h = handlers.get(e?.job);
      if (h) h(e);
      else window.dispatchEvent(new CustomEvent('ps-native', { detail: e }));
    } catch { /* ignore a bad event */ }
    if (typeof prev === 'function') try { prev(ev); } catch { /* ignore */ }
  };
}
install();

// A link shared to the app can arrive before React has mounted. Keep it until App takes it.
if (typeof window !== 'undefined' && !window.__psShareBuffer) {
  window.__psShareBuffer = true;
  window.addEventListener('ps-shared', (e) => { if (!window.__psSharedTaken) window.__psSharedPending = e.detail; });
}

let seq = 0;
const newJob = (kind) => `${kind}:${Date.now().toString(36)}${(seq++).toString(36)}`;

// Run a bridge job; resolves with the 'done' event.
function run(kind, start, onProgress, onJob) {
  return new Promise((resolve, reject) => {
    const job = newJob(kind);
    onJob?.(job);
    handlers.set(job, (e) => {
      if (e.type === 'progress') onProgress?.(e);
      else if (e.type === 'done') { handlers.delete(job); resolve(e); }
      else if (e.type === 'error') { handlers.delete(job); reject(new Error(e.message || 'The phone could not do this.')); }
    });
    try { start(job); } catch (err) { handlers.delete(job); reject(err); }
  });
}

// Two lessons can have the same file name. Fahm writes over its own older file of that name, so the second
// lesson gets "(2)". owner: whose file it is.
function ownName(name, ext, owner) {
  const all = parse(native.kvGet('ps:names') || '{}', {}) || {};
  for (let i = 1; ; i++) {
    const n = i === 1 ? name : `${name} (${i})`, key = `${n}.${ext}`;
    if (all[key] && all[key] !== owner) continue;
    if (!all[key]) native.kvSet('ps:names', JSON.stringify({ ...all, [key]: owner }));
    return n;
  }
}

function parse(s, fallback) { try { return JSON.parse(s); } catch { return fallback; } }

export const native = {
  get ok() { const n = N(); return !!(n && typeof n.bridgeVersion === 'function' && n.bridgeVersion() >= 2); },
  get inApp() { return !!N(); },

  models() { return this.ok ? parse(N().models(), []) : []; },
  hasModel(kind) { return this.models().some(m => m.kind === kind && m.installed); },
  freeSpaceMb() { return this.ok ? Number(N().freeSpaceMb()) || 0 : 0; },
  download(id, onProgress) {
    return new Promise((resolve, reject) => {
      const job = `dl:${id}`;
      handlers.set(job, (e) => {
        if (e.type === 'progress') onProgress?.(e);
        else if (e.type === 'done') { handlers.delete(job); resolve(e); }
        else if (e.type === 'error') { handlers.delete(job); reject(new Error(e.message || 'Download failed.')); }
      });
      N().downloadModel(id);
    });
  },
  watchDownload(id, onEvent) { handlers.set(`dl:${id}`, onEvent); return () => handlers.delete(`dl:${id}`); },
  cancelDownload(id) { N()?.cancelDownload?.(id); },
  // Stop every phone job now running (speech-to-text, OCR, AI): used by the Stop button.
  stopAll() {
    for (const [job, h] of [...handlers.entries()]) {
      if (!/^(stt|ocr|llm|grab):/.test(job)) continue;  // a recording, a voice and a model download have their own Stop
      try { N()?.cancelJob?.(job); } catch { /* ignore */ }
      h({ type: 'error', message: 'Stopped.' });
    }
  },
  deleteModel(id) { N()?.deleteModel?.(id); },

  // The phone is paired with a PC (it may be off right now).
  hasPc() { try { return !!N()?.hasPc?.(); } catch { return false; } },
  // Call the paired PC's engine through the app (only /api/telegram/... paths).
  async pcRequest(method, path, body) {
    const e = await run('pc', (job) => N().pcRequest(job, method, path, body ? JSON.stringify(body) : ''));
    const d = parse(e.body || '', {});
    if (e.status >= 400) throw new Error(d.detail || d.error?.message || `Your PC answered ${e.status}.`);
    return d;
  },
  // guard {minTps, graceMs, maxMs}: stop the job when the phone is too slow
  // (for example when its memory is full), so the app never hangs on it.
  async llm(system, prompt, maxTokens = 2500, onProgress, guard) {
    let jobId = null, timer = null;
    const t0 = Date.now();
    let tokens = 0;
    const stop = new Promise((_, reject) => {
      if (!guard) return;
      timer = setInterval(() => {
        const ms = Date.now() - t0;
        const slow = ms > (guard.graceMs || 45000) && tokens / (ms / 1000) < (guard.minTps || 1.5);
        if (slow || ms > (guard.maxMs || 180000)) {
          clearInterval(timer);
          try { N()?.cancelJob?.(jobId); } catch { /* ignore */ }
          try { localStorage.setItem('fahm-llm-slow', JSON.stringify({ at: Date.now(), tps: tokens / (ms / 1000) })); } catch { /* ignore */ }
          const err = new Error('The phone is too slow for the AI right now. The quick notes stay.');
          err.tooSlow = true;
          reject(err);
        }
      }, 2000);
    });
    try {
      const e = await Promise.race([
        run('llm', (job) => { jobId = job; N().llm(job, system, prompt, maxTokens); }, (p) => { tokens = p.tokens || tokens; onProgress?.(p); }),
        stop,
      ]);
      return e.text || '';
    } finally { if (timer) clearInterval(timer); }
  },
  async ocr(base64, lang = 'auto') {
    const e = await run('ocr', (job) => N().ocr(job, base64, lang));
    return e.text || '';
  },
  // The phone AI was too slow in the last 3 days: do not start it again (it only drains the battery).
  llmTooSlow() {
    try { const r = JSON.parse(localStorage.getItem('fahm-llm-slow') || 'null'); return !!r && Date.now() - r.at < 3 * 864e5; } catch { return false; }
  },
  installed(id) { return this.models().some(m => m.id === id && m.installed); },
  async stt(path, lang = 'auto', onProgress, modelId) {
    if (modelId && N()?.sttWithModel) return run('stt', (job) => N().sttWithModel(job, path, lang, modelId), onProgress);
    return run('stt', (job) => N().stt(job, path, lang), onProgress);
  },
  // The app has its own video reader (YouTube, TikTok, Instagram, Facebook, X… any link).
  get canGrab() { return this.ok && typeof N().grab === 'function'; },
  grab(url, onProgress) { return run('grab', (job) => N().grab(job, url), onProgress); },
  // A page of a scholar's site, read by the phone itself (bridge 10). '' when this app cannot.
  readPage(url) { return this.ok && typeof N().readPage === 'function' ? run('page', (job) => N().readPage(job, url)).then(d => d.text || '') : Promise.resolve(''); },
  // The phone's own voice (offline when the Arabic voice is installed in Android).
  get canSpeak() { return this.ok && typeof N().speak === 'function'; },
  speak(text, lang, rate = 1) { return run('say', (job) => N().speak(job, text, lang, rate)); },
  stopSpeak() { try { N()?.stopSpeak?.(); } catch { /* an older app */ } },
  // A daily reminder to review. '' = off, else 'HH:MM' (bridge 7).
  get canRemind() { return this.ok && typeof N().setReminder === 'function'; },
  reminder() { try { return N()?.getReminder?.() || ''; } catch { return ''; } },
  setReminder(at) {
    const ar = document.documentElement.lang === 'ar';
    try { return !!N().setReminder(at, ar ? 'وقت المراجعة' : 'Time to review', ar ? 'بطاقاتك في انتظارك. عشر دقائق تكفي.' : 'Your cards are waiting. Ten minutes is enough.'); } catch { return false; }
  },
  // PDF, Word and slides straight into Downloads/Fahm (bridge 9).
  get canMakeFiles() { return this.ok && typeof N().makeFile === 'function'; },
  makeFile(html, name, kind, onProgress, owner = name) {
    const as = ownName(name, kind === 'docx' ? 'docx' : 'pdf', `${owner}:${kind}`);
    return run('paper', (job) => N().makeFile(job, kind === 'slides' ? html : forPaper(html), as, kind), onProgress);
  },
  // A file, a clip or a recording is on its way: the app stays on this page until it is done.
  working() { return [...handlers.keys()].some(j => /^(paper|get|cut|grab|rec):/.test(j)); },
  fileThere(uri) { try { return !!uri && !!N()?.fileThere?.(uri); } catch { return false; } },
  showFile(uri, mime, how = 'open') { try { return !!N()?.showFile?.(uri, mime, how); } catch { return false; } },
  // Videos, clips and playlists straight into Downloads/Fahm, with no PC (bridge 9). onJob gives the id for stopJob.
  get canFetch() { return this.ok && typeof N().fetchVideo === 'function'; },
  fetchVideo(url, opts, onProgress, onJob) { return run('get', (job) => N().fetchVideo(job, url, JSON.stringify(opts)), onProgress, onJob); },
  fetchList(url, onJob) { return run('get', (job) => N().fetchList(job, url), null, onJob); },
  fetchDrop(key) { try { N()?.fetchDrop?.(key); } catch { /* nothing kept */ } },
  fileRemove(uri) { try { return !!N()?.fileRemove?.(uri); } catch { return false; } },
  cutVideo(opts, onProgress, onJob) { return run('cut', (job) => N().cutVideo(job, JSON.stringify(opts)), onProgress, onJob); },
  stopJob(job) {
    try { N()?.cancelJob?.(job); } catch { /* ignore */ }
    handlers.get(job)?.({ type: 'error', message: 'Stopped.' });
  },
  // Small lists the PC's page and the app's own page share. In a browser: its own storage.
  kvGet(key) { try { const n = N(); return (typeof n?.kvGet === 'function' ? n.kvGet(key) : localStorage.getItem(key)) || ''; } catch { return ''; } },
  kvSet(key, value) { try { const n = N(); if (typeof n?.kvSet === 'function') return !!n.kvSet(key, value); localStorage.setItem(key, value); return true; } catch { return false; } },
  async pickMedia() { return run('pick', (job) => N().pickMedia(job)); },
  recordStart() {
    const job = newJob('rec');
    const done = new Promise((resolve, reject) => {
      handlers.set(job, (e) => {
        if (e.type === 'done') { handlers.delete(job); resolve(e); }
        else if (e.type === 'error') { handlers.delete(job); reject(new Error(e.message || 'Recording failed.')); }
      });
    });
    N().recordStart(job);
    return { job, stop: () => { N().recordStop(job); return done; } };
  },
  fileInfo(path) { return parse(N()?.fileInfo?.(path) || '{}', {}); },
  // What Fahm keeps on this phone (bridge 8). clean('all') also takes the recordings, 'auto' only old files.
  storage() { return parse(N()?.storage?.() || 'null', null); },
  clean(how = 'hand') { try { return Number(N()?.cleanUnused?.(how)) || 0; } catch { return 0; } },
  // This file came from the internet and is in use today: it goes by itself only after 3 days without use (bridge 9).
  playing(path) { try { N()?.fromNet?.(path); } catch { /* an older app */ } },
  readChunk(path, offset, length) { return N().readFileBase64(path, offset, length); },
  deleteFile(path) { N()?.deleteFile?.(path); },

  // Write a Blob/File into app storage in chunks; returns its path.
  async saveBlob(blob, name) {
    const h = N().fileOpen(name || 'file');
    const step = 512 * 1024;
    for (let o = 0; o < blob.size; o += step) {
      const b64 = await blobToB64(blob.slice(o, o + step));
      N().fileAppend(h, b64);
    }
    return N().fileClose(h);
  },
  printToPdf(html, name, owner) {
    const n = N();
    // Bridge 9 writes the PDF itself into Downloads/Fahm and opens it. The print window is for older apps.
    if (this.canMakeFiles) { this.makeFile(html, name || 'Notes', 'pdf', null, owner).then(f => f.uri && this.showFile(f.uri, f.mime, 'open')).catch(() => n.printToPdf(html, name || 'Notes')); return true; }
    if (n?.printToPdf) n.printToPdf(html, name || 'Notes');
    else if (n?.printHtml) n.printHtml(html);
    else return false;
    return true;
  },
  onShare(fn) { shareListeners.add(fn); return () => shareListeners.delete(fn); },
};

export function blobToB64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.readAsDataURL(blob);
  });
}
