"""The page of the teaching guide (teach.py): one HTML for the phone screen and for A4 paper.

Same brand as the guidebook (pack_render.py). First the map of the whole lesson, then one station after the
other, then the quick review. Every diagram is drawn here with plain boxes and lines, from the words in the pack.
"""
from __future__ import annotations

import re

import pack_render as R
import teach

esc, saw = R.esc, lambda t: R._saw(R.esc(t))

CSS = r'''@page{size:A4;margin:18mm 14mm 15mm 14mm;
 @top-right{content:"مدرسة أويس القرني للقرآن الكريم";font-family:Alexandria,sans-serif;font-size:8.5pt;color:#2E5446;vertical-align:bottom;padding-bottom:3mm;border-bottom:0.6pt solid #A8844A}
 @top-left{content:"__TITLE__";font-family:Alexandria,sans-serif;font-size:8.5pt;color:#A8844A;vertical-align:bottom;padding-bottom:3mm;border-bottom:0.6pt solid #A8844A}
 @bottom-center{content:counter(page);font-family:Alexandria,sans-serif;font-size:9pt;color:#2E5446}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#fff;color:#1E2B26;font-family:'IBM Plex Sans Arabic',sans-serif;font-size:13.2px;line-height:1.6;-webkit-print-color-adjust:exact;print-color-adjust:exact;overflow-wrap:break-word}
p,ul,ol,h1,h2,h3{margin:0}a{color:inherit;text-decoration:none}
ul,ol{padding-inline-start:20px}li{margin:3px 0}
.lab{font-family:Alexandria,sans-serif;font-size:11.5px;font-weight:600;color:#8A6A36}
.top{background:#2E5446;color:#FBF7EE;border-radius:16px;padding:18px 20px;margin-bottom:14px}
.top .lab{color:#D8C293}.top h1{font-family:'Reem Kufi',sans-serif;font-size:27px;line-height:1.4}
.top .one{margin-top:8px;padding-top:8px;border-top:1px solid #D8C29366;font-size:15.5px}
.sec h2{font-family:'Reem Kufi',sans-serif;font-size:22px;line-height:1.4;color:#2E5446}
.map{display:grid;grid-template-columns:1fr 150px 1fr;column-gap:26px;align-items:center;margin:8px 0 16px}
.core{grid-column:2;grid-row:1;background:#2E5446;color:#FBF7EE;border-radius:18px;padding:16px 12px;text-align:center;font-family:'Reem Kufi',sans-serif;font-size:18px;line-height:1.5}
.side{grid-row:1;display:flex;flex-direction:column;gap:9px;position:relative}
.side.r{grid-column:1;border-inline-end:2px solid #A8844A;padding-inline-end:14px}
.side.l{grid-column:3;border-inline-start:2px solid #A8844A;padding-inline-start:14px}
.side::after{content:"";position:absolute;top:50%;width:26px;height:2px;background:#A8844A}
.side.r::after{inset-inline-end:-28px}.side.l::after{inset-inline-start:-28px}
.leaf{display:block;position:relative;background:#F3F6F0;border:1px solid #A7BBA8;border-radius:12px;padding:7px 11px;break-inside:avoid}
.leaf::before{content:"";position:absolute;top:50%;width:14px;height:2px;background:#A8844A}
.side.r .leaf::before{inset-inline-end:-15px}.side.l .leaf::before{inset-inline-start:-15px}
.leaf b{display:block;color:#2E5446;font-size:14px;line-height:1.55}.leaf small{display:block;font-size:12px;line-height:1.6;color:#3B4943}
.no{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;border-radius:11px;background:#D8C293;color:#244437;font:700 12px/1 Alexandria,sans-serif;margin-inline-end:6px}
.st{margin-top:20px}
.way{display:flex;gap:8px;font-size:12px;line-height:1.55;color:#3B4943;border-top:2px solid #2E5446;padding-top:7px;margin-bottom:9px;break-inside:avoid;break-after:avoid}
.hd{display:flex;gap:11px;align-items:flex-start;break-inside:avoid;break-after:avoid}
.hd .big{flex:none;width:42px;height:42px;border-radius:13px;background:#2E5446;color:#D8C293;font:700 20px/42px Alexandria,sans-serif;text-align:center}
.hd h2{font-family:'Reem Kufi',sans-serif;font-size:22px;line-height:1.4;color:#2E5446}
.hd p{font-weight:600;font-size:15.5px;color:#1E2B26}
.vis{background:#F3F6F0;border-radius:14px;padding:10px 14px 12px;margin:10px 0;break-inside:avoid}
.root{width:fit-content;margin:0 auto;background:#2E5446;color:#FBF7EE;border-radius:10px;padding:5px 16px;font-weight:600;text-align:center}
.kids{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));margin-top:16px;position:relative}
.kids::before{content:"";position:absolute;top:-16px;inset-inline-start:50%;width:2px;height:9px;background:#A8844A}
.kid{position:relative;padding:9px 5px 0}
.kid::before{content:"";position:absolute;top:-8px;inset-inline:0;height:2px;background:#A8844A}
.kid:first-child::before{inset-inline-start:50%}.kid:last-child::before{inset-inline-end:50%}
.kid::after{content:"";position:absolute;top:-8px;inset-inline-start:calc(50% - 1px);width:2px;height:17px;background:#A8844A}
.box{background:#fff;border:1px solid #A7BBA8;border-radius:10px;padding:7px 10px;height:100%}
.kid .box{text-align:center}.box b{display:block;color:#2E5446;line-height:1.55}.box small{display:block;font-size:13px;line-height:1.6}
.many{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
.chain{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));gap:8px 24px;margin-top:10px}
.chain .box{position:relative}
.chain .box+.box::before{content:"\2190";position:absolute;inset-inline-start:-21px;top:50%;transform:translateY(-50%);color:#A8844A;font-weight:700}
@media not all and (max-width:640px){.chain.c3 .box:nth-child(3n+1)::before{display:none}}
.flw{display:grid;gap:7px;margin-top:10px}
.flw div{display:grid;grid-template-columns:1fr 26px 1fr;align-items:center}
.flw i{font-style:normal;text-align:center;color:#A8844A;font-weight:700}
.flw div>span{background:#fff;border:1px solid #A7BBA8;border-radius:10px;padding:6px 11px;height:100%}.flw div>span+i+span{background:#E4ECDF;font-weight:600;color:#244437}
.pts{columns:2;column-gap:18px;margin:8px 0}.pts.one{columns:1}.pts .tb{margin:0 0 9px;break-inside:avoid}
.pt{padding:1px 0 2px;border-inline-start:3px solid #A7BBA8;padding-inline-start:13px;margin:0 0 9px;break-inside:avoid}
.pt.k1{border-color:#2E5446}.pt.k2{border-color:#A8844A}
.pt h3{font-size:14px;line-height:1.55;color:#2E5446;font-weight:600}
.tag{display:inline-block;font:600 11px/1.7 Alexandria,sans-serif;border-radius:6px;padding:0 7px;margin-inline-end:7px;background:#E4ECDF;color:#244437;vertical-align:1px}
.k1 .tag{background:#2E5446;color:#FBF7EE}.k2 .tag{background:#FBF7EE;color:#7A5C2C;box-shadow:inset 0 0 0 1px #D8C293}
.pf{background:#FBF7EE;border-radius:10px;padding:6px 12px 7px;margin-top:7px;break-inside:avoid}
.pf p{font-family:Amiri,serif;font-weight:700;font-size:16.5px;line-height:1.75;color:#244437}.pf.hh p{font-size:16px;color:#2E5446}
.ref{font-family:Alexandria,sans-serif;font-size:10.5px;line-height:1.7;color:#7A5C2C}.pf .ref{display:block}
.say{margin-top:4px;padding-inline-start:10px;border-inline-start:2px solid #D8C293;color:#244437}
.how{margin-top:4px}.again{font-size:12.5px;color:#7A5C2C;margin-top:4px}.how b{color:#8A6A36}
.raw{margin:9px 0}.q{font-family:Amiri,serif;font-weight:700;font-size:18px;color:#244437}.h{font-family:Amiri,serif;font-weight:700;font-size:17px;color:#2E5446}.w{color:#2E5446;font-weight:700}.s{color:#A8844A}
.qb{background:#FBF7EE;border-radius:10px;padding:6px 12px;margin:7px 0;text-align:center;break-inside:avoid}.qb .qt{font-family:Amiri,serif;font-weight:700;font-size:18px;line-height:1.85;color:#244437}
.vb{display:grid;grid-template-columns:28px 1fr 1fr;align-items:center;gap:10px;background:#2E5446;border-radius:12px;padding:8px 14px;margin:16px 0 8px;break-inside:avoid;break-after:avoid}
.vb .v{font-family:Amiri,serif;font-weight:700;font-size:18px;line-height:1.7;color:#FBF7EE;text-align:center}
.vn{font:700 12px/26px Alexandria,sans-serif;color:#244437;background:#D8C293;border-radius:50%;width:26px;height:26px;text-align:center}
.tb{width:100%;border-collapse:collapse;margin:9px 0;font-size:12.5px;line-height:1.6}.tb tr{break-inside:avoid}.tb tr:first-child{break-after:avoid}
.tb th{background:#2E5446;color:#FBF7EE;font-weight:600;padding:6px 10px;text-align:start}
.tb td{border-bottom:1px solid #A7BBA8;padding:6px 10px;vertical-align:top}.tb td:first-child{font-weight:600;color:#2E5446}
.duo{columns:2;column-gap:12px;margin-top:9px}.duo>div{margin:0 0 9px}.duo:empty{display:none}
.tie,.asks,.tips,.wd{border-radius:12px;padding:7px 12px;margin:9px 0;break-inside:avoid}
.tie{border:1px dashed #A8844A}.tie a{display:block}.tie a b{color:#2E5446}
.asks{border:1px solid #A7BBA8}.asks p+p{margin-top:4px}.asks b{color:#2E5446}
.tips{background:#E4ECDF;font-size:12.5px}.wd{background:#F3F6F0;font-size:12.5px}.wd b{color:#2E5446}
.sum{background:#2E5446;color:#FBF7EE;border-radius:14px;padding:10px 16px 11px;margin:2px 0 0;break-inside:avoid}.sum .lab{color:#D8C293}
.card{border:1px solid #A7BBA8;border-radius:12px;padding:9px 14px;margin:10px 0}.card h3{font-size:15px;color:#2E5446}
.cols ul,.cols ol{columns:2;column-gap:34px}.qa{margin:6px 0}.qa li{margin:7px 0;break-inside:avoid}.qa b{color:#2E5446;display:block}
.all{margin:14px 0 0;padding:9px 14px;border:1px solid #2E5446;border-radius:12px;break-inside:avoid}
.uv{color:#8E3B32;border:1px solid #8E3B32;border-radius:10px;padding:6px 12px;margin:10px 0;font-size:13px}
.end{text-align:center;color:#2E5446;margin:20px 0 6px;font-size:13.5px}
@media screen{body{background:#F8FAF6;font-size:15px}.pt h3{font-size:16px}.tips,.wd,.tb{font-size:14px}.pf p{font-size:18px}.pf.hh p{font-size:17px}.ref{font-size:11.5px}main{max-width:820px;margin:0 auto;padding:20px 22px 48px}a:focus-visible{outline:3px solid #A8844A;outline-offset:2px;border-radius:8px}}
@media screen and (max-width:640px){body{font-size:16px;line-height:1.75}.pts,.duo,.cols ul,.cols ol{columns:1}.pt{margin-bottom:16px}.pts{margin-top:14px}main{padding:12px 14px 40px}
.map{display:block}.core{margin-bottom:12px}.side.r,.side.l{border-inline-end:0;border-inline-start:2px solid #A8844A;padding-inline:14px 0;padding-bottom:9px}.side::after{display:none}.side.r .leaf::before{inset-inline-start:-14px;inset-inline-end:auto}
.leaf{padding:9px 12px}.leaf b{font-size:15.5px}.leaf small,.way{font-size:13px}.way{gap:12px}
.kids{display:block;margin:0 12px 0 0;border-inline-start:2px solid #A8844A;padding:10px 14px 0 0}.kids::before{display:none}.kid{padding:0 0 8px}.kid::before{inset:19px auto auto auto;inset-inline-start:-14px!important;width:14px}.kid::after{display:none}.kid .box{text-align:start}
.many{grid-template-columns:1fr}.chain{display:block}.chain .box+.box{margin-top:22px}.chain .box+.box::before{content:"\2193";inset-inline-start:50%;top:-12px}
.box small{font-size:14.5px}.flw div{grid-template-columns:1fr}.flw i{transform:rotate(-90deg);line-height:1.3}.flw{gap:14px}
.vb{grid-template-columns:28px 1fr}.vb .v{text-align:start;grid-column:2}.vb .vn{grid-row:1/3}
.pt h3{font-size:16.5px}.pf p,.q,.qb .qt,.vb .v{font-size:20px}.pf.hh p,.h{font-size:19px}.ref{font-size:12.5px}.tag{font-size:12px}
.tb,.tips,.wd{font-size:15px}.tb,.tb tbody,.tb tr,.tb td{display:block}.tb tr:first-child{display:none}.tb tr{background:#fff;border:1px solid #A7BBA8;border-radius:10px;padding:6px 12px;margin:0 0 8px}.tb td{border:0;padding:3px 0}.tb td[data-h]::before{content:attr(data-h) ": ";color:#7A5C2C;font-weight:600}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}'''


