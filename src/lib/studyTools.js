// Study tools over the notes kept on this phone: search across every note, and one PDF book
// from a whole series. All of it works offline. Review cards and tests are in learn.js.
import MiniSearch from 'minisearch';
import { Storage } from './storage.js';
import { listNotes, jsonKey } from './phoneJobs.js';
import { copies, copyDoc, pageHtml } from './keepNotes.js';

// ------------------------------------------------------------ Arabic-aware words
const DIAC = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
export function normWord(w) {
  return String(w).toLowerCase().replace(DIAC, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, 'ا').replace(/\u0649/g, 'ي').replace(/\u0629/g, 'ه').replace(/\u0624/g, 'و').replace(/\u0626/g, 'ي');
}
const words = (t) => String(t || '').split(/[^\p{L}\p{N}]+/u).map(normWord).filter(w => w.length > 1);

// The lines of the lesson that answer a review question best.
export function bestLines(question, lines, k = 2) {
  const q = new Set(words(question));
  if (!q.size || !lines?.length) return [];
  const scored = lines.map((l, i) => {
    const w = words(l.text);
    let hit = 0; for (const x of w) if (q.has(x)) hit++;
    return { i, s: hit / Math.sqrt(w.length + 3) };
  }).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k).sort((a, b) => a.i - b.i);
  return scored.map(x => lines[x.i]);
}

/** Every lesson whose text is on this phone: made here, or copied from the PC. -> [{row:{id,title,…}, doc}] */
export async function phoneDocs() {
  const out = [], own = new Set();
  for (const row of await listNotes()) { own.add(row.id); out.push({ row, doc: (await Storage.get(jsonKey(row.id))) || {} }); }
  for (const id of copies().keys()) {
    if (own.has(id)) continue;
    const doc = copyDoc(id); if (!doc) continue;
    out.push({ row: { id, title: doc.ai_title || doc.title || '', series: doc.series || '', lesson: doc.lesson || null, made: (doc.made || 0) * 1000, copy: true }, doc });
    await new Promise(r => setTimeout(r));                 // big files: let the screen breathe between two
  }
  return out;
}

// Find & teach on the phone. The same kinds and order as engine/server.py study_find.
export const TEACH_KINDS = ['quran', 'hadith', 'ruling', 'term', 'benefit', 'question', 'point', 'line'];
const flat = (t) => String(t || '').split(/\s+/).map(normWord).join(' ');
function teachItems(d) {
  const out = [], put = (kind, text, extra = '', ref = '', line = null) => out.push({ kind, text: String(text || ''), extra: String(extra || ''), ref: String(ref || ''), line });
  for (const e of d.evidence || []) {
    const quran = e.type === 'quran', sure = quran && e.verified;
    put(quran ? 'quran' : e.type === 'hadith' || e.type === 'athar' ? 'hadith' : 'point', (e.verified && e.exact) || e.said, e.point,
      sure ? `${e.surah_name || ''} ${e.ayah_from || ''}`.trim() : e.source, e.line_from ?? null);
  }
  for (const r of d.rulings || []) if (r && typeof r === 'object') put('ruling', `${r.issue || ''}: ${r.ruling || ''}`, r.evidence);
  for (const t of d.terms || []) if (t && typeof t === 'object') put('term', t.term, t.meaning);
  for (const b of d.benefits || []) put('benefit', b);
  for (const q of d.questions || []) put('question', typeof q === 'string' ? q : q?.q || q?.question);
  for (const p of d.key_points || []) put('point', p);
  return out;
}
export function findToTeach(all, q = '', kind = '', limit = 60) {
  const need = q.split(/\s+/).map(normWord).filter(Boolean), hits = [], counts = {};
  const kinds = kind ? new Set([kind]) : new Set(TEACH_KINDS.filter(k => k !== 'line' || need.length));
  for (const { row, doc } of all) {
    const items = teachItems(doc);
    if (need.length) (doc.lines || []).forEach((l, i) => items.push({ kind: 'line', text: l.text || '', extra: '', ref: '', line: l.n ?? i + 1 }));
    for (const x of items) {
      if (!x.text.trim()) continue;
      if (need.length) { const hay = flat(`${x.text} ${x.extra}`); if (!need.every(w => hay.includes(w))) continue; }
      counts[x.kind] = (counts[x.kind] || 0) + 1;
      if (kinds.has(x.kind)) hits.push({ ...x, video_id: row.id, title: row.title, made: row.made || 0, lesson: row.lesson || 0 });
    }
  }
  const at = (k) => TEACH_KINDS.indexOf(k);
  hits.sort((a, b) => at(a.kind) - at(b.kind) || b.made - a.made || a.lesson - b.lesson);
  return { hits: hits.slice(0, limit), total: hits.length, counts };
}

