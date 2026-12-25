// Nothing gets lost, and lessons open anywhere.
//   1. Notes made on the phone go to the PC as soon as it answers (it backs them up).
//   2. The phone app keeps them in its own files, so the PC's page and the bundled app show the same notes.
//   3. Lessons from the PC are copied to the phone, so they open when the PC is off.
//   4. One file holds everything, for a phone that has no PC.
import { Storage } from './storage.js';
import { listNotes, htmlKey, jsonKey, putNative, importNote, inTurn, raw, GONE, removeNote, queue, online, cloudNotes, keep } from './phoneJobs.js';
import { addOp, runOps } from './ops.js';
import { native } from './native.js';
import { fileName } from './names.js';
import { engineState, backupApi, studyApi } from './engine.js';
import { loadDocs, loadProgress, saveProgress, setPc, Shared } from './learn.js';

const N = () => (typeof window !== 'undefined' && typeof window.PSNative?.notePut === 'function' ? window.PSNative : null);
export const inFiles = () => !!N();
/** null = the files could not be read: change nothing then */
const files = () => { try { const l = JSON.parse(N().noteList()); return Array.isArray(l) ? l : null; } catch { return null; } };
/** a real PC, not the cloud engine (that one only lives for an hour) */
const onPc = () => engineState.online && !engineState.health?.cloud;
const read = (id) => { try { return JSON.parse(N()?.noteGet(id) || 'null'); } catch { return null; } };
const nap = (ms) => new Promise(r => setTimeout(r, ms));
export const LAST = 'ps_backup_at';

/** The same notes in the browser and in the app's files. */
export const matchFiles = () => inTurn(async () => {
  const all = N() && files(); if (!all) return;
  const there = new Map(all.filter(f => f.kind === 'mine').map(f => [f.id, f])), pc = new Set(all.filter(f => f.kind === 'pc').map(f => f.id)), gone = new Map(all.filter(f => f.kind === 'gone').map(f => [f.id, f.made]));
  const kept = new Set();
  for (const r of await listNotes()) {
    const f = there.get(r.id);
    if (f && f.made > r.made) { const n = read(r.id); if (n?.html) await raw.importNote({ ...n, row: { ...n.row, kept: true } }); }
    else if (!f && gone.get(r.id) >= r.made) await raw.dropLocal(r.id);     // deleted on the app's other page
    else if (!f && r.kept && pc.has(r.id)) await raw.dropLocal(r.id);       // notes made again while the PC was off: the PC's own are here now
    else if ((!f || f.made < r.made) && await putNative(r)) kept.add(r.id);
    there.delete(r.id);
  }
  if (kept.size) await raw.markKept(kept);
  for (const id of there.keys()) { const n = read(id); if (n?.row && n.html) await raw.importNote({ ...n, row: { ...n.row, kept: true } }); }
});

/** Notes the phone made alone: a copy on the PC. */
export async function sendNotes() {
  if (!onPc()) return 0;
  const del = { ...(await Storage.get(GONE)), ...Object.fromEntries((files() || []).filter(f => f.kind === 'gone').map(f => [f.id, f.made])) };
  const mine = await listNotes(); if (!mine.length && !Object.keys(del).length) return 0;
  const { notes, gone = {} } = await backupApi.phone();
  for (const [id, at] of Object.entries(del)) if (notes[id] && notes[id].made <= at) await backupApi.dropPhoneNote(id);
  await Storage.delete(GONE);
  let n = 0;
  for (const r of mine) {
    if (Math.max(notes[r.id]?.made || 0, gone[r.id] || 0) >= r.made) continue;
    const html = await Storage.get(htmlKey(r.id)); if (!html) continue;
    const { audio, kept, ...row } = r;                                   // the sound file is only on the phone
    await backupApi.sendPhoneNote(r.id, { row, html, doc: await Storage.get(jsonKey(r.id)) });
    n++;
  }
  try { localStorage.setItem(LAST, String(Date.now())); } catch { /* full */ }
  return n;
}

/** Lessons of the PC, kept on the phone for reading without it. Newest first; a changed lesson is copied again. */
export const copies = () => new Map((files() || []).filter(f => f.kind === 'pc').map(f => [f.id, f]));
export const copyHtml = (id) => read(id)?.html || '';
/** the notes behind the copied page: for slides, sharing and new notes without the PC */
export const copyDoc = (id) => read(id)?.doc || null;
/** the page of a lesson on this phone, made here or copied from the PC */
export const pageHtml = async (id) => (await Storage.get(htmlKey(id))) || copyHtml(id);