def _table(tb: dict, sec: dict) -> str:
    """The guidebook's table. On a phone each row is a card, and each cell says its column."""
    heads = [esc(R.strip_marks(str(h))).replace('"', "&quot;") for h in tb.get("head") or []]
    doc = R.table(tb, sec)

    def row(m):
        k = iter(range(99))
        return "<tr>" + re.sub(r"<td", lambda _: (lambda i: f'<td data-h="{heads[i]}"' if i < len(heads) and heads[i] else "<td")(next(k)), m.group(1)) + "</tr>"
    return re.sub(r"<tr>((?:(?!</tr>).)*)</tr>", row, doc, flags=re.S)


def _visual(v: dict | None) -> str:
    if not v:
        return ""
    ns, root = v["nodes"], f'<p class="root">{saw(v["root"])}</p>' if v.get("root") else ""
    box = lambda n: f'<div class="box"><b>{saw(n["t"])}</b>{"".join(f"<small>{saw(s)}</small>" for s in n["sub"])}</div>'  # noqa: E731
    if v["kind"] == "flow":
        body = '<div class="flw">' + "".join(f'<div><span>{saw(n["t"])}</span><i>←</i><span>{saw("، ".join(n["sub"]))}</span></div>' for n in ns) + "</div>"
    elif v["kind"] == "steps":
        n = len(ns) if len(ns) <= 4 else 3
        body = f'<div class="chain{" c3" if n < len(ns) else ""}" style="--n:{n}">' + "".join(box(n) for n in ns) + "</div>"
    elif len(ns) <= 4 and root:
        body = f'<div class="kids" style="--n:{len(ns)}">' + "".join(f'<div class="kid">{box(n)}</div>' for n in ns) + "</div>"
    else:
        body = '<div class="many">' + "".join(box(n) for n in ns) + "</div>"
    return f'<div class="vis">{root}{body}</div>'


