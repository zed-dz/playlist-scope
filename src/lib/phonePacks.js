// Lesson packs on the phone: slides, a teaching guide, a guidebook (PDF and Word) and a check report, with no PC.
//   * a quick pack is made at once from the notes, by code (also offline)
//   * the full pack is written by the cloud AI, with the same Python as the PC (packWorker.js)
//   * packs made on the PC are copied here, so they open when the PC is off
import { Storage } from './storage.js';
import { native } from './native.js';
import { CLOUD } from './apiBase.js';
import { engineState, engineHeaders, packApi } from './engine.js';
import { queue, onStop, online, jsonKey, addLink, subscribe, textFromPdf, putPack, INDEX_PACKS } from './phoneJobs.js';
import { copyDoc } from './keepNotes.js';
import { linesOf } from './ask.js';
import { fileName } from './names.js';
import { addOp } from './ops.js';
import { hasMushaf, downloadMushaf } from './offlineStudy.js';
import fitSrc from '../../engine/pack_fit.js?raw';

const N = () => (typeof window !== 'undefined' && typeof window.PSNative?.notePut === 'function' ? window.PSNative : null);
const bodyKey = (id) => `ps:pack:${id}`, cacheKey = (id) => `ps:pack:cache:${id}`;
const FONTS = '/*FAHM-FONTS*/';
const subs = new Set();
const tell = () => subs.forEach(f => f());
export const onPacks = (f) => { subs.add(f); return () => subs.delete(f); };

// ------------------------------------------------------------ the store: the app's own files, else the browser
export async function listPacks() {
  let l = [];
  if (N()) { try { l = JSON.parse(N().noteList()).filter(f => f.kind === 'pack'); } catch { l = []; } }
  else l = (await Storage.get(INDEX_PACKS)) || [];
  return l.sort((a, b) => b.made - a.made);
}
export async function packBody(id) {
  if (N()) { try { return JSON.parse(N().noteGet(id) || 'null'); } catch { return null; } }
  return Storage.get(bodyKey(id));
}
export const savePack = async (meta, body) => { if (!await putPack(meta, body)) throw new Error('There is not enough space on this phone for the pack.'); tell(); };
export async function removePack(id) {
  if (id.startsWith('pc-') && !engineState.online) addOp('unpack', id.slice(3));
  if (N()) N().noteDelete(id);
  else { await Storage.set(INDEX_PACKS, ((await Storage.get(INDEX_PACKS)) || []).filter(p => p.id !== id)); await Storage.delete(bodyKey(id)); }
  await Storage.delete(cacheKey(id)); tell();
}

// ------------------------------------------------------------ making
/** Runs the Python in its own worker. -> {pack, report, deck, guide, reportHtml} */
export function runWorker(job, { cache = {}, keep, stage, jobId, mushaf }) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./packWorker.js', import.meta.url), { type: 'module' });
    const end = (f, v) => { w.terminate(); onStop(jobId, null); f(v); };
    onStop(jobId, () => end(reject, new Error('Stopped.')));
    w.onerror = (e) => end(reject, new Error(e.message || 'The pack could not be made.'));
    w.onmessage = ({ data }) => {
      if (data.note) { try { stage(data.note); } catch (e) { end(reject, e); } }
      else if (data.site) native.readPage(data.site[1]).catch(() => '').then(t => w.postMessage({ page: [data.site[0], t] }));
      else if (data.keep) keep?.(data.keep[0], data.keep[1]);
      else if (data.done) end(resolve, data.done);
      else if (data.error) end(reject, new Error(data.error));
    };
    w.postMessage({ job, cache, mushaf, cloud: CLOUD, base: new URL('/pyodide/', window.location.href).href });
  });
}

let fonts = null;
export async function withFonts(html) {
  if (!html.includes(FONTS)) return html;
  if (!fonts) { const r = await fetch('/pack-fonts.css'); fonts = r.ok ? await r.text() : ''; }
  return html.replace(FONTS, () => fonts);
}

