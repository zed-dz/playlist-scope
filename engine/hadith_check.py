"""Gradings for hadith outside al-Bukhari and Muslim, always with the book, the number and a link.

Nothing here is written by an AI and nothing is guessed:
  1. Dalail `study_hadith` says where the words stand in the four Sunan (book + hadith number).
  2. Shamela `get_hadith_by_number` gives that hadith's text, and the grading printed under it.
  3. The words of the lesson's hadith must be in that text, in order; else it is another
     hadith and its grading is not used (one number can hold several texts).
A grading is copied as printed. When scholars differ, every one of them is kept with its source.
No internet, or no match: nothing is added, and the lesson pack is still made.
"""
from __future__ import annotations

import difflib
import json
import re
import time

import httpx

import research
from config import DATA_DIR

GRADES = DATA_DIR / "hadith_grades.json"
SHAMELA = "https://shamela-mcp.themuhammadpersonal.workers.dev/mcp"
SUNAN = {1726: "سنن أبي داود", 1435: "سنن الترمذي", 829: "سنن النسائي", 1198: "سنن ابن ماجه"}
SAHIHAYN = re.compile(r"البخاري|مسلم|متفق")
EMPTY_DAYS = 30         # look again after this when nothing was found
BUDGET = 90             # seconds for one pack, all its hadith together
MIN_COVER = 0.85        # share of the lesson's words that must be in the printed text, in order
# al-Tirmidhi's own words after a hadith, printed in the text of his book:
# «هذا حديث حسن», or «حديث أبي هريرة حديث حسن صحيح» (then the narrator must be this hadith's).
_G = r"((?:(?:حسن|صحيح|غريب|ضعيف|منكر|جيد)(?: |$|(?=[^\w])))+)"
TIRMIDHI = re.compile(r"هذا حديث " + _G)
TIRMIDHI_OF = re.compile(r"(?<!\w)حديث ((?:[^\W\d_]+ ){1,4})حديث " + _G)
# where the hadith ends and the author of the book starts to speak (other chains, other
# hadith, sayings of the Companions): a match there is not a match with this hadith
COMMENT = re.compile(r"(?<!\w)(?:و?هذا حديث|و?في الباب|و?في الحديث قصه|قال ابو (?:عيسي|داود|عبد الرحمن)|و?قد روي|حديث (?:\w+ ){1,4}حديث)")
# words that speak about the hadith; they are not part of it
FRAME = re.compile(r"^(?:قال (?:رسول الله|النبي)|عن النبي)[^:]{0,40}:\s*")


class Offline(Exception):
    pass


def _words(text: str) -> list[str]:
    t = research.norm(FRAME.sub("", str(text or ""))).replace("صلي الله عليه وسلم", " ")
    return re.findall(r"[^\W\d_]+", t)


def key(text: str) -> str:
    return "".join(_words(text))[:60]