def _start(text: str, n: int = 5) -> str:
    ws = str(text or "").split()
    return " ".join(ws[:n]) + (" …" if len(ws) > n else "")


def _brief(sec: dict, seen: set) -> dict:
    """The section, where a proof that was already shown in full in this station is only named."""
    return {**sec, "ayat": [{**a, "text": _start(a.get("text"))} if ("q", i) in seen else a for i, a in enumerate(sec.get("ayat") or [], 1)],
            "ahadith": [{"text": _start(h.get("text")), "source": "سبق في هذه المحطة"} if ("h", i) in seen else h for i, h in enumerate(sec.get("ahadith") or [], 1)]}


def _marks(b: dict) -> set:
    return {("h" if k == "h" else "q", int(n)) for k, n in teach.MARK.findall(teach._words_of(b))}


def _point(p: dict, sec: dict, bs: list[dict], verses: dict, seen: set) -> str:
    if p.get("raw"):
        b, now = bs[p["raw"] - 1], _brief(sec, seen)
        seen |= _marks(b)
        return f'<div class="pt raw">{R.block(b, now, verses)}</div>'
    cls = {"حكم": " k1", "تعريف": " k1", "دليل": " k2", "خلاف": " k2"}.get(p.get("kind"), "")
    tag = f'<span class="tag">{esc(p["kind"])}</span>' if p.get("kind") else ""
    head = f'<h3>{tag}{saw(p["h"])}</h3>' if p.get("h") else ""
    body = f'<p>{"" if head else tag}{saw(p["p"])}</p>' if p.get("p") else ""
    proof = "".join(f'<div class="pf"><p>﴿{esc(a["text"])}﴾</p><span class="ref">{esc(R.ayah_ref(a))}</span></div>' for a in (sec["ayat"][i - 1] for i in p["ayat"] if ("q", i) not in seen))
    proof += "".join(f'<div class="pf hh"><p>«{saw(h["text"])}»</p><span class="ref">{saw(R.had_src(h))}</span></div>' for h in (sec["ahadith"][i - 1] for i in p["ahadith"] if ("h", i) not in seen))
    again = [f'﴿{esc(_start(sec["ayat"][i - 1]["text"]))}﴾' for i in p["ayat"] if ("q", i) in seen] + [f'«{saw(_start(sec["ahadith"][i - 1]["text"]))}»' for i in p["ahadith"] if ("h", i) in seen]
    proof += f'<p class="again">الدليل السابق: {"، ".join(again)}</p>' if again else ""
    seen |= {("q", i) for i in p["ayat"]} | {("h", i) for i in p["ahadith"]}
    how = f'<p class="how"><b>وجه الدلالة:</b> {saw(p["how"])}</p>' if p.get("how") else ""
    say = "".join(f'<p class="say">«{saw(q)}»</p>' for q in p.get("say") or [])
    return f'<div class="pt{cls}">{head}{body}{say}{proof}{how}</div>'


