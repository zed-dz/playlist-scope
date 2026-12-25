// Study notes made on the phone itself, without the PC.
// Every source goes through the same three steps:
//   1. get the text  (captions, a web page, a PDF, OCR of pictures, speech-to-text)
//   2. write notes   (the cloud AI when online = full notes; the phone's own AI offline = short notes)
//   3. keep them on the phone (they open with no internet)
// Each step picks the cloud when there is internet and the phone's own models
// (downloaded once, see Offline pack) when there is none.
import { rememberSound } from './lessonSound.js';
import { Storage } from './storage.js';
import { native, blobToB64 } from './native.js';
import { fetchSingleVideo } from './ingest.js';
import { ocrImage } from './textTools.js';
import { firstLink, isYouTubeLink, isVideoLink, siteName } from './links.js';
import { grabFile, grabInCloud, otherWay, canGrab } from './grab.js';

export const INDEX = 'ps:study:cloud';
export const htmlKey = (id) => `ps:study:doc:${id}`;
export const jsonKey = (id) => `ps:study:json:${id}`;

const MEDIA_RE = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|mp4|mkv|mov|avi|3gp|amr)$/i;
const PIC_RE = /\.(jpe?g|png|webp|bmp|gif|heic)$/i;
const isMedia = (f) => MEDIA_RE.test(f.name || '') || /^(audio|video)\//.test(f.mime || f.type || '');
const isPic = (f) => PIC_RE.test(f.name || '') || /^image\//.test(f.mime || f.type || '');
const isPdf = (f) => /\.pdf$/i.test(f.name || '') || (f.mime || f.type) === 'application/pdf';
const isDoc = (f) => /\.(docx|epub)$/i.test(f.name || '');
const isText = (f) => /\.(txt|md|html?)$/i.test(f.name || '');

// Notes also live in the app's own files (bridge 7): the PC's page and the bundled app then show the same
// notes, and a cleared browser does not lose them. lib/keepNotes.js brings the two together.
const N = () => (typeof window !== 'undefined' && typeof window.PSNative?.notePut === 'function' ? window.PSNative : null);
export async function putNative(row) {
  const n = N(); if (!n) return false;
  const html = await Storage.get(htmlKey(row.id)); if (!html) return false;
  const doc = await Storage.get(jsonKey(row.id));
  try { return !!n.notePut(row.id, JSON.stringify({ kind: 'mine', id: row.id, made: row.made }), JSON.stringify({ row: { ...row, kept: true }, html, doc })); } catch { return false; }
}
// The list of notes is read, changed and written back: one at a time, or one change eats another.
let turn = Promise.resolve();
export function inTurn(f) { const p = turn.then(f); turn = p.catch(() => {}); return p; }
// The "raw" ones are for work that already has its turn (lib/keepNotes.js).
export const importNote = (n) => inTurn(() => raw.importNote(n));
export const raw = { importNote: importRaw, markKept: markRaw, dropLocal: dropRaw };
async function importRaw({ row, html, doc }) {
  await Storage.set(htmlKey(row.id), html); await Storage.set(jsonKey(row.id), doc || {});
  await saveList([row, ...(await listNotes()).filter(r => r.id !== row.id)].sort((a, b) => b.made - a.made));
}
async function markRaw(ids) { await saveList((await listNotes()).map(r => (ids.has(r.id) ? { ...r, kept: true } : r))); }
async function dropRaw(id) {
  await saveList((await listNotes()).filter(r => r.id !== id));
  await Storage.delete(htmlKey(id)); await Storage.delete(jsonKey(id));
}

export const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/** One lesson pack in the store: the app's files, else the browser. */
export const INDEX_PACKS = 'ps:packs';
export async function putPack(meta, body) {
  if (N()) { try { return !!N().notePut(meta.id, JSON.stringify(meta), JSON.stringify(body)); } catch { return false; } }
  if (!await Storage.set(`ps:pack:${meta.id}`, body)) return false;
  return Storage.set(INDEX_PACKS, [meta, ...((await Storage.get(INDEX_PACKS)) || []).filter(p => p.id !== meta.id)]);
}

export const work = { other: 0 };      // work that is not a job: an answer being written (ask.js)

