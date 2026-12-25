// The books of Islam, for the phone and the PC: one door to the open libraries. Read only.
//   search   Qaf (search by meaning, over 8,000 books, by scholar); Turath when Qaf does not answer
//   passage  one Qaf passage with the ones before and after it
//   words    the exact words, inside the books you name (Turath); page = one page of a book there
//   hadith   where a hadith is in the six books, and how it was graded (open data: fawazahmed0/hadith-api)
//   tafsir   one verse in at-Tabari, al-Baghawi, Ibn Kathir and as-Sa'di (Quran.com)
const UA = { 'User-Agent': 'Fahm-study-app/1.0' };
const get = (url, headers = {}, ms = 25000) => fetch(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(ms) });
const ints = (a, max) => (Array.isArray(a) ? a : []).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, max);
const TAGS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', rlm: '', lrm: '', zwnj: '', zwj: '' };
export const plain = (h) => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/div|\/h\d|\/li)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&(\w+);/g, (m, n) => TAGS[n] ?? m).replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim();

// ------------------------------------------------------------ Qaf, then Turath
const QAF = 'https://api.qaf.ai/v1';
const qafKey = () => ({ Authorization: `Bearer ${(globalThis.process?.env?.QAF_API_KEY || '').trim()}` });
const fromQaf = (p) => ({ id: p.id, text: p.text, book_id: p.versionId, book: p.book?.titleArabic || p.book?.title || '', author_id: p.author?.id, author: p.author?.nameArabic || p.author?.name || '',
  vol: p.pages?.[0]?.vol ?? null, page: p.pages?.[0]?.page ?? null, seq: p.sequenceNumber, url: p.url, print_url: p.turathUrl, via: 'qaf' });
let qafRest = 0;     // the weekly searches ran out: go to Turath at once until then

async function qaf(q, authors, genres, limit) {
  const filters = { ...(authors.length ? { authorIds: authors } : {}), ...(genres.length ? { genres } : {}) };
  const r = await fetch(`${QAF}/search`, { method: 'POST', signal: AbortSignal.timeout(25000), headers: { ...UA, ...qafKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q, limit, locale: 'ar', ...(Object.keys(filters).length ? { filters } : {}) }) });
  if (!r.ok) {
    if (r.status === 429) qafRest = Date.now() + Math.min(Number(r.headers.get('retry-after')) || 60, 3600) * 1000;
    throw new Error(`qaf ${r.status}`);
  }
  return (await r.json()).results.map(fromQaf);
}
async function turath(q, authors, limit, more = {}) {
  const one = async (a) => {
    const r = await get(`https://api.turath.io/search?${new URLSearchParams({ q, ver: '3', ...(a ? { author: String(a) } : {}), ...more })}`);
    if (!r.ok) throw new Error(`turath ${r.status}`);
    return ((await r.json()).data || []).map((h) => {
      const m = typeof h.meta === 'string' ? JSON.parse(h.meta) : h.meta || {};
      return { id: `t-${h.book_id}-${m.page_id}`, text: plain(h.text || ''), book_id: h.book_id, book: m.book_name, author_id: h.author_id, author: m.author_name, vol: m.vol ?? null, page: m.page ?? null, seq: m.page_id,
        url: `https://app.turath.io/book/${h.book_id}?page=${m.page_id}`, print_url: `https://app.turath.io/book/${h.book_id}?page=${m.page_id}`, via: 'turath' };
    });
  };
  const lists = await Promise.all((authors.length ? authors : [0]).map(a => one(a).catch(() => null)));
  if (lists.every(l => !l)) throw new Error('turath');
  const out = [];
  for (let i = 0; out.length < limit && lists.some(l => l?.[i]); i++) for (const l of lists) if (l?.[i]) out.push(l[i]);
  return out.slice(0, limit);
}
async function search(b) {
  const q = String(b.q || '').slice(0, 500).trim(), authors = ints(b.authors, 20), limit = Math.min(Math.max(Number(b.limit) || 10, 1), 20);
  const genres = (Array.isArray(b.genres) ? b.genres : []).filter(g => /^[a-z-]{3,60}$/.test(g)).slice(0, 10);
  if (!q) return { hits: [] };
  if (Date.now() > qafRest) { try { return { hits: await qaf(q, authors, genres, limit) }; } catch { /* the second library */ } }
  return { hits: await turath(q, authors, limit) };
}
/** Words that stand on a page of the named books: all of them (precision 1), or in a row (3). */
async function words(b) {
  const q = String(b.q || '').slice(0, 200).trim(), books = ints(b.books, 40), limit = Math.min(Math.max(Number(b.limit) || 10, 1), 30);
  if (!q) return { hits: [] };
  return { hits: await turath(q, [], limit, { precision: b.phrase ? '3' : '1', ...(books.length ? { book: books.join(',') } : {}) }) };
}
async function page(b) {
  const [id, pg] = ints([b.book, b.page], 2);
  if (!id || !pg) return null;
  const r = await get(`https://api.turath.io/page?book_id=${id}&pg=${pg}&ver=3`); if (!r.ok) throw new Error(`turath ${r.status}`);
  const d = await r.json(), m = typeof d.meta === 'string' ? JSON.parse(d.meta) : d.meta || {};
  return { page: { book_id: id, page_id: pg, text: plain(d.text || ''), book: m.book_name || '', author: m.author_name || '', vol: m.vol ?? null, page: m.page ?? null, url: `https://app.turath.io/book/${id}?page=${pg}` } };
}
async function passage(b) {
  if (!/^[0-9a-f-]{36}$/.test(b.id || '')) return null;
  const r = await get(`${QAF}/passages/${b.id}?radius=${Math.min(Math.max(Number(b.radius) || 0, 0), 3)}&locale=ar`, qafKey());
  if (!r.ok) throw new Error(`qaf ${r.status}`);
  return r.json();
}

