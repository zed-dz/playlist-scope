"""Lesson pack: the guidebook (A4) and the slide deck (1920x1080) as HTML.

A port of the school's reference build (reference-build.py, reference-style.css,
reference-deck-gen.py), made generic over the pack JSON that lesson_pack.py
writes. Same fonts, colours, ornament, boxes and order as the reference.

Inline marks the structure pass writes inside explanation text:
  [[w:كلمات البيت]]   verse words, bold green in brackets
  [[q:2]]             ayah no. 2 of this section, inline (Amiri green + gold ref)
  [[qb:2]]            ayah no. 2 as a cream box (own line)
  [[h:1]]             hadith no. 1 of this section with its source
  **نص**              bold
The Quran text itself never comes from the AI: every ayah carries `text`, filled
from the mushaf by code before rendering.
"""
from __future__ import annotations

import html
import re

import aitext
import pack_fonts

ORDINAL = {1: "الأول", 2: "الثاني", 3: "الثالث", 4: "الرابع", 5: "الخامس", 6: "السادس", 7: "السابع", 8: "الثامن",
           9: "التاسع", 10: "العاشر", 11: "الحادي عشر", 12: "الثاني عشر", 13: "الثالث عشر", 14: "الرابع عشر",
           15: "الخامس عشر", 16: "السادس عشر", 17: "السابع عشر", 18: "الثامن عشر", 19: "التاسع عشر", 20: "العشرون"}
SCHOOL = "مدرسة أويس القرني للقرآن الكريم"
MOSQUE = "مسجد أويس القرني رحمه الله · البليدة"
CLOSING = "والحمد لله رب العالمين، وصلى الله وسلم على نبينا محمد وعلى آله وصحبه أجمعين."
S = '<span class="s">ﷺ</span>'
ORN = '<div class="orn"><i></i><b></b><i></i></div>'


def esc(t) -> str:
    return html.escape(str(t or ""), quote=False)


def lesson_word(n) -> str:
    try:
        return ORDINAL.get(int(n), str(n))
    except (TypeError, ValueError):
        return str(n or "")


def ayah_ref(a: dict) -> str:
    if a.get("num_to") and a["num_to"] != a.get("num"):
        return f"{a.get('surah_name', '')}: {a.get('num')}–{a['num_to']}"
    return f"{a.get('surah_name', '')}: {a.get('num')}"


def _saw(t: str) -> str:
    return t.replace("ﷺ", S)


def had_src(x: dict) -> str:
    """A hadith's source, with al-Tirmidhi's own grading when it was found (hadith_check.py)."""
    return "، ".join(t for t in (str(x.get("source") or ""), str(x.get("grade") or "")) if t)


# ------------------------------------------------------------ inline marks
def inline(text: str, sec: dict, deck: bool = False) -> str:
    """Escape the text, then turn the marks into the reference's spans."""
    ayat, ahadith = sec.get("ayat") or [], sec.get("ahadith") or []
    t = esc(text)

    def q(m):
        i = int(m.group(2)) - 1
        if not (0 <= i < len(ayat)) or not ayat[i].get("text"):
            return ""
        a = ayat[i]
        if m.group(1) == "qb" and not deck:
            return f'</p>{QB(a["text"], ayah_ref(a))}<p>'
        if deck:
            return f'<span class="w">﴿{esc(a["text"])}﴾</span> [{esc(ayah_ref(a))}]'
        return f'<span class="q">﴿{esc(a["text"])}﴾</span> <span class="ref">[{esc(ayah_ref(a))}]</span>'

    def h(m):
        i = int(m.group(1)) - 1
        if not (0 <= i < len(ahadith)):
            return ""
        x = ahadith[i]
        if deck:
            return f'«{esc(x.get("text"))}» [{esc(had_src(x))}]'
        return f'<span class="h">«{esc(x.get("text"))}»</span> <span class="ref">[{esc(had_src(x))}]</span>'

    t = re.sub(r"\[\[(qb|q):(\d+)\]\]", q, t)
    t = re.sub(r"\[\[h:(\d+)\]\]", h, t)
    t = re.sub(r"\[\[w:(.+?)\]\]", lambda m: f'<b class="w">({m.group(1)})</b>' if not deck else f'<span class="w">({m.group(1)})</span>', t)
    t = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", t)
    t = re.sub(r"\[\[[^\]]*\]\]", "", t)  # any mark we do not know
    t = re.sub(r"([\u0621-\u0652])((?:<[^>]+>)*[«﴿])", r"\1 \2", t)  # a quote never sticks to the word before it
    return _saw(t)


