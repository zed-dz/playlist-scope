// Nothing gets lost, and lessons open anywhere.
//   1. Notes made on the phone go to the PC as soon as it answers (it backs them up).
//   2. The phone app keeps them in its own files, so the PC's page and the bundled app show the same notes.
//   3. Lessons from the PC are copied to the phone, so they open when the PC is off.
//   4. One file holds everything, for a phone that has no PC.
import { Storage } from './storage.js';
import { listNotes, htmlKey, jsonKey, putNative, importNote, inTurn, raw, GONE } from './phoneJobs.js';
import { engineState, backupApi } from './engine.js';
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
  const there = new Map(all.filter(f => f.kind === 'mine').map(f => [f.id, f])), gone = new Map(all.filter(f => f.kind === 'gone').map(f => [f.id, f.made]));
  const kept = new Set();
  for (const r of await listNotes()) {
    const f = there.get(r.id);
    if (f && f.made > r.made) { const n = read(r.id); if (n?.html) await raw.importNote({ ...n, row: { ...n.row, kept: true } }); }
    else if (!f && gone.get(r.id) >= r.made) await raw.dropLocal(r.id);     // deleted on the app's other page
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
let copying = false;
export async function copyLessons(onStep) {
  if (!N() || !onPc() || copying) return;
  copying = true;
  try {
    const docs = (await loadDocs()).filter(d => !d.onPhone), have = copies();
    if (docs.length) for (const id of have.keys()) if (!docs.some(d => d.id === id)) N().noteDelete(id);
    const todo = docs.filter(d => have.get(d.id)?.made !== d.made).sort((a, b) => b.made - a.made);
    for (let i = 0; i < todo.length; i++) {
      if (!onPc() || N().freeSpaceMb() < 300) return;
      const d = todo[i];
      try { N().notePut(d.id, JSON.stringify({ kind: 'pc', id: d.id, made: d.made }), JSON.stringify({ html: await backupApi.pageCopy(d.id) })); } catch { /* next time */ }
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
const notesNow = async () => { try { await matchFiles(); await cleanPhone(); await sendNotes(); } catch { /* the PC went away: next time */ } };
export function syncAll() {
  if (going) return Promise.all([notesNow(), going]);     // a new note does not wait for the long copy of the lessons
  going = (async () => { await notesNow(); await copyLessons().catch(() => {}); window.dispatchEvent(new CustomEvent('ps-copied')); })().finally(() => { going = null; });
  return going;
}

// ------------------------------------------------------------ one file with everything
export async function exportFile() {
  const notes = [];
  for (const r of await listNotes()) { const { audio, kept, ...row } = r; notes.push({ row, html: await Storage.get(htmlKey(r.id)), doc: await Storage.get(jsonKey(r.id)) }); }
  return { fahm: 1, at: Date.now(), notes, progress: await loadProgress(), pc: (await Shared.get('ps:learn:pc')) || [] };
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
  if (d.progress) await saveProgress(d.progress);
  if (Array.isArray(d.pc) && d.pc.length && !((await Shared.get('ps:learn:pc')) || []).length) await setPc(d.pc);
  await matchFiles();
  return n;
}
