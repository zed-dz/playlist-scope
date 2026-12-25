// تصوير المسائل: one question of the Sharia laid out from the books, and more questions about it.
// The PC makes it when it is on (engine/masala.py); else this phone does, with the same Python in a worker.
// Every finished one is kept here too, so it opens with no internet and no PC.
import { Storage } from './storage.js';
import { native } from './native.js';
import { engineState, masailApi } from './engine.js';
import { queue, subscribe, stopJob, dismiss, online } from './phoneJobs.js';
import { runWorker } from './phonePacks.js';
import { hasMushaf, downloadMushaf } from './offlineStudy.js';
import { addOp } from './ops.js';

const N = () => (typeof window !== 'undefined' && typeof window.PSNative?.notePut === 'function' ? window.PSNative : null);
const INDEX = 'ps:masail', bodyKey = (id) => `ps:masala:${id}`;
export const onPc = () => engineState.online && !engineState.health?.cloud;

let state = { items: null, jobs: [] };
const subs = new Set();
const tell = (p) => { state = { ...state, ...p }; subs.forEach(f => f(state)); };
export const onMasail = (f) => { subs.add(f); f(state); return () => subs.delete(f); };

// ------------------------------------------------------------ the store of this phone (or this browser)
async function mine() {
  if (N()) { try { return JSON.parse(N().noteList()).filter(f => f.kind === 'masala'); } catch { return []; } }
  return (await Storage.get(INDEX)) || [];
}
export async function bodyHere(id) {
  if (N()) { try { return JSON.parse(N().noteGet(id) || 'null'); } catch { return null; } }
  return Storage.get(bodyKey(id));
}
export async function keepHere(row, m, from = '', dirty = false) {
  const meta = { ...row, kind: 'masala', from, dirty };          // dirty: changed on this phone, the PC has not seen it
  const ok = N() ? N().notePut(row.id, JSON.stringify(meta), JSON.stringify(m))
    : await Storage.set(bodyKey(row.id), m) && await Storage.set(INDEX, [meta, ...(await mine()).filter(r => r.id !== row.id)]);
  if (!ok) throw new Error('There is not enough space on this phone.');
}
async function dropHere(id) {
  if (N()) { N().noteDelete(id); return; }
  await Storage.set(INDEX, (await mine()).filter(r => r.id !== id)); await Storage.delete(bodyKey(id));
}
export const listHere = mine;

// ------------------------------------------------------------ the list, and both copies the same
const sorted = (l) => l.sort((a, b) => b.at - a.at);
let timer = 0, syncing = null, pcJobs = [];
export async function refresh() {
  if (!onPc()) { pcJobs = []; tell({ items: sorted(await mine()), jobs: jobs() }); return; }
  try {
    const r = await masailApi.list(), here = await mine(), there = new Set(r.items.map(x => x.id));
    pcJobs = r.jobs;
    tell({ items: sorted([...r.items, ...here.filter(x => !there.has(x.id) && x.from !== 'pc')]), jobs: jobs() });
    if (!syncing) syncing = sync(r.items, here).catch(() => {}).finally(() => { syncing = null; });
  } catch { tell({ items: sorted(await mine()), jobs: jobs() }); }
  clearTimeout(timer);
  if (pcJobs.some(j => ['waiting', 'working'].includes(j.status))) timer = setTimeout(refresh, 2500);
}
async function sync(pc, here) {
  const old = new Map(here.map(r => [r.id, r])), there = new Map(pc.map(r => [r.id, r]));
  for (const r of here) {
    const p = there.get(r.id);
    if (!p && r.from === 'pc') { await dropHere(r.id); continue; }                       // deleted on the PC
    if (!p || r.dirty || r.at > p.at) {                                                              // made or asked here while the PC was off
      const m = await masailApi.take(await bodyHere(r.id)); await keepHere({ ...r, at: Math.max(r.at, p?.at || 0), asked: m.asked.length }, m, 'pc');
    }
  }
  if (window.location?.port === '8775' && !N()) return;                                   // the PC's own screen reads the PC's files
  for (const p of pc) { const r = old.get(p.id); if (!r || p.at > r.at || p.quotes !== r.quotes && p.at === r.at) await keepHere(p, await masailApi.get(p.id), 'pc'); }
}
export async function getMasala(id) {
  if (onPc()) { try { return await masailApi.get(id); } catch { /* the copy of this phone */ } }
  const m = await bodyHere(id);
  if (!m) throw new Error('This page is not on this phone. Turn the PC on once, then it is kept here.');
  return m;
}
export async function removeMasala(id) {
  const from = (await mine()).find(r => r.id === id)?.from;
  if (onPc()) await masailApi.remove(id); else if (from === 'pc') addOp('unmasala', id);
  await dropHere(id); await refresh();
}

