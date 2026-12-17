// Study tools over the notes kept on this phone: review cards (spaced repetition with FSRS),
// search across every note, and one PDF book from a whole series. All of it works offline.
import { fsrs, createEmptyCard, Rating } from 'ts-fsrs';
import MiniSearch from 'minisearch';
import { Storage } from './storage.js';
import { listNotes, jsonKey, htmlKey } from './phoneJobs.js';

const CARDS = 'ps:review:cards';
const F = fsrs({ enable_fuzz: true });

// ------------------------------------------------------------ Arabic-aware words
const DIAC = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
export function normWord(w) {
  return String(w).toLowerCase().replace(DIAC, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, 'ا').replace(/\u0649/g, 'ي').replace(/\u0629/g, 'ه').replace(/\u0624/g, 'و').replace(/\u0626/g, 'ي');
}
const words = (t) => String(t || '').split(/[^\p{L}\p{N}]+/u).map(normWord).filter(w => w.length > 1);

// ------------------------------------------------------------ cards
// A card is made from the notes themselves: each term (term → meaning) and each review
// question (question → the lines of the lesson that answer it best).
function bestLines(question, lines, k = 2) {
  const q = new Set(words(question));
  if (!q.size || !lines?.length) return [];
  const scored = lines.map((l, i) => {
    const w = words(l.text);
    let hit = 0; for (const x of w) if (q.has(x)) hit++;
    return { i, s: hit / Math.sqrt(w.length + 3) };
  }).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k).sort((a, b) => a.i - b.i);
  return scored.map(x => lines[x.i]);
}

export function cardsFromDoc(noteId, doc) {
  const out = [];
  const lines = Array.isArray(doc?.lines) ? doc.lines : [];
  for (const t of doc?.terms || []) {
    const term = typeof t === 'string' ? t : t?.term;
    const meaning = typeof t === 'string' ? '' : t?.meaning;
    if (term && meaning) out.push({ id: `${noteId}:t:${normWord(term).slice(0, 40)}`, noteId, kind: 'term', front: term, back: meaning });
  }
  (doc?.questions || []).forEach((q, i) => {
    const text = typeof q === 'string' ? q : q?.q || q?.question;
    if (!text) return;
    const ans = bestLines(text, lines);
    if (!ans.length) return;
    out.push({ id: `${noteId}:q:${i}`, noteId, kind: 'question', front: text, back: ans.map(l => l.text).join(' … '), at: ans[0]?.n ?? null });
  });
  return out;
}

async function loadCards() { const v = await Storage.get(CARDS); return v && typeof v === 'object' ? v : {}; }
async function saveCards(all) { await Storage.set(CARDS, all); }

const revive = (c) => ({ ...c, due: new Date(c.due), last_review: c.last_review ? new Date(c.last_review) : undefined });

// Add cards for new notes, drop cards of removed notes. Keeps the progress of existing cards.
export async function syncCards() {
  const notes = await listNotes();
  const all = await loadCards();
  const keep = new Set(notes.map(n => n.id));
  for (const id of Object.keys(all)) if (!keep.has(all[id].noteId)) delete all[id];
  for (const n of notes) {
    const doc = await Storage.get(jsonKey(n.id));
    for (const c of cardsFromDoc(n.id, doc)) {
      if (all[c.id]) { all[c.id] = { ...all[c.id], front: c.front, back: c.back, at: c.at, title: n.title }; continue; }
      all[c.id] = { ...c, title: n.title, card: createEmptyCard(new Date()) };
    }
  }
  await saveCards(all);
  return all;
}

export async function dueCards(at) {
  const all = await syncCards();
  const now = at || new Date(); // after the sync, so new cards count as due
  const list = Object.values(all);
  const due = list.filter(c => new Date(c.card.due) <= now)
    .sort((a, b) => new Date(a.card.due) - new Date(b.card.due));
  return { due, total: list.length };
}

export const GRADES = [
  { r: Rating.Again, label: 'Again' }, { r: Rating.Hard, label: 'Hard' },
  { r: Rating.Good, label: 'Good' }, { r: Rating.Easy, label: 'Easy' },
];

// When each grade would show the card again ("10 min", "3 d").
export function previewIntervals(c, now = new Date()) {
  const s = F.repeat(revive(c.card), now);
  const fmt = (d) => { const m = Math.round((d - now) / 60000); return m < 60 ? `${Math.max(1, m)} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
  return Object.fromEntries(GRADES.map(g => [g.r, fmt(s[g.r].card.due)]));
}

export async function grade(cardId, rating, now = new Date()) {
  const all = await loadCards();
  const c = all[cardId];
  if (!c) return null;
  const { card } = F.next(revive(c.card), now, rating);
  all[cardId] = { ...c, card };
  await saveCards(all);
  return all[cardId];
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
  const notes = await listNotes();
  const docs = [];
  for (const n of notes) {
    const d = (await Storage.get(jsonKey(n.id))) || {};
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
    const html = await Storage.get(htmlKey(r.id));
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
