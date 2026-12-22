"""Helpers for AI replies, in pure Python with no outside packages, so the phone
(Pyodide, offline) runs the same code as the PC."""
import json
import re


def parse_json_obj(text: str) -> dict:
    """The biggest whole JSON object in an AI reply. Text before or after it (a note,
    code fences) is ignored, and a small object nested inside a broken one never wins."""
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

