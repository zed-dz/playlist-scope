// The page of one مسألة (engine/masala.py makes the data). One standalone HTML page, for the phone first.
// It is a path with stations, in the order a student needs them: the picture of the question, what is agreed,
// the views, the evidence with its answers, the chains, why they differed, the ترجيح of the scholars.
// The app writes only the labels. Everything inside «» is the text of a book, with its place.
const clean = (s) => String(s ?? '').replace(/[«»]/g, '"').replace(/ +/g, ' ').trim();      // the page puts its own «» around: a mark inside has no direction (many books print them the wrong way round)
const E = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const U = (u) => (/^https:\/\//.test(u || '') ? E(u) : '#');
const KIND = { quran: 'من القرآن', sunnah: 'من السنة', ijma: 'من الإجماع', athar: 'من آثار السلف', qiyas: 'من القياس', aql: 'من النظر والعقل', lugha: 'من اللغة والبيان', other: 'دليل' };
const SCHOOL = { h: 'الحنفية', m: 'المالكية', s: 'الشافعية', n: 'الحنابلة', z: 'الظاهرية' };
const EARLY = 900;
const year = (q) => q.death || 1450;
const own = (q) => q.role === 'tarjih' || q.role === 'wajh';
/** «عالمان»: the noun as Arabic counts it. f = [one, two, 3-10, 11+] */
const count = (n, f) => (n === 1 ? f[0] : n === 2 ? f[1] : `${n} ${n % 100 >= 3 && n % 100 <= 10 ? f[2] : f[3]}`);
const SCHOLARS = ['عالم واحد', 'عالمان', 'علماء', 'عالمًا'];
const short = (t, n) => { const w = t.split(' '); return w.length > n ? `${w.slice(0, n).join(' ')} …` : t; };

/** The questions the page answers at once from its own quotes. */
export const CHIPS = [
  ['ما قول الجمهور؟', (q) => q.role === 'jumhur'],
  ['هل في المسألة إجماع؟', (q) => q.role === 'ijma' || q.role === 'ittifaq'],
  ['ما قول المتقدمين؟', (q) => own(q) && year(q) <= EARLY],
  ['ما قول المتأخرين؟', (q) => own(q) && year(q) > EARLY],
  ['ما ترجيح شيخ الإسلام ابن تيمية؟', (q) => own(q) && q.scholar_id === 54],
  ['ما ترجيح الشيخ فركوس؟', (q) => own(q) && q.scholar_id === 'f'],
  ['ما ترجيح ابن القيم؟', (q) => own(q) && q.scholar_id === 14],
  ['ما ترجيح ابن باز؟', (q) => own(q) && q.scholar_id === 67],
  ['ما ترجيح الألباني؟', (q) => own(q) && q.scholar_id === 414],
  ['ما ترجيح ابن عثيمين؟', (q) => own(q) && q.scholar_id === 57],
  ['ما سبب الخلاف؟', (q) => q.role === 'sabab'],
];

/** print: for a PDF (no buttons, no scripts, every fold open). */
export function masalaPage(m, { print = false } = {}) {
  const Q = m.quotes, all = Object.values(Q), main = all.filter(q => !q.asked);
  const by = (f) => main.filter(f).sort((a, b) => year(a) - year(b));
  const ids = (l) => l.map(i => Q[i]).filter(Boolean);
  const hadith = Object.fromEntries([...(m.ahadith || []), ...(m.ahadith_asked || [])].map(h => [h.id, h]));
  const ayah = Object.fromEntries((m.ayat || []).map(a => [a.ref, a]));
  const view = Object.fromEntries(m.views.map(v => [v.n, v]));
  const tag = (n) => (view[n] ? `<span class="tg s${n}">القول ${n}</span>` : '');

  const place = (q) => [q.book, q.vol && q.page ? `${q.vol}/${q.page}` : q.page ? `ص ${q.page}` : ''].filter(Boolean).join('، ');
  const ref = (q) => `<p class="ref"><b>${E(q.scholar)}</b>${q.death ? ` <span>ت ${q.death} هـ</span>` : ''}<br><a href="${U(q.print_url || q.url)}" target="_blank" rel="noopener">${E(place(q))}</a></p>`;
  /** One quote. o: {tag, holder, open} */
  const quote = (q, o = {}) => {
    const link = q.show === 'link_only', text = clean(q.text);
    return `<blockquote class="q s${q.side || 0}">
${o.holder && q.holder ? `<p class="hold">${E(q.holder)}</p>` : ''}${o.tag ? tag(q.side) : ''}
<p class="t">«${E(text)}»</p>${ref(q)}
${q.asked && hadith[q.hadith]?.places.length ? where(hadith[q.hadith]) : ''}
${link ? `<p class="ctx"><a href="${U(q.url)}" target="_blank" rel="noopener">اقرأ الفتوى كاملة في موقع الشيخ</a></p>`
    : q.before || q.after ? `<details class="ctx"><summary>السياق</summary><p>… ${E(clean(q.before))} <mark>${E(clean(q.text))}</mark> ${E(clean(q.after))} …</p></details>` : ''}</blockquote>`;
  };
  /** The first ones open, the others folded. */
  const list = (qs, n = 2, o = {}, more = 'نصوص أخرى') => qs.slice(0, n).map(q => quote(q, o)).join('')
    + (qs.length > n ? `<details class="more"><summary>${more} <i>${qs.length - n}</i></summary>${qs.slice(n).map(q => quote(q, o)).join('')}</details>` : '');
  const pict = (q) => (/ختلف|خلاف|تنازع|فمنهم/.test(q.text.replace(/[\u064B-\u0652]/g, '')) ? 1000 : 0) + Math.min(q.text.length, 500);      // the text that shows the whole question first
  /** Long lists of cards: the first ones open, the others under one fold. */
  const fold = (cards, n, label) => cards.slice(0, n).join('') + (cards.length > n ? `<details class="more"><summary>${label} <i>${cards.length - n}</i></summary>${cards.slice(n).join('')}</details>` : '');
  const none = (t) => `<p class="none">${t}</p>`;

  const verse = (r) => { const a = ayah[r]; return a ? `<div class="ay"><p>﴿${E(a.text)}﴾</p><a href="${U(a.url)}" target="_blank" rel="noopener">${E(a.surah)}: ${a.ayah}</a></div>` : ''; };
  const grades = (p) => (p.grades || []).map(g => `<span class="gr ${/^(صحيح|حسن)/.test(g.grade) ? 'ok' : /ضعيف|منكر|شاذ|موضوع|باطل|معلول/.test(g.grade) ? 'no' : ''}">${E(g.grade)} <i>${E(g.by)}</i></span>`).join('');
  const where = (h) => (h.places.length ? `<ul class="pl">${h.places.map(p => `<li>${p.url ? `<a href="${U(p.url)}" target="_blank" rel="noopener">` : ''}${E(p.book)}${p.number ? ` ${p.number}` : ''}${p.url ? '</a>' : ''} ${['bukhari', 'muslim'].includes(p.key) ? '<span class="gr ok">في الصحيح</span>' : grades(p)}</li>`).join('')}</ul>`
    : none('لم نجده بهذا اللفظ في الكتب الستة.'))
    + (h.near?.length ? `<p class="nr">بعض ألفاظه في: ${h.near.map(p => `${p.url ? `<a href="${U(p.url)}" target="_blank" rel="noopener">` : ''}${E(p.book)}${p.number ? ` ${p.number}` : ''}${p.url ? '</a>' : ''}`).join('، ')}. اللفظ هناك ليس هو هذا بتمامه، فلا يعزى إليها بهذا اللفظ.</p>` : '');

  // ---------------------------------------------------------------- the stations
  const holders = (n) => {
    const s = Object.entries(m.schools || {}).filter(([, v]) => v.length === 1 && v[0] === n).map(([k]) => SCHOOL[k]);
    return s.length ? `<p class="sch">${s.map(x => `<span>${x}</span>`).join('')}</p>` : '';
  };
  const total = (m.tarjih || []).length;
  const glance = m.views.map(v => {
    const c = m.counts?.[v.n] || 0;
    return `<a class="vw s${v.n}" href="#v${v.n}"><span class="n">${v.n}</span><b>${E(v.label)}</b>${holders(v.n)}
${total ? `<span class="bar"><i style="width:${Math.round(100 * c / total)}%"></i></span><small>${c ? `رجحه ${count(c, SCHOLARS)} ممن وقفنا على ترجيحهم` : 'لم نقف على ترجيح له فيما قرأنا'}</small>` : ''}</a>`;
  }).join('');
  const evidence = m.views.map(v => {
    const g = (m.evidence || []).filter(x => x.side === v.n);
    if (!g.length) return '';
    return `<div class="side s${v.n}"><h3><span class="n">${v.n}</span>أدلة من قال: ${E(v.label)}</h3>${fold(g.map(x => {
      const d = ids(x.dalil), r = ids(x.radd), refs = [...new Set(d.concat(r).map(q => q.ayah).filter(Boolean))].slice(0, 2);
      // the grade is for one wording: when the quotes carry several wordings, the card only leads to them
      const hs = [...new Set(d.map(q => q.hadith).filter(Boolean))].map(i => hadith[i]).filter(Boolean), h = hs[0];
      const strong = x.kind === 'sunnah' && hs.length === 1 && (h.sahihayn ? 'في الصحيح' : [...new Map(h.places.flatMap(p => p.grades || []).map(y => [y.by, `${y.grade} (${y.by})`])).values()].join('، '));
      return `<article class="ev"><p class="k">${KIND[x.kind] || KIND.other}</p><h4>${E(x.about)}</h4>
${refs.map(verse).join('')}${h ? `<a class="hl" href="#${h.id}">${strong ? `درجته: ${E(strong)}` : 'تخريجه'}</a>` : ''}
${d.length ? list(d, 1, {}, 'من ذكره أيضا') : ''}
${r.length ? `<div class="rd"><p class="k">الجواب عنه</p>${list(r, 1, {}, 'أجوبة أخرى')}</div>` : ''}</article>`;
    }), 3, 'أدلة أخرى')}</div>`;
  }).join('');
  const isnad = by(q => q.role === 'isnad');
  const weight = (h) => (h.places.length ? 100 : 0) + isnad.filter(x => x.hadith === h.id).length * 100 + h.quotes.length;
  const free = isnad.filter(q => !q.hadith);
  const chains = fold([...(m.ahadith || [])].sort((a, b) => weight(b) - weight(a)).map(h => {
    const q = isnad.filter(x => x.hadith === h.id);
    return `<article class="ev hd" id="${h.id}"><p class="t">«${E(clean(h.matn))}»</p>${where(h)}${list(q, 1)}</article>`;
  }), 4, 'أحاديث أخرى') + (free.length ? `<h3>كلام أهل العلم على الأسانيد</h3>${list(free, 3)}` : '');
  const time = (early) => (m.tarjih || []).filter(e => e.early === early).map(e => {
    const qs = ids(e.quotes).sort((a, b) => (a.role === 'tarjih' ? 0 : 1) - (b.role === 'tarjih' ? 0 : 1));
    return `<li class="s${e.sides.length === 1 ? e.sides[0] : 0}" id="w${e.scholar_id}"><details><summary><b>${E(e.scholar)}</b>${e.death ? `<small>ت ${e.death} هـ</small>` : ''}
<span class="say">${e.sides.map(n => E(view[n]?.label)).join('، ونقل عنه أيضا: ') || 'اقرأ اختياره بلفظه'}</span></summary>${qs.map(q => quote(q, { tag: e.sides.length > 1 })).join('')}</details></li>`;
  }).join('');
  const early = time(true), late = time(false);
  const st = [];
  const add = (id, title, body) => { if (body) st.push([id, title, body]); };
  add('soura', 'صورة المسألة', list(by(q => q.role === 'tasawwur').sort((a, b) => pict(b) - pict(a)), 2));
  add('agree', 'ما اتفقوا عليه', list(by(q => q.role === 'ijma' || q.role === 'ittifaq'), 3)
    || none('لم نقف فيما قرأنا على نص صريح بالإجماع في هذه المسألة.'));
  // one name under two views is said openly: the books differ in what they carry from him
  const sidesOf = (l) => new Set(l.map(q => q.side).filter(Boolean)).size;
  const said = by(q => q.role === 'view' && q.holder), key = (q) => q.school && SCHOOL[q.school] ? SCHOOL[q.school] : q.holder.replace(/[\u064B-\u0652]/g, '').replace(/^(الإمام|الشيخ)\s+/, '').trim();
  const twice = [...new Set(said.map(key))].filter(k => !/^(بعض|طائفة|جماعة|أكثر|كثير|أهل|قوم|من |غير|آخرون)/.test(k) && sidesOf(said.filter(q => key(q) === k)) > 1);
  const differ = [sidesOf(by(q => q.role === 'jumhur')) > 1 ? 'اختلفت الكتب في القول الذي ينسب إلى الجمهور.' : '',
    twice.length ? `ونقلت الكتب أكثر من قول عن: ${twice.map(E).join('، ')}.` : ''].filter(Boolean).join(' ');
  add('views', m.views.length > 1 ? 'الأقوال ومن قال بها' : 'القول ومن قال به', (differ ? `<p class="lead">${differ.replace(/^ون/, 'ن')} اقرأ كل نص في موضعه.</p>` : '') + m.views.map(v => `<div class="side s${v.n}" id="v${v.n}"><h3><span class="n">${v.n}</span>${E(v.label)}</h3>${list(by(q => q.side === v.n && (q.role === 'view' || q.role === 'jumhur')), 3, { holder: true }) || none('ذكرناه من أدلته أو من ترجيح العلماء له.')}</div>`).join(''));
  add('dalil', m.views.length > 1 ? 'الأدلة والردود' : 'الأدلة', evidence);
  add('sanad', 'الأحاديث: مواضعها ودرجاتها', chains);
  add('sabab', 'سبب الخلاف', list(by(q => q.role === 'sabab'), 2));
  add('tarjih', 'الترجيح', total ? `<p class="lead">وقفنا على ترجيح ${count(total, SCHOLARS)}، من الأقدم إلى الأحدث. اضغط الاسم لتقرأ كلامه بلفظه.${m.both?.length ? ` ونقل عن ${m.both.map(E).join('، ')} أكثر من قول.` : ''}</p>
${early ? `<h3>المتقدمون <small>إلى سنة ${EARLY} هـ</small></h3><ol class="tl">${early}</ol>` : ''}${late ? `<h3>المتأخرون <small>بعد سنة ${EARLY} هـ</small></h3><ol class="tl">${late}</ol>` : ''}
<p class="none">العدد ليس دليلا. الحق يعرف بدليله، فاقرأ الأدلة وأجوبتها قبل الترجيح.</p>` : none('لم نقف فيما قرأنا على ترجيح صريح في هذه المسألة من العلماء الذين نقرأ لهم.'));

  const chip = CHIPS.map(([q, f], i) => ({ q, i, l: by(f) }));
  const sheet = chip.map(c => `<section class="sh" id="c${c.i}" hidden><h2>${c.q}</h2>${c.l.length ? c.l.map(q => quote(q, { tag: true })).join('') : none('ليس في هذه الصفحة نص عنه.')}
<button type="button" class="go" data-ask="${E(c.q)}">ابحث عنه في الكتب</button></section>`).join('');
  const asked = [...(m.asked || [])].reverse().map(a => `<article class="as" id="${a.id}"><h3>${E(a.q)}</h3>${a.quotes.length ? ids(a.quotes).map(q => quote(q, { tag: true, holder: true })).join('')
    : none(`لم نجد نصا يجيب عن هذا السؤال${a.scholars?.length ? ` من كلام ${a.scholars.map(E).join('، ')}` : ''}. قرأنا ${count(a.read, ['موضعا واحدا', 'موضعين', 'مواضع', 'موضعا'])}.`)}
${(a.links || []).map(l => `<p class="lk"><a href="${U(l.url)}" target="_blank" rel="noopener">${E(l.title)}</a></p>`).join('')}</article>`).join('');
  const links = (m.links || []).map(l => `<p class="lk"><a href="${U(l.url)}" target="_blank" rel="noopener">${E(l.title)}</a> <small>${E(l.scholar)}</small></p>`).join('');
  const books = [...new Map(all.map(q => [q.book + q.scholar, q])).values()].sort((a, b) => year(a) - year(b));

  const css = 'https://fonts.googleapis.com/css2?family=Amiri+Quran&family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=Noto+Naskh+Arabic:wght@400;600&family=Reem+Kufi:wght@500;700&display=swap';
  const page = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${E(m.title)}</title><meta name="fahm-file" content="${E(`تصوير مسألة - ${m.title}`)}">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" ${print ? '' : `media="print" onload="this.media='all'" `}href="${css}">
<style>${CSS}</style></head><body>
<header><p class="kick">تصوير المسائل</p><h1>${E(m.title)}</h1><p class="ask">${E(m.question)}</p><p class="ai">النصوص منقولة من الكتب بلفظها. اختارها الذكاء الاصطناعي ولم يراجعها عالم.</p></header>
${print ? '' : `<nav class="chips" aria-label="أسئلة سريعة">${chip.map(c => `<button type="button" data-c="${c.i}" class="${c.l.length ? '' : 'off'}">${c.q}</button>`).join('')}</nav>`}
<main>
${asked ? `<section class="mine" id="asked"><h2>أسئلتك</h2>${asked}</section>` : ''}
<section class="look"><h2>${m.views.length > 1 ? `في المسألة ${count(m.views.length, ['قول واحد', 'قولان', 'أقوال', 'قولًا'])}` : 'المسألة في نظرة'}</h2>${glance}</section>
<ol class="path">${st.map(([id, t, b], i) => `<li id="${id}"><h2><span>${i + 1}</span>${t}</h2>${b}</li>`).join('')}</ol>
${links ? `<section class="box"><h2>فتاوى للشيخ فركوس تتصل بالمسألة</h2>${links}</section>` : ''}
${m.related?.length && !print ? `<section class="box rel"><h2>مسائل قريبة</h2>${m.related.map(r => `<button type="button" data-new="${E(r)}">${E(r)}</button>`).join('')}</section>` : ''}
<details class="box src"><summary>المصادر: ${count(books.length, ['كتاب واحد', 'كتابان', 'كتب', 'كتابًا'])}</summary><ul>${books.map(q => `<li>${E(q.book)} <small>${E(q.scholar)}</small></li>`).join('')}</ul></details>
<footer><p>كل ما بين «» منقول بلفظه من كتابه، وراجعه البرنامج كلمة كلمة على النص. العناوين وأسماء الأقوال وترتيب الأدلة من عمل البرنامج.</p>
<p>قرأ البرنامج ${count(m.read.passages, ['موضعا واحدا', 'موضعين', 'مواضع', 'موضعا'])} من ${count(m.read.books, ['كتاب واحد', 'كتابين', 'كتب', 'كتابا'])}، وترك ${m.read.dropped} من النقول لأنها لم تجتز المراجعة. ليس هذا كل ما قيل في المسألة، وليس فتوى: ارجع إلى أهل العلم.</p>
<p>النصوص من مكتبتي قاف وتراث، والتفاسير من quran.com، ومواضع الأحاديث من بيانات hadith-api، وفتاوى الشيخ فركوس من موقعه. ${E(m.checked_at)}</p></footer>
</main>
${print ? '' : `<dialog id="dlg"><button type="button" class="x" aria-label="إغلاق">×</button><div id="dlgb"></div></dialog><div hidden id="store">${sheet}</div>
<script>${JS}</script>`}</body></html>`;
  return print ? page.replace(/<details(?! class="ctx")/g, '<details open').replace(/<details class="ctx">.*?<\/details>/gs, '') : page;
}

const CSS = `:root{--paper:#EEF0EA;--sheet:#F9FAF6;--ink:#1C2421;--muted:#5B6560;--rule:#CDD3CB;--verd:#2F6F62;--soft:#DCE9E4;
--c0:#66706B;--c1:#2F6F62;--c2:#3F5F86;--c3:#7A4A6E;--c4:#8A4B2E;--c5:#4E6B2F;--c6:#355C66;--c7:#5A5190}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:64px;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:400 16px/1.75 "IBM Plex Sans Arabic",system-ui,sans-serif;overflow-wrap:anywhere}
.s0{--c:var(--c0)}.s1{--c:var(--c1)}.s2{--c:var(--c2)}.s3{--c:var(--c3)}.s4{--c:var(--c4)}.s5{--c:var(--c5)}.s6{--c:var(--c6)}.s7{--c:var(--c7)}
h1,h2,h3{font-family:"Reem Kufi","IBM Plex Sans Arabic",sans-serif;font-weight:700;line-height:1.35;margin:0}
header{background:#1F4A41;color:#F4F7F2;padding:30px 18px 26px}header>*{max-width:760px;margin-inline:auto}
.kick{margin:0 auto;color:#BBD6CC;font-size:14px}h1{font-size:clamp(27px,8vw,42px);text-wrap:balance}.ask{margin:8px auto 0;color:#DCE9E4}.ai{margin:14px auto 0;font-size:14px;color:#BBD6CC}
.chips{position:sticky;top:0;z-index:5;display:flex;gap:8px;overflow-x:auto;padding:10px 14px;background:var(--paper);border-bottom:1px solid var(--rule);scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
button{font:inherit;color:inherit;cursor:pointer}.chips button{flex:none;min-height:44px;padding:4px 14px;border:1px solid var(--verd);border-radius:22px;background:var(--sheet);color:#1F4A41;font-size:15px}
.chips .off{border-style:dashed;border-color:#A9B3AC;color:var(--muted)}
a{color:var(--verd)}:focus-visible{outline:3px solid #7FB5A6;outline-offset:2px}
main{max-width:760px;margin:0 auto;padding:22px 16px 60px}
.look h2{font-size:22px;margin-bottom:12px}
.vw{display:block;position:relative;background:var(--sheet);border:1px solid var(--rule);border-radius:14px;padding:14px 56px 14px 16px;margin:0 0 10px;color:inherit;text-decoration:none}
.vw b{display:block;font-size:18px;line-height:1.5}.vw small{color:var(--muted);font-size:14px}
.n{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:50%;background:var(--c);color:#fff;font:600 16px/1 "IBM Plex Sans Arabic",sans-serif;flex:none}.vw .n{position:absolute;right:14px;top:14px}
.bar{display:block;height:8px;border-radius:4px;background:#E3E7E0;margin:10px 0 4px;overflow:hidden}.bar i{display:block;height:100%;background:var(--c);border-radius:4px}
.sch{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0}.sch span{font-size:14px;color:var(--c);background:color-mix(in srgb,var(--c) 11%,#fff);border-radius:6px;padding:1px 9px}
.path{list-style:none;margin:34px 0 0;padding:0 26px 0 0;border-right:3px solid #BFD2CA}
.path>li{position:relative;padding:0 0 38px}.path>li:last-child{padding-bottom:6px}
.path>li>h2{font-size:23px;margin-bottom:14px;min-height:38px;display:flex;align-items:center}
.path>li>h2>span{position:absolute;right:-46px;top:0;width:38px;height:38px;display:grid;place-items:center;border-radius:50%;background:#1F4A41;color:#fff;border:4px solid var(--paper);font:600 16px/1 "IBM Plex Sans Arabic",sans-serif}
#tarjih>h2>span{background:var(--verd);box-shadow:0 0 0 3px #BFD2CA}
h3{font-size:18px;margin:20px 0 10px}h3 small{color:var(--muted);font:400 14px "IBM Plex Sans Arabic",sans-serif}
.side{margin:0 0 26px}.side>h3{display:flex;gap:10px;align-items:center;margin-top:0}
.q{margin:0 0 12px;padding:12px 14px;background:var(--sheet);border:1px solid var(--rule);border-radius:12px}
.t{font-family:"Noto Naskh Arabic","Amiri",serif;font-size:18px;line-height:2;margin:0}
.hold{margin:0 0 4px;font-weight:600;color:var(--c)}.tg{display:inline-block;font-size:13px;color:#fff;background:var(--c);border-radius:6px;padding:0 8px;margin-bottom:4px}
.ref{margin:8px 0 0;font-size:14px;line-height:1.65;color:var(--muted)}.ref b{color:var(--ink);font-weight:600}
.ctx{margin-top:4px;font-size:14px}.ctx p{font-family:"Noto Naskh Arabic",serif;font-size:16px;line-height:1.95;color:var(--muted);margin:4px 0 0}.ctx mark{background:var(--soft);color:var(--ink)}
summary{cursor:pointer;min-height:40px;display:flex;align-items:center;gap:8px;color:var(--verd);list-style:none}summary::-webkit-details-marker{display:none}
summary:before{content:"";width:8px;height:8px;border:solid currentColor;border-width:0 0 2px 2px;transform:rotate(45deg);flex:none;transition:transform .15s}details[open]>summary:before{transform:rotate(-45deg)}
.more{margin:0 0 12px}.more>summary{font-weight:500}.more i{font-style:normal;background:var(--soft);border-radius:10px;padding:0 9px;font-size:14px}
.ev{background:var(--sheet);border:1px solid var(--rule);border-radius:14px;padding:14px;margin:0 0 14px}
.ev .q{background:none;border:0;border-radius:0;padding:0;margin:8px 0 0}.ev .q+.q,.ev .more .q{border-top:1px solid var(--rule);padding-top:10px}
.k{margin:0;font-size:14px;color:var(--c);font-weight:600}h4{margin:2px 0 6px;font-size:17px;line-height:1.55;font-weight:600}
.rd{margin:14px 0 0;padding:12px 14px;background:#EDEFE8;border-radius:10px}.rd .k{color:var(--ink)}
.ay{margin:10px 0;text-align:center;border-block:1px solid #BFD2CA;padding:8px 2px}.ay p{font-family:"Amiri Quran","Amiri",serif;font-size:22px;line-height:2.3;margin:0;color:#1F4A41}.ay a{font-size:14px}
.hl{display:inline-flex;align-items:center;min-height:36px;font-size:14px;font-weight:500}
.nr{font-size:14px;line-height:1.8;margin:6px 0;opacity:.85}
.pl{list-style:none;margin:8px 0;padding:0;font-size:15px}.pl li{padding:7px 0;border-top:1px solid var(--rule)}
.gr{display:inline-block;font-size:13.5px;border-radius:6px;padding:0 8px;margin:2px 0 2px 4px;background:#E6E9E3}.gr i{font-style:normal;opacity:.8}.gr.ok{background:#D5E8DF;color:#1F4A41}.gr.no{background:#F1DEDB;color:#7A2525}
.lead{margin:0 0 8px}.tl{list-style:none;margin:0;padding:0}
.tl li{border-right:6px solid var(--c);background:var(--sheet);border-radius:4px 12px 12px 4px;margin:0 0 8px;padding:4px 12px}
.tl summary{flex-wrap:wrap;color:var(--ink);padding:6px 0;min-height:48px;column-gap:8px;row-gap:0}.tl summary small{color:var(--muted)}.tl .say{flex-basis:100%;color:var(--c);font-size:15px;font-weight:500;padding-right:16px}
.tl .q{border:0;border-top:1px solid var(--rule);border-radius:0;padding:10px 0;margin:0;background:none}
.none{color:var(--muted);font-size:15px;margin:6px 0 12px}
.mine{border:2px solid var(--verd);border-radius:16px;padding:16px;margin-bottom:26px;background:var(--soft)}.mine h2{font-size:21px}.as h3{margin:14px 0 8px}
.box{margin:22px 0 0;padding:14px 16px;background:var(--sheet);border:1px solid var(--rule);border-radius:14px}.box h2{font-size:19px;margin-bottom:8px}.lk{margin:0;padding:8px 0}
.rel button{display:block;width:100%;text-align:right;min-height:46px;background:none;border:0;border-top:1px solid var(--rule);color:var(--verd);padding:8px 0}
.src ul{padding:0 18px 0 0;margin:6px 0;font-size:14.5px}.src small{color:var(--muted)}
footer{margin-top:26px;color:var(--muted);font-size:14px}
dialog{border:0;padding:0;width:min(760px,100%);max-width:100%;max-height:86dvh;margin:auto auto 0;border-radius:18px 18px 0 0;background:var(--paper);color:var(--ink)}dialog::backdrop{background:rgba(16,30,26,.55)}
#dlgb{padding:18px 16px 26px}.sh h2{font-size:21px;margin:0 0 12px;padding-left:52px}
.x{position:sticky;top:8px;float:left;margin:8px 0 0 8px;width:44px;height:44px;border-radius:50%;border:1px solid var(--rule);background:var(--sheet);font-size:24px;line-height:1;z-index:2}
.go{width:100%;min-height:48px;border:0;border-radius:12px;background:#1F4A41;color:#fff;font-weight:600}
@media(min-width:800px){.path{padding-right:40px}.path>li>h2>span{right:-61px}.t{font-size:19px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important}}
@media print{.chips,dialog,.rel,.x,.go{display:none!important}body{background:#fff}header{print-color-adjust:exact;-webkit-print-color-adjust:exact}.q,.vw,.tl li{break-inside:avoid}h2,h3,h4,.k{break-after:avoid}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}details>summary:before{display:none}}`;

const JS = `(function(){
var d=document.getElementById('dlg'),b=document.getElementById('dlgb'),up=function(m){if(parent!==window)parent.postMessage(m,'*')};
if(parent===window)document.querySelectorAll('.go,.rel').forEach(function(x){x.remove()});
document.addEventListener('click',function(e){var t=e.target.closest('button,a');if(!t){if(e.target===d)d.close();return}
if(t.dataset.c){b.innerHTML='';var s=document.getElementById('c'+t.dataset.c).cloneNode(true);s.hidden=false;s.removeAttribute('id');b.append(s);d.showModal();d.scrollTop=0}
else if(t.classList.contains('x'))d.close();
else if(t.dataset.ask){d.close();up({fahmAsk:t.dataset.ask})}
else if(t.dataset.new)up({fahmMasala:t.dataset.new});
else if(t.hash&&t.getAttribute('href')[0]==='#'){e.preventDefault();var g=document.getElementById(t.hash.slice(1));if(g){for(var p=g;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;g.scrollIntoView()}}});
var was=[];addEventListener('beforeprint',function(){was=[].slice.call(document.querySelectorAll('main details:not([open]):not(.ctx)'));was.forEach(function(x){x.open=true})});
addEventListener('afterprint',function(){was.forEach(function(x){x.open=false})});
window.masala={show:function(i){var g=document.getElementById(i);if(g)g.scrollIntoView()}}})()`;