// ------------------------------------------------------------ job store
let jobs = [];
const subs = new Set();
const emit = () => subs.forEach(f => f([...jobs]));
// The Android app asks this before it moves from the bundled app back to the PC: never in the
// middle of work on the phone (a job or a recording).
if (typeof window !== 'undefined') {
  // …nor while you read, or type: the page would change under your finger.
  window.psHold = () => !!native.working?.() || !!document.querySelector('[aria-modal="true"], .stx-viewer') || (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '') && !!document.activeElement.value);
  window.psBusy = () => jobs.some(j => j.status === 'waiting' || j.status === 'running') || !!window.__psRec || work.other > 0;
}

export function subscribe(fn) { subs.add(fn); fn([...jobs]); return () => subs.delete(fn); }
const upd = (id, patch) => { jobs = jobs.map(j => j.id === id ? { ...j, ...patch } : j); emit(); };
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

let listSubs = new Set();
export async function listNotes() { const v = await Storage.get(INDEX); return Array.isArray(v) ? v : []; }
export function onNotes(fn) { listSubs.add(fn); return () => listSubs.delete(fn); }
async function saveList(next) { await Storage.set(INDEX, next); listSubs.forEach(f => f(next)); }

export const GONE = 'ps:study:gone';    // notes you deleted, until the PC knows it too: id -> when
export const removeNote = (row) => inTurn(async () => {
  const old = (await listNotes()).find(r => r.id === row.id);
  if (old?.audio?.own) native.deleteFile(old.audio.path);
  try { N()?.noteDelete(row.id); } catch { /* an older app */ }
  await Storage.set(GONE, { ...(await Storage.get(GONE)), [row.id]: Date.now() });
  await dropRaw(row.id);
});

export async function keep(id, res, extra) {
  const d = res.doc || {};
  await Storage.set(htmlKey(id), res.html);
  await Storage.set(jsonKey(id), d);
  const row = {
    id, title: extra.title || d.title || d.ai_title || 'Notes', source: extra.source || d.source || 'file', made: Date.now(),
    series: extra.series || '', lesson: extra.lesson || null,
    sections: (d.sections || []).length, evidence: (d.evidence || []).length, summary: (d.summary || '').slice(0, 200),
    quality: res.quality, provider: d.provider || res.quality,
    // heard by the phone's smaller model: the sound is kept so the cloud can listen again
    ...(extra.audio ? { audio: extra.audio } : {}),
  };
  await inTurn(async () => {
    await saveList([row, ...(await listNotes()).filter(r => r.id !== id)]);
    if (await putNative(row)) await markRaw(new Set([id]));
  });
  window.dispatchEvent(new CustomEvent('ps-note-kept'));
  if (typeof res.after === 'function') res.after(id, extra);
  if (needsUpgrade(row) && online()) setTimeout(upgradeAll, 60000);  // the internet came back (or failed) while it worked
  return row;
}

// ------------------------------------------------------------ step 2: notes
export async function cloudNotes(body) {
  const r = await fetch('/api/study', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) throw new Error(data?.error?.message || `The cloud answered ${r.status}. Check the internet and try again.`);
  return data;
}

async function makeNotes(tr, meta, stage) {
  if (online()) {
    stage('Writing full notes in the cloud… (about 30 s)');
    const lines = (tr.segments?.length ? tr.segments.filter(s => s.text?.trim()).map(s => ({ start: s.start ?? null, text: s.text }))
      : null);
    const body = lines && lines.length >= 3
      ? { lines, title: meta.title || '', duration: tr.duration, meta }
      : { text: tr.text || '', title: meta.title || '', meta };
    try {
      return { ...(await cloudNotes(body)), quality: 'full' };
    } catch (e) {
      if (!native.hasModel('llm')) throw e;
      stage('The cloud did not answer. Using the phone AI…');
    }
  }
  // Offline: quick notes now (under a second, no AI). The phone AI polishes them
  // next, in its own job, and the cloud remakes them in full once online.
  stage('Making quick notes on this phone…');
  const { quickNotes } = await import('./offlineStudy.js');
  const q = await quickNotes(tr, meta);
  return {
    doc: q.doc, html: q.html, quality: 'quick',
    after: (id, extra) => { if (native.hasModel('llm') && !native.llmTooSlow()) polishLater(id, q, tr, meta, extra); },
  };
}

function polishLater(id, q, tr, meta, extra) {
  queue(`${extra.title || 'Notes'} · polish`, extra.source, async (_jid, stage) => {
    const { polishNotes } = await import('./offlineStudy.js');
    try {
      const out = await polishNotes(q, tr, { ...meta, id: q.doc.video_id }, stage);
      return keep(id, { ...out, quality: 'short' }, extra);
    } catch (e) {
      // Too slow (phone memory full): keep the quick notes, do not show an error.
      if (e?.tooSlow) return { quality: 'quick', skipped: true };
      throw e;
    }
  });
}

