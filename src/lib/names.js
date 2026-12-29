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

// ------------------------------------------------------------ names of saved files
// "<series> - الدرس 3 - <what it is about> - شرائح.pdf": the name says what is inside.
// The same rule in Python: engine/aitext.py file_name(). Keep both the same.
const KIND = {
  notes: ['مذكرة الدرس', 'Notes'], slides: ['شرائح', 'Slides'], guide: ['دليل الدرس', 'Guidebook'], teach: ['دليل التدريس', 'Teaching guide'], report: ['تقرير المراجعة', 'Check report'],
  series: ['فهرس السلسلة', 'Series'], book: ['كتاب السلسلة', 'Series book'], text: ['النص الكامل', 'Full text'], subs: ['ترجمة مرئية', 'Subtitles'], tafrigh: ['تفريغ', 'Transcript'],
  anki: ['بطاقات Anki', 'Anki cards'], obsidian: ['ملفات Obsidian', 'Obsidian notes'], cards: ['بطاقات الأسئلة', 'Study cards'], page: ['صفحة الفيديو', 'Video page'], ocr: ['نص من الصور', 'Text from pictures'], picture: ['صورة', 'Picture'], video: ['لقطة', 'Clip'],
};
const bytes = (s) => new TextEncoder().encode(s).length;
const tidy = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.-]+|[\s.-]+$/g, '');
function topicOf({ topic = '', title = '', series = '' }) {
  if (!series) return topic || title || '';
  const drop = new Set([...PLAIN, ...keys(series)]);
  for (const t of [topic, title]) { const p = parts(t, drop); if (p.length) return p.join(isAr(p[0]) ? '، ' : ', '); }
  return '';
}
const OLD_END = /\.(pdf|docx?|pptx?|epub|txt|md|html?|jpe?g|png|webp|heic|mp3|m4a|m4b|aac|wav|ogg|opus|flac|mp4|mkv|webm|mov|3gp)$/i;      // "book.txt" makes "book - Notes.pdf"
/** row: {series, lesson, topic, title}. kind: a key of KIND, or your own words. more: the language, for example. */
export function fileName(row, kind, ext = '', more = '') {
  const { series = '', lesson = null } = row || {};
  const [topic, title] = [row?.topic, row?.title].map(x => String(x || '').replace(OLD_END, ''));
  const ar = isAr(`${series}${topic}${title}`), k = KIND[kind];
  const head = [tidy(series), lesson && series ? (ar ? `الدرس ${lesson}` : `Lesson ${lesson}`) : '', tidy(topicOf({ topic, title, series }))]
    .filter((x, i, a) => x && a.indexOf(x) === i).join(' - ') || (ar ? 'درس' : 'Lesson');
  const tail = `${kind ? ` - ${k ? k[ar ? 0 : 1] : tidy(kind)}` : ''}${more ? ` (${tidy(more)})` : ''}${ext ? `.${ext}` : ''}`;
  let h = head;
  while (bytes(h) + bytes(tail) > 200) h = (h.includes(' ') ? h.slice(0, h.lastIndexOf(' ')) : [...h].slice(0, -1).join('')).replace(   // whole words only
    /[\s.،-]+$/u, '');
  return h + tail;
}
