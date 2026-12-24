"""Everything a student does after the notes are made: review, tests, asking, linked lessons.

The app builds cards and tests from `light()`: a small copy of each note, without the
word-for-word text. Nothing here is written by an AI: a card's answer is always a sentence of the
notes, or a verse copied from the mushaf.
"""
from __future__ import annotations

import functools
import json
import math
import re
import threading
import time

import config
import study
from doubts import norm as _norm

norm = functools.lru_cache(200_000)(_norm)   # lessons repeat the same words: 4 times faster

REVIEW = config.DATA_DIR / "review.json"
LIGHT = config.DATA_DIR / "learn_notes.json"
LIGHT_V = 1     # raise it when light() changes
_lock = threading.Lock()
_bare_lock = threading.Lock()
_light: dict[str, tuple[float, dict]] = {}
_words_cache: dict[str, tuple[float, list]] = {}
_bare: dict[int, str] = {}
STOP = {norm(w) for w in """من في على الى إلى عن ما هل كيف لماذا متى أين هو هي هذا هذه ذلك التي الذي ثم أو و أن إن لا قال قول مع بين
كان كل عند بعد قبل the a an of in on to is are was what how why when which who does do and or for with from that this it""".split()}


def words(t: str) -> list[str]:
    return [w for w in (norm(x) for x in re.split(r"[^\w\u064B-\u0652\u0670]+", str(t or ""))) if len(w) > 1 and w not in STOP]


def _stem(w: str) -> str:
    """Enough for matching: drop the article and one joined letter."""
    m = re.match(r"^(?:[وفبكل]?ال|لل)(\w{3,})$", w)
    return m.group(1) if m else w


def _bag(t: str) -> set[str]:
    return {_stem(w) for w in words(t)}


def answer(question: str, d: dict) -> tuple[str, str, int | None]:
    """(sentences of the notes that answer a review question best, the words said there, their line)."""
    q = _bag(question)
    pool = [str(p) for part in (d.get("recap") or {}).get("parts") or [] for p in part.get("points") or []]
    pool += [str(x) for x in (d.get("key_points") or [])] + [str(x) for x in (d.get("benefits") or [])]
    pool += [f'{r.get("issue", "")}: {r.get("ruling", "")}' for r in d.get("rulings") or [] if isinstance(r, dict)]
    pool += [f'{t.get("term", "")}: {t.get("meaning", "")}' for t in d.get("terms") or [] if isinstance(t, dict)]

    def best(texts, k):
        out = []
        for i, t in enumerate(texts):
            b = _bag(t)
            hit = len(b & q)
            if hit and len(b - q) >= 2:   # a sentence that only repeats the question is no answer
                out.append((hit / math.sqrt(len(b) + 4), hit, i))
        return sorted(out, reverse=True)[:k]
    top = best(pool, 3)
    if not top or top[0][1] < 2:
        top = []
    picked, seen = [], []
    for s, hit, i in top:
        b = _bag(pool[i])
        if s < top[0][0] * 0.6 or any(len(b & o) > 0.7 * min(len(b), len(o)) for o in seen):
            continue
        seen.append(b)
        picked.append(re.sub(r"\s*\[[\d\s,–-]+\]", "", pool[i]).strip())
    lines = [ln for ln in d.get("lines") or [] if ln.get("text")]
    at = best([" ".join(x["text"] for x in lines[i:i + 5]) for i in range(0, len(lines), 3)], 1)
    if not at or at[0][1] < 2:
        return "\n".join(picked[:2]), "", None
    part = lines[at[0][2] * 3:at[0][2] * 3 + 5]
    return "\n".join(picked[:2]), " ".join(x["text"] for x in part), part[0].get("n")


def _only_here(surah: int, text: str) -> bool:
    """False when the same words are also in another surah: then "which surah?" is not a fair question."""
    with _bare_lock:
        if not _bare:
            by: dict[int, list] = {}
            for k, v in study.mushaf().items():
                if re.match(r"^\d+:\d+$", k):
                    by.setdefault(int(k.split(":")[0]), []).append(v)
            _bare.update({s: " ".join(norm(w) for w in " ".join(v).split()) for s, v in by.items()})
    t = " ".join(norm(w) for w in text.split() if norm(w))
    return len(t.split()) >= 5 and surah in _bare and not any(t in v for s, v in _bare.items() if s != surah)