// ------------------------------------------------------------ step 1: text
async function textFromPictures(files, stage) {
  const texts = [];
  for (let i = 0; i < files.length; i++) {
    stage(`Reading picture ${i + 1} of ${files.length}…`, i / files.length);
    texts.push(await ocrOne(files[i]));
  }
  return texts.filter(Boolean).join('\n\n');
}

async function ocrOne(blob) {
  if (online()) {
    try { return await ocrImage(blob); } catch (e) { if (!native.hasModel('ocr')) throw e; }
  }
  if (!native.hasModel('ocr')) throw new Error('You are offline. Download "Read pictures" in the Offline pack to read pages without internet.');
  return native.ocr(await blobToB64(blob), 'auto');
}

export async function textFromPdf(file, stage) {
  stage('Reading the PDF…');
  const { readPdf, pageImage } = await import('./pdfText.js');
  const pdf = await readPdf(file);
  if (!pdf.needsOcr) return pdf.text;
  const n = Math.min(pdf.pages, 60);
  const texts = [];
  for (let i = 1; i <= n; i++) {
    stage(`This PDF is scanned: reading page ${i} of ${n}…`, (i - 1) / n);
    texts.push(await ocrOne(await pageImage(pdf.doc, i)));
  }
  return texts.filter(Boolean).join('\n\n');
}

export async function transcript(input, stage) {
  if (online()) {
    try {
      const { cloudTranscribe } = await import('./cloudStt.js');
      stage('Sending the audio to the cloud…');
      return await cloudTranscribe(input, (p, label) => stage(label || `Listening in the cloud… ${Math.round((p || 0) * 100)}%`, p));
    } catch (e) {
      if (!(native.hasModel('stt') && input.path)) throw e;
      stage('The cloud did not answer. Listening on the phone…');
    }
  }
  if (!native.hasModel('stt')) throw new Error('You are offline. Download "Listen to audio" in the Offline pack to write out audio without internet.');
  if (!input.path) throw new Error('This file must be opened in the phone app to be listened to offline.');
  // Always the most accurate model on the phone (turbo, then small, then base): quality first.
  const model = undefined;
  const t0 = Date.now();
  const e = await native.stt(input.path, 'auto', (p) => {
    const f = p.progress || 0;
    const left = f > 0.03 ? Math.round(((Date.now() - t0) / f) * (1 - f) / 60000) : null;
    stage(`Listening on the phone… ${Math.round(f * 100)}%${left != null ? ` · about ${left} min left` : ''}`, f);
  }, model);
  return { segments: e.segments || [], text: e.text || '', duration: e.duration ?? null, lang: e.lang, heardOn: 'phone' };
}

// The phone's own model makes more mistakes than the cloud's, so a note it heard keeps its sound file.
// own: the app fetched this file itself and may delete it once the cloud has listened.
export const soundToKeep = (tr, src, own = false) => (tr?.heardOn === 'phone' && src?.path
  ? { path: src.path, name: src.name || 'audio', mime: src.mime || '', duration: tr.duration || src.duration || null, own } : undefined);

// ------------------------------------------------------------ the runner
let chain = Promise.resolve();   // one job at a time: the phone has little memory
const stoppers = new Map();      // job -> what Stop has to end (a worker)
export const onStop = (id, f) => { if (f) stoppers.set(id, f); else stoppers.delete(id); };
export function queue(title, source, work) {
  const id = newId();
  jobs = [{ id, title, source, stage: 'Waiting…', progress: null, status: 'waiting', made: Date.now() }, ...jobs];
  emit();
  chain = chain.then(async () => {
    if (jobs.find(j => j.id === id)?.status === 'stopped') return;  // stopped while it waited
    upd(id, { status: 'running' });
    const stopped = () => jobs.find(j => j.id === id)?.status === 'stopped';
    const stage = (s, p = null) => { if (stopped()) throw new Error('Stopped.'); upd(id, { stage: s, progress: p }); };
    try {
      const row = await work(id, stage);
      if (stopped()) return;
      upd(id, { status: 'done', stage: row.said ? row.said : row.skipped ? 'Phone busy: quick notes kept (full notes come when online)' : ({ quick: 'Quick notes (full notes come when online)', short: 'Notes by the phone AI' }[row.quality] || 'Full notes'), row });
      setTimeout(() => { jobs = jobs.filter(j => j.id !== id); emit(); }, 15000);
    } catch (e) {
      if (stopped()) return;
      upd(id, { status: 'error', stage: e.message || String(e) });
    }
  });
  return id;
}