// ------------------------------------------------------------ hadith: the book, the number, the grades
const BOOKS = { bukhari: 'صحيح البخاري', muslim: 'صحيح مسلم', abudawud: 'سنن أبي داود', tirmidhi: 'سنن الترمذي', nasai: 'سنن النسائي', ibnmajah: 'سنن ابن ماجه' };
const GRADERS = { 'Al-Albani': 'الألباني', 'Ahmad Muhammad Shakir': 'أحمد شاكر', 'Shuaib Al Arnaut': 'شعيب الأرناؤوط' };
// the grades are in English letters in the data: the scholars' own terms again. An unknown word = no grade shown.
const TERMS = { Sahih: 'صحيح', Hasan: 'حسن', Daif: 'ضعيف', Lighairihi: 'لغيره', Isnaad: 'الإسناد', Shadh: 'شاذ', Munkar: 'منكر', Mawdu: 'موضوع', Batil: 'باطل', Mursal: 'مرسل',
  Maqtu: 'مقطوع', Muquf: 'موقوف', Mauquf: 'موقوف', Mutawatir: 'متواتر', Matn: 'المتن', Hadith: '' };
export function gradeAr(g) {
  if (g === 'Sanad Daif') return 'إسناده ضعيف';
  if (g === 'Isnaad Malool') return 'إسناده معلول';
  const very = /^Very /.test(g), w = g.replace(/^Very /, '').split(' ').map(x => TERMS[x]);
  return w.includes(undefined) ? '' : w.filter(Boolean).join(' ') + (very ? ' جدا' : '');
}
export const bare = (s) => s.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u200e\u200f]/g, '').replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '')
  .replace(/صلي الله عليه وسلم|رضي الله عنهما?|ﷺ/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sets = {};     // Muslim: the usual number (عبد الباقي) is `arabicnumber`; its link needs a letter we do not have
const load = (k) => (sets[k] ??= get(`https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-${k}.min.json`, {}, 60000)
  .then(r => { if (!r.ok) throw new Error(`hadith ${r.status}`); return r.json(); })
  .then(d => d.hadiths.map(h => ({ n: k === 'muslim' ? Math.floor(Number(h.arabicnumber)) || null : h.hadithnumber, t: h.text, b: ` ${bare(h.text)} `, g: (h.grades || []).map(g => ({ by: GRADERS[g.name], grade: gradeAr(g.grade || '') })).filter(g => g.by && g.grade) })))
  .catch((e) => { delete sets[k]; throw e; }));
/** The words of the quote must stand in the hadith in a row: at least 5, and most of the quote. */
export function inHadith(said, printed) {
  const w = bare(said).split(' ').filter(Boolean); let best = 0;
  for (let i = 0; i < w.length && w.length - i > best; i++) while (i + best < w.length && printed.includes(` ${w.slice(i, i + best + 1).join(' ')} `)) best++;
  return { run: best, share: w.length ? best / w.length : 0 };
}
// «وتقرؤون» and «تقرءون» are one word; «قال ﷺ (عز وجل)» in the middle is not a part of the wording
const GLOSS = new Set(['عز', 'جل', 'وجل', 'تعالي']);
const toks = (s) => bare(s).split(' ').map(w => w.replace(/^[وف](?=.{3,})/, '').replace(/وو/g, 'و')).filter(w => w && !GLOSS.has(w));
const HARD = new Set(['لا', 'لم', 'لن', 'ليس', 'غير', 'الا', 'ما', 'انما', 'سوي']);
const edits = (x, y) => {      // how many letters differ
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) { const next = [i]; for (let j = 1; j <= y.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); row = next; }
  return row[y.length];
};
/** Is the WHOLE wording there, in order? One word in ten may be spelled another way («تقرؤن»); no word may be missing.
 *  A half match is another wording: «وإذا قرأ فأنصتوا» is not in al-Bukhari because the words before it are. */