def _body(st: dict, sec: dict, verses: dict) -> str:
    """The points in order. A table or a verse stands where it stands in the guidebook."""
    bs = teach.blocks_of(sec)
    fixed = [i for i, b in enumerate(bs, 1) if "verse" in b or b.get("table")]
    out, run, seen = [], [], set()

    def close():
        if run:
            out.append(f'<div class="pts{" one" if len(run) == 1 else ""}">{"".join(run)}</div>')
            run.clear()

    def upto(n):
        while fixed and fixed[0] < n:
            b = bs[fixed.pop(0) - 1]
            tb = b.get("table")
            if tb and len(tb.get("head") or []) <= 2 and len(tb.get("rows") or []) <= 7:       # a small table stands between the points
                run.append(_table(tb, _brief(sec, seen)))
            else:
                close()
                out.append(_table(tb, _brief(sec, seen)) if tb else R.block(b, sec, verses))
            seen.update(_marks(b))
    for p in st["points"]:
        if p.get("from"):
            upto(min(p["from"]))
        run.append(_point(p, sec, bs, verses, seen))
    upto(10 ** 6)
    close()
    return "".join(out)


def _plain(t) -> str:
    """Letters only for the eye, but the hamza stays: «سما» is not «السماء»."""
    t = teach.HARAKAT.sub("", R.strip_marks(str(t or "")))
    return re.sub("[أإآٱ]", "ا", t).replace("ى", "ي").replace("ة", "ه").strip()