def cover(said: str, printed: str) -> float:
    """Share of the words of `said` found in `printed`, in the same order and near each other."""
    a, b = _words(said), _words(printed)
    if len(a) < 2 or not b:
        return 0.0
    best = 0.0
    span = len(a) * 2 + 6                      # so words scattered over a long story do not count
    for i in range(0, max(1, len(b) - len(a) + 1), max(1, len(a) // 2)):
        m = difflib.SequenceMatcher(None, a, b[i:i + span], autojunk=False)
        best = max(best, sum(x.size for x in m.get_matching_blocks()) / len(a))
    return best


def body(matn: str) -> str:
    """The hadith itself: from the opening quote mark, without what the book's author says after it."""
    t = research.norm(matn[matn.index("«"):] if "«" in matn else matn)
    m = COMMENT.search(t)
    return t[:m.start()] if m and m.start() > 10 else t


def same_hadith(said: str, printed: str) -> bool:
    """A short text must be there in full; a long one may differ in a word or two."""
    c = cover(said, body(printed))
    return c >= (1.0 if len(_words(said)) < 6 else MIN_COVER)


def _load() -> dict:
    try:
        d = json.loads(GRADES.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(d: dict) -> None:
    tmp = GRADES.with_suffix(".tmp")
    tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(GRADES)


def remember(text: str, gradings: list[dict], by: str = "auto") -> dict:
    d = _load()
    d[key(text)] = {"text": str(text).strip(), "gradings": gradings, "by": by, "at": time.time()}
    _save(d)
    return d[key(text)]


def known(text: str) -> dict | None:
    """The kept answer for this hadith. An empty answer is asked again after a month."""
    e = _load().get(key(text))
    if e and (e.get("gradings") or time.time() - e.get("at", 0) < EMPTY_DAYS * 86400):
        return e
    return None


def _shamela(book: int, number: int, timeout: float) -> dict:
    try:
        r = httpx.post(SHAMELA, json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": "get_hadith_by_number", "arguments": {"book_id": str(book), "hadith_number": str(number)}}},
            headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}, timeout=timeout)
        r.raise_for_status()
        t = r.text
        if "data:" in t[:200]:
            t = [ln[5:] for ln in t.splitlines() if ln.startswith("data:")][-1]
        return json.loads(json.loads(t)["result"]["content"][0]["text"])
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as e:
        raise Offline(str(e)[:120]) from e


def _tries(text: str) -> list[str]:
    """Search phrases: the start, the end, then short pieces (one other letter in a word
    of the lesson's wording is enough to hide a long phrase from the search)."""
    ws = str(FRAME.sub("", text or "")).split()
    out = [" ".join(ws[:10])]
    if len(ws) > 14:
        out.append(" ".join(ws[-10:]))
    if len(ws) > 5:
        out += [" ".join(ws[:4]), " ".join(ws[-5:]), " ".join(ws[len(ws) // 2 - 2:len(ws) // 2 + 2])]
    return [q[:100] for q in dict.fromkeys(out)]


def _places(phrase: str, timeout: float) -> list[tuple[int, int]]:
    """(book, hadith number) in the four Sunan where this phrase stands."""
    r = research.tool("study_hadith", {"text": phrase, "limit": 5,
                                       "collections": ["abu_dawud", "tirmidhi", "nasai", "ibn_majah"]}, timeout=timeout)
    if r is None:
        raise Offline("the library did not answer")
    out: list[tuple[int, int]] = []
    for w in (r.get("witnesses") or []) + (r.get("otherPlacements") or []):
        p = (w.get("bookId"), w.get("number"))
        if p[0] in SUNAN and isinstance(p[1], int) and p not in out:
            out.append(p)
    return out[:6]


def _is_part(said: str, matn: str) -> bool:
    """The lesson quoted only a part of a clearly longer hadith (its grading is for the whole)."""
    return len(_words(body(matn))) > 1.5 * len(_words(said)) + 2


def gradings_in(text: str, h: dict) -> list[dict]:
    """The gradings printed with one hadith of the Sunan, if it really is the lesson's hadith."""
    if not h.get("found") or not same_hadith(text, h.get("matn") or ""):
        return []
    c = h.get("citation") or {}
    try:
        book = SUNAN.get(int(h.get("book_id") or 0), "")
    except ValueError:
        book = ""
    base = {"book": book, "number": str(h.get("hadith_number") or ""), "url": c.get("url") or "",
            "place": f"{c.get('volume')}/{c.get('printed_page')}" if c.get("volume") else ""}
    if _is_part(text, h.get("matn") or ""):
        base["part"] = True
    out = []
    g = h.get("grading") or {}
    # Several gradings on one page cannot be tied to one hadith by code: leave them out.
    if g.get("grader") and g.get("verdict") and g.get("attribution") == "only_grading_on_page":
        out.append({"by": g["grader"], "verdict": str(g["verdict"]).strip(" .،"), **base})
    if book == SUNAN[1435]:
        page = research._HARAKAT.sub("", h.get("matn") or "")
        said = {" ".join(m.split()) for m in TIRMIDHI.findall(page)}
        chain = research.norm(page.split("«")[0])
        said |= {" ".join(v.split()) for who, v in TIRMIDHI_OF.findall(page) if research.norm(who).strip()[1:] in chain}
        if len(said) == 1:
            out.append({"by": "الترمذي", "verdict": said.pop(), **base})
    return out


def look_up(text: str, timeout: float = 20) -> list[dict]:
    """Every printed grading found for this hadith. Raises Offline when a library does not answer."""
    e = known(text)
    if e:
        return e["gradings"]
    if len(_words(text)) < 2:
        return []
    out: list[dict] = []
    seen, found = set(), False
    for phrase in _tries(text):
        for book, number in _places(phrase, timeout):
            if (book, number) in seen:
                continue
            seen.add((book, number))
            h = _shamela(book, number, timeout)
            found = found or bool(h.get("found") and same_hadith(text, h.get("matn") or ""))
            for g in gradings_in(text, h):
                if not any(all(g[k] == x[k] for k in ("by", "verdict", "book")) for x in out):
                    out.append(g)
        if found:
            break
    remember(text, out)
    return out


def level(verdict: str) -> str:
    """'good', 'weak' or 'other', from the first grading word. Used only to say that scholars differ."""
    v = research.norm(verdict)
    m = re.search(r"ضعيف|منكر|موضوع|باطل|شاذ|لا يصح|صحيح|حسن|جيد", v)
    if not m:
        return "other"
    if m.group() not in ("صحيح", "حسن", "جيد") or v.startswith(("ليس", "غير")):   # «ليس بصحيح» is a weak grading
        return "weak"
    return "other" if v.startswith("بعض") else "good"


def line(g: dict) -> str:
    """One cited grading, for example: الترمذي: حسن غريب (سنن الترمذي 2953، 5/202)"""
    where = " ".join(x for x in (g.get("book"), g.get("number")) if x)
    part = "؛ الحكم على حديث أطول فيه هذا اللفظ" if g.get("part") else ""
    return f"{g['by']}: {g['verdict']} ({'، '.join(x for x in (where, g.get('place')) if x)}{part})"


def apply(pack: dict, report: dict, note=lambda s: None, budget: float = BUDGET) -> None:
    """Put the gradings in the report, and al-Tirmidhi's own word beside the source in the pack
    (names of contemporary scholars stay out of the pack itself: they are in the report)."""
    end, offline = time.time() + budget, False
    done: dict[str, list] = {}
    grades = report["hadith_grades"] = []
    for sec in [pack.get("nazim_intro") or {}] + list(pack.get("sections") or []):
        for h in sec.get("ahadith") or []:
            text, src = str(h.get("text") or ""), str(h.get("source") or "")
            h.pop("grade", None)
            if not text or SAHIHAYN.search(src):
                continue
            k = key(text)
            if k not in done:
                e = known(text)
                if e:
                    done[k] = e["gradings"]
                elif offline or time.time() > end:
                    done[k] = []
                else:
                    note("البحث عن أحكام الأحاديث")
                    try:
                        done[k] = look_up(text, timeout=max(3, min(20, end - time.time())))
                    except Exception:  # noqa: BLE001  no internet, or an answer in another shape: go on without it
                        offline, done[k] = True, []
                if done[k]:
                    report["hadith"] = [x for x in report["hadith"] if f"يراجع: «{text[:50]}» —" not in x]  # from an earlier run
                    levels = {level(g["verdict"]) for g in done[k]} - {"other"}
                    grades.append({"text": text, "source": src, "gradings": done[k], "differ": len(levels) > 1,
                                   "by": (known(text) or {}).get("by", "auto")})
                    if "weak" in levels:
                        why = "اختلفت الأحكام على طرقه" if len(levels) > 1 else "ورد تضعيفه"
                        report["hadith"].append(f"{why}، يراجع: «{text[:50]}» — " + " · ".join(line(g) for g in done[k]))
            if done[k]:
                flag = f"حديث خارج الصحيحين بلا حكم، يراجع: «{text[:50]}»"
                report["hadith"] = [x for x in report["hadith"] if not x.startswith(flag)]
                own = next((g for g in done[k] if g["by"] == "الترمذي"), None)
                if own and not re.search(r"صحيح|حسن|ضعيف|غريب", src):
                    h["grade"] = f"قال الترمذي: {own['verdict']}"
    report.pop("hadith_offline", None)
    if offline:
        report["hadith_offline"] = True