def light(d: dict) -> dict:
    qs = []
    for q in d.get("questions") or []:
        q = q if isinstance(q, str) else (q.get("q") or q.get("question") or "")
        a, said, at = answer(q, d)
        if q and (a or said):
            qs.append({"q": q, "a": a, "said": said, "at": at})
    ev = []
    for e in d.get("evidence") or []:
        if e.get("type") == "quran" and e.get("verified") and e.get("exact") and e.get("surah"):
            text = re.sub(r"\s*﴿[^﴾]*﴾\s*$", "", str(e["exact"])).strip()
            ev.append({"type": "quran", "text": text, "surah": e["surah"], "from": e.get("ayah_from"), "to": e.get("ayah_to"),
                       "name": re.sub(r"^\s*سُورَةُ\s*", "", e.get("surah_name") or ""), "line": e.get("line_from"),
                       "point": e.get("point") or "", "only": _only_here(int(e["surah"]), text)})
        elif e.get("type") in ("hadith", "athar"):
            ev.append({"type": e["type"], "text": e.get("said") or "", "ref": e.get("source") or "", "line": e.get("line_from"),
                       "point": e.get("point") or ""})
    return {"id": d.get("video_id"), "title": d.get("title") or d.get("ai_title") or "", "topic": d.get("ai_title") or "",
            "series": d.get("series") or "", "lesson": d.get("lesson"), "made": d.get("made") or 0, "channel": d.get("channel") or "",
            "date": d.get("date") or "", "link": d.get("link") or "", "ui": d.get("ui") or "ar", "summary": d.get("summary") or "",
            "key_points": [str(x) for x in d.get("key_points") or []], "benefits": [str(x) for x in d.get("benefits") or []],
            "rulings": [r for r in d.get("rulings") or [] if isinstance(r, dict)],
            "terms": [{"term": t.get("term", ""), "meaning": t.get("meaning", "")} for t in d.get("terms") or [] if isinstance(t, dict)],
            "sections": [{"title": s.get("title", ""), "from": s.get("from"), "start": s.get("start")} for s in d.get("sections") or []],
            "questions": qs, "evidence": ev}


_seen_words: dict[str, tuple[float, frozenset]] = {}
_in_lessons: dict[str, int] = {}


def lesson_words() -> dict[str, int]:
    """How many of your lessons use each word. A word that no other lesson uses is the one most often
    heard wrong (see doubts.rank)."""
    global _in_lessons
    changed = False
    with _bare_lock:
        files = [p for p in config.TRANSCRIPT_CACHE.glob("*.json") if not p.name.startswith("_")]
        for p in files:
            try:
                mt = p.stat().st_mtime
                if (_seen_words.get(p.name) or (0,))[0] == mt:
                    continue
                text = " ".join(str(s.get("text") or "") for s in json.loads(p.read_text(encoding="utf-8")).get("segments") or [])
            except (OSError, ValueError, AttributeError):
                continue
            _seen_words[p.name] = (mt, frozenset(filter(None, map(norm, text.split()))))
            changed = True
        if changed or len(_seen_words) != len(files):
            for name in set(_seen_words) - {p.name for p in files}:
                del _seen_words[name]
            n: dict[str, int] = {}
            for _, ws in _seen_words.values():
                for w in ws:
                    n[w] = n.get(w, 0) + 1
            n[""] = len(_seen_words)      # how many lessons there are
            _in_lessons = n
        return _in_lessons


def _files():
    return [p for p in study.STUDY_DIR.glob("*.json") if not p.name.startswith("_")]


def all_light() -> list[dict]:
    """Small copies of all notes. Kept on disk too: working them out for 100 lessons takes 8 to 18 s."""
    if not _light:
        try:
            old = json.loads(LIGHT.read_text(encoding="utf-8"))
            if old.get("v") == LIGHT_V:
                _light.update({k: (v[0], v[1]) for k, v in old["notes"].items()})
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            pass
    out, new = [], False
    for p in _files():
        try:
            mt = p.stat().st_mtime
            hit = _light.get(p.name)
            if not hit or hit[0] != mt:
                hit = (mt, light(json.loads(p.read_text(encoding="utf-8"))))
                _light[p.name] = hit
                new = True
            if hit[1]["id"]:
                out.append(hit[1])
        except (OSError, ValueError, KeyError, TypeError):
            continue
    if new:
        with _lock:
            tmp = LIGHT.with_suffix(".tmp")
            tmp.write_text(json.dumps({"v": LIGHT_V, "notes": _light}, ensure_ascii=False), encoding="utf-8")
            tmp.replace(LIGHT)
    return sorted(out, key=lambda r: (r["series"] or "\uffff", r["lesson"] or 1e9, r["made"]))


# ------------------------------------------------------------ ask your notes: find the lines
def _chunks(p) -> list:
    mt = p.stat().st_mtime
    hit = _words_cache.get(p.name)
    if hit and hit[0] == mt:
        return hit[1]
    d = json.loads(p.read_text(encoding="utf-8"))
    base = {"id": d.get("video_id"), "title": d.get("title") or d.get("ai_title") or "", "lesson": d.get("lesson"), "series": d.get("series") or ""}
    lines, out = [ln for ln in d.get("lines") or [] if ln.get("text")], []
    for i in range(0, len(lines), 5):     # 7 lines, 2 shared with the next one
        part = lines[i:i + 7]
        # what comes next: a teacher often gives the second view of a question some lines later
        more = " ".join(x["text"] for x in lines[i + 7:i + 17])
        out.append((base, part[0].get("n"), part[0].get("start"), " ".join(x["text"] for x in part), "said", more))
    for x in (d.get("key_points") or []) + (d.get("benefits") or []):
        out.append((base, None, None, str(x), "notes", ""))
    for r in d.get("rulings") or []:
        if isinstance(r, dict):
            out.append((base, None, None, f'{r.get("issue", "")}: {r.get("ruling", "")} ({r.get("evidence", "")})', "notes", ""))
    out = [(b, n, s, t, k, [_stem(w) for w in words(t)], m) for b, n, s, t, k, m in out]
    _words_cache[p.name] = (mt, out)
    return out