def _words(pack: dict, secs: list[dict]) -> tuple[list[list[dict]], list[dict]]:
    """Each hard word goes to the first station that uses it. -> (words of each station, words of no station)"""
    texts = [_plain(" ".join(teach._words_of(b) for b in teach.blocks_of(s))) for s in secs]
    # a table of meanings says its own words: they are not said a second time beside it
    told = {re.sub(r"^ال", "", _plain(r[0])) for s in secs for b in teach.blocks_of(s) if b.get("table")
            and any("معن" in str(h) for h in b["table"].get("head") or []) for r in b["table"].get("rows") or [] if r}
    per, rest = [[] for _ in secs], []
    for g in pack.get("glossary") or []:
        w = _plain(g.get("word")) if isinstance(g, dict) else ""
        if not w or not g.get("meaning"):
            continue
        bare = re.sub(r"^ال", "", w)
        if bare in told:
            continue
        # a whole word, with و ف ب ك ل ال before it; a longer word may also carry an ending (ها، هم، ات)
        rx = re.compile(rf"(?<!\w)[وف]?(?:[بك]?ال|لل|[بكل])?{re.escape(bare)}{r'\w{0,3}' if len(bare) > 3 else ''}(?!\w)")
        at = next((i for i, t in enumerate(texts) if rx.search(t)), None)
        (rest if at is None else per[at]).append(g)
    return per, rest