def no_poem(p: dict) -> dict:
    """A lesson with no poem has no "verse words": those marks become plain words (bold before a colon)."""
    if p.get("matn"):
        return p

    def walk(x):
        if isinstance(x, str):
            return re.sub(r"\[\[w:(.+?)\]\]", r"\1", re.sub(r"\[\[w:([^\]]+)\]\](?=\s*:)", r"**\1**", x))
        if isinstance(x, list):
            return [walk(i) for i in x]
        return {k: walk(v) for k, v in x.items()} if isinstance(x, dict) else x
    return walk(p)


def strip_marks(text: str) -> str:
    t = re.sub(r"\[\[w:(.+?)\]\]", r"(\1)", text or "")
    t = re.sub(r"\[\[[^\]]*\]\]", "", t)
    return re.sub(r"\*\*(.+?)\*\*", r"\1", t)


# ------------------------------------------------------------ guidebook parts
def QB(txt: str, ref: str, hadith: bool = False) -> str:
    cls = "qb hb" if hadith else "qb"
    return f'<div class="{cls}"><p class="qt">{"«" if hadith else "﴿"}{esc(txt)}{"»" if hadith else "﴾"}</p><p class="ref">[{esc(ref)}]</p></div>'


def T(t: str) -> str:
    return f'<div class="tch"><p class="tl">للمعلم</p><p>{_saw(esc(t))}</p></div>'


def VB(n, a, b) -> str:
    return f'<div class="vb"><span class="vn">{esc(n)}</span><p class="v">{esc(a)}</p><p class="v">{esc(b)}</p></div>'


def SEC(kick: str, title: str) -> str:
    return f'<div class="sec"><p class="kick">{esc(kick)}</p><h2>{_saw(esc(title))}</h2>{ORN}</div>'


def table(tb: dict, sec: dict, cls: str = "tb") -> str:
    head = "".join(f"<th>{esc(h)}</th>" for h in tb.get("head") or [])
    rs = [[inline(str(c), sec) for c in r] for r in tb.get("rows") or []]
    # the first column stays on one line only when all its cells, as printed (an ayah mark
    # becomes the whole ayah), are short; long cells wrap
    nw = bool(rs) and all(len(re.sub(r"<[^>]+>", "", r[0] if r else "")) <= 24 for r in rs)
    rows = "".join("<tr>" + "".join(f'<td{" class=\"nw\"" if nw and i == 0 else ""}>{c}</td>' for i, c in enumerate(r)) + "</tr>" for r in rs)
    return f'<table class="{cls}"><tr>{head}</tr>{rows}</table>'


def block(b: dict, sec: dict, verses: dict) -> str:
    if "verse" in b:
        v = verses.get(int(b["verse"])) if str(b["verse"]).isdigit() else None
        return VB(v["n"], v["a"], v["b"]) if v else ""
    if b.get("table"):
        return table(b["table"], sec)
    if b.get("h3"):
        return f"<h3>{esc(b['h3'])}</h3>"
    if b.get("list"):
        return "<ul>" + "".join(f"<li>{inline(x, sec)}</li>" for x in b["list"]) + "</ul>"
    if b.get("teacher"):
        return T(b["teacher"])
    if b.get("p"):
        out = f"<p>{inline(b['p'], sec)}</p>"
        return out.replace("<p></p>", "")
    return ""


def css_for(title_line: str) -> str:
    from pathlib import Path
    base = (Path(__file__).parent / "pack_style.css").read_text(encoding="utf-8")
    return base.replace("__TITLE__", title_line.replace('"', "'"))


def research_section(res: dict | None) -> str:
    """Our own research (ijma, majority view, grammar, tafsir, benefits) with book credits."""
    if not res or not res.get("items"):
        return ""
    import research as R
    parts = []
    for cat in R.CATS:
        items = res["items"].get(cat) or []
        if not items:
            continue
        rows = []
        for it in items:
            where = f"{esc(it.get('book'))} — {esc(it.get('author'))}"
            if it.get("death"):
                where += f" ({esc(it['death'])})"
            if it.get("part"):
                where += f"، ج{esc(it['part'])}"
            if it.get("page"):
                where += f"، ص{esc(it['page'])}"
            about = f'<p class="rab">{esc(it.get("about"))}</p>' if it.get("about") else ""
            rows.append(f'<div class="rq">{about}<p class="rt">«{esc(it.get("quote"))}»</p><p class="ref">{where}</p></div>')
        parts.append(f"<h3>{R.CAT_AR[cat]}</h3>" + "".join(rows))
    if not parts:
        return ""
    return (f'<section class="flow">{SEC("زيادات علمية", "من كتب أهل العلم")}'
            f'<p class="rnote">هذه النصوص ليست من كلام الشارح، بل جمعناها من كتب أهل العلم في مسائل الدرس، '
            f'وكل نص منقول بلفظه من الكتاب المذكور. {esc(res.get("credit") or "")}</p>' + "".join(parts) + "</section>")


