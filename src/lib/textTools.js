// Workshop tools (ideas from Arabic study tools such as Sana): read text from
// pictures, grounded summaries, study cards whose answers are quoted from the
// source, meeting minutes, and claim checks. Every quote the AI gives is
// checked against the source text in code; quotes that are not really in the
// source are dropped or flagged, never shown as real.

import { callClaude, callClaudeVision, parseJsonLoose } from './api.js';
import { normWords } from './tafrigh.js';
import { fmtTime } from './transcript.js';

const MAX_SOURCE = 120000; // characters sent to the AI per request

export const LANG_NAME = (l) => ({ ar: 'Arabic', fr: 'French', en: 'English' }[(l || '').slice(0, 2)] || 'the same language as the source');

export function guessLang(text) {
  const s = String(text || '').slice(0, 4000);
  const ar = (s.match(/[؀-ۿ]/g) || []).length;
  const lat = (s.match(/[A-Za-z]/g) || []).length;
  if (ar > lat) return 'ar';
  if (/[àâçéèêëîïôûùüÿœ]|\b(le|la|les|des|est|une|pour|avec)\b/i.test(s)) return 'fr';
  return 'en';
}

// ---------------------------------------------------------------- quote check
// A quote counts as real when its words appear, in order and next to each
// other, in the source (after removing harakat, punctuation and case).
function joinNorm(s) { return ' ' + normWords(s).join(' ') + ' '; }

export function makeQuoteChecker(sourceText, segments = null) {
  const src = joinNorm(sourceText);
  // For timestamps: normalized text of each segment with its start offset.
  let segIndex = null;
  if (segments?.length) {
    segIndex = [];
    let pos = 1;
    for (const s of segments) {
      const w = normWords(s.text);
      segIndex.push({ pos, start: s.start });
      pos += w.length ? w.join(' ').length + 1 : 0;
    }
  }
  const segSrc = segments?.length ? joinNorm(segments.map(s => s.text).join(' ')) : null;
  return (quote) => {
    const q = normWords(quote).join(' ');
    if (q.split(' ').length < 2) return { ok: false };
    if (!src.includes(' ' + q + ' ')) return { ok: false };
    let time = null;
    if (segSrc && segIndex) {
      const at = segSrc.indexOf(' ' + q + ' ');
      if (at >= 0) {
        for (const s of segIndex) { if (s.pos <= at + 1) time = s.start; else break; }
      }
    }
    return { ok: true, time };
  };
}

function clip(text) {
  const t = String(text || '');
  return t.length > MAX_SOURCE ? t.slice(0, MAX_SOURCE) : t;
}

