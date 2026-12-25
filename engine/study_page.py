"""The study document as one standalone HTML page (phone first, prints to PDF).

Design idea: a classical Arabic sharh. The speaker's words are the matn
(متن); evidence, terms and rulings are the hawashi (حواشي) beside it on a
wide screen and under each section on a phone. Quran is set like a mushaf
strip: Amiri Quran, a double frame and the ayah numbers.
"""
from __future__ import annotations

import json
import html
import re
from urllib.parse import quote

E = html.escape

from doubts import norm as _norm1  # noqa: E402
import aitext  # noqa: E402

TYPE = {
    "quran": ("آية", "q"), "hadith": ("حديث", "h"), "athar": ("أثر", "a"),
    "poem": ("شعر", "p"), "scholar": ("قول عالم", "s"),
}
TYPE_EN = {"quran": "Verse", "hadith": "Hadith", "athar": "Report", "poem": "Poem", "scholar": "Scholar",
           "other": "Quote"}

# every word the page prints, in Arabic and English (a page follows its source's language)
LABELS = {
    "ar": dict(lesson="الدرس", duration="المدة", sections="أبواب", verses="آيات", hadith="أحاديث وآثار",
               print="حفظ PDF / طباعة", source="المصدر", summary="الملخص", map="الخريطة", ev="الأدلة",
               rul="الأحكام", matn="التفريغ", rev="المراجعة", key="أهم المسائل", mapt="خريطة الدرس",
               bars="بنية الدرس ومدة كل باب", bars_text="بنية النص وحجم كل باب", rult="الأحكام المقرَّرة",
               issue="المسألة", ruling="الحكم", dalil="الدليل", evt="الأدلة والشواهد",
               evnote="كل ما استشهد به المتكلم، بالترتيب. الآيات المعلَّمة ✓ مأخوذة من المصحف بعد مطابقتها لما تلاه.",
               noev="لم يُستشهد بنصوص في هذا الدرس.", matnt="التفريغ الكامل", matns="بلفظ الشيخ",
               textt="النص الكامل", texts="كما ورد في المصدر",
               matnnote="النص كما قيل كلمةً كلمة (تفريغ آلي). المظلَّل:", tapnote="اضغط الوقت للاستماع.",
               terms="المصطلحات", benefits="الفوائد", questions="أسئلة المراجعة", side="حواشي هذا الباب",
               footer="أُعدَّ آليًّا من المصدر · المتن بلفظه، والملخص والخريطة والأسئلة من إعداد الذكاء الاصطناعي فلتُراجَع.",
               inlesson="في الدرس", goto="موضعه في النص", said="بلفظ الشيخ", unverified="لم يُطابَق بنص المصحف آليًّا؛ راجعه.",
               ok="✓ مطابق للمصحف", fixed="رقم الآية مصحَّح", ayah="آية", surah="سورة", default="درس", intro="مقدمة",
               recap="الخلاصة", recapt="خلاصة الدرس للمراجعة", recap_end="خلاصة الدرس (للمراجعة)", r_rul="الأحكام", r_mem="للحفظ",
               r_next="للحصة القادمة", r_stop="توقف الشيخ عند:", r_top="أعلى الصفحة",
               goon="أكمل من حيث توقفت", nextp="التالي", allopen="افتح كل الأبواب", allshut="اطوِ الأبواب"),
    "en": dict(lesson="Lesson", duration="Length", sections="sections", verses="verses", hadith="hadith & reports",
               print="Save PDF / Print", source="Source", summary="Summary", map="Map", ev="Evidence",
               rul="Rulings", matn="Full text", rev="Review", key="Key points", mapt="Mind map",
               bars="Structure and length of each part", bars_text="Structure and size of each part",
               rult="Rulings", issue="Issue", ruling="Ruling", dalil="Evidence", evt="Evidence and quotes",
               evnote="Everything quoted, in order. Verses marked ✓ are copied from the mushaf after matching the recitation.",
               noev="No quotes in this source.", matnt="Full transcript", matns="word for word",
               textt="Full text", texts="as in the source",
               matnnote="Exactly as spoken (automatic transcript). Highlighted:", tapnote="Tap a time to listen.",
               terms="Terms", benefits="Takeaways", questions="Review questions", side="Notes for this part",
               footer="Made automatically from the source. The full text is word for word; the summary, map and questions are AI-written, so check them.",
               inlesson="At", goto="Find in text", said="As said", unverified="Not matched to the mushaf automatically; check it.",
               ok="✓ Matches the mushaf", fixed="Verse number corrected", ayah="verse", surah="Surah", default="Lesson", intro="Introduction",
               recap="Recap", recapt="Lesson recap for revision", recap_end="Lesson recap (for revision)", r_rul="Rulings", r_mem="To memorise",
               r_next="For the next session", r_stop="The lesson stopped at:", r_top="Top of page",
               goon="Continue where you stopped", nextp="Next", allopen="Open all parts", allshut="Close the parts"),
}
SOURCE_LABEL = {"ar": {"telegram": "المنشور في تيليجرام", "youtube": "الفيديو على يوتيوب", "web": "الصفحة الأصلية",
                       "book": "الكتاب", "link": "الرابط الأصلي"},
                "en": {"telegram": "Telegram post", "youtube": "YouTube video", "web": "Original page", "book": "The book",
                       "link": "Original link"}}


def ui_lang(doc: dict) -> str:
    return "ar" if (doc.get("ui") or ("ar" if (doc.get("lang") or "ar").startswith("ar") else "en")) == "ar" else "en"


