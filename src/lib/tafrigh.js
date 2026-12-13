// Tafrigh (تفريغ): turn a transcript into one structured, word-for-word
// document: sections with headings, readable paragraphs, highlighted key
// phrases, plus a summary, key takeaways, key terms and notable quotes.
//
// Word-for-word is enforced in code, not trusted to the AI: every paragraph
// the AI returns is compared with the original lines it claims to cover. If
// the words drifted, the original text of those lines is used instead.

import { callClaude, parseJsonLoose } from './api.js';
import { fmtTime } from './transcript.js';

export const TAFRIGH_VERSION = 1;
const CHUNK_CHARS = 4500;

const LANG_NAMES = { ar: 'Arabic', en: 'English', fr: 'French', es: 'Spanish', de: 'German' };

// ---------------------------------------------------------------- input
// Lines: [{id, start|null, text}]. Uses timed segments when there are any.
export function toLines(transcriptObj) {
  const segs = transcriptObj?.segments;
  if (segs?.length) return segs.map((s, i) => ({ id: i + 1, start: s.start, text: String(s.text || '').trim() })).filter(l => l.text);
  const text = transcriptObj?.text || '';
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?؟。])\s+/).filter(Boolean);
  return sentences.map((t, i) => ({ id: i + 1, start: null, text: t.trim() }));
}