/** Delete a PC lesson from the phone while the PC is off: here now, on the PC when it answers. */
export async function deleteCopy(id) {
  addOp('delete', id); N().noteDelete(id);
  await setPc(((await Shared.get('ps:learn:pc')) || []).filter(d => d.id !== id));
  window.dispatchEvent(new CustomEvent('ps-copied'));
}
/** New notes for a PC lesson, written by the cloud from its text. The PC makes its own again later. */
export function remakeCopy(it) {
  return queue(it.title, it.source || 'pc', async (_job, stage) => {
    const doc = copyDoc(it.video_id);
    if (!doc?.lines?.length) throw new Error('The text of this lesson is not on this phone yet. Turn the PC on once.');
    if (!online()) throw new Error('Connect to the internet to make full notes.');
    stage('Writing full notes in the cloud…');
    const meta = { title: it.title, series: it.series, lesson: it.lesson, link: doc.link || '', source: doc.source || '', channel: doc.channel || '', date: doc.date || '' };
    const res = { ...(await cloudNotes({ lines: doc.lines.map(l => ({ start: l.start ?? null, text: l.text })), title: it.title, duration: doc.duration, meta })), quality: 'full' };
    addOp('remake', it.video_id);
    return keep(it.video_id, res, { title: it.title, source: doc.source || 'file', series: it.series, lesson: it.lesson });
  });
}

/** You picked the right word for a marked word. The page changes by itself; here the kept page and text change too. */
export async function fixWord(id, { line, i, heard, pick }) {
  const own = await Storage.get(htmlKey(id)), html = own || copyHtml(id); if (!html) return false;
  const d = new DOMParser().parseFromString(html, 'text/html');
  const el = [...d.querySelectorAll('.dbt[data-l]')].find(e => +e.dataset.l === line && +e.dataset.i === i && e.textContent === heard);
  if (!el) return false;
  if (el.nextElementSibling?.classList.contains('alts')) el.nextElementSibling.remove();
  // The next marks of this line move when the word became none, or two. The PC counts the same way (doubts.apply_fix).
  const more = (pick === '(—)' ? 0 : pick.trim().split(/\s+/).length) - 1;
  if (more) d.querySelectorAll(`.dbt[data-l="${line}"]`).forEach(e => { if (+e.dataset.i > i) e.dataset.i = +e.dataset.i + more; });
  if (pick === '(—)') el.remove(); else el.replaceWith(d.createTextNode(pick));
  const page = `<!doctype html>\n${d.documentElement.outerHTML}`;
  const doc = own ? await Storage.get(jsonKey(id)) : copyDoc(id);
  const ln = (doc?.lines || []).find((l, k) => (l.n ?? k + 1) === line);
  if (ln) { const w = String(ln.text || '').split(' '); if (w[i] === heard) { w.splice(i, 1, ...(pick === '(—)' ? [] : pick.split(/\s+/))); ln.text = w.join(' '); } }
  if (own) {
    const row = (await listNotes()).find(r => r.id === id); if (!row) return false;
    const next = { ...row, made: row.made + 1 };                       // a little newer: the other copies follow
    await importNote({ row: next, html: page, doc }); await inTurn(() => putNative(next)); return true;
  }
  const meta = copies().get(id);
  if (!meta || !N().notePut(id, JSON.stringify(meta), JSON.stringify({ html: page, doc }))) return false;
  addOp('fix', id, { line, i, heard, pick }); return true;
}

/** The lesson as a PDF: to another app, or open. On an older app the print window makes it. */
export async function lessonPdf(it, how = 'share') {
  const id = it.video_id || it.id, html = await pageHtml(id);
  if (!html) throw new Error('These notes were not found on this phone.');
  const name = fileName(it, 'notes');
  if (!native.canMakeFiles) { if (!native.printToPdf(html, name)) throw new Error('Open the lesson and press PDF.'); return; }
  const f = await native.makeFile(html, name, 'pdf', null, id);
  if (f.uri) native.showFile(f.uri, f.mime, how);
  return f;
}