def recap_of(p: dict) -> dict:
    """The lesson recap, cleaned: empty parts and empty lines are dropped, nothing is cut."""
    r = p.get("recap") if isinstance(p.get("recap"), dict) else {}

    def lines(x):
        return [str(t).strip() for t in (x or []) if isinstance(t, (str, int, float)) and str(t).strip()]
    parts = []
    for pt in r.get("parts") or []:
        if isinstance(pt, dict) and (str(pt.get("title") or "").strip() or lines(pt.get("points"))):
            parts.append({"title": str(pt.get("title") or "").strip(), "points": lines(pt.get("points"))})
    out = {"headline": str(r.get("headline") or "").strip(), "parts": parts, "rulings": lines(r.get("rulings")),
           "remember": lines(r.get("remember")), "stopped_at": str(r.get("stopped_at") or "").strip(),
           "next_time": lines(r.get("next_time"))}
    return out if (out["headline"] or parts or out["rulings"] or out["next_time"]) else {}


def _with_tashkil(doc: str, p: dict) -> str:
    """Hard words get their harakat in the body only (never in the head, style or script)."""
    tk = aitext.clean_tashkil(p.get("tashkil"))
    if not tk:
        return doc
    i, j = doc.find("<body>"), doc.rfind("</body>")
    if i < 0 or j < 0:
        return doc
    return doc[:i + 6] + aitext.apply_tashkil(doc[i + 6:j], tk) + doc[j:]


def _recap_page(rc: dict) -> str:
    li = lambda xs: "".join(f"<li>{_saw(esc(x))}</li>" for x in xs)
    parts = "".join(f'<div class="rcp"><h3>{esc(pt["title"])}</h3><ul>{li(pt["points"])}</ul></div>' for pt in rc["parts"])
    rul = f'<div class="rcp rcr"><h3>الأحكام</h3><ul>{li(rc["rulings"])}</ul></div>' if rc["rulings"] else ""
    mem = f'<div class="rcp rcm"><h3>للحفظ</h3><ul>{li(rc["remember"])}</ul></div>' if rc["remember"] else ""
    head = f'<p class="rch">{_saw(esc(rc["headline"]))}</p>' if rc["headline"] else ""
    return f'<section class="flow">{SEC("الخلاصة", "خلاصة الدرس للمراجعة")}{head}{parts}{rul}{mem}</section>'


def _next_box(rc: dict) -> str:
    if not (rc.get("stopped_at") or rc.get("next_time")):
        return ""
    st = f'<p><b>وقفنا عند:</b> {_saw(esc(rc["stopped_at"]))}</p>' if rc.get("stopped_at") else ""
    nx = "".join(f"<li>{_saw(esc(x))}</li>" for x in rc.get("next_time") or [])
    return f'<div class="rcn"><h3>للحصة القادمة</h3>{st}{("<ul>" + nx + "</ul>") if nx else ""}</div>'