function chunkLines(lines) {
  const chunks = [];
  let cur = [], size = 0;
  for (const l of lines) {
    if (size + l.text.length > CHUNK_CHARS && cur.length) { chunks.push(cur); cur = []; size = 0; }
    cur.push(l); size += l.text.length + 1;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

// ---------------------------------------------------------------- verbatim check
const MARKS = /\*\*|==/g;
const HARAKAT = /[ً-ْٰـ]/g; // Arabic short vowels + tatweel

export function normWords(s) {
  return String(s || '')
    .replace(MARKS, '')
    .replace(HARAKAT, '')
    .replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/).filter(Boolean);
}

// Share of source words kept in order (LCS on words), and length ratio.
export function verbatimScore(source, candidate) {
  const a = normWords(source), b = normWords(candidate);
  if (!a.length) return { keep: b.length ? 0 : 1, ratio: b.length ? Infinity : 1 };
  // LCS with two rows; texts are small (one paragraph).
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return { keep: prev[b.length] / a.length, ratio: b.length / a.length };
}

const isVerbatim = (src, cand) => {
  const { keep, ratio } = verbatimScore(src, cand);
  return keep >= 0.93 && ratio <= 1.08;
};

// ---------------------------------------------------------------- AI passes
function structurePrompt(chunk, langName, prevHeading) {
  const body = chunk.map(l => `[L${l.id}${l.start != null ? ' ' + fmtTime(l.start) : ''}] ${l.text}`).join('\n');
  return `You are an expert at تفريغ (turning a talk into a clean written transcript).

Below are numbered transcript lines in ${langName}. Organise them into sections and readable paragraphs.

STRICT RULES
- Word for word. Keep every word, in the same order. Do not summarise, translate, reword, add or drop words.
- You may only: fix punctuation and capital letters, join lines into paragraphs, and add highlights.
- In every paragraph, wrap 1 to 4 key terms, names, rules or definitions in **double stars** (copy the words exactly, only add the stars).
- In every section, wrap the one or two most important sentences in ==double equals== (the main rule, definition or conclusion).
- Each paragraph covers a continuous range of lines: "from" and "to" are line numbers. Every line must belong to exactly one paragraph. Do not skip any line.
- Start a new section when the topic changes. Write a short, clear heading in ${langName} (3 to 8 words).
${prevHeading ? `- The previous part ended in the section "${prevHeading}". If these lines continue the same topic, set "continues": true on the first section and repeat that heading.\n` : ''}
Return only JSON:
{"sections":[{"heading":"...","continues":false,"paragraphs":[{"from":1,"to":4,"text":"..."}]}]}

LINES
${body}`;
}

function overviewPrompt(doc, langName, title) {
  const outline = doc.sections.map(s => `## ${s.heading}${s.start != null ? ` [${fmtTime(s.start)}]` : ''}\n${s.paragraphs.map(p => p.text.replace(MARKS, '')).join('\n')}`).join('\n\n');
  const text = outline.length > 90000 ? outline.slice(0, 90000) + '\n…' : outline;
  return `This is the full written transcript of "${title}", split into sections. Write the overview in ${langName}.

Return only JSON:
{
 "title": "a clear title for the document",
 "summary": "one paragraph, 4 to 7 sentences, what the talk says",
 "key_takeaways": ["6 to 10 short, concrete takeaways"],
 "key_terms": [{"term": "...", "meaning": "one short sentence"}],
 "quotes": [{"text": "exact sentence copied from the transcript", "time": "m:ss or empty"}],
 "action_points": ["things the listener can do, or an empty list if the talk has none"]
}
Use only what the transcript says. Quotes must be copied word for word. Give 3 to 6 quotes and up to 10 key terms.

TRANSCRIPT
${text}`;
}

async function structureChunk(chunk, langName, prevHeading, signal) {
  const raw = await callClaude({ prompt: structurePrompt(chunk, langName, prevHeading), maxTokens: 8000, signal });
  const data = parseJsonLoose(raw, 'object');
  const byId = new Map(chunk.map(l => [l.id, l]));
  const firstId = chunk[0].id, lastId = chunk[chunk.length - 1].id;
  const used = new Set();
  const sections = [];
  let fixed = 0, total = 0;
  for (const s of data.sections || []) {
    const paras = [];
    for (const p of s.paragraphs || []) {
      let from = Math.max(firstId, Number(p.from) || 0), to = Math.min(lastId, Number(p.to) || 0);
      if (!from || !to || to < from) continue;
      const ids = [];
      for (let i = from; i <= to; i++) if (!used.has(i) && byId.has(i)) ids.push(i);
      if (!ids.length) continue;
      ids.forEach(i => used.add(i));
      const src = ids.map(i => byId.get(i).text).join(' ');
      total++;
      let text = String(p.text || '').trim();
      if (!isVerbatim(src, text)) { text = src; fixed++; }
      paras.push({ start: byId.get(ids[0]).start, ids, text });
    }
    if (paras.length) sections.push({ heading: String(s.heading || '').trim(), continues: !!s.continues, paragraphs: paras });
  }
  // Lines the AI left out go back in, in place, so nothing is ever lost.
  const missing = chunk.filter(l => !used.has(l.id));
  if (missing.length) {
    if (!sections.length) sections.push({ heading: '', continues: !!prevHeading, paragraphs: [] });
    for (const l of missing) {
      // put it in the section whose paragraphs surround it
      let target = sections[sections.length - 1];
      for (const s of sections) if (s.paragraphs.some(p => p.ids[0] > l.id)) { target = s; break; }
      target.paragraphs.push({ start: l.start, ids: [l.id], text: l.text });
      target.paragraphs.sort((a, b) => a.ids[0] - b.ids[0]);
      fixed++; total++;
    }
  }
  return { sections, fixed, total };
}

// Fallback when the AI answer cannot be used at all: plain paragraphs.
function plainChunk(chunk) {
  const paragraphs = [];
  for (let i = 0; i < chunk.length; i += 5) {
    const part = chunk.slice(i, i + 5);
    paragraphs.push({ start: part[0].start, ids: part.map(l => l.id), text: part.map(l => l.text).join(' ') });
  }
  return { sections: [{ heading: '', continues: true, paragraphs }], fixed: paragraphs.length, total: paragraphs.length };
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

export async function buildTafrigh({ transcriptObj, lang, title, onProgress, signal }) {
  const lines = toLines(transcriptObj);
  if (!lines.length) throw new Error('No transcript to work from.');
  const langName = LANG_NAMES[(lang || '').slice(0, 2)] || 'the same language as the transcript';
  const chunks = chunkLines(lines);
  let done = 0;
  const step = () => onProgress?.({ stage: 'structure', done: ++done, total: chunks.length + 1 });
  onProgress?.({ stage: 'structure', done: 0, total: chunks.length + 1 });

  // Chunks run 3 at a time; each one only sees the previous chunk's last
  // heading when it runs after it, which is good enough for continuity.
  const lastHeading = [];
  const parts = await pool(chunks, 3, async (chunk, i) => {
    if (signal?.aborted) throw new Error('stopped');
    let res;
    for (let attempt = 0; attempt < 2 && !res; attempt++) {
      try { res = await structureChunk(chunk, langName, lastHeading[i - 1] || '', signal); }
      catch (e) { if (signal?.aborted) throw e; }
    }
    res = res || plainChunk(chunk);
    lastHeading[i] = res.sections[res.sections.length - 1]?.heading || '';
    step();
    return res;
  });

  // Merge chunks: a section that "continues" (or has no heading) joins the previous one.
  const sections = [];
  let fixed = 0, total = 0;
  for (const p of parts) {
    fixed += p.fixed; total += p.total;
    for (const s of p.sections) {
      const prev = sections[sections.length - 1];
      if (prev && (s.continues || !s.heading || s.heading === prev.heading)) prev.paragraphs.push(...s.paragraphs);
      else sections.push({ heading: s.heading, paragraphs: [...s.paragraphs] });
    }
  }
  sections.forEach((s, i) => {
    s.start = s.paragraphs[0]?.start ?? null;
    if (!s.heading) s.heading = lang?.startsWith('ar') ? `القسم ${i + 1}` : lang?.startsWith('fr') ? `Partie ${i + 1}` : `Part ${i + 1}`;
  });
  const doc = { version: TAFRIGH_VERSION, created: Date.now(), lang, title, sections, verbatim: { fixed, total }, lines: lines.length };

  // Overview pass
  try {
    const raw = await callClaude({ prompt: overviewPrompt(doc, langName, title), maxTokens: 4000, signal });
    const o = parseJsonLoose(raw, 'object');
    doc.overview = {
      title: String(o.title || title || ''),
      summary: String(o.summary || ''),
      key_takeaways: (o.key_takeaways || []).map(String).filter(Boolean).slice(0, 12),
      key_terms: (o.key_terms || []).filter(t => t?.term).slice(0, 12),
      quotes: (o.quotes || []).filter(q => q?.text).slice(0, 6),
      action_points: (o.action_points || []).map(String).filter(Boolean).slice(0, 10),
    };
  } catch (e) {
    if (signal?.aborted) throw e;
    doc.overview = null;
  }
  onProgress?.({ stage: 'done', done: chunks.length + 1, total: chunks.length + 1 });
  return doc;
}

// ---------------------------------------------------------------- export
export function tafrighToMarkdown(doc, video, { times = true } = {}) {
  const o = doc.overview || {};
  const ar = doc.lang?.startsWith('ar');
  const L = ar
    ? { summary: 'الملخص', takeaways: 'أهم الفوائد', contents: 'المحتويات', terms: 'مصطلحات', quotes: 'اقتباسات', actions: 'خطوات عملية', text: 'التفريغ' }
    : { summary: 'Summary', takeaways: 'Key takeaways', contents: 'Contents', terms: 'Key terms', quotes: 'Quotes', actions: 'Action points', text: 'Transcript' };
  const out = [`# ${o.title || doc.title || video?.title || ''}`, ''];
  if (video?.url) out.push(`> ${video.uploader || ''} · ${video.url}`, '');
  if (o.summary) out.push(`## ${L.summary}`, '', o.summary, '');
  if (o.key_takeaways?.length) out.push(`## ${L.takeaways}`, '', ...o.key_takeaways.map((t, i) => `${i + 1}. ${t}`), '');
  out.push(`## ${L.contents}`, '', ...doc.sections.map(s => `- ${s.heading}${times && s.start != null ? ` (${fmtTime(s.start)})` : ''}`), '');
  out.push(`## ${L.text}`, '');
  for (const s of doc.sections) {
    out.push(`### ${s.heading}${times && s.start != null ? ` — ${fmtTime(s.start)}` : ''}`, '');
    for (const p of s.paragraphs) out.push(`${times && p.start != null ? `\`${fmtTime(p.start)}\` ` : ''}${p.text}`, '');
  }
  if (o.key_terms?.length) out.push(`## ${L.terms}`, '', ...o.key_terms.map(t => `- **${t.term}**: ${t.meaning || ''}`), '');
  if (o.quotes?.length) out.push(`## ${L.quotes}`, '', ...o.quotes.map(q => `> ${q.text}${q.time ? ` (${q.time})` : ''}`), '');
  if (o.action_points?.length) out.push(`## ${L.actions}`, '', ...o.action_points.map(a => `- ${a}`), '');
  return out.join('\n');
}