// ------------------------------------------------------------ search
// One document per note line (so a hit can say where it is) plus one per note summary.
export async function buildSearch() {
  const ms = new MiniSearch({
    fields: ['text', 'title'], storeFields: ['noteId', 'title', 'text', 'n', 'kind'],
    tokenize: (t) => String(t).split(/[^\p{L}\p{N}]+/u).filter(Boolean),
    processTerm: (t) => { const w = normWord(t); return w.length > 1 ? w : null; },
    searchOptions: { prefix: true, fuzzy: 0.15, boost: { title: 2 }, combineWith: 'AND' },
  });
  const docs = [], notes = [];
  for (const { row: n, doc: d } of await phoneDocs()) {
    notes.push(n);
    const head = [d.summary, ...(d.key_points || [])].filter(Boolean).join(' ');
    docs.push({ id: `${n.id}:s`, noteId: n.id, title: n.title, text: head || n.summary || '', n: null, kind: 'summary' });
    (d.lines || []).forEach((l, i) => l?.text && docs.push({ id: `${n.id}:l:${i}`, noteId: n.id, title: n.title, text: l.text, n: l.n ?? i + 1, kind: 'line' }));
  }
  ms.addAll(docs);
  return { ms, notes };
}

export function searchNotes(index, query, limit = 30) {
  if (!index || String(query).trim().length < 2) return [];
  let hits = index.ms.search(query);
  if (!hits.length) hits = index.ms.search(query, { combineWith: 'OR' });
  return hits.slice(0, limit).map(h => ({ noteId: h.noteId, title: h.title, text: h.text, n: h.n, kind: h.kind, score: h.score }));
}

// ------------------------------------------------------------ one book from a series
export function seriesGroups(list) {
  const g = new Map();
  for (const r of list || []) { const k = (r.series || '').trim(); if (!k) continue; if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
  return [...g.entries()].filter(([, rows]) => rows.length > 1)
    .map(([name, rows]) => ({ name, rows: rows.sort((a, b) => (a.lesson ?? 1e9) - (b.lesson ?? 1e9) || a.made - b.made) }));
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function makeBook(name, rows) {
  let styles = '', dir = 'rtl', lang = 'ar';
  const parts = [];
  for (const [i, r] of rows.entries()) {
    const html = await pageHtml(r.id);
    if (!html) continue;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (!styles) {
      styles = [...doc.querySelectorAll('style')].map(s => s.textContent).join('\n');
      dir = doc.documentElement.getAttribute('dir') || dir; lang = doc.documentElement.getAttribute('lang') || lang;
    }
    doc.querySelectorAll('script').forEach(s => s.remove());
    parts.push({ title: r.title, body: doc.body.innerHTML, id: `lesson-${i + 1}` });
  }
  if (!parts.length) throw new Error('No notes of this series are on this phone.');
  const ar = lang.startsWith('ar');
  const toc = parts.map((p, i) => `<li><a href="#${p.id}">${i + 1}. ${esc(p.title)}</a></li>`).join('');
  return `<!DOCTYPE html><html lang="${esc(lang)}" dir="${esc(dir)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(name)}</title>
<style>${styles}
.fahm-cover{min-height:60vh;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:32px 20px}
.fahm-cover h1{font-size:2.2em;margin:0}.fahm-toc{padding:0 20px 24px}.fahm-toc li{margin:6px 0}
.fahm-lesson{break-before:page;page-break-before:always}
</style></head><body>
<section class="fahm-cover"><h1>${esc(name)}</h1><p>${ar ? `${parts.length} دروس — دفتر مراجعة من Fahm` : `${parts.length} lessons — a study book made by Fahm`}</p></section>
<nav class="fahm-toc"><h2>${ar ? 'الفهرس' : 'Contents'}</h2><ol>${toc}</ol></nav>
${parts.map(p => `<article class="fahm-lesson" id="${p.id}">${p.body}</article>`).join('\n')}
</body></html>`;
}