def guidebook(p: dict) -> str:
    p = no_poem(p)
    title, n = p.get("title") or "", p.get("lesson") or 1
    word = lesson_word(n)
    verses = {int(v["n"]): v for v in p.get("matn") or [] if str(v.get("n", "")).isdigit()}
    B = []
    B.append(f'''<section class="cover"><div class="cf"><p class="cs">{SCHOOL}</p><div class="corn"><i></i><b></b><i></i></div>
<h1>{esc(title)}</h1><p class="csub">{esc(p.get("subtitle"))}</p>
<p class="cpill">دليل الطالب والمعلم · الدرس {esc(word)}</p>
<p class="cfoot">{MOSQUE}</p></div></section>''')
    # how to use + about the author. quick: made from the notes by code, with no teacher boxes and no poem
    quick = bool(p.get("quick"))
    intro = p.get("nazim_intro") or {}
    about = "".join(f"<p>{inline(x, {})}</p>" for x in intro.get("author") or [])
    text_about = "".join(f"<p>{inline(x, {})}</p>" for x in intro.get("text") or [])
    extra = "".join(block(b, intro, verses) for b in intro.get("blocks") or [])
    B.append(f'''<section class="pg">{SEC('مقدمة', 'كيف تستعمل هذا الدليل')}
<p>هذا الدليل هو الشرح الكامل للدرس {esc(word)} من «{esc(title)}»، ويرافق عرض الشرائح خطوة خطوة: كل شريحة في العرض لها هنا شرح مفصل.</p>
<ul><li><b>للطالب:</b> اقرأ الشرح بعد الحصة، ثم راجع الشرائح، ثم أجب عن أسئلة المراجعة في آخر الدليل{'، واحفظ الأبيات' if verses else ''}.</li>
{'' if quick else '''<li><b>للمعلم:</b> في كل قسم صندوق «للمعلم» فيه طريقة الشرح، والأسئلة التي تطرحها على الطلبة، وما يحفظونه.</li>'''}
<li><b>{'المتن' if verses else 'المصادر'}:</b> {(esc(p.get("matn_note") or "الأبيات مقابلة على المتن المطبوع") + '، ') if verses else ''}والآيات من المصحف، ورقم الآية بعدها بين معقوفين [السورة: الرقم]، وكل حديث معه مصدره.</li></ul>
<div class="key">{'' if not verses else '<p><b class="w">(كلمات البيت)</b> بلون أخضر غامق بين قوسين</p>'}<p><span class="q">﴿الآيات﴾</span> بخط المصحف</p><p><span class="h">«الأحاديث»</span> مع مصادرها</p></div>
{'' if quick else T(p.get("teacher_timing") or "")}
{SEC('التعريف', intro.get("heading") or 'الناظم والمنظومة') if about or text_about or extra or not quick else ''}
{about}{('<h3>' + esc(intro.get("text_heading") or "المنظومة") + '</h3>') if text_about else ''}{text_about}{extra}
{T(intro["teacher_note"]) if intro.get("teacher_note") else ''}
</section>''')
    rc = recap_of(p)
    if rc:
        B.append(_recap_page(rc))
    # matn
    parts = p.get("matn_parts") or [{"title": "", "from": min(verses) if verses else 1}]
    rows = []
    starts = sorted(parts, key=lambda x: int(x.get("from") or 1))
    for i, part in enumerate(starts):
        a = int(part.get("from") or 1)
        b = int(starts[i + 1]["from"]) - 1 if i + 1 < len(starts) else (max(verses) if verses else a)
        if part.get("title"):
            rows.append(f'<p class="mh">{esc(part["title"])}</p>')
        rows += [VB(v["n"], v["a"], v["b"]) for k, v in sorted(verses.items()) if a <= k <= b]
    unverified = [v["n"] for v in verses.values() if v.get("verified") is False]
    warn = (f'<p class="uv">لم نجد البيت {"، ".join(str(x) for x in unverified)} في متن مطبوع؛ فليقابل على نسخة مطبوعة قبل الحفظ.</p>'
            if unverified else "")
    if verses:
        B.append(f'''<section class="pg">{SEC('المتن', 'أبيات الدرس')}
<div class="matn">{''.join(rows)}</div>{warn}
{T(p.get("matn_teacher_note") or "")}
</section>''')
    # explanation
    for si, sec in enumerate(p.get("sections") or []):
        body = "".join(block(b, sec, verses) for b in sec.get("blocks") or [])
        tn = T(sec["teacher_note"]) if sec.get("teacher_note") else ""
        # only the first part starts a new page; the next parts follow on, so a short
        # tail never leaves a page nearly empty
        # every part flows on from what is before it (intro, recap or matn), so no page
        # is left mostly blank between them
        B.append(f'<section class="flow">{SEC(sec.get("kicker") or "الشرح", sec.get("heading") or "")}{body}{tn}</section>')
    # research
    B.append(research_section(p.get("research")))
    # glossary + fawaid
    gl = "".join(f"<tr><td>{esc(g.get('word'))}</td><td>{_saw(esc(g.get('meaning')))}</td></tr>" for g in p.get("glossary") or [])
    fw = "".join(f"<li>{_saw(esc(strip_marks(x)))}</li>" for x in p.get("fawaid") or [])
    full = not quick
    words_part = f'''{SEC('المراجعة', 'معاني الكلمات')}
<table class="tb gl"><tr><th>الكلمة</th><th>معناها</th></tr>{gl}</table>
<div class="brk"></div>''' if gl or full else ""
    fw_part = f'''{SEC('الخلاصة', 'فوائد الدرس')}
<ol class="fw">{fw}</ol>''' if fw or full else ""
    if words_part or fw_part:
        B.append(f'<section class="flow">{words_part}{fw_part}</section>')
    qa = p.get("questions") or []
    ask = f'''{SEC('المراجعة', 'أسئلة المراجعة')}
<ol class="qs">{''.join(f'<li>{_saw(esc(x.get("q")))}<span class="ln"></span></li>' for x in qa)}</ol>''' if qa or full else ""
    told = f'''
<div class="brk"></div>{SEC('للمعلم', 'أجوبة مختصرة')}
<ol class="ans">{''.join(f'<li><b>{_saw(esc(x.get("q")))}</b> {_saw(esc(x.get("a")))}</li>' for x in qa)}</ol>''' if full or any(x.get("a") for x in qa) else ""
    B.append(f'''<section class="flow">{ask}{told}
{_next_box(rc) if rc else ''}
<div class="end">{ORN}<p>{CLOSING}</p></div>
</section>''')
    title_line = f"{title} · الدرس {word}"
    doc = f'''<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>{esc(title_line)}</title>
{pack_fonts.head()}<style>{css_for(title_line)}</style></head><body>{''.join(B)}</body></html>'''
    # a verse box stays with the paragraph after it, and a heading with what follows (as the reference does).
    # The heading is matched whole, so a match never runs from one part of the page into the next.
    doc = re.sub(r'(<div class="vb">(?:(?!</div>).)*</div>)\s*(<p>.*?</p>)', r'<div class="keep">\1\2</div>', doc, flags=re.S)

    # The pair moves to the next page as one block only when it is short; a long block is not moved
    # (that left pages nearly empty) and the heading then holds on by break-after:avoid
    def glue(m):
        # a numbered list or a table is never moved whole (its height is not known from its text)
        short = not m.group(2).startswith(("<ol", "<table")) and len(re.sub(r"<[^>]+>", "", m.group(2))) <= 450
        return f'<div class="keep{" hk" if short else ""}">{m.group(1)}{m.group(2)}</div>'
    head = r'(<div class="sec"><p class="kick">[^<]*</p><h2>(?:(?!</h2>).)*</h2>' + re.escape(ORN) + r'</div>)'
    doc = re.sub(head + r'\s*(<p>.*?</p>|<ul>.*?</ul>|<div class="keep">(?:(?!</div>).)*</div>.*?</div>|<table.*?</table>|<ol.*?</ol>)',
                 glue, doc, flags=re.S)
    return _with_tashkil(doc, p)