/** Slides are 1920x1080. A hidden frame of that size checks that each one fits, like the PC does. */
async function fitDeck(html) {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-same-origin');                     // no scripts: every slide shows, one under the other
  f.setAttribute('aria-hidden', 'true');
  f.style.cssText = 'position:fixed;left:-9999px;top:0;width:1920px;height:1080px;border:0;visibility:hidden';
  f.srcdoc = await withFonts(html);
  document.body.append(f);
  try {
    // the load event can come early, for the empty page: the slides themselves are the sign
    let d;
    for (let i = 0; ; i++) {
      d = f.contentDocument;
      if (d?.readyState === 'complete' && d.querySelector('section')) break;
      if (i > 400) throw new Error('The slides could not be drawn on this phone. Try again.');
      await new Promise(r => setTimeout(r, 50));
    }
    await Promise.race([Promise.all([...d.fonts].map(x => x.load().catch(() => 0))), new Promise(r => setTimeout(r, 8000))]);
    const full = new Function('document', `return (${fitSrc})()`)(d);
    const slides = d.querySelectorAll('section').length;
    const out = `<!doctype html>${d.documentElement.outerHTML}`;
    return { html: fonts ? out.replace(fonts, () => FONTS) : out, slides, full: full.map(i => i + 1) };
  } finally { f.remove(); }
}

async function finish(id, res, info, quick) {
  const fit = await fitDeck(res.deck);
  const flags = fit.full.map(i => `slide ${i} is too full`);
  const report = res.reportHtml.replace('__SLIDES__', String(fit.slides)).replace('<li>__FLAGS__</li>', flags.map(x => `<li>${x}</li>`).join('') || '<li>لا شيء</li>');
  const meta = { ...info, kind: 'pack', id, made: Date.now(), quick, title: info.title || res.pack.title, name: res.pack.title, lesson: res.pack.lesson, slides: fit.slides, teach: !!res.teach, verses: res.report.quran_ok || 0, flags: flags.length, files: {} };
  await savePack(meta, { deck: fit.html, guide: res.guide, teach: res.teach, report, pack: res.pack, rep: res.report });
  return meta;
}

const docOf = async (id) => (await Storage.get(jsonKey(id))) || copyDoc(id) || null;