export function dismiss(id) { jobs = jobs.filter(j => j.id !== id); emit(); }

// Stop a job: a waiting one never starts; a running one stops its phone work now.
export function stopJob(id) {
  const j = jobs.find(x => x.id === id);
  if (!j || !['waiting', 'running'].includes(j.status)) return;
  const wasRunning = j.status === 'running';
  upd(id, { status: 'stopped', stage: 'Stopped', progress: null });
  if (wasRunning) { native.stopAll(); stoppers.get(id)?.(); }
}

// Any video link: get its sound, listen, write the notes.
async function notesFromVideo(id, url, stage, known = {}) {
  let tr, f = {}, audio;
  if (canGrab()) {
    try { f = await grabFile(url, stage); } catch (e) { tr = f = await otherWay(url, stage, known, e); }
    if (!tr) try { tr = await transcript({ path: f.path, name: f.name, mime: f.mime, duration: f.duration }, stage); }
    catch (e) { native.deleteFile(f.path); throw e; }   // failed or stopped: leave nothing behind
    audio = soundToKeep(tr, f, true);
    if (!audio && f.path) { if (native.canFetch) rememberSound(id, f.path); else native.deleteFile(f.path); }   // ready to listen; it goes by itself after 3 days without use
  } else {
    f = await grabInCloud(url, stage, known);
    tr = f;
  }
  if (!(tr.text || '').trim()) {
    if (audio) native.deleteFile(audio.path);
    throw new Error(`No speech was found in this ${siteName(url)} video.`);
  }
  const title = known.title || f.title || url;
  const source = isYouTubeLink(url) ? 'youtube' : 'link';
  const meta = { title, channel: known.channel || f.uploader || '', link: f.link || url, source };
  let notes;
  try { notes = await makeNotes({ ...tr, duration: f.duration || tr.duration }, meta, stage); }
  catch (e) { if (audio) native.deleteFile(audio.path); throw e; }
  return keep(id, notes, { title, source, audio });
}

// A link: a video from any site, or a web page. Both need the internet to fetch.
export function addLink(raw) {
  const url = firstLink(raw) || String(raw).trim();
  if (isVideoLink(url) && !isYouTubeLink(url)) {
    return queue(url, 'link', async (id, stage) => {
      if (!online()) throw new Error('A video link needs the internet.');
      return notesFromVideo(id, url, stage);
    });
  }
  if (isYouTubeLink(url)) {
    return queue(url, 'youtube', async (id, stage) => {
      if (!online()) throw new Error('A YouTube video needs the internet.');
      stage('Getting the captions…');
      let v;
      for (let t = 0; t < 2; t++) {   // the free caption reader fails now and then: try twice
        try { v = await fetchSingleVideo(url, { listen: false }); break; } catch (e) { if (t) throw e; stage('Trying again…'); }
      }
      const segs = (v.segments || []).filter(x => x.text?.trim());
      const meta = { title: v.title, channel: v.uploader, link: v.url || url, source: 'youtube' };
      const dur = v.duration_sec || (segs.length ? Math.round(segs[segs.length - 1].start + (segs[segs.length - 1].duration || 0)) : null);
      if (segs.length < 3 && !(v.transcript || '').trim()) return notesFromVideo(id, v.url || url, stage, { title: v.title, channel: v.uploader, duration: v.duration_sec });
      const res = await makeNotes({ segments: segs, text: v.transcript, duration: dur }, meta, stage);
      return keep(id, res, { title: v.title, source: 'youtube' });
    });
  }
  return queue(url, 'web', async (id, stage) => {
    if (!online()) throw new Error('A web page needs the internet.');
    stage('Reading the page and writing the notes… (about 30 s)');
    let res;
    try { res = { ...(await cloudNotes({ url })), quality: 'full' }; }
    catch (e) {   // almost no text on the page: maybe it is a video page
      if (!canGrab()) throw e;
      try { return await notesFromVideo(id, url, stage); } catch { throw e; }
    }
    return keep(id, res, { source: 'web' });
  });
}