export function wholeIn(said, printed) {
  const a = toks(said), b = toks(printed), n = a.length, may = Math.floor(n / 10), span = Math.ceil(n * 1.4) + 4;
  if (n < 3) return false;
  for (let s = 0; s < b.length; s++) {
    if (!a.slice(0, may + 1).includes(b[s])) continue;
    const c = b.slice(s, s + span), t = Array.from({ length: n + 1 }, () => new Uint16Array(c.length + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = c.length - 1; j >= 0; j--) t[i][j] = a[i] === c[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    if (n - t[0][0] > may) continue;
    let i = 0, j = 0, bad = false;
    while (i < n) { if (j < c.length && a[i] === c[j]) { i++; j++; } else if (j < c.length && t[i][j + 1] >= t[i + 1][j]) j++; else { bad ||= HARD.has(a[i]) || !c.slice(Math.max(0, j - 2), j + 2).some(w => edits(w, a[i]) <= (a[i].length > 5 ? 2 : 1)); i++; } }
    if (!bad) return true;
  }
  return false;
}
/** found: the whole wording stands there (with the grades). near: only a part of it (no grades: they are for another wording). */
async function hadith(b) {
  const said = String(b.text || '').slice(0, 1500), out = [], near = [], failed = [];
  if (bare(said).split(' ').length < 4) return { found: [], near, failed };
  await Promise.all(Object.keys(BOOKS).map(async (k) => {
    let rows; try { rows = await load(k); } catch { failed.push(k); return; }
    const rank = rows.map(h => ({ h, ...inHadith(said, h.b) })).filter(x => x.run >= 4).sort((x, y) => y.run - x.run || (x.h.n || 9e9) - (y.h.n || 9e9));
    const hit = rank.slice(0, 60).find(x => wholeIn(said, x.h.t)), part = rank[0];
    if (!hit && part && part.run >= 5 && part.share >= 0.4) near.push({ book: BOOKS[k], key: k, number: part.h.n, text: part.h.t, url: k === 'muslim' ? null : `https://sunnah.com/${k}:${part.h.n}` });
    if (hit) out.push({ book: BOOKS[k], key: k, number: hit.h.n, text: hit.h.t, share: +hit.share.toFixed(2), grades: hit.h.g, url: k === 'muslim' ? null : `https://sunnah.com/${k}:${hit.h.n}` });
  }));
  const order = Object.keys(BOOKS);
  const by = (x, y) => order.indexOf(x.key) - order.indexOf(y.key);
  return { found: out.sort(by), near: near.sort(by), failed };
}

const TAFSIR = { 15: ['جامع البيان', 'ابن جرير الطبري', 310, 59], 94: ['معالم التنزيل', 'البغوي', 516, 4], 14: ['تفسير القرآن العظيم', 'ابن كثير', 774, 0], 91: ['تيسير الكريم الرحمن', 'عبد الرحمن السعدي', 1376, 128] };
async function tafsir(b) {
  const s = Number(b.surah), a = Number(b.ayah);
  if (!(s >= 1 && s <= 114 && a >= 1 && a <= 286)) return null;
  const got = await Promise.all(Object.entries(TAFSIR).map(async ([id, [book, author, death, author_id]]) => {
    try {
      const r = await get(`https://api.quran.com/api/v4/tafsirs/${id}/by_ayah/${s}:${a}`); if (!r.ok) return null;
      const text = plain((await r.json()).tafsir?.text || '');
      return text && { id: `tafsir-${id}-${s}-${a}`, text, book, author, death, author_id, url: `https://quran.com/${s}:${a}/tafsirs/${id}`, via: 'quran.com' };
    } catch { return null; }
  }));
  return { hits: got.filter(Boolean) };
}

export const TOOLS = { search, passage, words, page, hadith, tafsir };