# ------------------------------------------------------------ slide deck
DECK_CSS = r'''html,body{margin:0;background:#1E2B26}
body{font-family:'IBM Plex Sans Arabic',Tahoma,sans-serif;color:#1E2B26;counter-reset:page}
section{width:1920px;height:1080px;position:relative;overflow:hidden;padding:128px 128px 160px;background:#F3F6F0;box-sizing:border-box;display:flex;flex-direction:column;gap:44px;counter-increment:page;margin:0 auto 24px}
section.dark{background:#2E5446;color:#F3F6F0}
.t{font-family:'Reem Kufi',Tahoma,sans-serif;font-size:64px;font-weight:700;color:#2E5446;line-height:1.3;margin:0}
.dark .t{color:#F3F6F0}
.kick{font-family:Alexandria,Tahoma,sans-serif;font-size:26px;font-weight:600;color:#A8844A;margin:0}
.dark .kick{color:#D8C293}
.head{display:flex;flex-direction:column;gap:10px}
.rule{display:flex;align-items:center;gap:10px;width:180px}
.rule .ln{flex:1;height:3px;background:#A8844A}
.rule .dm{width:12px;height:12px;background:#A8844A;transform:rotate(45deg)}
.dark .rule .ln,.dark .rule .dm{background:#D8C293}
.w{color:#2E5446;font-weight:700}
.dark .w{color:#D8C293}
.s{color:#A8844A}
.lead{font-size:38px;line-height:1.7;margin:0;color:#3B4943}
.foot{position:absolute;left:128px;bottom:64px;width:1664px;display:flex;justify-content:space-between;align-items:center}
.foot .brand{font-family:Alexandria,Tahoma,sans-serif;font-size:24px;color:#5A6B63;margin:0}
.dark .foot .brand{color:#D8C293}
.pg{font-family:Alexandria,Tahoma,sans-serif;font-size:24px;color:#A8844A}
.pg::after{content:counter(page)}
.dark .pg{color:#D8C293}
.cards{display:grid;gap:28px}
.c2{grid-template-columns:repeat(2,minmax(0,1fr))}
.c3{grid-template-columns:repeat(3,minmax(0,1fr))}
.card{background:#FBFBF8;border:2px solid #E4ECDF;border-radius:24px;padding:32px 36px;box-sizing:border-box;display:flex;flex-direction:column;gap:12px}
.card h3{font-family:Alexandria,Tahoma,sans-serif;font-size:44px;font-weight:700;color:#2E5446;margin:0;line-height:1.4}
.card p{font-size:34px;line-height:1.65;margin:0}
.card .ex{font-size:30px;color:#5A6B63}
.num{font-family:Alexandria,Tahoma,sans-serif;font-size:32px;font-weight:700;color:#A8844A;margin:0}
.ayah{background:#FBF7EE;border:2px solid #D8C293;border-radius:24px;padding:24px 40px;box-sizing:border-box;display:flex;flex-direction:column;gap:6px}
.q{font-family:Amiri,'Times New Roman',serif;font-size:52px;font-weight:700;line-height:1.9;color:#244437;margin:0;text-align:center}
.ref{font-family:Alexandria,Tahoma,sans-serif;font-size:26px;color:#A8844A;margin:0;text-align:center}
.had{background:#FBFBF8;border:2px solid #A7BBA8;border-radius:24px;padding:24px 40px;box-sizing:border-box;display:flex;flex-direction:column;gap:6px}
.h{font-family:Amiri,'Times New Roman',serif;font-size:46px;font-weight:700;line-height:1.9;color:#2E5446;margin:0;text-align:center}
.poem{display:flex;flex-direction:column;gap:22px;background:#244437;border:2px solid #D8C293;border-radius:28px;padding:32px 56px;box-sizing:border-box}
.verse{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:48px}
.v{font-family:Amiri,'Times New Roman',serif;font-size:50px;font-weight:700;line-height:1.75;color:#FBF7EE;margin:0;text-align:center}
.tight{gap:8px;padding:20px 48px}
.tight .v{font-size:42px;line-height:1.6}
.tighter .v{font-size:36px;line-height:1.5}
.row{display:flex;gap:28px;align-items:stretch}
.grow{flex:1;min-width:0}
.list{display:flex;flex-direction:column;gap:30px}
.li{display:flex;gap:20px;align-items:baseline}
.li .num{flex:none;width:44px}
.li p{font-size:42px;line-height:1.6;margin:0}
.chips{display:flex;flex-wrap:wrap;gap:16px;justify-content:center}
.chip{font-family:Alexandria,Tahoma,sans-serif;font-size:34px;font-weight:600;color:#2E5446;background:#E4ECDF;border-radius:999px;padding:10px 30px;margin:0}
.note{font-size:32px;line-height:1.6;color:#5A6B63;margin:0}
.cover{padding:96px;background:#2E5446;justify-content:center;align-items:center}
.frame{width:1728px;height:888px;border:3px solid #D8C293;border-radius:36px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;padding:64px}
.cover h1{font-family:'Reem Kufi',Tahoma,sans-serif;font-size:104px;font-weight:700;color:#FBF7EE;margin:0;text-align:center;line-height:1.3}
.cover .sub{font-family:Alexandria,Tahoma,sans-serif;font-size:40px;color:#D8C293;margin:0;text-align:center;line-height:1.5}
.pill{font-family:Alexandria,Tahoma,sans-serif;font-size:30px;font-weight:600;color:#244437;background:#D8C293;border-radius:999px;padding:10px 36px;margin:0}
.school{font-family:'Reem Kufi',Tahoma,sans-serif;font-size:34px;color:#D8C293;margin:0}
aside{display:none}
.small .card p,.small .li p{font-size:30px}.small .card h3{font-size:38px}.small .q{font-size:44px}.small .h{font-size:40px}.small .lead{font-size:32px}
@keyframes rise{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:translateY(0)}}
.show .anim{animation:rise 600ms ease-out both}
.d1{animation-delay:150ms}.d2{animation-delay:300ms}.d3{animation-delay:450ms}.d4{animation-delay:600ms}
@media screen{body.present{overflow:hidden;height:100vh;display:flex;align-items:center;justify-content:center}
body.present section{display:none;margin:0;flex:none}body.present section.on{display:flex}}
@media print{@page{size:1920px 1080px;margin:0}html,body{background:none}section{margin:0;break-after:page}.anim{animation:none!important}}
'''