// Files from the picker, the camera or the share sheet.
// files: File/Blob objects with .name, or {path, name, mime} from the phone app.
export function addFiles(files, extra = {}) {
  const list = [...files];
  const pics = list.filter(isPic);
  const media = list.filter(f => !pics.includes(f) && isMedia(f));
  const pdfs = list.filter(f => !pics.includes(f) && !media.includes(f) && isPdf(f));
  const docs = list.filter(f => isDoc(f) && !pdfs.includes(f));
  const texts = list.filter(f => isText(f) && !pdfs.includes(f));
  const skipped = list.length - pics.length - media.length - pdfs.length - docs.length - texts.length;
  const ids = [];
  if (pics.length) {
    ids.push(queue(pics.length > 1 ? `${pics.length} pictures` : (pics[0].name || 'Picture'), 'pictures', async (id, stage) => {
      const blobs = await Promise.all(pics.map(asBlob));
      const text = await textFromPictures(blobs, stage);
      if (text.replace(/\s/g, '').length < 80) throw new Error('No readable text was found. Take the pictures closer, in good light.');
      const res = await makeNotes({ text }, { title: extra.title || '', source: 'pictures' }, stage);
      return keep(id, res, { source: 'pictures', title: extra.title });
    }));
  }
  for (const f of pdfs) {
    ids.push(queue(f.name, 'book', async (id, stage) => {
      const text = await textFromPdf(await asBlob(f), stage);
      if (text.replace(/\s/g, '').length < 120) throw new Error('Almost no text was found in this PDF.');
      const title = (extra.title || f.name || '').replace(/\.pdf$/i, '');
      const res = await makeNotes({ text }, { title, source: 'book' }, stage);
      return keep(id, res, { source: 'book', title });
    }));
  }
  for (const f of docs) {
    ids.push(queue(f.name, 'book', async (id, stage) => {
      stage('Reading the file…');
      const { docxText, epubText } = await import('./docText.js');
      const epub = /\.epub$/i.test(f.name), b = await asBlob(f);
      const got = epub ? await epubText(b) : { title: '', text: await docxText(b) };
      if (got.text.replace(/\s/g, '').length < 120) throw new Error('Almost no text was found in this file.');
      const title = extra.title || got.title || f.name.replace(/\.(docx|epub)$/i, '');
      const res = await makeNotes({ text: got.text }, { title, source: 'book' }, stage);
      return keep(id, res, { source: 'book', title });
    }));
  }
  for (const f of texts) {
    ids.push(queue(f.name, 'file', async (id, stage) => {
      let text = await (await asBlob(f)).text();
      if (/\.html?$/i.test(f.name)) text = new DOMParser().parseFromString(text, 'text/html').body.innerText;
      const res = await makeNotes({ text }, { title: f.name, source: 'file' }, stage);
      return keep(id, res, { source: 'file', title: f.name });
    }));
  }
  for (const f of media) ids.push(addMedia({ ...extra, file: f, name: f.name, mime: f.mime || f.type }));
  return { ids, skipped };
}