def _t(sec) -> str:
    if sec is None:
        return ""
    sec = int(sec)
    h, m, s = sec // 3600, sec % 3600 // 60, sec % 60
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def _ar(n) -> str:
    return str(n).translate(str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩"))


def _mind(node, depth=0) -> str:
    if not isinstance(node, dict) or not node.get("label"):
        return ""
    kids = "".join(_mind(c, depth + 1) for c in (node.get("children") or [])[:8])
    return (f'<li class="mm-d{min(depth, 3)}"><span>{E(str(node["label"]))}</span>'
            + (f"<ul>{kids}</ul>" if kids else "") + "</li>")


def _evidence(e: dict, link_lines=True, L=None, en=False) -> str:
    L = L or LABELS["ar"]
    label, cls = TYPE.get(e.get("type"), ("شاهد", "o"))
    if en:
        label = TYPE_EN.get(e.get("type"), "Quote")
    num = (lambda n: str(n)) if en else _ar
    ref = ""
    if e.get("type") == "quran" and e.get("surah"):
        a = num(e["ayah_from"]) + (f"–{num(e['ayah_to'])}" if e.get("ayah_to") and e["ayah_to"] != e["ayah_from"] else "")
        sn = (e.get("surah_name") or "").strip() or f"{L['surah']} {num(e['surah'])}"
        ref = f'<span class="ref">{E(sn)} · {L["ayah"]} {a}</span>'
    elif e.get("source"):
        ref = f'<span class="ref">{E(e["source"])}</span>'
    body = ""
    if e.get("exact"):
        body = f'<p class="mushaf">{E(e["exact"])}</p><p class="said-small">{L["said"]}: «{E(e.get("said") or "")}»</p>'
    else:
        body = f'<p class="said">«{E(e.get("said") or "")}»</p>'
        if e.get("type") == "quran":
            body += f'<p class="warn">{L["unverified"]}</p>'
    where = f'{L["inlesson"]} {_t(e.get("start"))}' if e.get("start") is not None else L["goto"]
    jump = f'<a class="jump" href="#l{e["line_from"]}">{where}</a>' if link_lines else ""
    point = f'<p class="point">{E(e["point"])}</p>' if e.get("point") else ""
    ok = f'<span class="ok">{L["ok"]}</span>' if e.get("verified") else ""
    if e.get("ref_fixed"):
        ok += f'<span class="ok fix">{L["fixed"]}</span>'
    return (f'<article class="ev ev-{cls}"><header><b>{label}</b>{ref}{ok}</header>{body}{point}{jump}</article>')


def _quality(doc: dict, en: bool) -> str:
    """Notes made without internet come from a smaller AI: say so, so the reader knows to remake them."""
    p = str(doc.get("provider") or "")
    if p not in ("local", "phone", "quick"):
        return ""
    if p == "quick":
        txt = ("Quick notes made on this phone in a second: the lesson's key sentences in the speaker's own words. "
               "They become full notes by themselves when you are online." if en else
               "مذكرة سريعة صُنعت على الهاتف في ثانية: أهم جمل الدرس بكلام الشيخ نفسه. تتحول إلى مذكرة كاملة تلقائيًا عند الاتصال.")
        return f'<p class="aiq">{E(txt)}</p>'
    if en:
        who = "this PC's own AI" if p == "local" else "this phone's own AI"
        txt = f"Made offline by {who}. They become full notes by themselves when you are online."
    else:
        who = "الذكاء الاصطناعي على الحاسوب" if p == "local" else "الذكاء الاصطناعي على الهاتف"
        txt = f"كُتبت هذه المذكرة دون إنترنت بواسطة {who}. تتحول إلى مذكرة كاملة تلقائيًا عند الاتصال."
    return f'<p class="aiq">{E(txt)}</p>'


def _marked(text: str, dl: list[dict] | None, en: bool, n: int = 0) -> str:
    """The line with each doubtful word marked and its alternatives beside it, «a / b»."""
    if not dl:
        return E(text)
    toks = text.split(" ")
    at = {d["i"]: d for d in dl if 0 <= d.get("i", -1) < len(toks)}
    out = []
    for i, t in enumerate(toks):
        d = at.get(i)
        if d and _norm1(t) != _norm1(d.get("w", "")):  # the line was edited since: skip the mark
            d = None
        if not d:
            out.append(E(t))
            continue
        why = d.get("why") or []
        cls = "dbt q" if "mushaf" in why else "dbt" if d.get("top", True) else "dbt lo"
        tip = ("Unsure word" if en else "كلمة غير مؤكَّدة") + (
            (" · mushaf " if en else " · المصحف ") + d["ref"] if d.get("ref") else "")
        if d.get("you"):
            tip += (f" · you chose «{d['you']}» before" if en else f" · اخترتَ «{d['you']}» من قبل")
        alts = d.get("alts") or []
        alt = (f'<small class="alts">«{" / ".join(E(a) for a in alts)}»</small>' if alts else "")
        data = (f' data-l="{n}" data-i="{i}" data-a="{E("|".join(alts))}"'
                + (f' data-y="{E(d["you"])}"' if d.get("you") else "")) if n else ""
        out.append(f'<span class="{cls}" title="{E(tip)}" role="button" tabindex="0"{data}>{E(t)}</span>{alt}')
    return " ".join(out)


def _research(res: dict | None) -> str:
    """Our own research on the lesson's masail, from classical books, with sources.
    Shown apart from the teacher's words, so nobody mistakes it for the lesson."""
    if not res or not any((res.get("items") or {}).values()):
        return ""
    import research as R
    out = []
    for cat in R.CATS:
        rows = []
        for it in (res["items"].get(cat) or []):
            where = f"{E(it.get('book') or '')} — {E(it.get('author') or '')}"
            if it.get("death"):
                where += f" ({E(str(it['death']))})"
            if it.get("part"):
                where += f"، ج{E(str(it['part']))}"
            if it.get("page"):
                where += f"، ص{E(str(it['page']))}"
            link = it.get("url") or it.get("dalail_url")
            if link:
                where = f'<a href="{E(link)}" target="_blank" rel="noopener">{where}</a>'
            about = f'<p class="rs-ab">{E(it.get("about") or "")}</p>' if it.get("about") else ""
            rows.append(f'<div class="rs-q">{about}<p class="rs-t">«{E(it.get("quote") or "")}»</p><p class="rs-ref">{where}</p></div>')
        if rows:
            out.append(f'<h3>{R.CAT_AR[cat]} <small>{len(rows)}</small></h3>' + "".join(rows))
    return ('<section id="res" class="card rs"><h2>بحث إضافي <small>ليس من كلام الشيخ</small></h2>'
            '<p class="note">جمعنا هذه النصوص من كتب أهل العلم المتقدمين في مسائل الدرس: الإجماع، وقول الجمهور، '
            'وفوائد نحوية وتفسيرية، وفوائد وآثار. كل نص منقول بلفظه، ومعه كتابه وصفحته. '
            f'{E(res.get("credit") or "")}</p>' + "".join(out) + "</section>")


def _recap(r: dict, L: dict, sid: str, title: str) -> str:
    """The revision recap: clear headings and short points, the rulings, what to memorise,
    and where the lesson stopped with what to review first next time."""
    if not r:
        return ""
    E = html.escape
    li = lambda xs: "".join(f"<li>{E(x)}</li>" for x in xs)  # noqa: E731
    parts = "".join(f'<div class="rc-part"><h4>{E(p.get("title") or "")}</h4><ul>{li(p.get("points") or [])}</ul></div>'
                    for p in r.get("parts") or [])
    rul = f'<div class="rc-part"><h4>{L["r_rul"]}</h4><ul>{li(r["rulings"])}</ul></div>' if r.get("rulings") else ""
    mem = f'<div class="rc-part rc-mem"><h4>{L["r_mem"]}</h4><ul>{li(r["remember"])}</ul></div>' if r.get("remember") else ""
    nxt = ""
    if r.get("stopped_at") or r.get("next_time"):
        stop = f'<p><b>{L["r_stop"]}</b> {E(r["stopped_at"])}</p>' if r.get("stopped_at") else ""
        nxt = f'<div class="rc-next"><h4>{L["r_next"]}</h4>{stop}<ul>{li(r.get("next_time") or [])}</ul></div>'
    head = f'<p class="rc-head">{E(r["headline"])}</p>' if r.get("headline") else ""
    return f'<section id="{sid}" class="card recap"><h2>{title}</h2>{head}<div class="rc-grid">{parts}{rul}{mem}</div>{nxt}</section>'


def _render_raw(doc: dict, token: str = "", media_url: str = "", doubts: dict | None = None,
           checked: dict | None = None, place: dict | None = None) -> str:
    doubts = doubts or {}
    lines = doc.get("lines") or []
    secs = doc.get("sections") or []
    ev = doc.get("evidence") or []
    total = max(1, len(lines))
    ui = ui_lang(doc)
    L, en = LABELS[ui], ui == "en"
    num = (lambda n: str(n)) if en else _ar
    timed = any(ln.get("start") is not None for ln in lines)
    tm = (lambda v: _t(v)) if timed else (lambda v: "")
    ev_lines = {}
    for i, e in enumerate(ev):
        for n in range(e["line_from"], e["line_to"] + 1):
            ev_lines.setdefault(n, e.get("type") or "o")

    # ---- the structure chart: each section's share of the lesson
    bars, legend = [], []
    for i, s in enumerate(secs):
        share = (s["to"] - s["from"] + 1) / total * 100
        bars.append(f'<a href="#s{i + 1}" class="bar b{i % 6}" style="flex-basis:{share:.2f}%" title="{E(s["title"])}"></a>')
        legend.append(f'<li><a href="#s{i + 1}"><i class="b{i % 6}"></i>{E(s["title"])}<small>{tm(s.get("start"))}</small></a></li>')

    # ---- the matn: the speaker's words, section by section
    matn = []
    for i, s in enumerate(secs):
        paras, cur = [], []
        for ln in lines[s["from"] - 1:s["to"]]:
            n = ln["n"]
            kind = ev_lines.get(n)
            cls = f' class="m-{TYPE.get(kind, ("", "o"))[1]}"' if kind else ""
            cur.append(f'<span id="l{n}"{cls} data-t="{ln.get("start") or ""}">{_marked(ln["text"], doubts.get(n), en, n)}</span>')
            if not timed or (len(cur) >= 6 and ln["text"].rstrip().endswith((".", "؟", "!", "،"))):
                paras.append(" ".join(cur)); cur = []
        if cur:
            paras.append(" ".join(cur))
        here = [e for e in ev if s["from"] <= e["line_from"] <= s["to"]]
        side = "".join(_evidence(e, link_lines=False, L=L, en=en) for e in here)
        matn.append(
            f'<section class="bab" id="s{i + 1}"><h3><button type="button" class="bt" aria-expanded="true"><span class="n">{num(i + 1)}</span><span>{E(s["title"])}</span></button>'
            + (f'<button class="ts" data-t="{s.get("start") or 0}">{_t(s.get("start"))}</button>' if timed else "") + '</h3>'
            f'<div class="bab-grid"><div class="matn">' + "".join(f"<p>{p}</p>" for p in paras) + "</div>"
            + (f'<aside class="hawashi"><div class="hw-label">{L["side"]}</div>{side}</aside>' if side else "")
            + "</div></section>")

    kp = "".join(f"<li>{E(str(x))}</li>" for x in doc.get("key_points") or [])
    rul = "".join(f'<tr><td>{E(r.get("issue", ""))}</td><td>{E(r.get("ruling", ""))}</td><td>{E(r.get("evidence", ""))}</td></tr>'
                  for r in doc.get("rulings") or [] if isinstance(r, dict))
    terms = "".join(f'<div><dt>{E(t.get("term", ""))}</dt><dd>{E(t.get("meaning", ""))}</dd></div>'
                    for t in doc.get("terms") or [] if isinstance(t, dict))
    ben = "".join(f"<li>{E(str(x))}</li>" for x in doc.get("benefits") or [])
    qs = "".join(f"<li>{E(str(x))}</li>" for x in doc.get("questions") or [])
    evs = "".join(_evidence(e, L=L, en=en) for e in ev)
    n_q = sum(1 for e in ev if e.get("type") == "quran")
    n_h = sum(1 for e in ev if e.get("type") in ("hadith", "athar"))

    meta = " · ".join(x for x in [
        f'{L["lesson"]} {num(doc["lesson"])}' if doc.get("lesson") else "",
        f'{L["duration"]} {_t(doc.get("duration"))}' if doc.get("duration") else "",
        (doc.get("date") or "")[:10], doc.get("channel") or ""] if x)
    # the name that says what this lesson is about; the name the source gave it goes under it
    given = re.sub("[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u200d]+", "", doc.get("title") or "").strip()
    title = doc.get("ai_title") or given or L["default"]
    src = doc.get("source") or ("telegram" if str(doc.get("video_id", "")).startswith("tg-") else "link")
    src_label = SOURCE_LABEL[ui].get(src, SOURCE_LABEL[ui]["link"])
    tq = f"?token={quote(token)}" if token else ""
    audio = (f'<div class="player"><audio id="au" preload="none" controls src="{E(media_url)}"></audio></div>' if media_url else "")
    recap = doc.get("recap") or {}
    nav = [("sum", L["recap"] if recap else L["summary"]), ("map", L["map"]), ("ev", L["ev"]), ("matn", L["matn"]), ("rev", L["rev"])]
    if rul:
        nav.insert(2, ("rul", L["rul"]))
    research_html = "" if en else _research(doc.get("research"))
    if research_html:
        nav.insert(nav.index(("ev", L["ev"])) + 1, ("res", "بحث إضافي"))
    has_rev = bool(terms or ben or qs)
    if not has_rev:
        nav = [x for x in nav if x[0] != "rev"]

    def part(key: str, body: str) -> str:
        """One tab of the page. Only one is shown at a time; in print, and without scripts, all are."""
        if not body.strip():
            return ""
        at = [k for k, _ in nav].index(key)
        after = nav[at + 1] if at + 1 < len(nav) else None
        more = f'<a class="nextp" href="#{after[0]}"><small>{L["nextp"]}</small> {after[1]}</a>' if after else ""
        return f'<div class="part" data-part="{key}">{body}{more}</div>'

    place = place if place and (place.get("line") or place.get("sec") or place.get("part") not in (None, "", "sum")) else None
    # json inside a script: "<" must not be able to close it
    place_js = json.dumps({k: place.get(k) for k in ("part", "line", "sec")} if place else None).replace("<", "\\u003c")
    sec_at = next((s["title"] for s in secs if place and s["from"] <= (place.get("line") or 0) <= s["to"]), "")
    where = " · ".join(x for x in [sec_at or dict(nav).get((place or {}).get("part"), ""), _t(place["sec"]) if (place or {}).get("sec") else ""] if x)
    goon = f'<button type="button" id="goon" class="goon"><b>{L["goon"]}</b><small>{E(where)}</small></button>' if place else ""

    p_sum = part("sum", _recap(recap, L, "recap", L["recapt"])
                 + f'<section id="sum" class="card lead"><h2>{L["summary"]}</h2><p>{E(doc.get("summary") or "")}</p>'
                 + (f'<h4>{L["key"]}</h4><ol class="kp">{kp}</ol>' if kp else "") + "</section>")
    p_map = part("map", f'<section id="map" class="card"><h2>{L["mapt"]}</h2><ul class="mm">{_mind(doc.get("mindmap") or {})}</ul>'
                 f'<h4>{L["bars"] if timed else L["bars_text"]}</h4><div class="bars">{"".join(bars)}</div><ol class="legend">{"".join(legend)}</ol></section>')
    p_rul = part("rul", f'<section id="rul" class="card"><h2>{L["rult"]}</h2><div class="tbl"><table><thead><tr><th>{L["issue"]}</th><th>{L["ruling"]}</th>'
                 f'<th>{L["dalil"]}</th></tr></thead><tbody>{rul}</tbody></table></div></section>') if rul else ""
    none = f'<p class="note">{L["noev"]}</p>'
    p_ev = part("ev", f'<section id="ev" class="card"><h2>{L["evt"]}</h2><p class="note">{L["evnote"]}</p><div class="evs">{evs or none}</div></section>')
    p_res = part("res", research_html) if research_html else ""
    marks = "".join(f'<mark class="m-{c}">{TYPE_EN[k] if en else ar}</mark> ' for c, k, ar in (("q", "quran", "آية"), ("h", "hadith", "حديث"), ("s", "scholar", "قول عالم")))
    p_matn = part("matn", f'<section id="matn" class="matn-wrap"><h2>{L["matnt"] if timed else L["textt"]} <small>{L["matns"] if timed else L["texts"]}</small></h2>'
                  f'<p class="note">{L["matnnote"] if timed else ""} {marks}{L["tapnote"] if timed and media_url else ""}</p>{_doubt_note(doubts, checked, en)}'
                  + (f'<button type="button" id="allb" class="allb" data-open="{L["allopen"]}" data-shut="{L["allshut"]}">{L["allopen"]}</button>' if len(secs) > 1 else "")
                  + "".join(matn) + "</section>")
    p_rev = part("rev", '<section id="rev" class="card">' + (f'<h2>{L["terms"]}</h2><dl class="terms">{terms}</dl>' if terms else "")
                 + (f'<h2>{L["benefits"]}</h2><ul class="ben">{ben}</ul>' if ben else "")
                 + (f'<h2>{L["questions"]}</h2><ol class="qs">{qs}</ol>' if qs else "") + "</section>") if has_rev else ""

    fx_keep, fx_none, fx_fail, fx_before = (json.dumps(x, ensure_ascii=False) for x in (
        ("Keep «%s»", "No word here", "Not saved. Check the PC is on.", "your pick before") if en else
        ("أبقِ «%s»", "لا كلمة هنا", "لم يُحفظ. تأكّد أن الحاسوب يعمل.", "اخترتَها من قبل")))
    keep_words = json.dumps(["Save this line", "Saved", "Not saved. Check the PC is on."] if en else
                            ["احفظ هذا السطر", "حُفظ", "لم يُحفظ. تأكّد أن الحاسوب يعمل."], ensure_ascii=False)
    return f"""<!doctype html><html lang="{ui}" dir="{"ltr" if en else "rtl"}" class="{"en" if en else "ar"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#1C2421">
<title>{E(title)}</title>
<meta name="fahm-file" content="{E(aitext.file_name({**doc, "topic": doc.get("ai_title")}, "notes"))}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Amiri+Quran&family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=Noto+Naskh+Arabic:wght@400;600;700&family=Reem+Kufi:wght@500;700&family=Source+Serif+4:opsz,wght@8..60,400;8..60,600;8..60,700&display=swap" rel="stylesheet" media="print" onload="this.media='all'">
<style>{CSS}</style></head><body>
<header class="top">
  <div class="kicker">{E(doc.get("series") or doc.get("channel") or L["default"])}</div>
  <h1>{E(title)}</h1>
  <div class="meta">{E(meta)}{f'<br>{E(given)}' if given and given != title else ""}</div>
  <div class="counts"><span>{num(len(secs))} {L["sections"]}</span>{f'<span>{num(n_q)} {L["verses"]}</span>' if n_q else ""}{f'<span>{num(n_h)} {L["hadith"]}</span>' if n_h else ""}</div>
  {_quality(doc, en)}
  <div class="tools"><button onclick="window.print()">{L["print"]}</button>{f'<a href="{E(doc["link"])}" target="_blank" rel="noopener">{src_label}</a>' if doc.get("link") else ""}</div>
</header>
<nav class="tabs">{"".join(f'<a href="#{k}">{v}</a>' for k, v in nav)}</nav>
<main>
{goon}
{p_sum}{p_map}{p_rul}{p_ev}{p_res}{p_matn}{p_rev}
<footer>{L["footer"]}</footer>
</main>
{audio}
<script>{PARTS_JS.replace("__PLACE__", place_js)}</script>
<script>
document.addEventListener('click',function(e){{var b=e.target.closest('.ts,.matn span[data-t]');if(!b||!au||!b.dataset.t)return;
if(b.tagName==='SPAN'&&String(getSelection()).length)return;au.currentTime=+b.dataset.t||0;var p=au.play();if(p&&p.catch)p.catch(function(){{}});}});
</script>
<div id="fx" class="fx" hidden><div class="fx-in" role="dialog" aria-modal="true" aria-labelledby="fx-h">
<p id="fx-h" class="fx-h">{"Which word did you hear?" if en else "أيّ كلمة سمعتَ؟"}</p>
<div id="fx-o" class="fx-o"></div>
<p id="fx-m" class="fx-m" aria-live="polite"></p>
<button type="button" class="fx-x" id="fx-x">{"Close" if en else "إغلاق"}</button></div></div>
<script>
(function(){{var p=location.pathname,k='/api/study/',live=p.indexOf(k)===0&&p.slice(-5)==='.html'&&location.protocol!=='file:';if(!live&&window.parent===window)return;
var vid=live?p.slice(k.length,-5):'',tok=new URLSearchParams(location.search).get('token')||'',fx=document.getElementById('fx'),o=document.getElementById('fx-o'),
msg=document.getElementById('fx-m'),cur=null,KEEP={fx_keep},NONE={fx_none},FAIL={fx_fail},BEFORE={fx_before};
function close(){{fx.hidden=true;if(cur)cur.focus();cur=null;}}
function btn(label,pick,cls){{var b=document.createElement('button');b.type='button';b.className=cls||'';b.textContent=label;
b.onclick=function(){{save(pick);}};o.appendChild(b);}}
function open(el){{cur=el;o.textContent='';msg.textContent='';var w=el.textContent;
(el.dataset.a||'').split('|').filter(Boolean).forEach(function(a){{a==='(—)'?btn(NONE,a,'fx-n'):btn(a===el.dataset.y?a+' · '+BEFORE:a,a,'fx-a');}});
btn(KEEP.replace('%s',w),w,'fx-k');fx.hidden=false;var f=o.querySelector('button');if(f)f.focus();}}
function here(b){{return new Promise(function(ok,no){{function f(e){{if(e.source!==parent||!e.data||!('fahmFixed' in e.data))return;window.removeEventListener('message',f);e.data.fahmFixed?ok():no(new Error(FAIL));}}
window.addEventListener('message',f);parent.postMessage({{fahmFix:b}},'*');}});}}
function save(pick){{var el=cur;if(!el)return;msg.textContent='…';var b={{line:+el.dataset.l,i:+el.dataset.i,heard:el.textContent,pick:pick}};
(!vid?here(b):fetch('/api/transcript/'+vid+'/fix'+(tok?'?token='+encodeURIComponent(tok):''),{{method:'POST',
headers:{{'Content-Type':'application/json','x-ps-client':'1'}},body:JSON.stringify(b)}})
.then(function(r){{if(!r.ok)return r.json().then(function(j){{throw new Error((j&&j.detail)||FAIL);}});return r.json();}}))
.then(function(){{var a=el.nextElementSibling;if(a&&a.classList.contains('alts'))a.remove();
var add=(pick==='(—)'?0:pick.trim().split(/\\s+/).length)-1;if(add)document.querySelectorAll('.dbt[data-l="'+el.dataset.l+'"]').forEach(function(x){{if(+x.dataset.i>+el.dataset.i)x.dataset.i=+x.dataset.i+add;}});
if(pick==='(—)'){{el.remove();}}else{{el.replaceWith(document.createTextNode(pick));}}cur=null;fx.hidden=true;}})
.catch(function(e){{msg.textContent=e.message||FAIL;}});}}
document.addEventListener('click',function(e){{var d=e.target.closest('.dbt[data-l]');if(d){{open(d);return;}}if(e.target===fx)close();}});
document.addEventListener('keydown',function(e){{if(e.key==='Escape'&&!fx.hidden)close();var d=e.target.closest&&e.target.closest('.dbt[data-l]');
if(d&&(e.key==='Enter'||e.key===' ')){{e.preventDefault();open(d);}}}});
document.getElementById('fx-x').onclick=close;}})();
</script>
<button type="button" id="keep" class="keep" hidden aria-live="polite"></button>
<script>
(function(){{var b=document.getElementById('keep'),cur=null,t=0,p=location.pathname,k='/api/study/',W={keep_words};
var vid=p.indexOf(k)===0&&p.slice(-5)==='.html'?p.slice(k.length,-5):'',tok=new URLSearchParams(location.search).get('token')||'',inApp=window.parent!==window;
if(!inApp&&(!vid||location.protocol==='file:'))return;
document.addEventListener('click',function(e){{if(e.target===b||e.target.closest('.dbt[data-l],a,button'))return;var s=e.target.closest('.matn span[id^="l"]');
if(cur)cur.classList.remove('sel');if(!s||String(getSelection()).length){{b.hidden=true;cur=null;return;}}cur=s;s.classList.add('sel');b.textContent=W[0];b.hidden=false;clearTimeout(t);t=setTimeout(function(){{b.hidden=true;}},9000);}});
b.onclick=function(){{if(!cur)return;var c=cur.cloneNode(true);c.querySelectorAll('.alts').forEach(function(x){{x.remove();}});var m={{line:+cur.id.slice(1),text:c.textContent.trim()}};
function ok(){{b.textContent=W[1];clearTimeout(t);t=setTimeout(function(){{b.hidden=true;}},1500);}}
if(!vid){{parent.postMessage({{fahmMark:m}},'*');ok();return;}}
m.id=decodeURIComponent(vid);m.title=document.title;b.textContent='…';
fetch('/api/learn/mark'+(tok?'?token='+encodeURIComponent(tok):''),{{method:'POST',headers:{{'Content-Type':'application/json','x-ps-client':'1'}},body:JSON.stringify(m)}})
.then(function(r){{if(!r.ok)throw 0;ok();}}).catch(function(){{b.textContent=W[2];}});}};}})();
</script>
</body></html>"""


# One part at a time, one chapter open at a time, and your place (part, line, second) kept.
# On the PC's page the place goes to the engine; inside the app the page tells the app (fahmPlace).
PARTS_JS = r"""
var au=document.getElementById('au');
(function(){var m=document.querySelector('meta[name="fahm-file"]'),was='';if(!m)return;   // "Save as PDF" takes its name from the title
addEventListener('beforeprint',function(){was=document.title;document.title=m.content;});addEventListener('afterprint',function(){if(was)document.title=was;was='';});})();
(function(){var H=document.documentElement,D=document,PLACE=__PLACE__,parts=[].slice.call(D.querySelectorAll('.part')),tabs=[].slice.call(D.querySelectorAll('.tabs a')),
babs=[].slice.call(D.querySelectorAll('.bab')),cur=null,started=false,timer=0,last='',all=D.getElementById('allb'),nav=D.querySelector('.tabs');
var p=location.pathname,k='/api/study/',vid=p.indexOf(k)===0&&p.slice(-5)==='.html'&&location.protocol!=='file:'?decodeURIComponent(p.slice(k.length,-5)):'',
tok=new URLSearchParams(location.search).get('token')||'',inApp=window.parent!==window;
if(!parts.length)return;
H.classList.add('js');
function shut(b,yes){b.classList.toggle('shut',yes);var t=b.querySelector('.bt');if(t)t.setAttribute('aria-expanded',String(!yes));}
function show(key){var el=parts.filter(function(x){return x.dataset.part===key;})[0];if(!el)return;cur=key;
parts.forEach(function(x){x.classList.toggle('on',x===el);});
tabs.forEach(function(a){var on=a.getAttribute('href')==='#'+key;a.classList.toggle('on',on);if(on){a.setAttribute('aria-current','true');var r=a.getBoundingClientRect(),n=nav.getBoundingClientRect();
nav.scrollLeft+=r.left+r.width/2-(n.left+n.width/2);}else a.removeAttribute('aria-current');});}
function reach(el,mid){var P=el.closest('.part'),b=el.closest('.bab');if(P)show(P.dataset.part);if(b){shut(b,false);sync();}
if(tabs.some(function(a){return a.getAttribute('href')==='#'+el.id;})||el.id==='recap'){var y=nav.offsetTop;if(scrollY>y)scrollTo({top:y,behavior:'instant'});}
else el.scrollIntoView({block:mid?'center':'start',behavior:'instant'});}
function hash(){var h=decodeURIComponent(location.hash.slice(1));if(h==='go'){go(PLACE);return true;}
var el=h&&D.getElementById(h);if(!el||!el.closest('.part'))return false;reach(el,/^l\d/.test(h));return true;}
function sync(){if(all)all.textContent=babs.some(function(b){return b.classList.contains('shut');})?all.dataset.open:all.dataset.shut;}
function go(w){if(!w)return;var el=w.line&&(!w.part||w.part==='matn')&&D.getElementById('l'+w.line);if(el){reach(el,true);el.classList.add('sel');setTimeout(function(){el.classList.remove('sel');},2500);}else if(w.part)show(w.part);
if(w.sec&&au)au.currentTime=w.sec;var g=D.getElementById('goon');if(g)g.hidden=true;started=true;}
function line(){if(cur!=='matn')return 0;var s=D.querySelectorAll('.bab:not(.shut) .matn span[id^="l"]');
for(var i=0;i<s.length;i++)if(s[i].getBoundingClientRect().bottom>nav.offsetHeight+60)return +s[i].id.slice(1);return s.length?+s[s.length-1].id.slice(1):0;}
function at(){var n=D.querySelectorAll('.matn span[id^="l"]').length,l=line(),o={part:cur};if(l){o.line=l;o.pct=n?l/n:0;}if(au&&au.currentTime>1)o.sec=Math.floor(au.currentTime);return o;}
function save(){if(!started)return;var o=at(),s=JSON.stringify(o);if(s===last)return;last=s;
if(vid){o.id=vid;o.title=D.title;}if(inApp){parent.postMessage({fahmPlace:o},'*');return;}if(!vid)return;
fetch('/api/learn/place'+(tok?'?token='+encodeURIComponent(tok):''),{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','x-ps-client':'1'},body:JSON.stringify(o)}).catch(function(){last='';});}
function soon(){started=true;clearTimeout(timer);timer=setTimeout(save,1200);}
babs.forEach(function(b){shut(b,babs.length>1);var t=b.querySelector('.bt');if(t)t.onclick=function(){shut(b,!b.classList.contains('shut'));sync();soon();};});sync();
if(all)all.onclick=function(){var o=babs.some(function(b){return b.classList.contains('shut');});babs.forEach(function(b){shut(b,!o);});sync();};
D.addEventListener('click',function(e){var a=e.target.closest('a[href^="#"]');if(!a)return;var el=D.getElementById(a.getAttribute('href').slice(1));if(!el||!el.closest('.part'))return;e.preventDefault();
try{history.replaceState(null,'',a.getAttribute('href'));}catch(x){}reach(el,/^l\d/.test(el.id));soon();});
var g=D.getElementById('goon');if(g)g.onclick=function(){go(PLACE);soon();};
show(parts[0].dataset.part);window.fahm={go:go,at:at,open:function(id){var el=D.getElementById(id);if(el)reach(el,/^l\d/.test(id));}};
if(!hash())try{scrollTo(0,0);}catch(x){}
addEventListener('hashchange',hash);var y0=scrollY;addEventListener('scroll',function(){if(Math.abs(scrollY-y0)>150)soon();},{passive:true});
D.addEventListener('visibilitychange',function(){if(D.hidden)save();});addEventListener('pagehide',save);
if(au){var t0=0;au.addEventListener('timeupdate',function(){if(Date.now()-t0>10000){t0=Date.now();started=true;save();}});au.addEventListener('pause',function(){started=true;save();});}
})();
"""

CSS = r"""
.keep{position:fixed;z-index:9;inset-inline:0;margin:auto;width:max-content;max-width:90vw;bottom:calc(84px + env(safe-area-inset-bottom));min-height:48px;padding:0 22px;border:0;border-radius:99px;
background:#1C2421;color:#EEF0EA;font:600 15px/1 "IBM Plex Sans Arabic",sans-serif;box-shadow:0 6px 22px rgba(0,0,0,.28);cursor:pointer}.keep[hidden]{display:none}
.matn span.sel{background:var(--verd-soft);border-radius:4px}@media print{.keep{display:none}}
.rs h3{font-size:1rem;margin:18px 0 8px;color:var(--gold,#c9a96a)}.rs h3 small,.rs h2 small{font-weight:400;opacity:.7;font-size:.75em}
.rs-q{border-inline-start:3px solid var(--gold,#c9a96a);padding:6px 12px;margin:8px 0;background:rgba(201,169,106,.06);border-radius:6px}
.rs-ab{font-size:.85em;opacity:.75;margin:0 0 4px}.rs-t{font-family:'Noto Naskh Arabic',serif;font-size:1.05em;line-height:2;margin:0}
.rs-ref{font-size:.8em;opacity:.8;margin:4px 0 0}.rs-ref a{color:inherit}
:root{--paper:#EEF0EA;--sheet:#F8F9F5;--ink:#1C2421;--muted:#66706B;--rule:#CDD3CB;--verd:#2F6F62;--verd-soft:#DCE9E4;
--ox:#8A2E2E;--ox-soft:#F1DEDB;--gold:#A8842F;--gold-soft:#F1E8D2;--slate:#3E5368;--slate-soft:#DFE6EE}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:56px}
body{margin:0;background:var(--paper);color:var(--ink);font:400 17px/1.95 "Noto Naskh Arabic","Amiri",serif;-webkit-text-size-adjust:100%}
a{color:var(--verd)}
.top{background:var(--ink);color:#EEF0EA;padding:28px 20px 22px;padding-top:calc(28px + env(safe-area-inset-top))}
.kicker{font:500 13px/1.4 "IBM Plex Sans Arabic",sans-serif;color:#9FC8BC;letter-spacing:0}
h1{font:700 clamp(26px,7vw,40px)/1.35 "Reem Kufi","Noto Naskh Arabic",sans-serif;margin:6px 0 8px}
.meta{font:400 13px/1.6 "IBM Plex Sans Arabic",sans-serif;color:#B9C3BE}
.counts{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
.counts span{font:500 12px/1 "IBM Plex Sans Arabic",sans-serif;border:1px solid #3B4A45;border-radius:99px;padding:7px 11px;color:#DCE6E1}
.tools{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
.tools button,.tools a{font:600 14px/1 "IBM Plex Sans Arabic",sans-serif;padding:11px 15px;border-radius:10px;border:0;cursor:pointer;text-decoration:none}
.tools button{background:#9FC8BC;color:#12201B}.tools a{background:transparent;color:#9FC8BC;border:1px solid #3B4A45}
.tabs{position:sticky;top:0;z-index:5;display:flex;gap:4px;overflow-x:auto;background:rgba(238,240,234,.94);backdrop-filter:blur(8px);
border-bottom:1px solid var(--rule);padding:8px 12px;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tabs a{flex:none;font:500 14px/1 "IBM Plex Sans Arabic",sans-serif;color:var(--ink);text-decoration:none;padding:10px 12px;border-radius:8px}
.tabs a:active,.tabs a:focus-visible{background:var(--verd-soft);outline:none}
main{max-width:1060px;margin:0 auto;padding:14px 12px 120px}
.card{background:var(--sheet);border:1px solid var(--rule);border-radius:14px;padding:18px 16px;margin:12px 0}
.recap{border-color:var(--verd);border-width:1.5px}.rc-head{font:600 18px/1.8 "Noto Naskh Arabic",serif;color:var(--verd);margin:0 0 6px}
.rc-grid{display:grid;gap:4px 22px}@media(min-width:720px){.rc-grid{grid-template-columns:1fr 1fr}}
.rc-part h4{margin:12px 0 4px}.rc-part ul,.rc-next ul{margin:0;padding-inline-start:1.2em}.rc-part li,.rc-next li{margin:4px 0}
.rc-part li::marker,.rc-next li::marker{color:var(--verd)}.rc-mem{background:var(--verd-soft);border-radius:10px;padding:2px 12px 8px}
.rc-next{margin-top:14px;background:var(--gold-soft);border-radius:10px;padding:4px 14px 10px}.rc-next h4{color:var(--ink)}.rc-next p{margin:4px 0}
h2{font:700 22px/1.4 "Reem Kufi",sans-serif;margin:0 0 10px;color:var(--ink)}
h2 small{font:400 13px "IBM Plex Sans Arabic",sans-serif;color:var(--muted);margin-inline-start:6px}
h4{font:600 15px/1.5 "IBM Plex Sans Arabic",sans-serif;color:var(--verd);margin:18px 0 6px}
.lead p{font-size:18.5px;line-height:2.05;margin:0}
.kp{margin:0;padding-inline-start:1.3em}.kp li{margin:6px 0;padding-inline-start:4px}.kp li::marker{color:var(--verd);font-weight:700}
.note{font:400 13px/1.8 "IBM Plex Sans Arabic",sans-serif;color:var(--muted);margin:0 0 12px}
/* mind map: an RTL tree with drawn branches */
.mm,.mm ul{list-style:none;margin:0;padding:0}
.mm ul{margin-inline-start:14px;padding-inline-start:16px;border-inline-start:2px solid var(--rule)}
.mm li{position:relative;margin:7px 0}
.mm ul>li::before{content:"";position:absolute;inset-inline-start:-16px;top:1.05em;width:13px;border-top:2px solid var(--rule)}
.mm span{display:inline-block;font:500 15px/1.5 "IBM Plex Sans Arabic",sans-serif;padding:6px 11px;border-radius:9px;background:var(--paper);border:1px solid var(--rule)}
.mm>li>span{background:var(--ink);color:#EEF0EA;border-color:var(--ink);font:700 17px/1.5 "Reem Kufi",sans-serif;padding:8px 14px}
.mm .mm-d1>span{background:var(--verd-soft);border-color:#B6D2C8;font-weight:600}
/* structure chart: true time share of each section */
.bars{display:flex;height:18px;border-radius:6px;overflow:hidden;gap:2px;direction:rtl}
.bar{display:block;min-width:4px}
.b0{background:#2F6F62}.b1{background:#A8842F}.b2{background:#3E5368}.b3{background:#8A2E2E}.b4{background:#6E8B4E}.b5{background:#7A6A8F}
.legend{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:2px}
.legend a{display:flex;align-items:center;gap:9px;text-decoration:none;color:var(--ink);font:400 14.5px/1.6 "IBM Plex Sans Arabic",sans-serif;padding:7px 4px;border-radius:8px}
.legend i{width:12px;height:12px;border-radius:3px;flex:none}.legend small{margin-inline-start:auto;color:var(--muted);font-variant-numeric:tabular-nums}
/* evidence: the mushaf strip is the signature */
.evs{display:grid;gap:10px}
.ev{border:1px solid var(--rule);border-radius:12px;padding:12px 14px;background:#fff}
.ev header{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:6px;font:500 13px/1.5 "IBM Plex Sans Arabic",sans-serif}
.ev header b{padding:3px 9px;border-radius:99px}
.ev-q header b{background:var(--verd-soft);color:var(--verd)}.ev-h header b,.ev-a header b{background:var(--ox-soft);color:var(--ox)}
.ev-s header b,.ev-p header b,.ev-o header b{background:var(--slate-soft);color:var(--slate)}
.ref{color:var(--muted)}.ok{color:var(--verd);margin-inline-start:auto}.ok.fix{color:var(--gold);margin-inline-start:.6em}
.mushaf{font:400 23px/2.25 "Amiri Quran","Amiri",serif;text-align:center;margin:6px 0;padding:12px 10px;
border:1px solid var(--gold);outline:1px solid var(--gold);outline-offset:3px;border-radius:4px;background:var(--gold-soft);color:#1A2420}
.said{margin:4px 0;font-weight:600}.said-small{margin:4px 0;font:400 13px/1.7 "IBM Plex Sans Arabic",sans-serif;color:var(--muted)}
.point{margin:6px 0 0;font-size:15.5px;color:#34403B}
.warn{margin:4px 0;font:400 12.5px "IBM Plex Sans Arabic",sans-serif;color:var(--ox)}
.jump{display:inline-block;margin-top:6px;font:500 13px "IBM Plex Sans Arabic",sans-serif;text-decoration:none}
.tbl{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:15.5px;min-width:520px}
th,td{text-align:start;padding:10px;border-bottom:1px solid var(--rule);vertical-align:top}
th{font:600 13px "IBM Plex Sans Arabic",sans-serif;color:var(--muted)}
/* the matn */
.matn-wrap{margin:22px 0}.matn-wrap>h2,.matn-wrap>.note{padding:0 4px}
.bab{margin:14px 0 22px}
.bab h3{display:flex;align-items:center;gap:10px;font:700 19px/1.5 "Reem Kufi",sans-serif;margin:0 0 6px;padding:10px 4px;
border-bottom:3px double var(--rule)}
.bab h3 .n{flex:none;width:30px;height:30px;display:grid;place-items:center;border-radius:50%;background:var(--ink);color:#EEF0EA;font:600 14px "IBM Plex Sans Arabic",sans-serif}
.ts{margin-inline-start:auto;font:500 12px "IBM Plex Sans Arabic",sans-serif;color:var(--verd);background:var(--verd-soft);border:0;border-radius:99px;padding:6px 10px;cursor:pointer}
.matn{padding:0 4px}.matn p{margin:0 0 12px;text-align:justify}
.matn span[data-t]{cursor:pointer}
.m-q,mark.m-q{background:var(--verd-soft);border-radius:3px}.m-h,.m-a,mark.m-h{background:var(--ox-soft);border-radius:3px}
.m-s,.m-p,.m-o,mark.m-s{background:var(--slate-soft);border-radius:3px}
mark{padding:0 4px;font-style:normal;color:inherit}
.hawashi{display:grid;gap:8px;margin-top:6px}
.hw-label{font:600 12px "IBM Plex Sans Arabic",sans-serif;color:var(--muted)}
.hawashi .ev{background:var(--sheet);padding:10px 12px}.hawashi .mushaf{font-size:20px}
.terms{margin:0}.terms div{padding:9px 0;border-bottom:1px solid var(--rule)}.terms dt{font-weight:700;color:var(--verd)}.terms dd{margin:2px 0 0}
.ben,.qs{margin:0 0 6px;padding-inline-start:1.3em}.ben li,.qs li{margin:6px 0}
footer{font:400 12.5px/1.8 "IBM Plex Sans Arabic",sans-serif;color:var(--muted);text-align:center;padding:18px 10px}
.player{position:fixed;inset-inline:0;bottom:0;z-index:6;background:var(--ink);padding:8px 10px calc(8px + env(safe-area-inset-bottom))}
.player audio{width:100%;height:40px}
button:focus-visible,a:focus-visible{outline:2px solid var(--verd);outline-offset:2px}
@media (min-width:900px){
  body{font-size:18px}.top{padding:40px max(24px,calc(50vw - 510px)) 30px}
  .bab-grid{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:24px;align-items:start}
  .hawashi{position:sticky;top:64px;margin:0;border-inline-start:1px solid var(--rule);padding-inline-start:16px}
  .evs{grid-template-columns:1fr 1fr}
}
@media print{
  body{background:#fff;font-size:13pt}.tabs,.tools,.player,.ts,.jump{display:none!important}
  .top{background:#fff;color:#000;padding:0 0 10px;border-bottom:3px double #999}.kicker,.meta{color:#444}.counts span{color:#333;border-color:#bbb}
  .card{border:0;padding:6px 0;break-inside:auto}.ev{break-inside:avoid}.bab h3{break-after:avoid}
  main{padding:0}.hawashi{display:none}
}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
html.en body{font:400 17.5px/1.75 "Source Serif 4",Georgia,serif}
html.en h1,html.en h2{font-family:"Source Serif 4",Georgia,serif;letter-spacing:-.01em}
html.en .matn p{text-align:left;line-height:1.8}
.dbt{text-decoration:underline wavy #B4436C;text-decoration-thickness:1.5px;text-underline-offset:5px;cursor:pointer}
.dbt.q{text-decoration-color:var(--verd)}
.dbt.lo{text-decoration:underline dotted #A9908F;text-decoration-thickness:1.5px}.dbt.lo+.alts{display:none}
.tabs a.on{background:var(--ink);color:#EEF0EA}
.js .part{display:none}.js .part.on{display:block}
.bt{display:flex;align-items:center;gap:10px;flex:1;min-width:0;min-height:44px;background:none;border:0;padding:0;font:inherit;color:inherit;text-align:start;cursor:pointer}
.js .bt::after{content:"";flex:none;width:9px;height:9px;margin-inline-start:auto;border:solid var(--muted);border-width:0 2px 2px 0;transform:rotate(-135deg) translate(-2px,-2px)}
.js .bab.shut .bt::after{transform:rotate(45deg)}.js .bab.shut .bab-grid{display:none}.js .bab.shut{margin:0}.js .bab.shut h3{margin:0}
.allb{display:none;min-height:44px;border:1px solid var(--rule);border-radius:10px;background:var(--sheet);color:var(--verd);font:600 14px/1 "IBM Plex Sans Arabic",sans-serif;padding:0 14px;cursor:pointer}.js .allb{display:inline-block}
.nextp{display:none;align-items:baseline;gap:8px;justify-content:center;min-height:52px;line-height:52px;margin:14px 0 4px;border-radius:12px;background:var(--verd-soft);font:600 16px/52px "IBM Plex Sans Arabic",sans-serif;text-decoration:none}.js .nextp{display:flex}.nextp small{font-weight:400;font-size:13px}
.goon{display:none;width:100%;min-height:56px;border:0;border-radius:12px;background:var(--verd);color:#fff;padding:9px 16px;cursor:pointer;text-align:start;font:600 16px/1.5 "IBM Plex Sans Arabic",sans-serif}.js .goon{display:block}.js .goon[hidden]{display:none}
.goon small{display:block;font:400 13px/1.5 "IBM Plex Sans Arabic",sans-serif;opacity:.9}
@media print{.js .part{display:block!important}.js .bab.shut .bab-grid{display:block}.allb,.nextp,.goon,.bt::after{display:none!important}}
.alts{font:500 .78em "IBM Plex Sans Arabic",sans-serif;color:#B4436C;margin-inline:3px;white-space:nowrap}
.dbt.q+.alts{color:var(--verd);font-family:"Amiri Quran","Amiri",serif;font-size:.95em}
.dbt-note summary{cursor:pointer;min-height:32px;font-weight:600}.dbt-note{border-inline-start:3px solid #B4436C;padding-inline-start:10px}
.fx{position:fixed;inset:0;z-index:20;background:rgba(28,36,33,.45);display:flex;align-items:flex-end;justify-content:center}
.fx[hidden]{display:none}
.fx-in{background:var(--sheet);width:100%;max-width:520px;border-radius:16px 16px 0 0;padding:18px 16px calc(16px + env(safe-area-inset-bottom));box-shadow:0 -8px 30px rgba(0,0,0,.18)}
.fx-h{font:600 16px/1.5 "IBM Plex Sans Arabic",sans-serif;margin:0 0 12px}
.fx-o{display:flex;flex-direction:column;gap:8px}
.fx-o button,.fx-x{min-height:48px;border-radius:12px;font:500 19px/1.4 "Noto Naskh Arabic","Amiri",serif;border:1px solid var(--rule);background:#fff;color:var(--ink);cursor:pointer;padding:8px 14px}
.fx-o .fx-a{border-color:#B4436C;color:#7E2A4B}
.fx-o .fx-k,.fx-o .fx-n{font:500 15px/1.4 "IBM Plex Sans Arabic",sans-serif;color:var(--muted)}
.fx-x{width:100%;margin-top:10px;background:transparent;font:500 15px/1 "IBM Plex Sans Arabic",sans-serif;color:var(--muted)}
.fx-m{font:400 13px/1.5 "IBM Plex Sans Arabic",sans-serif;color:var(--ox);margin:8px 0 0;min-height:1em}
.fx-o button:focus-visible,.fx-x:focus-visible,.dbt:focus-visible{outline:2px solid var(--verd);outline-offset:2px}
.aiq{margin:12px 0 0;padding:8px 12px;border-radius:10px;border:1px solid rgba(201,162,92,.45);background:rgba(201,162,92,.10);font-size:.85rem;line-height:1.6}
"""


def render(doc: dict, token: str = "", media_url: str = "", doubts: dict | None = None,
           checked: dict | None = None, place: dict | None = None) -> str:
    """The study page. Hard words (names, rare words) get their harakat in the page body."""
    out = _render_raw(doc, token=token, media_url=media_url, doubts=doubts, checked=checked, place=place)
    tk = aitext.clean_tashkil(doc.get("tashkil"))
    a, b = out.find("<main>"), out.find("</main>")
    if tk and a != -1 and b != -1:
        out = out[:a] + aitext.apply_tashkil(out[a:b], tk) + out[b:]
    return out


def _doubt_note(doubts: dict, checked: dict | None, en: bool) -> str:
    n = sum(len(v) for v in doubts.values())
    top = sum(1 for v in doubts.values() for d in v if d.get("top", True))
    if not n and not checked:
        return ""
    if en:
        how = ("Two speech models listened; " if checked else "") + "a word they heard differently, or that sounded unclear, is underlined with the other possible words in «»."
        q = " Green = the exact word from the mushaf (the line recites an ayah)."
        few = f" We put a wavy line under the {top} that are most often wrong; the other {n - top} have only dots." if top < n else ""
        txt = f"{n} unsure words.{few} {how}{q} Listen to the line, then tap the word to pick the right one."
    else:
        how = ("استمع نموذجان للتفريغ؛ " if checked else "") + "الكلمة التي اختلفا فيها أو لم تتضح تحتها خط، وبجانبها الاحتمالات الأخرى بين «»."
        q = " الأخضر = اللفظ من المصحف (السطر فيه تلاوة آية)."
        few = f" الخط المتموّج تحت {_ar(top)} كلمة هي الأقرب إلى الخطأ، والبقية ({_ar(n - top)}) تحتها نقاط فقط." if top < n else ""
        txt = f"{_ar(n)} كلمة غير مؤكَّدة.{few} {how}{q} استمع إلى السطر، ثم اضغط الكلمة لتختار الصحيحة."
    sample = (f'{"Example" if en else "مثال"}: <span class="dbt">{"word" if en else "كلمة"}<small class="alts">«{"other" if en else "احتمال"}»</small></span>')
    head, _, rest = txt.partition(". ")
    return f'<details class="note dbt-note"><summary>{E(head)}</summary>{E(rest)} {sample}</details>'


def render_series(title: str, channel: str, rows: list[dict], token: str = "") -> str:
    """One page per series: every lesson in order, its summary, and a link."""
    tq = f"?token={quote(token)}" if token else ""
    items = []
    for r in rows:
        num = f'<span class="n">{_ar(r["lesson"])}</span>' if r.get("lesson") else '<span class="n">·</span>'
        if r.get("doc"):
            d = r["doc"]
            items.append(f'<li><a class="row" href="/api/study/{quote(r["video_id"])}.html{tq}">{num}<span class="t">{E(r["title"])}'
                         f'<small>{E((d.get("summary") or "")[:170])}…</small></span></a></li>')
        else:
            items.append(f'<li><div class="row off">{num}<span class="t">{E(r["title"])}<small>{E(r.get("state_label") or "لم يُفرَّغ بعد")}</small></span></div></li>')
    return f"""<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{E(title)}</title><meta name="fahm-file" content="{E(aitext.file_name({"title": title}, "series"))}"><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=Noto+Naskh+Arabic:wght@400;700&family=Reem+Kufi:wght@700&display=swap" rel="stylesheet" media="print" onload="this.media='all'">
<style>{CSS}
.list{{list-style:none;margin:0;padding:0;display:grid;gap:8px}}
.row{{display:flex;gap:12px;align-items:flex-start;text-decoration:none;color:var(--ink);background:var(--sheet);border:1px solid var(--rule);border-radius:12px;padding:12px 14px}}
.row .n{{flex:none;width:32px;height:32px;display:grid;place-items:center;border-radius:50%;background:var(--ink);color:#EEF0EA;font:600 14px "IBM Plex Sans Arabic",sans-serif}}
.row .t{{font:600 16.5px/1.7 "Noto Naskh Arabic",serif}}.row small{{display:block;font:400 13.5px/1.8 "IBM Plex Sans Arabic",sans-serif;color:var(--muted)}}
.row.off{{opacity:.55}}</style></head><body>
<header class="top"><div class="kicker">{E(channel)}</div><h1>{E(title)}</h1>
<div class="meta">{_ar(sum(1 for r in rows if r.get("doc")))} من {_ar(len(rows))} دروس جاهزة</div></header>
<main><ol class="list">{"".join(items)}</ol></main></body></html>
"""