const COPY = 3;                   // a new number: the PC's pages are copied again (3: a marked word can be fixed on the phone)
let copying = false;
export async function copyLessons(onStep) {
  if (!N() || !onPc() || copying) return;
  copying = true;
  try {
    const docs = (await loadDocs()).filter(d => !d.onPhone), have = copies();
    if (docs.length) for (const id of have.keys()) if (!docs.some(d => d.id === id)) N().noteDelete(id);
    const todo = docs.filter(d => have.get(d.id)?.made !== d.made || have.get(d.id)?.v !== COPY).sort((a, b) => b.made - a.made);
    for (let i = 0; i < todo.length; i++) {
      if (!onPc() || N().freeSpaceMb() < 300) return;
      const d = todo[i];
      try { N().notePut(d.id, JSON.stringify({ kind: 'pc', v: COPY, id: d.id, made: d.made }), JSON.stringify({ html: await backupApi.pageCopy(d.id), doc: await studyApi.doc(d.id) })); } catch { /* next time */ }
      onStep?.(i + 1, todo.length);
      await nap(250);
    }
  } finally { copying = false; }
}

let going = null;
const CLEANED = 'ps_cleaned_at';
/** Once a day: sound that no note uses any more goes. Only after the notes are in the app's files. */
/** True when every note with sound is in the app's own files, where the clean-up looks for the names it must keep. */
export async function soundIsSafe() { return !(await listNotes()).some(r => r.audio && !r.kept); }
async function cleanPhone() {
  if (!window.PSNative?.cleanUnused || window.psBusy?.() || !(await soundIsSafe())) return;
  try { if (Date.now() - (+localStorage.getItem(CLEANED) || 0) < 864e5) return; localStorage.setItem(CLEANED, String(Date.now())); } catch { return; }
  window.PSNative.cleanUnused('auto');
}
const notesNow = async () => { try { if (onPc()) await runOps(async (o) => { if (o.what === 'remake') await removeNote({ id: o.of }); }); await matchFiles(); await cleanPhone(); await sendNotes(); } catch { /* the PC went away: next time */ } };
export function syncAll() {
  if (going) return Promise.all([notesNow(), going]);     // a new note does not wait for the long copy of the lessons
  going = (async () => { await notesNow(); await copyLessons().catch(() => {}); await (await import('./phonePacks.js')).copyPacks(); window.dispatchEvent(new CustomEvent('ps-copied')); })().finally(() => { going = null; });
  return going;
}

// ------------------------------------------------------------ one file with everything
export async function exportFile() {
  const notes = [];
  for (const r of await listNotes()) { const { audio, kept, ...row } = r; notes.push({ row, html: await Storage.get(htmlKey(r.id)), doc: await Storage.get(jsonKey(r.id)) }); }
  const { listPacks, packBody } = await import('./phonePacks.js'), packs = [];
  for (const p of await listPacks()) if (p.from !== 'pc') { const { files, ...meta } = p; packs.push({ meta: { ...meta, files: {} }, body: await packBody(p.id) }); }   // the PC keeps its own packs
  const { listHere, bodyHere } = await import('./masail.js'), masail = [];
  for (const r of await listHere()) if (r.from !== 'pc') masail.push({ row: r, m: await bodyHere(r.id) });
  return { fahm: 1, at: Date.now(), notes, packs, masail, progress: await loadProgress(), pc: (await Shared.get('ps:learn:pc')) || [] };
}
export async function importFile(text) {
  let d; try { d = JSON.parse(text); } catch { d = null; }
  if (!d || d.fahm !== 1 || !Array.isArray(d.notes)) throw new Error('This is not a Fahm backup file.');
  const have = new Map((await listNotes()).map(r => [r.id, r]));
  let n = 0;
  for (const x of d.notes) {
    if (!x?.row?.id || typeof x.html !== 'string' || (have.get(x.row.id)?.made || 0) >= x.row.made) continue;
    await importNote(x); await inTurn(() => putNative(x.row)); n++;
  }
  if (Array.isArray(d.packs) && d.packs.length) {
    const { listPacks, savePack } = await import('./phonePacks.js'), old = new Map((await listPacks()).map(p => [p.id, p.made]));
    for (const p of d.packs) if (p?.meta?.id && p.body?.deck && (old.get(p.meta.id) || 0) < p.meta.made) await savePack({ ...p.meta, kind: 'pack' }, p.body);
  }
  if (Array.isArray(d.masail) && d.masail.length) {
    const { listHere, keepHere } = await import('./masail.js'), old = new Map((await listHere()).map(r => [r.id, r.at]));
    for (const x of d.masail) if (/^m-[0-9a-f]{12}$/.test(x?.row?.id) && x.m?.quotes && (old.get(x.row.id) || 0) < x.row.at) await keepHere(x.row, x.m);
  }
  if (d.progress) await saveProgress(d.progress);
  if (Array.isArray(d.pc) && d.pc.length && !((await Shared.get('ps:learn:pc')) || []).length) await setPc(d.pc);
  await matchFiles();
  return n;
}