async function askJson(prompt, { maxTokens = 4000, signal, kind = 'object' } = {}) {
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      const raw = await callClaude({ prompt, maxTokens, signal });
      return parseJsonLoose(raw, kind);
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------- OCR
// Shrink big photos before sending: faster, cheaper, same text quality.
export async function imageToBase64(file, maxSide = 2000) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Could not read this picture.'));
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    return { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), mediaType: 'image/jpeg', preview: dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const OCR_PROMPT = `Read ALL the text in this picture and write it out exactly.

Rules:
- Copy the text word for word in its original language and script. Do not translate, correct, summarise or explain.
- Arabic: keep every letter and any harakat (diacritics) that are printed. Keep Arabic punctuation (، ؛ ؟). Keep the right-to-left reading order. Write Arabic numbers the way they are printed.
- Keep the layout: headings on their own line, one line per printed line where it matters (poetry, lists, verses), a blank line between paragraphs. For two columns, write the right column first if the page is Arabic, else the left column first.
- Tables: write each row on one line, cells separated by " | ".
- Handwriting: read slowly and use the sentence around a word to read it right. Keep the writer's own words, abbreviations and arrows (write → for an arrow).
- Text you cannot read: write [؟] (Arabic) or [?].
- If there is no text at all, answer exactly: NO_TEXT

Answer with the text only. No preamble, no code fences.`;

export async function ocrImage(file, { signal } = {}) {
  const { base64, mediaType } = await imageToBase64(file);
  const text = (await callClaudeVision({ prompt: OCR_PROMPT, imageBase64: base64, mediaType, maxTokens: 6000, signal })).trim();
  return text === 'NO_TEXT' ? '' : text.replace(/^```\w*\n?|\n?```$/g, '');
}

// ---------------------------------------------------------------- summary
export async function groundedSummary(text, { lang, segments, signal } = {}) {
  const L = LANG_NAME(lang || guessLang(text));
  const data = await askJson(`Summarise the source text below in ${L}.

Return only JSON:
{"title": "short title", "overview": "2 to 4 sentences", "points": [{"point": "one key point in your words", "quote": "a short exact phrase (5 to 20 words) copied from the source that proves it"}]}
Give 5 to 10 points in source order. The "quote" must be copied character for character from the source.

SOURCE
${clip(text)}`, { signal });
  const check = makeQuoteChecker(text, segments);
  const points = (data.points || []).filter(p => p?.point).map(p => {
    const c = p.quote ? check(p.quote) : { ok: false };
    return { point: String(p.point), quote: c.ok ? String(p.quote) : null, time: c.time ?? null };
  });
  return { title: String(data.title || ''), overview: String(data.overview || ''), points };
}

// ---------------------------------------------------------------- study cards
export async function makeStudyCards(text, { lang, segments, count = 12, signal } = {}) {
  const L = LANG_NAME(lang || guessLang(text));
  const data = await askJson(`Make ${count} study cards (review questions) from the source text below, in ${L}.

Rules:
- Each card tests one important fact, definition, rule, reason, example or number from the source.
- "q": a clear question. "a": the short answer. "quote": the exact phrase from the source (3 to 25 words) that contains the answer, copied character for character.
- Mix kinds: what / why / how / which example / true-or-false. Go from basic to harder. No trick questions. Cover the whole source, not only the start.

Return only JSON: {"cards": [{"q": "...", "a": "...", "quote": "..."}]}

SOURCE
${clip(text)}`, { maxTokens: 6000, signal });
  const check = makeQuoteChecker(text, segments);
  const cards = [];
  for (const c of data.cards || []) {
    if (!c?.q || !c?.a) continue;
    const ok = c.quote ? check(c.quote) : { ok: false };
    // A card without a real quote is dropped: the answer must come from the text.
    if (!ok.ok) continue;
    cards.push({ q: String(c.q), a: String(c.a), quote: String(c.quote), time: ok.time ?? null, box: 1 });
  }
  return { cards, asked: (data.cards || []).length };
}

// Leitner boxes 1..5: right answer moves a card up, wrong sends it to box 1.
export function nextCard(cards, lastIndex = -1) {
  if (!cards.length) return -1;
  const minBox = Math.min(...cards.map(c => c.box || 1));
  const pool = cards.map((c, i) => [c, i]).filter(([c, i]) => (c.box || 1) === minBox && i !== lastIndex);
  const pick = pool.length ? pool : cards.map((c, i) => [c, i]).filter(([, i]) => i !== lastIndex);
  if (!pick.length) return 0;
  return pick[Math.floor(Math.random() * pick.length)][1];
}

// ---------------------------------------------------------------- minutes
export async function meetingMinutes(text, { lang, segments, signal } = {}) {
  const L = LANG_NAME(lang || guessLang(text));
  const data = await askJson(`Write meeting minutes in ${L} from the discussion below.

Return only JSON:
{"title": "...", "summary": "2 to 4 sentences",
 "decisions": [{"text": "...", "quote": "exact phrase from the source"}],
 "tasks": [{"task": "...", "owner": "name or empty", "due": "date/time as said, or empty", "quote": "exact phrase from the source"}],
 "open_questions": ["..."]}
Only include decisions and tasks that are really said in the source. Owners and dates only when the source says them; never invent. Quotes are copied character for character.

SOURCE
${clip(text)}`, { signal });
  const check = makeQuoteChecker(text, segments);
  const ground = (x) => { const c = x.quote ? check(x.quote) : { ok: false }; return { ...x, quote: c.ok ? x.quote : null, time: c.time ?? null }; };
  return {
    title: String(data.title || ''), summary: String(data.summary || ''),
    decisions: (data.decisions || []).filter(d => d?.text).map(ground),
    tasks: (data.tasks || []).filter(t => t?.task).map(ground),
    open_questions: (data.open_questions || []).map(String).filter(Boolean),
  };
}

// ---------------------------------------------------------------- claim check
export async function checkClaim(text, claim, { lang, segments, signal } = {}) {
  const L = LANG_NAME(lang || guessLang(claim + ' ' + text.slice(0, 2000)));
  const data = await askJson(`Does the source text support the claim?

CLAIM: ${claim}

Answer in ${L}. Return only JSON:
{"verdict": "supports" | "contradicts" | "not_mentioned" | "partly",
 "quote": "the exact sentence from the source that decides it, copied character for character, or empty if not mentioned",
 "explanation": "one or two sentences"}
Judge only by the source, not by general knowledge.

SOURCE
${clip(text)}`, { maxTokens: 1200, signal });
  const check = makeQuoteChecker(text, segments);
  const c = data.quote ? check(data.quote) : { ok: false };
  let verdict = ['supports', 'contradicts', 'not_mentioned', 'partly'].includes(data.verdict) ? data.verdict : 'not_mentioned';
  // "supports"/"contradicts" without a real quote is not proven.
  const unproven = verdict !== 'not_mentioned' && !c.ok;
  return { verdict, unproven, quote: c.ok ? String(data.quote) : null, time: c.time ?? null, explanation: String(data.explanation || '') };
}

export const ts = (t) => (t == null ? '' : fmtTime(t));
