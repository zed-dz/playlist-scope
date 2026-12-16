"""The study document as one standalone HTML page (phone first, prints to PDF).

Design idea: a classical Arabic sharh. The speaker's words are the matn
(متن); evidence, terms and rulings are the hawashi (حواشي) beside it on a
wide screen and under each section on a phone. Quran is set like a mushaf
strip: Amiri Quran, a double frame and the ayah numbers.
"""
from __future__ import annotations

import html
from urllib.parse import quote

E = html.escape

TYPE = {
    "quran": ("آية", "q"), "hadith": ("حديث", "h"), "athar": ("أثر", "a"),
    "poem": ("شعر", "p"), "scholar": ("قول عالم", "s"),
}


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


def _evidence(e: dict, link_lines=True) -> str:
    label, cls = TYPE.get(e.get("type"), ("شاهد", "o"))
    ref = ""
    if e.get("type") == "quran" and e.get("surah"):
        a = _ar(e["ayah_from"]) + (f"–{_ar(e['ayah_to'])}" if e.get("ayah_to") and e["ayah_to"] != e["ayah_from"] else "")
        sn = (e.get("surah_name") or "").strip() or f"سورة {_ar(e['surah'])}"
        ref = f'<span class="ref">{E(sn)} · آية {a}</span>'
    elif e.get("source"):
        ref = f'<span class="ref">{E(e["source"])}</span>'
    body = ""
    if e.get("exact"):
        body = f'<p class="mushaf">{E(e["exact"])}</p><p class="said-small">بلفظ الشيخ: «{E(e.get("said") or "")}»</p>'
    else:
        body = f'<p class="said">«{E(e.get("said") or "")}»</p>'
        if e.get("type") == "quran":
            body += '<p class="warn">لم يُطابَق بنص المصحف آليًّا؛ راجعه.</p>'
    jump = f'<a class="jump" href="#l{e["line_from"]}">في الدرس {_t(e.get("start"))}</a>' if link_lines else ""
    point = f'<p class="point">{E(e["point"])}</p>' if e.get("point") else ""
    ok = '<span class="ok" title="مطابق للمصحف">✓ مطابق للمصحف</span>' if e.get("verified") else ""
    if e.get("ref_fixed"):
        ok += '<span class="ok fix" title="رقم الآية صُحّح بالبحث في المصحف">رقم الآية مصحَّح</span>'
    return (f'<article class="ev ev-{cls}"><header><b>{label}</b>{ref}{ok}</header>{body}{point}{jump}</article>')