DECK_JS = r'''<script>
(function(){if(/print/.test(location.search)||navigator.webdriver)return;var S=[].slice.call(document.querySelectorAll('section'));if(!S.length)return;var i=0;
function fit(){var k=Math.min(innerWidth/1920,innerHeight/1080);S.forEach(function(s){s.style.transform='scale('+k+')';s.style.transformOrigin='center center'})}
function go(n){i=Math.max(0,Math.min(S.length-1,n));S.forEach(function(s,j){s.classList.toggle('on',j===i);s.classList.toggle('show',j===i)});location.hash=i+1}
document.body.classList.add('present');fit();addEventListener('resize',fit);
go(parseInt(location.hash.slice(1)||'1',10)-1);
addEventListener('keydown',function(e){if(['ArrowLeft','PageDown',' '].indexOf(e.key)>=0)go(i+1);if(['ArrowRight','PageUp'].indexOf(e.key)>=0)go(i-1);if(e.key==='Home')go(0);if(e.key==='End')go(S.length-1)});
addEventListener('click',function(e){go(e.clientX<innerWidth/2?i+1:i-1)});
var x0=null;addEventListener('touchstart',function(e){x0=e.touches[0].clientX});addEventListener('touchend',function(e){if(x0===null)return;var d=e.changedTouches[0].clientX-x0;if(Math.abs(d)>40)go(d<0?i-1:i+1);x0=null});
})();
</script>'''


def _head(k: str, t: str) -> str:
    return (f'<div class="head"><p class="kick">{esc(k)}</p><h2 class="t">{_saw(esc(t))}</h2>'
            f'<div class="rule"><div class="ln"></div><div class="dm"></div><div class="ln"></div></div></div>')


def _ayah(text: str, ref: str, cls: str = "") -> str:
    return f'<div class="ayah {cls}"><p class="q">﴿{esc(text)}﴾</p><p class="ref">[{esc(ref)}]</p></div>'


def _had(text: str, src: str, cls: str = "") -> str:
    return f'<div class="had {cls}"><p class="h">«{esc(text)}»</p><p class="ref">{esc(src)}</p></div>'