// ------------------------------------------------------------ making and asking
let phoneJobs = [];
const about = new Map();               // job of this phone -> {mid, text}
const jobs = () => [...pcJobs.map(j => ({ id: j.id, pc: true, text: j.text, mid: j.mid, stage: j.stage, status: j.status, error: j.error, result: j.result })),
  ...phoneJobs.map(j => ({ id: j.id, ...about.get(j.id), stage: j.stage, status: { running: 'working' }[j.status] || j.status, error: j.status === 'error' ? j.stage : null, result: j.row?.mid || null }))];
if (typeof window !== 'undefined') subscribe(l => { const n = l.filter(j => about.has(j.id)); if (n.length || phoneJobs.length) { phoneJobs = n; tell({ jobs: jobs() }); } });

const cacheKey = (text, mid) => `ps:masala:cache:${mid}:${text}`.slice(0, 180);
/** A new مسألة, or (with mid) a question about a saved one. -> the job's id */
export async function make(text, mid = '') {
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length < 3) throw new Error('Write a مسألة, for example: القصر في السفر');
  if (onPc()) { const j = await masailApi.make(text, mid); await refresh(); return j.id; }
  if (!online()) throw new Error('This needs the internet. The pages you have open without it.');
  const same = jobs().find(j => !j.pc && j.text === text && j.mid === mid && ['waiting', 'working'].includes(j.status));
  if (same) return same.id;
  let start; const ready = new Promise(ok => { start = ok; });
  const id = queue(text, 'masala', async (jobId, stage) => {
    await ready;
    window.PSNative?.hold?.(`hold:${jobId}`, text);                   // Android keeps the app awake while it works
    const key = cacheKey(text, mid), cache = (await Storage.get(key)) || {};
    let t = 0;
    const keep = (k, v) => { cache[k] = v; clearTimeout(t); t = setTimeout(() => Storage.set(key, cache), 600); };
    try {
      if (!await hasMushaf()) { stage('Getting the Quran text…'); await downloadMushaf(); }
      const q = await Storage.get('ps:mushaf');
      const run = async (extra) => runWorker({ masala: text, ...extra }, { cache, keep, stage, jobId, mushaf: typeof q === 'string' ? q : JSON.stringify(q) });
      const m = mid ? await getMasala(mid) : null;
      const out = await run({ m });
      const old = mid ? null : await bodyHere(out.m.id);
      if (old?.asked?.length) { const again = await run({ old }); out.m = again.m; out.row = again.row; }      // all from the cache: it takes a second
      await keepHere(out.row, out.m, (await mine()).find(r => r.id === out.m.id)?.from || '', true);
      clearTimeout(t); await Storage.delete(key);
      await refresh();
      return { mid: out.m.id, title: out.m.title, said: 'Ready' };
    } catch (e) { clearTimeout(t); await Storage.set(key, cache); throw e; }                                      // the next try goes on from here
    finally { window.PSNative?.release?.(`hold:${jobId}`); }
  });
  about.set(id, { text, mid }); start();
  return id;
}
export async function stop(j) { if (j.pc) { await masailApi.stop(j.id); await refresh(); } else stopJob(j.id); }
export function clear(j) { if (!j.pc) dismiss(j.id); }
if (typeof window !== 'undefined') window.addEventListener('ps-copied', () => { refresh().catch(() => {}); });
if (typeof native !== 'undefined' && typeof window !== 'undefined') setTimeout(() => refresh().catch(() => {}), 4000);