def render(doc: dict, token: str = "", media_url: str = "") -> str:
    lines = doc.get("lines") or []
    secs = doc.get("sections") or []
    ev = doc.get("evidence") or []
    total = max(1, len(lines))
    ev_lines = {}
    for i, e in enumerate(ev):
        for n in range(e["line_from"], e["line_to"] + 1):
            ev_lines.setdefault(n, e.get("type") or "o")

    # ---- the structure chart: each section's share of the lesson
    bars, legend = [], []
    for i, s in enumerate(secs):
        share = (s["to"] - s["from"] + 1) / total * 100
        bars.append(f'<a href="#s{i + 1}" class="bar b{i % 6}" style="flex-basis:{share:.2f}%" title="{E(s["title"])}"></a>')
        legend.append(f'<li><a href="#s{i + 1}"><i class="b{i % 6}"></i>{E(s["title"])}<small>{_t(s.get("start"))}</small></a></li>')

    # ---- the matn: the speaker's words, section by section
    matn = []
    for i, s in enumerate(secs):
        paras, cur = [], []
        for ln in lines[s["from"] - 1:s["to"]]:
            n = ln["n"]
            kind = ev_lines.get(n)
            cls = f' class="m-{TYPE.get(kind, ("", "o"))[1]}"' if kind else ""
            cur.append(f'<span id="l{n}"{cls} data-t="{ln.get("start") or ""}">{E(ln["text"])}</span>')
            if len(cur) >= 6 and ln["text"].rstrip().endswith((".", "؟", "!", "،")):
                paras.append(" ".join(cur)); cur = []
        if cur:
            paras.append(" ".join(cur))
        here = [e for e in ev if s["from"] <= e["line_from"] <= s["to"]]
        side = "".join(_evidence(e, link_lines=False) for e in here)
        matn.append(
            f'<section class="bab" id="s{i + 1}"><h3><span class="n">{_ar(i + 1)}</span>{E(s["title"])}'
            f'<button class="ts" data-t="{s.get("start") or 0}">{_t(s.get("start"))}</button></h3>'
            f'<div class="bab-grid"><div class="matn">' + "".join(f"<p>{p}</p>" for p in paras) + "</div>"
            + (f'<aside class="hawashi"><div class="hw-label">حواشي هذا الباب</div>{side}</aside>' if side else "")
            + "</div></section>")

    kp = "".join(f"<li>{E(str(x))}</li>" for x in doc.get("key_points") or [])
    rul = "".join(f'<tr><td>{E(r.get("issue", ""))}</td><td>{E(r.get("ruling", ""))}</td><td>{E(r.get("evidence", ""))}</td></tr>'
                  for r in doc.get("rulings") or [] if isinstance(r, dict))
    terms = "".join(f'<div><dt>{E(t.get("term", ""))}</dt><dd>{E(t.get("meaning", ""))}</dd></div>'
                    for t in doc.get("terms") or [] if isinstance(t, dict))
    ben = "".join(f"<li>{E(str(x))}</li>" for x in doc.get("benefits") or [])
    qs = "".join(f"<li>{E(str(x))}</li>" for x in doc.get("questions") or [])
    evs = "".join(_evidence(e) for e in ev)
    n_q = sum(1 for e in ev if e.get("type") == "quran")
    n_h = sum(1 for e in ev if e.get("type") in ("hadith", "athar"))

    meta = " · ".join(x for x in [
        f'الدرس {_ar(doc["lesson"])}' if doc.get("lesson") else "",
        f'المدة {_t(doc.get("duration"))}' if doc.get("duration") else "",
        (doc.get("date") or "")[:10], doc.get("channel") or ""] if x)
    title = doc.get("title") or doc.get("ai_title") or "الدرس"
    tq = f"?token={quote(token)}" if token else ""
    audio = (f'<div class="player"><audio id="au" preload="none" controls src="{E(media_url)}"></audio></div>' if media_url else "")
    nav = [("sum", "الملخص"), ("map", "الخريطة"), ("ev", "الأدلة"), ("matn", "التفريغ"), ("rev", "المراجعة")]
    if rul:
        nav.insert(3, ("rul", "الأحكام"))

    return f"""<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#1C2421">
<title>{E(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Amiri+Quran&family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=Noto+Naskh+Arabic:wght@400;600;700&family=Reem+Kufi:wght@500;700&display=swap" rel="stylesheet">
<style>{CSS}</style></head><body>
<header class="top">
  <div class="kicker">{E(doc.get("series") or "درس")}</div>
  <h1>{E(title)}</h1>
  <div class="meta">{E(meta)}</div>
  <div class="counts"><span>{_ar(len(secs))} أبواب</span><span>{_ar(n_q)} آيات</span><span>{_ar(n_h)} أحاديث وآثار</span></div>
  <div class="tools"><button onclick="window.print()">حفظ PDF / طباعة</button>{f'<a href="{E(doc["link"])}">المنشور في تيليجرام</a>' if doc.get("link") else ""}</div>
</header>
<nav class="tabs">{"".join(f'<a href="#{k}">{v}</a>' for k, v in nav)}</nav>
<main>
<section id="sum" class="card lead"><h2>الملخص</h2><p>{E(doc.get("summary") or "")}</p>
{f'<h4>أهم المسائل</h4><ol class="kp">{kp}</ol>' if kp else ""}</section>

<section id="map" class="card"><h2>خريطة الدرس</h2>
<ul class="mm">{_mind(doc.get("mindmap") or {})}</ul>
<h4>بنية الدرس ومدة كل باب</h4><div class="bars">{"".join(bars)}</div><ol class="legend">{"".join(legend)}</ol></section>

{f'<section id="rul" class="card"><h2>الأحكام المقرَّرة</h2><div class="tbl"><table><thead><tr><th>المسألة</th><th>الحكم</th><th>الدليل</th></tr></thead><tbody>{rul}</tbody></table></div></section>' if rul else ""}

<section id="ev" class="card"><h2>الأدلة والشواهد</h2><p class="note">كل ما استشهد به الشيخ، بالترتيب. الآيات المعلَّمة ✓ مأخوذة من المصحف بعد مطابقتها لما تلاه الشيخ.</p>
<div class="evs">{evs or '<p class="note">لم يُستشهد بنصوص في هذا الدرس.</p>'}</div></section>

<section id="matn" class="matn-wrap"><h2>التفريغ الكامل <small>بلفظ الشيخ</small></h2>
<p class="note">النص كما قيل كلمةً كلمة (تفريغ آلي). المظلَّل: <mark class="m-q">آية</mark> <mark class="m-h">حديث</mark> <mark class="m-s">قول عالم</mark>. اضغط الوقت للاستماع.</p>
{"".join(matn)}</section>

<section id="rev" class="card">
{f'<h2>المصطلحات</h2><dl class="terms">{terms}</dl>' if terms else ""}
{f'<h2>الفوائد</h2><ul class="ben">{ben}</ul>' if ben else ""}
{f'<h2>أسئلة المراجعة</h2><ol class="qs">{qs}</ol>' if qs else ""}
</section>
<footer>أُعدَّ آليًّا من تسجيل الدرس · المتن بلفظ الشيخ، والملخص والخريطة والأسئلة من إعداد الذكاء الاصطناعي فلتُراجَع.</footer>
</main>
{audio}
<script>
var au=document.getElementById('au');
document.addEventListener('click',function(e){{var b=e.target.closest('.ts,.matn span[data-t]');if(!b||!au||!b.dataset.t)return;
if(b.tagName==='SPAN'&&String(getSelection()).length)return;au.currentTime=+b.dataset.t||0;au.play();}});
</script>
</body></html>"""


CSS = r"""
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
"""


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
<title>{E(title)}</title><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=Noto+Naskh+Arabic:wght@400;700&family=Reem+Kufi:wght@700&display=swap" rel="stylesheet">
<style>{CSS}
.list{{list-style:none;margin:0;padding:0;display:grid;gap:8px}}
.row{{display:flex;gap:12px;align-items:flex-start;text-decoration:none;color:var(--ink);background:var(--sheet);border:1px solid var(--rule);border-radius:12px;padding:12px 14px}}
.row .n{{flex:none;width:32px;height:32px;display:grid;place-items:center;border-radius:50%;background:var(--ink);color:#EEF0EA;font:600 14px "IBM Plex Sans Arabic",sans-serif}}
.row .t{{font:600 16.5px/1.7 "Noto Naskh Arabic",serif}}.row small{{display:block;font:400 13.5px/1.8 "IBM Plex Sans Arabic",sans-serif;color:var(--muted)}}
.row.off{{opacity:.55}}</style></head><body>
<header class="top"><div class="kicker">{E(channel)}</div><h1>{E(title)}</h1>
<div class="meta">{_ar(sum(1 for r in rows if r.get("doc")))} من {_ar(len(rows))} دروس جاهزة</div></header>
<main><ol class="list">{"".join(items)}</ol></main></body></html>"""