async function asBlob(f) {
  if (f instanceof Blob) return f;
  if (f.blob) return f.blob;
  if (f.path && native.ok) {
    const info = native.fileInfo(f.path);
    const parts = [];
    const step = 1024 * 1024;
    for (let o = 0; o < (info.size || 0); o += step) {
      const b64 = native.readChunk(f.path, o, step);
      parts.push(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
    }
    return new Blob(parts, { type: f.mime || info.mime || '' });
  }
  throw new Error('The file could not be opened.');
}

// Audio or video: a recording, a Telegram lesson, a shared or picked file.
// input: {file?|blob?|path?, name, mime, title, series, lesson, link, date, source}
export function addMedia(input) {
  const title = input.title || (input.name || 'Recording').replace(/\.[^.]+$/, '');
  return queue(title, input.source || 'file', async (id, stage) => {
    let src = { path: input.path, blob: input.blob || input.file, name: input.name, mime: input.mime };
    // In the phone app, keep big media as a file (not in the page's memory): offline listening needs a path.
    if (!src.path && src.blob && native.ok) {
      stage('Saving the file on the phone…');
      src = { ...src, path: await native.saveBlob(src.blob, input.name || 'media'), blob: null };
    }
    const tr = await transcript(src, stage);
    if (!(tr.text || '').trim() && !(tr.segments || []).length) throw new Error('No speech was found in this file.');
    const meta = { title, series: input.series || '', lesson: input.lesson ?? null, link: input.link || '', date: input.date || '', source: input.source || 'file' };
    const res = await makeNotes(tr, meta, stage);
    if (src.path) rememberSound(id, src.path);
    return keep(id, res, { title, source: meta.source, series: meta.series, lesson: meta.lesson, audio: soundToKeep(tr, src) });
  });
}

// Listen again with the cloud (the free GPU, the PC's model) to a note the phone heard by itself.
// -> {segments, text, duration, lang}, or null when the sound is gone or the answer is not better.
async function hearAgain(row, doc, stage) {
  const a = row.audio;
  if (!a?.path || !(Number(native.fileInfo(a.path)?.size) > 0)) return null;
  stage('Listening again in the cloud, for fewer mistakes…');
  const { cloudTranscribe } = await import('./cloudStt.js');
  const tr = await cloudTranscribe(a, (p, label) => stage(label || `Listening again in the cloud… ${Math.round((p || 0) * 100)}%`, p));
  return fullEnough(tr, doc) ? tr : null;
}

// A cut-off answer must never replace a longer text the phone already has.
export function fullEnough(tr, doc) {
  const len = (list) => (list || []).reduce((n, l) => n + String(l.text || '').trim().length, 0);
  return len(tr?.segments) >= 0.6 * len(doc?.lines) && (tr?.segments || []).length >= 3;
}

// Make short (offline) notes again with the cloud, now that there is internet.
export function remakeFull(row) {
  return queue(row.title, row.source, async (id, stage) => {
    try {
      const doc = await Storage.get(jsonKey(row.id));
      if (!doc?.lines?.length) throw new Error('The text of these notes was not kept. Add the source again.');
      if (!online()) throw new Error('Connect to the internet to make full notes.');
      const now = (await listNotes()).find(r => r.id === row.id) || row;   // it may have changed while this waited
      let heard = null, audio;
      try { heard = await hearAgain(now, doc, stage); } catch (e) {
        // no listening now (used up for today): full notes from the phone's text, and listen another day
        if (e.message === 'Stopped.' || now.quality === 'full') throw e;
        audio = now.audio;
      }
      stage('Writing full notes in the cloud…');
      const lines = (heard ? heard.segments.filter(s => s.text?.trim()) : doc.lines).map(l => ({ start: l.start ?? null, text: l.text }));
      const meta = { title: row.title, series: row.series, lesson: row.lesson, link: doc.link, source: row.source, channel: doc.channel || '', date: doc.date || '' };
      const res = { ...(await cloudNotes({ lines, title: row.title, duration: heard?.duration || doc.duration, meta })), quality: 'full' };
      if (!(await listNotes()).some(r => r.id === row.id)) throw new Error('These notes were removed.');
      if (now.audio?.own && !audio) native.deleteFile(now.audio.path);
      // same id: the review cards of these notes keep their progress
      return keep(row.id, res, { title: row.title, source: row.source, series: row.series, lesson: row.lesson, audio });
    } catch (e) { upgraded.delete(row.id); throw e; }   // try again the next time the internet comes back
  });
}

// Notes made or heard on the phone become full notes by themselves once the internet is back.
export const needsUpgrade = (row) => row.quality === 'quick' || row.quality === 'short' || !!row.audio;
const upgraded = new Set();
async function upgradeAll() {
  if (window.location?.port === '8775') return;   // the PC's page has no cloud of its own; the bundled app does this
  if (!online()) return;
  for (const row of await listNotes()) {
    if (needsUpgrade(row) && !upgraded.has(row.id)) {
      upgraded.add(row.id);
      remakeFull(row);
    }
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => setTimeout(upgradeAll, 3000));
  setTimeout(upgradeAll, 8000);
}

// The Telegram tab (and the share sheet) hand media over here.
if (typeof window !== 'undefined') {
  window.psStudyFromMedia = async (input) => {
    const paper = isPdf(input) || isPic(input) || isDoc(input);
    const jobId = paper ? addFiles([input.path ? input : Object.assign(input.blob, { name: input.name })], input).ids[0] : addMedia(input);
    return { jobId };
  };
  native.onShare((e) => {
    const files = (e.files || []).map(f => ({ path: f.path, name: f.name, mime: f.mime, size: f.size }));
    if (files.length) {
      addFiles(files);
      window.dispatchEvent(new CustomEvent('ps-go-tab', { detail: 'study' }));
    }
  });
}