const busy = new Set();      // lessons that have a pack job now: the upgrade below must not start a second one
/** Slides and a guidebook for one lesson on this phone. it: {video_id, title, series, lesson, topic}. Returns the job id. */
export function makePack(it, { lesson, matn, after } = {}) {
  return queue(`${it.title || ''}`, 'pack', async (jobId, stage) => {
    if (after) await after(stage, it);
    const vid = it.video_id;
    busy.add(vid);
    const old = (await listPacks()).find(p => p.video_id === vid && p.from !== 'pc');
    const id = old?.id || `pack-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const doc = (await docOf(vid)) || {};
    const lines = await linesOf(vid);
    if (!lines.length) throw new Error('The text of this lesson is not on this phone. Turn the PC on once, or add the lesson again.');
    const info = { video_id: vid, series: it.series || doc.series || '', topic: it.topic || '', title: it.title || doc.title || '', lesson: Number(lesson) || it.lesson || doc.lesson || 1 };
    const src = { ...doc, lines, lesson: info.lesson, title: info.title, series: info.series };
    window.PSNative?.hold?.(`hold:${jobId}`, info.title);            // Android keeps the app awake while it works
    let quick = after || !old?.quick || !old.slides || online() === false ? null : old;     // it is here already: go on to the full pack
    try {
      if (!quick && (!old || old.quick)) {
        stage('Making a quick pack from the notes…');
        try { quick = await finish(id, await runWorker({ quick: true, doc: src }, { stage: () => {}, jobId }), info, true); }
        catch (e) { if (e.message === 'Stopped.' || !online()) throw e; }        // odd notes: the full pack reads the text itself
      }
      if (!online()) {
        if (!quick) throw new Error('The full pack you have stays. To make it again, the phone needs the internet.');
        return { pack: id, title: info.title, said: 'Quick pack ready. The full pack is made when the internet is back.' };
      }
      let matnText = '';
      if (matn) matnText = /\.pdf$/i.test(matn.name) ? await textFromPdf(matn, stage) : await matn.text();
      if (!await hasMushaf()) { stage('Getting the Quran text…'); await downloadMushaf(); }
      const m = await Storage.get('ps:mushaf');
      const cache = (await Storage.get(cacheKey(id))) || {};
      let t = 0;
      const keep = (k, v) => { cache[k] = v; clearTimeout(t); t = setTimeout(() => Storage.set(cacheKey(id), cache), 400); };
      try {
        const res = await runWorker({ lines, doc: src, matn: matnText, meta: { title: info.title, series: info.series, lesson: info.lesson, video_id: vid } },
          { cache, keep, stage, jobId, mushaf: typeof m === 'string' ? m : JSON.stringify(m) });
        await finish(id, res, info, false);
        clearTimeout(t); await Storage.delete(cacheKey(id));
        return { pack: id, title: info.title, said: 'Slides, teaching guide and guidebook are ready' };
      } catch (e) {
        clearTimeout(t); await Storage.set(cacheKey(id), cache);      // the next try goes on from here
        if (e.message === 'Stopped.' || !quick) throw e;
        return { pack: id, title: info.title, said: `Quick pack kept. The full pack did not finish: ${e.message}` };
      }
    } finally { busy.delete(vid); window.PSNative?.release?.(`hold:${jobId}`); }
  });
}

/** The teaching guide of a pack made before there was one. The slides and the guidebook are not touched. */
export function makeTeach(p) {
  return queue(p.title || p.name || '', 'pack', async (jobId, stage) => {
    window.PSNative?.hold?.(`hold:${jobId}`, p.title || p.name);
    try {
      const body = await packBody(p.id);
      if (!body?.pack) throw new Error('This pack was not found on this phone.');
      if (!online()) throw new Error('The teaching guide needs the internet once.');
      const cache = (await Storage.get(cacheKey(p.id))) || {};
      const keep = (k, v) => { cache[k] = v; Storage.set(cacheKey(p.id), cache); };        // a stopped guide goes on from here
      const res = await runWorker({ teach: true, pack: body.pack, report: body.rep || {} }, { cache, keep, stage, jobId });
      const meta = (await listPacks()).find(x => x.id === p.id), now = await packBody(p.id);
      if (!meta || !now) throw new Error('This pack was not found on this phone.');
      await savePack({ ...meta, teach: true, files: { ...meta.files, teach: undefined } }, { ...now, teach: res.teach, pack: res.pack });
      await Storage.delete(cacheKey(p.id));
      return { pack: p.id, page: 'teach', title: p.title, said: 'The teaching guide is ready' };
    } finally { window.PSNative?.release?.(`hold:${jobId}`); }
  });
}

/** From a link: the notes first, then the pack. */
export function makePackFromLink(url, opts) {
  const notes = addLink(url);
  return makePack({ title: url }, { ...opts, after: (stage, it) => new Promise((resolve, reject) => {
    // the note job stands before this one in the queue, so it has ended by now
    const off = subscribe((jobs) => {
      const j = jobs.find(x => x.id === notes);
      if (j && ['waiting', 'running'].includes(j.status)) return;
      setTimeout(() => off(), 0);
      if (j?.status === 'done' && j.row) { Object.assign(it, { video_id: j.row.id, title: j.row.title, series: j.row.series, lesson: j.row.lesson }); resolve(); }
      else reject(new Error(j?.stage || 'The link could not be read.'));
    });
  }) });
}

// The internet is back: quick packs become full ones, one try for each visit.
const tried = new Set();
async function upgradePacks() {
  if (window.location?.port === '8775' || !online()) return;
  for (const p of await listPacks()) if (p.quick && p.from !== 'pc' && !tried.has(p.id) && !busy.has(p.video_id)) { tried.add(p.id); makePack(p); }
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => setTimeout(upgradePacks, 6000));
  setTimeout(upgradePacks, 15000);
}

// ------------------------------------------------------------ packs of the PC, kept here for reading without it
const noFonts = (html) => html.replace(/<style>[^<]*@font-face[^<]*<\/style>/, `<style>${FONTS}</style>`);
let copying = false;
export async function copyPacks() {
  if (!N() || copying || !engineState.online || engineState.health?.cloud) return;
  copying = true;
  try {
    const there = ((await packApi.list()).items || []).filter(p => p.status === 'done' && p.result);
    const here = new Map((await listPacks()).filter(p => p.from === 'pc').map(p => [p.id, p]));
    for (const id of here.keys()) if (!there.some(p => `pc-${p.id}` === id)) N().noteDelete(id);
    for (const p of there) {
      const id = `pc-${p.id}`, c = p.result.checks || {}, sig = `${p.created}:${JSON.stringify(p.result).length}:t`, was = here.get(id);
      if (was?.sig === sig) continue;
      const get = async (name) => { const r = await fetch(packApi.fileUrl(p.id, name), { headers: engineHeaders() }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return noFonts(await r.text()); };
      try {
        const has = !!p.result.files.teach;
        const [deck, guide, report, there_, pack] = await Promise.all([get('deck.html'), get('guide.html'), get('report.html'), has ? get('teach.html') : '', get('pack.json')]);
        const teach = there_ || (was?.teach && was.made === p.created * 1000 ? (await packBody(id))?.teach : '') || '';      // made on this phone: it stays
        await savePack({ kind: 'pack', from: 'pc', sig, id, made: p.created * 1000, video_id: p.src?.video_id || '', title: p.src?.title || p.result.title, name: p.result.title, series: p.src?.series || '', lesson: p.result.lesson,
          slides: c.slides, pages: c.pdf_pages, verses: p.result.report?.quran_ok || 0, flags: c.flags?.length || 0, teach: !!teach, files: {} }, { deck, guide, report, teach, pack: JSON.parse(pack) });
      } catch { /* the PC went away: next time */ }
    }
  } catch { /* the PC went away: next time */ } finally { copying = false; tell(); }
}

// ------------------------------------------------------------ files
const KINDS = { pdf: ['guide', 'guide', 'pdf', 'pdf'], docx: ['guide', 'guide', 'docx', 'docx'], slides: ['deck', 'slides', 'pdf', 'slides'], teach: ['teach', 'teach', 'pdf', 'pdf'] };
export async function pageOf(p, which) {
  const b = await packBody(p.id);
  if (!b?.[which]) throw new Error('This pack was not found on this phone.');
  return withFonts(b[which]);
}
/** Saves one file to Downloads/Fahm and opens it. A file made before opens at once. how: open | share */
export async function packFile(p, kind, how = 'open', stage = () => {}) {
  const [which, naming, ext, native_] = KINDS[kind];
  const name = fileName({ title: p.title, topic: p.topic, series: p.series || p.name, lesson: p.lesson }, naming);
  if (!native.canMakeFiles) return browserFile(await pageOf(p, which), name, kind);
  let f = p.files?.[kind];
  if (!f || !native.fileThere(f.uri)) {
    f = await native.makeFile(await pageOf(p, which), name, native_, e => stage(e.progress), kind === 'teach' ? `${p.id}:teach` : p.id);
    const body = await packBody(p.id), meta = (await listPacks()).find(x => x.id === p.id);
    if (body && meta) await savePack({ ...meta, files: { ...meta.files, [kind]: { uri: f.uri, name: f.name, mime: f.mime, pages: f.pages } }, ...(['slides', 'teach'].includes(kind) ? {} : { pages: f.pages }) }, body);
  }
  if (f.uri) native.showFile(f.uri, f.mime, how);
  return { name: f.name || `${name}.${ext}`, pages: f.pages };
}
/** A normal browser: its own print window for a PDF, and a page that Word opens. */
function browserFile(html, name, kind) {
  if (kind === 'docx') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff', html], { type: 'application/msword' })); a.download = `${name}.doc`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return { name: `${name}.doc` };
  }
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-same-origin allow-modals');
  f.style.cssText = `position:fixed;left:-9999px;top:0;border:0;width:${kind === 'slides' ? '1920px;height:1080px' : '794px;height:1123px'}`;
  f.srcdoc = html.replace(/<title>[^<]*/, () => `<title>${name.replace(/[<&]/g, ' ')}`);
  f.onload = async () => { await f.contentDocument.fonts.ready; f.contentWindow.print(); setTimeout(() => f.remove(), 120000); };
  document.body.append(f);
  return { name: `${name}.pdf`, printed: true };
}