def warm() -> None:
    """Read all lessons for the search while the student is still on the Study page."""
    def go():
        lesson_words()
        for p in _files():
            try:
                _chunks(p)
            except (OSError, ValueError, KeyError, TypeError):
                pass
    if not _words_cache:
        threading.Thread(target=go, daemon=True, name="learn-warm").start()


def passages(q: str, ids: set | None = None, k: int = 14) -> list[dict]:
    """BM25 over every line said and every point of the notes."""
    want = list(dict.fromkeys(_stem(w) for w in words(q)))
    if not want:
        return []
    chunks = [c for p in _files() for c in _chunks(p) if not ids or c[0]["id"] in ids]
    if not chunks:
        return []
    avg = sum(len(c[5]) for c in chunks) / len(chunks) or 1
    df = {w: sum(1 for c in chunks if w in c[5]) for w in want}
    scored = []
    for c in chunks:
        s = 0.0
        for w in want:
            tf = c[5].count(w)
            if tf:
                s += math.log(1 + (len(chunks) - df[w] + .5) / (df[w] + .5)) * tf * 2.2 / (tf + 1.2 * (.25 + .75 * len(c[5]) / avg))
        if s:
            scored.append((s, c))
    scored.sort(key=lambda x: -x[0])
    out, per = [], {}
    for s, (b, n, start, t, kind, _, more) in scored:
        if per.get(b["id"], 0) >= 4:      # more than one lesson should speak
            continue
        per[b["id"]] = per.get(b["id"], 0) + 1
        out.append({**b, "line": n, "start": start, "text": t, "more": more, "kind": kind, "score": round(s, 2)})
        if len(out) >= k:
            break
    return out


# ------------------------------------------------------------ progress, shared by the PC and the phone
def load_review() -> dict:
    try:
        d = json.loads(REVIEW.read_text(encoding="utf-8"))
        return {"cards": d.get("cards") or {}, "days": d.get("days") or {}, "marks": d.get("marks") or {}, "missed": d.get("missed") or {},
                "places": d.get("places") or {}, "asks": d.get("asks") or {}}
    except (OSError, ValueError):
        return {"cards": {}, "days": {}, "marks": {}, "missed": {}, "places": {}, "asks": {}}


def merge(a: dict, b: dict) -> dict:
    """Both devices keep working offline. For each card (mark, missed question) the newest one wins;
    for each day the larger count wins."""
    out = {k: dict(a.get(k) or {}) for k in ("cards", "days", "marks", "missed", "places", "asks")}
    for part in ("cards", "marks", "missed", "places", "asks"):
        for i, v in (b.get(part) or {}).items():
            if isinstance(v, dict) and float(v.get("at") or 0) >= float((out[part].get(i) or {}).get("at") or 0):
                out[part][str(i)[:200]] = v
    for day, n in (b.get("days") or {}).items():
        if re.match(r"^\d{4}-\d\d-\d\d$", str(day)) and isinstance(n, (int, float)):
            out["days"][day] = max(int(n), int(out["days"].get(day) or 0))
    return out


def save_review(new: dict) -> dict:
    with _lock:
        out = merge(load_review(), new)
        tmp = REVIEW.with_suffix(".tmp")
        tmp.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        tmp.replace(REVIEW)
        return out


def place(d: dict) -> dict:
    """Where the student is in a lesson: the part, the line and the second of the sound."""
    vid = str(d["id"])[:120]
    old = load_review()["places"].get(vid) or {}
    num = lambda k, top: max(0, min(top, float(d[k]))) if d.get(k) is not None else old.get(k)  # noqa: E731
    p = {"at": time.time() * 1000, "id": vid, "part": str(d.get("part") or "")[:12], "line": int(num("line", 1e6) or 0),
         "sec": num("sec", 1e6), "pct": num("pct", 1), "title": str(d.get("title") or old.get("title") or "")[:300]}
    save_review({"places": {vid: p}})
    return p


def mark(video_id: str, line: int, text: str, title: str = "", off: bool = False) -> dict:
    """Save (or un-save) one line of a lesson."""
    key = f"{video_id}:{line}"
    save_review({"marks": {key: {"at": time.time() * 1000, "id": video_id, "line": line, "text": text[:1500], "title": title[:300], "off": off}}})
    return {"ok": True, "saved": not off}
