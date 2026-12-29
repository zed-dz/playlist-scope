"""Helpers for AI replies, in pure Python with no outside packages, so the phone
(Pyodide, offline) runs the same code as the PC."""
import json
import re
import unicodedata


def parse_json_obj(text: str) -> dict:
    """The biggest whole JSON object in an AI reply. Text before or after it (a note,
    code fences) is ignored, and a small object nested inside a broken one never wins."""
    # a slip the AI makes in long answers: {"word": "x", its meaning} with the name "meaning" left out
    text = re.sub(r'("word"\s*:\s*"[^"]*"\s*,\s*)([^"{}\[\]\s][^"{}\[\]]*?)"?\s*\}', r'\1"meaning": "\2"}', text)
    dec = json.JSONDecoder()
    best, best_len = None, 0
    start = text.find("{")
    while start != -1:
        for cand in (text[start:], re.sub(r",\s*([}\]])", r"\1", text[start:])):
            try:
                obj, end = dec.raw_decode(cand)
            except ValueError:
                continue
            if isinstance(obj, dict) and end > best_len:
                best, best_len = obj, end
            break
        start = text.find("{", start + 1)
    if best is None:
        raise ValueError("the AI did not return JSON")
    return best


_HARAKAT = re.compile(r"[\u064B-\u0652\u0670\u0653-\u0655\u0640]")


def clean_tashkil(items) -> list[dict]:
    """Tashkil the AI gave for hard words only: [{word, with}]. Kept only when the letters
    are exactly the word's letters (the harakat may differ, nothing else), longest first."""
    out, seen = [], set()
    for it in items or []:
        if not isinstance(it, dict):
            continue
        w, v = str(it.get("word") or "").strip(), str(it.get("with") or "").strip()
        base = _HARAKAT.sub("", w)
        if not base or not v or _HARAKAT.sub("", v) != base or v == base or base in seen:
            continue
        if not re.fullmatch(r"[\u0621-\u064A\s]+", base):
            continue
        # a short single word can be read two ways (أبي هريرة / أُبَيّ بن كعب, أم سَلَمة / بني سَلِمة):
        # it is used only inside a phrase; a lone word must be long and rare (الدارقطني)
        if " " not in base and len(base) < 6:
            continue
        seen.add(base)
        out.append({"word": base, "with": v})
    return sorted(out, key=lambda x: -len(x["word"]))


def apply_tashkil(html: str, items: list[dict]) -> str:
    """Put the harakat on the hard words, in the text of an HTML string only (never inside
    a tag or attribute). A word is matched whole, with or without و/ف/ب/ل/ك before it."""
    if not items or not html:
        return html
    pats = [(re.compile(r"(?<![\u0621-\u064A\u064B-\u0652])((?:[وفبلك]|وال|بال|فال|لل)?)" + re.escape(it["word"]) +
                        r"(?![\u0621-\u064A\u064B-\u0652])"), it["with"]) for it in items]
    parts = re.split(r"(<[^>]*>)", html)
    skip = None  # never inside <script>/<style>, nor in the mushaf text (class q / ayah)
    for i, part in enumerate(parts):
        if part.startswith("<"):
            low = part.lower()
            if skip is None and re.match(r"<(script|style)\b", low):
                skip = re.match(r"<(script|style)", low).group(1)
            elif skip and low.startswith("</" + skip):
                skip = None
            continue
        if not part or skip:
            continue
        for rx, v in pats:
            part = rx.sub(lambda m: m.group(1) + v, part)
        parts[i] = part
    return "".join(parts)


# ------------------------------------------------------------ names of saved files
# "<series> - الدرس 3 - <what it is about> - شرائح.pdf": the name says what is inside.
# The same rule in JavaScript: src/lib/names.js fileName(). Keep both the same.
_KIND = {"notes": ("مذكرة الدرس", "Notes"), "slides": ("شرائح", "Slides"), "guide": ("دليل الدرس", "Guidebook"), "teach": ("دليل التدريس", "Teaching guide"),
         "report": ("تقرير المراجعة", "Check report"), "series": ("فهرس السلسلة", "Series")}
_MARKS = "\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0300-\u036f"
_SPLIT = re.compile(rf"(?:[^\w{_MARKS}]|_)+")
_AR = re.compile(r"[\u0600-\u06FF]")


