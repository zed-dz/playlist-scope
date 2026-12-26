// The page of one مسألة (engine/masala.py makes the data). One standalone HTML page, for the phone first.
// It is a path with stations, in the order of the books of comparison (ابن رشد, الشوكاني, البسام): the picture of the
// question, what is agreed and where they part, the views, why they differed, the strongest proofs with the answers,
// and where it ends: what the scholars chose and why. All other texts wait under folds after the path.
// The app writes labels and short sentences (m.path), each with its texts under it. Everything inside «» is the text of a book.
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

/** print: for a PDF (no buttons, no scripts): the short path with numbers, then every text once under its number. */
export function masalaPage(m, { print = false } = {}) {
  const Q = m.quotes, all = Object.values(Q), main = all.filter(q => !q.asked);
  const by = (f) => main.filter(f).sort((a, b) => year(a) - year(b));
  const ids = (l) => l.map(i => Q[i]).filter(Boolean);
  const hadith = Object.fromEntries([...(m.ahadith || []), ...(m.ahadith_asked || [])].map(h => [h.id, h]));
  const ayah = Object.fromEntries((m.ayat || []).map(a => [a.ref, a]));
  const view = Object.fromEntries(m.views.map(v => [v.n, v]));
  const tag = (n) => (view[n] ? `<span class="tg s${n}">القول ${n}</span>` : '');

  // the numbers of the texts in a PDF: grouped as a reader looks for them, the early before the late
  const GROUPS = [['تصوير المسألة والإجماع', ['tasawwur', 'ijma', 'ittifaq']], ['الأقوال ومن قال بها', ['jumhur', 'view']], ['سبب الخلاف', ['sabab']], ['الأدلة', ['dalil']], ['الأجوبة عن الأدلة', ['radd']], ['ترجيحات العلماء', ['tarjih']], ['الكلام على الأسانيد', ['isnad']]];
  const known = GROUPS.flatMap(g => g[1]), groups = [...GROUPS, ['نصوص أخرى', null]].map(([t, r]) => [t, by(q => (r ? r.includes(q.role) : !known.includes(q.role))).sort((a, b) => (a.side || 0) - (b.side || 0) || year(a) - year(b))]).filter(g => g[1].length);
  const num = Object.fromEntries(groups.flatMap(g => g[1]).map((q, i) => [q.id, i + 1]));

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

  const verse = (r) => { const a = ayah[r]; return a ? `<div class="ay"><p>﴿${E(a.text.replace(/\s*﴿[٠-٩\d]+﴾\s*$/, ''))}﴾</p><a href="${U(a.url)}" target="_blank" rel="noopener">${E(a.surah)}: ${a.ayah}</a></div>` : ''; };
  const grades = (p) => (p.grades || []).map(g => `<span class="gr ${/^(صحيح|حسن)/.test(g.grade) ? 'ok' : /ضعيف|منكر|شاذ|موضوع|باطل|معلول/.test(g.grade) ? 'no' : ''}">${E(g.grade)} <i>${E(g.by)}</i></span>`).join('');
  const where = (h) => (h.places.length ? `<ul class="pl">${h.places.map(p => `<li>${p.url ? `<a href="${U(p.url)}" target="_blank" rel="noopener">` : ''}${E(p.book)}${p.number ? ` ${p.number}` : ''}${p.url ? '</a>' : ''} ${['bukhari', 'muslim'].includes(p.key) ? '<span class="gr ok">في الصحيح</span>' : grades(p)}</li>`).join('')}</ul>`
    : none('لم نجده بهذا اللفظ في الكتب الستة.'))
    + (h.near?.length ? `<p class="nr">بعض ألفاظه في: ${h.near.map(p => `${p.url ? `<a href="${U(p.url)}" target="_blank" rel="noopener">` : ''}${E(p.book)}${p.number ? ` ${p.number}` : ''}${p.url ? '</a>' : ''}`).join('، ')}. اللفظ هناك ليس هو هذا بتمامه، فلا يعزى إليها بهذا اللفظ.</p>` : '');

  // ---------------------------------------------------------------- the stations
  const holders = (n) => {
    const s = Object.entries(m.schools || {}).filter(([, v]) => v.length === 1 && v[0] === n).map(([k]) => SCHOOL[k]);
    return s.length ? `<p class="sch">${s.map(x => `<span>${x}</span>`).join('')}</p>` : '';
  };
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
  const src = (qs, o = {}, label = 'النصوص') => (!qs.length ? '' : print ? `<p class="cite">${label}: ${qs.map(q => num[q.id]).sort((a, b) => a - b).map(n => `<a href="#t${n}">${n}</a>`).join('، ')}</p>`
    : `<details class="more src1"><summary>${label} <i>${qs.length}</i></summary>${qs.map(q => quote(q, o)).join('')}</details>`);
  const isnad = by(q => q.role === 'isnad');
  const weight = (h) => (h.places.length ? 100 : 0) + isnad.filter(x => x.hadith === h.id).length * 100 + h.quotes.length;
  const free = isnad.filter(q => !q.hadith);
  const chains = fold([...(m.ahadith || [])].sort((a, b) => weight(b) - weight(a)).map(h => {
    const q = isnad.filter(x => x.hadith === h.id);
    return `<article class="ev hd" id="${h.id}"><p class="t">«${E(clean(h.matn))}»</p>${where(h)}${print ? src(q) : list(q, 1)}</article>`;
  }), 4, 'أحاديث أخرى') + (free.length ? `<h3>كلام أهل العلم على الأسانيد</h3>${print ? src(free) : list(free, 3)}` : '');
  // ---------------------------------------------------------------- the path
  // Our short sentences (m.path) lead, each with its texts under it. A page made before them stands on the texts alone.
  const path = m.path || {}, many = m.views.length > 1;
  const say = (x, o) => (x ? `<p class="sum">${E(x.t)}</p>${src(ids(x.q), o)}` : '');
  const PLAIN = /(راجح|أرجح|صواب|أصوب|أصح|الصحيح|أظهر|أعدل|المختار|الأقرب|أقوى)/;
  const bare = (t) => t.replace(/[\u064B-\u0652]/g, '');
  const key = (q) => (q.school && SCHOOL[q.school] ? SCHOOL[q.school] : bare(q.holder).replace(/^(الإمام|الشيخ)\s+/, '').trim());
  const VAGUE = /^(بعض|طائفة|جماعة|أكثر|كثير|أهل|قوم|من |غير|آخرون|أصحاب|المذهب|الفقهاء|الأحناف|الهادوية|الأول|الثاني|الثالث)/;
  const said = by(q => q.role === 'view' && q.holder), sidesOf = (l) => new Set(l.map(q => q.side).filter(Boolean)).size;
  const twice = [...new Set(said.map(key))].filter(k => !VAGUE.test(k) && sidesOf(said.filter(q => key(q) === k)) > 1);
  /** Who held it: the schools that stand on one view, then the names. */
  const people = (n) => {
    const names = [...new Set(said.filter(q => q.side === n && !(q.school && SCHOOL[q.school])).map(key))].filter(k => !VAGUE.test(k) && !twice.includes(k) && k.split(' ').length < 5).slice(0, 6);
    return holders(n) + (names.length ? `<p class="ppl">${names.map(E).join('، ')}</p>` : '');
  };

  // where the way ends: counted from the scholars' own choices, never decided by the app
  const rows = m.tarjih || [], one = (n) => rows.filter(e => e.sides.length === 1 && e.sides[0] === n);
  const rank = m.views.map(v => ({ v, l: one(v.n) })).filter(x => x.l.length).sort((x, y) => y.l.length - x.l.length);
  // clear only when the others together, with those who are not under one view, are less than half of them
  const lead = rank[0]?.l.length || 0, clear = !many ? lead > 0 : lead >= 3 && lead >= 2 * (rows.length - lead);
  const best = (n) => {
    const l = ids(path.best?.[n] || []);
    return l.length ? l : one(n).flatMap(e => ids(e.quotes).filter(q => q.role === 'tarjih' && q.side === n).slice(0, 1)).sort((x, y) => y.text.length - x.text.length).slice(0, 2);
  };
  const who = (n) => `<p class="names">${one(n).map(e => `<a href="#w${e.scholar_id}">${E(e.scholar)}</a>`).join('')}</p>`;
  const why = (n, k) => { const l = (path.weigh || []).filter(x => x.side === n).slice(0, k); return l.length ? `<h4>لماذا اختاروه؟</h4><ol class="why">${l.map(x => `<li>${say(x)}</li>`).join('')}</ol>` : ''; };
  const both = path.common || path.split ? `<div class="meet">${path.common ? `<h3>ما يلتقون عليه</h3>${say(path.common, { tag: many })}<p class="ppl">من كلام: ${[...new Set(ids(path.common.q).map(q => q.scholar))].map(E).join('، ')}</p>` : ''}${path.split ? `<h3>وما بقي بينهم</h3>${say(path.split, { tag: many })}` : ''}</div>` : '';
  const tips = ids(path.advice || []), advice = tips.length ? `<h3>ومن إرشادهم لمن يعمل</h3>${tips.map(q => quote(q, { tag: many })).join('')}` : '';
  /** Where they part: each choice short and alike, its words one tap away. */
  const brief = (x) => `<div class="end s${x.v.n}"><p class="k">القول ${x.v.n}، اختاره ${count(x.l.length, SCHOLARS)}</p><h3>${E(x.v.label)}</h3>${who(x.v.n)}${why(x.v.n, 2)}<details class="more"><summary>بألفاظهم <i>${best(x.v.n).length}</i></summary>${best(x.v.n).map(q => quote(q)).join('')}</details></div>`;
  const choice = (x, k) => `<div class="end s${x.v.n}"><p class="k">${many ? `القول ${x.v.n}، اختاره ${count(x.l.length, SCHOLARS)}` : count(x.l.length, SCHOLARS)}</p><h3>${E(x.v.label)}</h3>${why(x.v.n, k)}
<h4>بألفاظهم</h4>${list(best(x.v.n), 1, {}, 'ومن كلامهم أيضا')}<h4>من اختاره</h4>${who(x.v.n)}</div>`;
  const loose = rows.filter(e => e.sides.length !== 1);
  const loosely = loose.length ? `<p class="none">ولم نضع ${loose.map(e => `<a href="#w${e.scholar_id}">${E(e.scholar)}</a>`).join('، ')} تحت قول واحد: ${loose.some(e => e.sides.length > 1) ? 'نقل عنهم أكثر من قول، أو ' : ''}لم يتبين لنا رقم القول، أو في كلامهم تفصيل. اقرأه بلفظه:</p>
<details class="more"><summary>كلامهم بلفظه <i>${loose.length}</i></summary>${loose.map(e => { const l = ids(e.quotes).filter(q => q.role === 'tarjih'); return quote(l.find(q => PLAIN.test(bare(q.text))) || l[0]); }).join('')}</details>` : '';
  const end = !rank.length ? none('لم نقف فيما قرأنا على ترجيح صريح في هذه المسألة من العلماء الذين نقرأ لهم. لا نرجح من عندنا: اسأل عنها عالما.')
    : clear ? `<p class="verdict">${many ? `الذي اختاره أكثر من وقفنا على ترجيحهم (${lead} من ${rows.length}):` : 'الذي وقفنا عليه من كلام أهل العلم:'}</p>${choice(rank[0], 3)}${both}
${rank.length > 1 ? `<h3>ومن أهل العلم من اختار غيره</h3>${rank.slice(1).map(x => `<div class="alt s${x.v.n}"><p><b>${E(x.v.label)}</b></p>${who(x.v.n)}${why(x.v.n, 2) ? `<details class="more"><summary>حجتهم وألفاظهم</summary>${why(x.v.n, 2)}${best(x.v.n).map(q => quote(q)).join('')}</details>` : ''}</div>`).join('')}` : ''}${loosely}`
      : `<p class="verdict">${rows.length < 3 ? 'وقفنا على ترجيح قليل في هذه المسألة. هذا ما وقفنا عليه، وسببه:' : 'لم يجتمع من وقفنا على ترجيحهم على قول واحد.'}</p>${both}${many ? `<h3>${both ? 'ما اختاره كل فريق، ولماذا' : 'ما اختاروه، ولماذا'}</h3>${rank.map(brief).join('')}` : rank.map(x => choice(x, 3)).join('')}${loosely}`;

  // the map: the whole question in one look
  const map = `<div class="map"><p class="node">${E(m.question || m.title)}</p>${path.agree ? `<p class="node ok"><small>متفق عليه</small>${E(path.agree.t)}</p>` : ''}
${many ? `<p class="fork">ثم اختلفوا على ${count(m.views.length, ['قول', 'قولين', 'أقوال', 'قولًا'])}</p>` : ''}<div class="legs">${m.views.map(v => `<a class="leg s${v.n}" href="#v${v.n}"><span class="n">${v.n}</span><b>${E(v.label)}${one(v.n).length ? `<small>اختاره ${count(one(v.n).length, SCHOLARS)}</small>` : ''}</b></a>`).join('')}</div>
<a class="jump" href="#end">إلى الخلاصة</a></div>`;

  const soura = by(q => q.role === 'tasawwur').sort((a, b) => pict(b) - pict(a)), agreed = by(q => q.role === 'ijma' || q.role === 'ittifaq'), sabab = by(q => q.role === 'sabab').sort((a, b) => b.text.length - a.text.length);
  const proof = (x) => {
    const qs = ids(x.q), hs = [...new Set(qs.map(q => q.hadith).filter(Boolean))].map(i => hadith[i]).filter(Boolean), h = x.kind === 'sunnah' && (hs.length === 1 || hs.every(y => y.sahihayn)) && hs[0], any = x.kind === 'sunnah' && hs[0], v = x.kind === 'quran' ? [...new Set(qs.map(q => q.ayah).filter(Boolean))].slice(0, 1) : [];      // the verse stands with the proof that is the verse
    const strong = h && (h.sahihayn ? 'في الصحيح' : [...new Map(h.places.flatMap(p => p.grades || []).map(y => [y.by, `${y.grade} (${y.by})`])).values()].join('، '));
    return `<article class="ev"><p class="k">${KIND[x.kind] || KIND.other}</p><h4>${E(x.about)}</h4>${v.map(verse).join('')}${any ? `<a class="hl" href="#${any.id}">${strong ? `درجته: ${E(strong)}` : 'تخريجه'}</a>` : ''}
${say(x)}${x.reply ? `<div class="rd"><p class="k">الجواب عنه</p>${say(x.reply)}</div>` : '<p class="none">لم نقف فيما لخصناه على جواب عنه.</p>'}</article>`;
  };
  const talk = path.proofs?.length ? m.views.map(v => {
    const l = path.proofs.filter(x => x.side === v.n);
    return l.length ? `<div class="side s${v.n}"><h3><span class="n">${v.n}</span>${many ? `حجة من قال: ${E(v.label)}` : E(v.label)}</h3>${fold(l.map(proof), 2, 'ومن حجتهم أيضا')}</div>` : '';
  }).join('') : evidence;

  const time = (early) => rows.filter(e => e.early === early).map(e => {
    const qs = ids(e.quotes).sort((a, b) => (a.role === 'tarjih' ? 0 : 1) - (b.role === 'tarjih' ? 0 : 1));
    return `<li class="s${e.sides.length === 1 ? e.sides[0] : 0}" id="w${e.scholar_id}"><details><summary><b>${E(e.scholar)}</b>${e.death ? `<small>ت ${e.death} هـ</small>` : ''}
<span class="say">${e.sides.map(n => E(view[n]?.label)).join('، ونقل عنه أيضا: ') || 'اقرأ اختياره بلفظه'}</span></summary>${qs.map(q => quote(q, { tag: e.sides.length > 1 })).join('')}</details></li>`;
  }).join('');
  const early = time(true), late = time(false);
  const st = [];
  const add = (id, title, body) => { if (body) st.push([id, title, body]); };
  add('soura', 'صورة المسألة', say(path.soura) || list(soura, 1));
  add('agree', many ? 'ما اتفقوا عليه، وأين اختلفوا' : 'ما اتفقوا عليه', ((path.agree || path.point) ? `${say(path.agree)}${path.point && many ? `<h4>موضع الخلاف</h4>${say(path.point)}` : ''}` : list(agreed, 1))
    || none('لم نقف فيما قرأنا على نص صريح بالإجماع في هذه المسألة.'));
  // one name under two views is said openly: the books differ in what they carry from him
  const differ = [sidesOf(by(q => q.role === 'jumhur')) > 1 ? 'اختلفت الكتب في القول الذي ينسب إلى الجمهور.' : '', twice.length ? `ونقلت الكتب أكثر من قول عن: ${twice.map(E).join('، ')}.` : ''].filter(Boolean).join(' ');
  add('views', many ? 'الأقوال ومن قال بها' : 'القول ومن قال به', m.views.map(v => {
    const l = by(q => q.side === v.n && (q.role === 'view' || q.role === 'jumhur')), t = (path.views || []).find(x => x.side === v.n);
    return `<div class="vw s${v.n}" id="v${v.n}"><span class="n">${v.n}</span><b>${E(v.label)}</b>${t ? `<p class="sum">${E(t.t)}</p>` : ''}${people(v.n)}${src(l, { holder: true }) || none('ذكرناه من أدلته أو من ترجيح العلماء له.')}</div>`;
  }).join('') + (differ ? `<p class="none">${differ.replace(/^ون/, 'ن')}</p>` : ''));
  add('sabab', 'لماذا اختلفوا؟', many ? say(path.sabab) || list(sabab, 1) : '');
  add('dalil', many ? 'أقوى ما عند كل فريق، والجواب عنه' : 'الأدلة', talk);
  add('end', 'إلى أين ينتهي الطريق', `${end}${advice}<p class="none">العدد ليس دليلا: الحق يعرف بدليله. والبرنامج لا يرجح ولا يفتي، وإنما ينقل لك اختيار العلماء وحجتهم.</p>`);

  // everything that was found, for the one who wants more: under folds, after the path
  const rest = (id, title, body, n) => (body ? `<details class="box deep" id="${id}"><summary><b>${title}</b>${n ? ` <i>${n}</i>` : ''}</summary>${body}</details>` : '');
  const deep = [
    rest('all-tarjih', 'ترجيحات العلماء بألفاظها', (early ? `<h3>المتقدمون <small>إلى سنة ${EARLY} هـ</small></h3><ol class="tl">${early}</ol>` : '') + (late ? `<h3>المتأخرون <small>بعد سنة ${EARLY} هـ</small></h3><ol class="tl">${late}</ol>` : ''), rows.length),
    path.proofs?.length ? rest('all-dalil', 'كل الأدلة والردود', evidence, (m.evidence || []).length) : '',
    rest('sanad', 'الأحاديث: مواضعها ودرجاتها', chains, (m.ahadith || []).length),
    rest('all-ijma', 'نصوص الإجماع وتصوير المسألة وسبب الخلاف', agreed.concat(soura, sabab).map(q => quote(q)).join(''), agreed.length + soura.length + sabab.length),
  ].join('');

  // in a PDF: every text once, under its number
  const first = new Set(), mark = (q) => (q.role === 'tarjih' && !first.has(q.scholar_id) && first.add(q.scholar_id) ? `<a id="w${q.scholar_id}"></a>` : '');
  const annex = !print ? '' : `<section class="annex"><h2>النصوص بألفاظها</h2>${groups.map(([t, l]) => `<h3>${t}</h3>${l.map(q => `<div class="tx" id="t${num[q.id]}">${mark(q)}<span class="no">${num[q.id]}</span><p class="t">«${E(clean(q.text))}»</p><p class="ref">${q.holder && q.role === 'view' ? `قول ${E(q.holder)}. ` : ''}<b>${E(q.scholar)}</b>${q.death ? ` ت ${q.death} هـ` : ''}، <a href="${U(q.print_url || q.url)}">${E(place(q))}</a></p></div>`).join('')}`).join('')}${chains ? `<h3 id="sanad">الأحاديث: مواضعها ودرجاتها</h3>${chains}` : ''}</section>`;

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
<header><p class="kick">تصوير المسائل</p><h1>${E(m.title)}</h1><p class="ask">${E(m.question)}</p><p class="ai">ما بين «» منقول من الكتب بلفظه. والشرح القصير لخصه الذكاء الاصطناعي من النصوص ${print ? 'المرقمة في آخر الملف' : 'التي تحته'}. لم يراجع الصفحة عالم.</p></header>
${print ? '' : `<nav class="chips" aria-label="أسئلة سريعة">${chip.map(c => `<button type="button" data-c="${c.i}" class="${c.l.length ? '' : 'off'}">${c.q}</button>`).join('')}</nav>`}
<main>
${asked ? `<section class="mine" id="asked"><h2>أسئلتك</h2>${asked}</section>` : ''}
<section class="look"><h2>المسألة في نظرة</h2>${map}${m.path || print ? '' : `<div class="rel old"><p class="none">هذه الصفحة صنعت قبل الترتيب الجديد، فليس فيها شرح قصير.</p><button type="button" data-new="${E(m.request || m.title)}">اصنعها من جديد بالشرح</button></div>`}</section>
<ol class="path">${st.map(([id, t, b], i) => `<li id="${id}"><h2><span>${i + 1}</span>${t}</h2>${b}</li>`).join('')}</ol>
${print ? annex : `<section class="lib"><h2>للتوسع: كل ما وجدناه</h2>${deep}</section>`}
${links ? `<section class="box"><h2>فتاوى للشيخ فركوس تتصل بالمسألة</h2>${links}</section>` : ''}
${m.related?.length && !print ? `<section class="box rel"><h2>مسائل قريبة</h2>${m.related.map(r => `<button type="button" data-new="${E(r)}">${E(r)}</button>`).join('')}</section>` : ''}
<details class="box src"><summary>المصادر: ${count(books.length, ['كتاب واحد', 'كتابان', 'كتب', 'كتابًا'])}</summary><ul>${books.map(q => `<li>${E(q.book)} <small>${E(q.scholar)}</small></li>`).join('')}</ul></details>
<footer><p>كل ما بين «» منقول بلفظه من كتابه، وراجعه البرنامج كلمة كلمة على النص. العناوين وأسماء الأقوال والشرح القصير وترتيب الأدلة من عمل البرنامج، وكل جملة من الشرح تحتها ${print ? 'أرقام نصوصها' : 'نصوصها'}.</p>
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
.vw>b{display:block;font-size:18px;line-height:1.5}.vw small{color:var(--muted);font-size:14px}
.n{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:50%;background:var(--c);color:#fff;font:600 16px/1 "IBM Plex Sans Arabic",sans-serif;flex:none}.vw .n{position:absolute;right:14px;top:14px}
.sum{margin:4px 0 2px;font-size:17px;line-height:1.95}.more.src1{margin:0}.src1>summary{font-size:14px;min-height:36px}
.ppl{margin:6px 0 0;color:var(--muted);font-size:15px}
.map{text-align:center}.node{margin:0;background:var(--sheet);border:1px solid var(--rule);border-radius:14px;padding:12px 14px;font-weight:600;line-height:1.7}
.node.ok{position:relative;margin-top:18px;background:var(--soft);border-color:#BFD2CA;font-weight:400}.node.ok:before,.fork:before{content:"";display:block;width:3px;height:18px;background:#BFD2CA;margin:0 auto}.node.ok:before{position:absolute;top:-19px;right:calc(50% - 1px)}
.node small{display:block;color:var(--verd);font-weight:600;font-size:14px}.fork{margin:0 0 8px;color:var(--muted);font-size:15px}
.legs{display:grid;gap:8px}.leg{display:flex;align-items:center;gap:12px;text-align:right;min-height:52px;padding:8px 12px;background:var(--sheet);border:1px solid var(--rule);border-right:6px solid var(--c);border-radius:4px 12px 12px 4px;color:inherit;text-decoration:none}.leg b{font-weight:600;line-height:1.5}.leg small{display:block;font-weight:400;font-size:14px;color:var(--c)}summary i{white-space:nowrap}
.jump{display:grid;place-items:center;min-height:48px;margin-top:12px;border-radius:12px;background:#1F4A41;color:#fff;text-decoration:none;font-weight:600}
.verdict{margin:0 0 12px;font-size:17px;line-height:1.9}.end{background:var(--sheet);border:2px solid var(--c);border-radius:16px;padding:16px;margin:0 0 14px}.end>h3{margin:2px 0 8px;font-size:22px;color:var(--c)}.end>h4{margin:14px 0 4px}
.end .q{background:none;border:0;border-radius:0;padding:0;margin:6px 0 0}.end .more .q,.end .src1 .q{border-top:1px solid var(--rule);padding-top:10px}
.why{margin:0;padding:0 22px 0 0}.why li{padding:2px 0}.why li::marker{color:var(--c);font-weight:600}
.names{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0}.names a{display:inline-flex;align-items:center;min-height:40px;padding:2px 12px;border:1px solid var(--rule);border-radius:20px;background:var(--paper);color:var(--ink);text-decoration:none;font-size:15px}
.meet{background:var(--verd);background:color-mix(in srgb,var(--verd) 13%,var(--sheet));border-radius:16px;padding:16px;margin:0 0 18px}.meet h3{margin:0 0 4px;font-size:20px}.meet h3~h3{margin-top:16px}
.alt{border-right:6px solid var(--c);background:var(--sheet);border-radius:4px 12px 12px 4px;padding:10px 14px;margin:0 0 10px}.alt p{margin:0}.alt .more{margin:6px 0 0}
.lib{margin-top:34px}.lib>h2{font-size:21px}.deep{margin-top:10px}.deep>summary i{font-style:normal;background:var(--soft);border-radius:10px;padding:0 9px;font-size:14px}
.sch{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0}.sch span{font-size:14px;color:var(--c);background:color-mix(in srgb,var(--c) 11%,#fff);border-radius:6px;padding:1px 9px}
.path{list-style:none;margin:34px 0 0;padding:0 26px 0 0;border-right:3px solid #BFD2CA}
.path>li{position:relative;padding:0 0 38px}.path>li:last-child{padding-bottom:6px}
.path>li>h2{font-size:23px;margin-bottom:14px;min-height:38px;display:flex;align-items:center}
.path>li>h2>span{position:absolute;right:-46px;top:0;width:38px;height:38px;display:grid;place-items:center;border-radius:50%;background:#1F4A41;color:#fff;border:4px solid var(--paper);font:600 16px/1 "IBM Plex Sans Arabic",sans-serif}
#end>h2>span{background:var(--verd);box-shadow:0 0 0 3px #BFD2CA}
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
.cite{font-size:13px;color:var(--muted);margin:4px 0 10px}.annex{break-before:page}.tx{position:relative;padding:8px 40px 8px 0;border-bottom:1px solid var(--rule);break-inside:avoid}.tx .no{position:absolute;right:0;top:12px;font-size:12px;font-weight:600;min-width:28px;text-align:center}.tx .t{font-size:15.5px;line-height:1.85;margin:0}.tx .ref{margin:2px 0 0;font-size:12.5px}
@media print{.chips,dialog,.rel,.x,.go,.jump{display:none!important}body{background:#fff}header{print-color-adjust:exact;-webkit-print-color-adjust:exact}.q,.vw,.tl li,.ev,.meet,.names,.why li,h2,h3{break-inside:avoid}h2,h3,h4,.k,.verdict,summary{break-after:avoid}.path>li>h2{padding-top:14px}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}details>summary:before{display:none}}`;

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