def _card(h: str, p: str, extra: str = "", cls: str = "") -> str:
    return f'<div class="card {cls}"><h3>{_saw(esc(h))}</h3><p>{p}</p>{extra}</div>'


def _poem(lines: list, cls: str = "") -> str:
    rows = "".join(f'<div class="verse"><p class="v">{esc(v["a"])}</p><p class="v">{esc(v["b"])}</p></div>' for v in lines)
    return f'<div class="poem {cls}">{rows}</div>'


def deck(p: dict) -> str:
    title, n = p.get("title") or "", p.get("lesson") or 1
    word = lesson_word(n)
    foot = f'<div class="foot"><p class="brand">{SCHOOL} · {esc(title)}</p><div class="pg"></div></div>'
    out = []

    def sec(body: str, notes: str, cls: str = ""):
        c = f' class="{cls}"' if cls else ""
        out.append(f'<section lang="ar" dir="rtl"{c}>\n{body}\n{foot}\n<aside>{esc(notes)}</aside>\n</section>')

    D = ["", " d1", " d2", " d3", " d4"]

    def chunks(xs, n):  # no item is ever dropped: more items = more slides
        return [xs[i:i + n] for i in range(0, len(xs), n)] or [[]]

    def more(head, part, total):
        return head if total == 1 else f"{head} ({part + 1}/{total})"
    out.append(f'''<section lang="ar" dir="rtl" class="cover"><div class="frame"><p class="school">{SCHOOL}</p>
<h1>{esc(title)}</h1><p class="sub">{esc(p.get("subtitle"))}</p><p class="pill">{esc(p.get("level") or "")}{" · " if p.get("level") else ""}الدرس {esc(word)}</p>
</div><aside>{esc(p.get("cover_note") or "")}</aside></section>''')
    goals = p.get("goals") or []
    gch = chunks(goals, 5) if goals else []
    for gi, part in enumerate(gch):
        rows = "".join(f'<div class="li anim{D[min(i, 4)]}"><p class="num">{gi * 5 + i + 1}</p><p>{_saw(esc(g))}</p></div>' for i, g in enumerate(part))
        sec(_head(f"الدرس {word}", more("ماذا سنتعلم اليوم؟", gi, len(gch))) + f'<div class="list">{rows}</div>', "نعرض الأهداف، ونقول للطلبة: في آخر الدرس سنسأل عن كل واحد منها.")
    intro = p.get("nazim_intro") or {}
    cards = intro.get("cards") or []
    cch = chunks(cards, 2) if cards else []
    for ci, part in enumerate(cch):
        sec(_head("التعريف", more(intro.get("heading") or "الناظم والمنظومة", ci, len(cch))) + '<div class="cards c2">' +
            "".join(_card(c.get("h", ""), _saw(esc(c.get("p", ""))), f'<p class="ex">{_saw(esc(c["ex"]))}</p>' if c.get("ex") else "", "anim" + D[min(i, 4)])
                    for i, c in enumerate(part)) + "</div>", intro.get("slide_note") or "")
    verses = {int(v["n"]): v for v in p.get("matn") or [] if str(v.get("n", "")).isdigit()}
    used_poem = set()
    words_done = False
    for si, s in enumerate(p.get("sections") or []):
        group = [verses[k] for k in (s.get("verses") or []) if k in verses and k not in used_poem]
        if group:  # dark slide with the verses before their explanation
            used_poem.update(v["n"] for v in group)
            cls = "anim" + (" tight" if len(group) > 4 else "") + (" tighter" if len(group) > 6 else "")
            for chunk in [group[i:i + 8] for i in range(0, len(group), 8)]:
                sec(_head(s.get("kicker") or "الأبيات", s.get("heading") or "") + _poem(chunk, cls),
                    "نقرأ الأبيات قراءة واضحة، ثم يرددها الطلبة بيتا بيتا.", "dark")
        if not words_done and si == 0 and p.get("words_slide"):
            words_done = True
            wch = chunks(p["words_slide"], 6)
            for wi, ws in enumerate(wch):
                sec(_head("المفردات", more("معاني الكلمات", wi, len(wch))) + '<div class="cards c3">' +
                    "".join(_card(w.get("word", ""), _saw(esc(w.get("meaning", ""))), "", "anim" + D[min(i // 2, 4)]) for i, w in enumerate(ws)) + "</div>",
                    "نسأل الطلبة عن كل كلمة قبل عرض معناها.")
        sl = s.get("slide") or {}
        if not sl:
            continue
        kick, ttl = sl.get("kicker") or s.get("kicker") or "", sl.get("title") or s.get("heading") or ""
        note_ = sl.get("note") or s.get("teacher_note") or ""
        pts = sl.get("points") or []
        extra, k = "", 1
        ay = s.get("ayat") or []
        ai = sl.get("ayah")
        if isinstance(ai, int) and 1 <= ai <= len(ay) and ay[ai - 1].get("text"):
            extra += _ayah(ay[ai - 1]["text"], ayah_ref(ay[ai - 1]), "anim" + D[1])
        hd = s.get("ahadith") or []
        hi = sl.get("hadith")
        if isinstance(hi, int) and 1 <= hi <= len(hd):
            extra += _had(hd[hi - 1].get("text", ""), had_src(hd[hi - 1]), "anim" + D[2])
        if sl.get("chips"):
            extra += '<div class="chips anim' + D[3] + '">' + "".join(f'<p class="chip">{esc(c)}</p>' for c in sl["chips"]) + "</div>"
        pch = chunks(pts, 4)
        # a slide with more than 2 points AND an ayah or hadith does not fit: the evidence
        # gets its own slide right after, so nothing is cut
        has_ev = ("class=\"ayah" in extra) or ("class=\"had" in extra)
        split = has_ev and (len(pts) > 2 or len(pch) > 1)
        total = len(pch) + (1 if split else 0)
        for pi, part in enumerate(pch):
            body = _head(kick, more(ttl, pi, total))
            if pi == 0 and sl.get("lead"):
                body += f'<p class="lead anim">{inline(sl["lead"], s, deck=True)}</p>'
            if part:
                body += f'<div class="cards c{2 if len(part) != 3 else 3}">' + "".join(
                    _card(x.get("h", ""), inline(x.get("p", ""), s, deck=True), "", "anim" + D[min(k + i, 4)]) for i, x in enumerate(part)) + "</div>"
            if not split and pi == len(pch) - 1:
                body += extra
            sec(body, note_)
        if split:
            sec(_head(kick, more(ttl, total - 1, total)) + extra, note_)
    rc = recap_of(p)
    if rc:
        cards = [{"h": pt["title"], "p": "؛ ".join(pt["points"])} for pt in rc["parts"]]
        if rc["rulings"]:
            cards.append({"h": "الأحكام", "p": "؛ ".join(rc["rulings"])})
        rch = chunks(cards, 4)
        for ri, part in enumerate(rch):
            body = _head("الخلاصة", more("خلاصة الدرس", ri, len(rch)))
            if ri == 0 and rc["headline"]:
                body += f'<p class="lead anim">{_saw(esc(rc["headline"]))}</p>'
            if part:
                body += f'<div class="cards c{2 if len(part) != 3 else 3}">' + "".join(
                    _card(c["h"], _saw(esc(c["p"])), "", "anim" + D[min(i + 1, 4)]) for i, c in enumerate(part)) + "</div>"
            sec(body, "نراجع الدرس كله بهذه العناوين قبل الفوائد والأسئلة.")
        nx = ([f"وقفنا عند: {rc['stopped_at']}"] if rc["stopped_at"] else []) + rc["next_time"]
        nch = chunks(nx, 5) if nx else []
        for ni, part in enumerate(nch):
            rows = "".join(f'<div class="li anim{D[min(i, 4)]}"><p class="num">{ni * 5 + i + 1}</p><p>{_saw(esc(x))}</p></div>' for i, x in enumerate(part))
            sec(_head("للحصة القادمة", more("نبدأ بها الدرس القادم", ni, len(nch))) + f'<div class="list">{rows}</div>',
                "نبدأ الحصة القادمة بهذه النقاط، فلا نبدأ من الصفر.")
    fw = p.get("fawaid") or []
    fch = chunks(fw, 5) if fw else []
    for fi, part in enumerate(fch):
        rows = "".join(f'<div class="li anim{D[min(i, 4)]}"><p class="num">{fi * 5 + i + 1}</p><p>{_saw(esc(strip_marks(x)))}</p></div>' for i, x in enumerate(part))
        sec(_head("الخلاصة", more("فوائد الدرس", fi, len(fch))) + f'<div class="list">{rows}</div>', "نطلب من الطلبة كتابة هذه الفوائد في كراس الفوائد.")
    qs = p.get("questions") or []
    qch = chunks(qs, 6) if qs else []
    for qi, part in enumerate(qch):
        cards = "".join(f'<div class="card anim{D[min(i // 2, 4)]}"><p class="num">{qi * 6 + i + 1}</p><p>{_saw(esc(x.get("q")))}</p></div>' for i, x in enumerate(part))
        sec(_head("المراجعة", more("أسئلة المراجعة", qi, len(qch))) + f'<div class="cards c2">{cards}</div>', "نسأل الطلبة، ونثني على كل جواب صحيح.")
    return _with_tashkil(f'<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
                         f'<title>{esc(title)} · الدرس {esc(word)}</title>{pack_fonts.head()}<style>{DECK_CSS}</style></head>'
                         f'<body>{"".join(out)}{DECK_JS}</body></html>', p)