def _bare(w: str) -> str:
    w = re.sub(r"[\u064B-\u065F\u0670\u0640\u0300-\u036f]", "", unicodedata.normalize("NFKD", w))
    return re.sub("[أإآٱ]", "ا", w).replace("ى", "ي").replace("ة", "ه").lower()


def _stem(b: str) -> str:
    return re.sub(r"^و?(ال|لل)", "", b) if len(b) > 4 else b


def _words(s: str) -> list[str]:
    return [w for w in _SPLIT.split(str(s or "")) if w]


def _keys(s: str) -> set[str]:
    return {k for w in _words(s) for k in (_bare(w), _stem(_bare(w)))}


_PLAIN = _keys("شرح المجلس الدرس التعليق على في من عن رسالة الشيخ للعلامة رقم الجزء تفسير ابن lesson part episode class session ep the of on no")
_NUMBER = _keys("الأول الأولى الثاني الثانية الثالث الثالثة الرابع الخامس السادس السابع الثامن التاسع العاشر الحادي عشر العشرون والعشرون الثلاثون")


def _parts(text: str, drop: set[str]) -> list[str]:
    def is_num(w):
        return all(re.fullmatch(r"[\d٠-٩]+", x) or _bare(x) in _NUMBER for x in _words(w))

    def dull(w):
        return is_num(w) or all((b := _bare(x)) in drop or _stem(b) in drop or re.sub("^و", "", b) in drop for x in _words(w))
    t = re.sub(r"\.(m4a|mp3|ogg|opus|wav|mp4|pdf)$", "", str(text or ""), flags=re.I).replace("_", " ")
    t = re.sub(r"(^|\s)(لل|ال)(شيخ|علام[ةه]|علَّامة)\s[^:/()\[\]،|]*", " ", t)
    out = []
    for seg in re.split(r"\s[-–—|]\s|[:/()\[\]،]", t):
        ws = [w for w in seg.split() if _words(w)]
        if not ws or all(map(dull, ws)):
            continue
        a, b = 0, len(ws)                   # only the two ends are cut, never the middle
        while dull(ws[a]):
            a += 1
        while dull(ws[b - 1]):
            b -= 1
        while b < len(ws) and is_num(ws[b]):
            b += 1
        out.append(re.sub(r"^[^\w«\"﴿]+|[\s.,،؛]+$", "", " ".join(ws[a:b])))
    return list(dict.fromkeys(x for x in out if x))


def _tidy(s) -> str:
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f\u200e\u200f\u202a-\u202e]+', " ", str(s or ""))
    return re.sub(r"^[\s.-]+|[\s.-]+$", "", re.sub(r"\s+", " ", s))


def file_name(row: dict, kind: str, ext: str = "") -> str:
    """row: {series, lesson, topic, title}. kind: a key of _KIND, or your own words."""
    series, topic, title, lesson = (row.get("series") or "", row.get("topic") or "", row.get("title") or "", row.get("lesson"))
    topic, title = (re.sub(r"(?i)\.(pdf|docx?|pptx?|epub|txt|md|html?|jpe?g|png|webp|heic|mp3|m4a|m4b|aac|wav|ogg|opus|flac|mp4|mkv|webm|mov|3gp)$", "", x) for x in (topic, title))      # "book.txt" makes "book - Notes.pdf"
    ar = bool(_AR.search(series + topic + title))
    about = topic or title
    if series:
        drop, about = _PLAIN | _keys(series), ""
        for t in (topic, title):
            p = _parts(t, drop)
            if p:
                about = ("، " if _AR.search(p[0]) else ", ").join(p)
                break
    num = f"{'الدرس' if ar else 'Lesson'} {lesson}" if lesson and series else ""
    head = " - ".join(dict.fromkeys(x for x in (_tidy(series), num, _tidy(about)) if x)) or ("درس" if ar else "Lesson")
    k = _KIND.get(kind)
    tail = (f" - {k[0 if ar else 1] if k else _tidy(kind)}" if kind else "") + (f".{ext}" if ext else "")
    while len((head + tail).encode("utf-8")) > 200:
        cut = head[:-1] if " " not in head else head[:head.rindex(" ")]      # whole words only
        head = re.sub(r"[\s.،-]+$", "", cut)
    return head + tail
