// A short name for a lesson, so lessons of one series can be told apart in a list.
// The series name, the teacher, the word "lesson" and the number say nothing there: they are taken out.
const bare = (w) => String(w).normalize('NFKD').replace(/[\u064B-\u065F\u0670\u0640\u0300-\u036f\u0653-\u0655]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
const stem = (b) => (b.length > 4 ? b.replace(/^و?(ال|لل)/, '') : b);
const words = (s) => String(s || '').split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
const keys = (s) => words(s).flatMap(w => [bare(w), stem(bare(w))]);
const PLAIN = keys('شرح المجلس الدرس التعليق على في من عن رسالة الشيخ للعلامة رقم الجزء تفسير ابن lesson part episode class session ep the of on no');
const NUMBER = new Set(keys('الأول الأولى الثاني الثانية الثالث الثالثة الرابع الخامس السادس السابع الثامن التاسع العاشر الحادي عشر العشرون والعشرون الثلاثون'));
const KEEP = new Set(keys('باب كتاب حديث الحديث سورة سورتي أحكام صلاة الصلاة الطهارة'));   // these name the subject
export const isAr = (s) => /[\u0600-\u06FF]/.test(s || '');
export const arNum = (n) => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
const isNum = (w) => words(w).every(x => /^[\d٠-٩]+$/.test(x) || NUMBER.has(bare(x)));

function parts(text, drop) {
  const dull = (w) => words(w).every(x => { const b = bare(x); return drop.has(b) || drop.has(stem(b)) || drop.has(b.replace(/^و/, '')); }) || isNum(w);
  const out = [];
  const clean = String(text || '').replace(/\.(m4a|mp3|ogg|opus|wav|mp4|pdf)$/i, '').replace(/_/g, ' ').replace(/(^|\s)(لل|ال)(شيخ|علام[ةه]|علَّامة)\s[^:/()[\]،|]*/gu, ' ');
  for (const seg of clean.split(/\s[-–—|]\s|[:/()[\]،]/u)) {
    const ws = seg.trim().split(/\s+/).filter(w => words(w).length);
    if (!ws.length || ws.every(dull)) continue;
    let a = 0, b = ws.length;                       // only the two ends are cut, never the middle
    while (dull(ws[a])) a++;
    while (dull(ws[b - 1])) b--;
    while (b < ws.length && isNum(ws[b])) b++;      // "Hadith 48": the number belongs to it
    out.push(ws.slice(a, b).join(' ').replace(/^[^\p{L}\p{N}«"﴿]+|[\s.,،؛]+$/gu, ''));
  }
  return [...new Set(out.filter(Boolean))];
}

function nameOf({ topic = '', title = '', series = '', lesson = null }, common) {
  if (!series) return topic || title || '';
  const drop = new Set([...PLAIN, ...keys(series), ...common]);
  for (const t of [topic, title]) {
    const p = parts(t, drop);
    if (p.length) return p.join(isAr(p[0]) ? '، ' : ', ');
  }
  if (lesson) return isAr(series) ? `الدرس ${arNum(lesson)}` : `Lesson ${lesson}`;
  return topic || title || series;
}

const cache = new WeakMap();
/** rows with {id|video_id, topic, title, series, lesson} -> Map(id -> short name) */
export function lessonNames(rows) {
  if (cache.has(rows)) return cache.get(rows);
  const seen = new Map();                           // series -> how often each word is in a name
  for (const r of rows) if (r.series) {
    if (!seen.has(r.series)) seen.set(r.series, { n: 0, w: new Map() });
    const s = seen.get(r.series); s.n++;
    for (const k of new Set(keys(`${r.topic || ''} ${r.title || ''}`))) s.w.set(k, (s.w.get(k) || 0) + 1);
  }
  const common = new Map([...seen].map(([name, s]) => [name, s.n < 4 ? [] : [...s.w].filter(([k, n]) => n > s.n * 0.6 && !KEEP.has(k)).map(([k]) => k)]));
  const out = new Map(rows.map(r => [r.id || r.video_id, nameOf(r, common.get(r.series) || [])]));
  cache.set(rows, out);
  return out;
}