def _word_list(ws: list[dict]) -> str:
    return "".join(f"<p><b>{saw(g['word'])}:</b> {saw(g['meaning'])}</p>" for g in ws)


def page(p: dict) -> str:
    p = R.no_poem(p)
    secs, t = teach.sections(p), p["teach"]
    sts = t["stations"]
    verses = {int(v["n"]): v for v in p.get("matn") or [] if str(v.get("n", "")).isdigit()}
    rc, word = R.recap_of(p), R.lesson_word(p.get("lesson") or 1)
    name = lambda i: secs[i].get("heading") or f"المحطة {i + 1}"  # noqa: E731
    li = lambda xs: "".join(f"<li>{saw(x)}</li>" for x in xs)  # noqa: E731

    def leaf(i):
        v = (sts[i].get("visual") or {}).get("nodes") or []
        return f'<a class="leaf" href="#s{i + 1}"><b><span class="no">{i + 1}</span>{saw(name(i))}</b><small>{saw(" · ".join(n["t"] for n in v[:5]) or sts[i].get("idea"))}</small></a>'
    half = (len(secs) + 1) // 2
    B = [f'''<header class="top"><p class="lab">دليل التدريس · الدرس {esc(word)}</p><h1>{saw(p.get("title"))}</h1><p>{saw(p.get("subtitle"))}</p>
{f'<p class="one">{saw(rc["headline"])}</p>' if rc.get("headline") else ''}</header>
<section class="sec"><p class="lab">الدرس كله في نظرة</p><h2>خريطة الدرس</h2>
<div class="map"><p class="core">{saw(p.get("subtitle") or p.get("title"))}</p><div class="side r">{"".join(leaf(i) for i in range(half))}</div>
{f'<div class="side l">{"".join(leaf(i) for i in range(half, len(secs)))}</div>' if len(secs) > half else ''}</div></section>''']
    if p.get("teacher_timing"):
        B.append(f'<div class="tips"><p class="lab">توزيع الوقت</p><p>{saw(p["teacher_timing"])}</p></div>')
    odd = [v["n"] for v in verses.values() if v.get("verified") is False]
    if odd:
        B.append(f'<p class="uv">لم نجد البيت {"، ".join(map(str, odd))} في متن مطبوع؛ فليقابل على نسخة مطبوعة قبل الحفظ.</p>')
    per, rest = _words(p, secs)
    for i, (s, st) in enumerate(zip(secs, sts)):
        before = (f'<p>{saw(st["bridge"])}</p>' if st.get("bridge") else f'<a href="#s{i}"><b>قبلها:</b> {saw(sts[i - 1].get("idea") or name(i - 1))}</a>') if i else ""
        x = [f'<section class="st" id="s{i + 1}"><nav class="way">{before}</nav>',
             f'<div class="hd"><span class="big">{i + 1}</span><div><h2>{saw(name(i))}</h2>{f"<p>{saw(st["idea"])}</p>" if st.get("idea") else ""}</div></div>',
             _visual(st.get("visual")), _body(st, s, verses)]
        x.append('<div class="duo">')
        if per[i]:
            x.append(f'<div class="wd"><p class="lab">معاني الكلمات</p>{_word_list(per[i])}</div>')
        if st["links"]:
            x.append('<div class="tie"><p class="lab">اربط</p>' + "".join(f'<a href="#s{k["to"]}"><b><span class="no">{k["to"]}</span>{saw(name(k["to"] - 1))}:</b> {saw(k["why"])}</a>' for k in st["links"] if k["to"] <= len(secs)) + "</div>")
        if st["ask"]:
            x.append('<div class="asks"><p class="lab">اسأل</p>' + "".join(f'<p><b>{saw(q["q"])}</b> {saw(q["a"])}</p>' for q in st["ask"]) + "</div>")
        if st["tips"]:
            x.append(f'<div class="tips"><p class="lab">للمعلم</p><ul>{li(k["t"] for k in st["tips"])}</ul></div>')
        x.append("</div>")
        if st["recap"]:
            x.append(f'<div class="sum"><p class="lab">خلاصة المحطة</p><ul>{li(st["recap"])}</ul></div>')
        B.append("".join(x) + "</section>")
    # the quick review
    E = ['<section class="st sec"><p class="lab">آخر الدرس</p><h2>المراجعة السريعة</h2>']
    for title, xs in (("الأحكام", rc.get("rulings")), ("للحفظ", rc.get("remember")), ("فوائد أخرى", t.get("left"))):
        if xs:
            E.append(f'<div class="card cols"><h3>{title}</h3><ul>{li(xs)}</ul></div>')
    if rest:
        E.append(f'<div class="wd"><p class="lab">كلمات أخرى</p>{_word_list(rest)}</div>')
    qa = [q for q in p.get("questions") or [] if isinstance(q, dict) and q.get("q")] if not any(st["ask"] for st in sts) else []      # each station asks its own
    if qa:
        E.append('<div class="card cols"><h3>أسئلة المراجعة مع أجوبتها</h3><ol class="qa">' + "".join(f'<li><b>{saw(q["q"])}</b>{saw(q.get("a"))}</li>' for q in qa) + "</ol></div>")
    items = [it for xs in ((p.get("research") or {}).get("items") or {}).values() for it in xs or [] if isinstance(it, dict)]
    if items:
        where = lambda it: esc(it.get("book")) + (f"، ج{esc(it['part'])}" if it.get("part") else "") + (f"، ص{esc(it['page'])}" if it.get("page") else "")  # noqa: E731
        E.append('<div class="card"><h3>زيادات من كتب أهل العلم <span class="ref">(نصوصها في دليل الدرس)</span></h3><p>' + "؛ ".join(f'{saw(it.get("about") or it.get("author"))} <span class="ref">[{where(it)}]</span>' for it in items) + "</p></div>")
    if rc.get("stopped_at"):
        E.append(f'<div class="card"><p><b>وقفنا عند:</b> {saw(rc["stopped_at"])}</p></div>')
    c = teach.count(p)
    have = [f"{label} {a}" + (f" من {b}" if a < b else "") for label, (a, b) in (("الآيات", c["ayat"]), ("الأحاديث والآثار", c["ahadith"]), ("الجداول", c["tables"]), ("الأبيات", [len(verses)] * 2)) if b]
    if have:
        E.append(f'<p class="all"><b>ما في هذا الدليل من أدلة الدرس:</b> {"، ".join(have)}. والشرح الكامل كلمة كلمة في دليل الدرس.</p>')
    E.append(f'<p class="end">{R.CLOSING}</p></section>')
    line = f"{p.get('title') or ''} · الدرس {word}"
    css = CSS.replace("__TITLE__", line.replace('"', "'").replace("\\", ""))
    doc = f'''<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>دليل التدريس · {esc(line)}</title>
{R.pack_fonts.head()}<style>{css}</style></head><body><main>{"".join(B)}{"".join(E)}</main></body></html>'''
    return R._with_tashkil(doc, p)
