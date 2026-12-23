"""Mark the words the speech model is not sure about, with real alternatives.

Whisper is often sure of a wrong word, so its own confidence is not enough.
Three checks, each grounded in the audio or in the mushaf:

1. "models"  - a second, different model (large-v3) listens to the same audio.
               Where the two disagree, the word is doubtful and the other
               model's words are the alternative.
2. "low"     - the main model itself gave the word a low probability.
3. "mushaf"  - the line is a recited ayah: a word that differs from the mushaf
               gets the exact mushaf word (Uthmani) as the alternative.

Each segment gets  seg["doubt"] = [{"i": token index in seg["text"].split(),
"w": word, "alts": [..], "why": [..], "ref": "2:255"?}].  Nothing here
changes the transcript text itself: the reader decides.
"""
from __future__ import annotations

import difflib
import re

HARAKAT = re.compile(r"[ؐ-ًؚ-ٰٟۖ-ۭـ]")
LOW_P = 0.45


def norm(w: str) -> str:
    """One word, spelling-tolerant: no tashkeel, one alif, ة=ه, ى=ي, no punctuation."""
    w = HARAKAT.sub("", w or "")
    w = re.sub("[إأآٱا]", "ا", w).replace("ى", "ي").replace("ة", "ه")
    w = w.replace("ء", "").replace("ؤ", "و").replace("ئ", "ي").replace("ۥ", "").replace("ۦ", "")
    return re.sub(r"[^\w]|_", "", w).lower()


def _clean(w: str) -> str:
    return re.sub(r"^[\s.,،؛;:!?؟«»\"']+|[\s.,،؛;:!?؟«»\"']+$", "", w or "")


def _add(seg: dict, i: int, word: str, alts: list[str], why: str, ref: str | None = None):
    lst = seg.setdefault("doubt", [])
    cur = next((d for d in lst if d["i"] == i), None)
    if cur is None:
        cur = {"i": i, "w": _clean(word), "alts": [], "why": []}
        lst.append(cur)
    for a in alts:
        a = _clean(a)
        if a and norm(a) != norm(cur["w"]) and a not in cur["alts"] and len(cur["alts"]) < 3:
            cur["alts"].append(a)
    if why not in cur["why"]:
        cur["why"].append(why)
    if ref:
        cur["ref"] = ref
    lst.sort(key=lambda d: d["i"])


def locate(segs: list[dict]) -> list[tuple[int, int]]:
    """Flat word index -> (segment index, token index). Segments carry their
    words in seg["_w"] (removed by finish())."""
    out = []
    for si, s in enumerate(segs):
        acc = ""
        for w in s.get("_w") or []:
            out.append((si, len(acc.split())))
            acc += w["word"]
    return out


def from_low_probability(segs: list[dict]):
    for s in segs:
        acc = ""
        for w in s.get("_w") or []:
            p = w.get("p")
            if p is not None and p < LOW_P and len(norm(w["word"])) > 1:
                _add(s, len(acc.split()), w["word"], [], "low")
            acc += w["word"]


def from_second_model(segs: list[dict], other_words: list[str], fix=None, known=None,
                      inserts: bool = True, deletes: bool = True) -> int:
    """Align the main words with the second model's words; mark each disagreement.
    `fix` turns one of the other model's words into the spelling a student should see.
    `known(word)` says if a word is a real word; with it, an alternative that is not a real
    word is not shown (a mis-hearing of the second model, not of the speaker)."""
    pos = locate(segs)
    main = [w for s in segs for w in (s.get("_w") or [])]
    if not main or not other_words:
        return 0
    a = [norm(w["word"]) for w in main]
    b = [norm(w) for w in other_words]
    spell = lambda w: (fix or _clean)(_clean(w))  # noqa: E731
    real = lambda ws: known is None or all(known(w) for w in ws)  # noqa: E731
    n = 0
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op == "equal":
            continue
        if i1 == i2:  # the second model heard extra words here: attach them to the word before
            if not inserts or i1 == 0 or j2 - j1 > 3 or not real(other_words[j1:j2]):
                continue  # a whole extra sentence is not a word doubt
            alt = " ".join(spell(w) for w in other_words[j1:j2])
            k = i1 - 1
            si, ti = pos[k]
            _add(segs[si], ti, main[k]["word"], [f'{_clean(main[k]["word"])} {alt}'], "models")
            n += 1
            continue
        if i2 - i1 > 4:  # a long run of difference: a missed or extra sentence, not a word doubt
            continue
        if j1 == j2:  # the second model heard nothing here
            if deletes:
                for k in range(i1, i2):
                    si, ti = pos[k]
                    _add(segs[si], ti, main[k]["word"], ["(—)"], "models")
                    n += 1
            continue
        if known is not None and i2 - i1 == j2 - j1:  # word for word
            for k, jj in zip(range(i1, i2), range(j1, j2)):
                if a[k] == b[jj] or not real([other_words[jj]]):
                    continue
                si, ti = pos[k]
                _add(segs[si], ti, main[k]["word"], [spell(other_words[jj])], "models")
                n += 1
            continue
        if known is not None and not real(other_words[j1:j2]):
            # spans of different length: give each word its closest real word in the span
            for k in range(i1, i2):
                best = max(range(j1, j2), key=lambda jj: difflib.SequenceMatcher(None, a[k], b[jj]).ratio())
                if (a[k] != b[best] and real([other_words[best]])
                        and difflib.SequenceMatcher(None, a[k], b[best]).ratio() >= 0.5):
                    si, ti = pos[k]
                    _add(segs[si], ti, main[k]["word"], [spell(other_words[best])], "models")
                    n += 1
            continue
        alt = " ".join(spell(w) for w in other_words[j1:j2]).strip()
        for k in range(i1, i2):
            si, ti = pos[k]
            _add(segs[si], ti, main[k]["word"], [alt] if alt else ["(—)"], "models")
            n += 1
    return n


def _mkey(w: str) -> str:
    """Spelling skeleton for the mushaf compare: the Uthmani script often drops a
    long alif (ٱلصَّٰدِقُونَ = الصادقون), so medial alifs are ignored."""
    k = norm(w)
    return k[:1] + k[1:].replace("ا", "") if k else ""


def from_mushaf(segs: list[dict]) -> int:
    """A line that recites Quran: words that differ from the mushaf get the exact mushaf word.
    A spoken line can run over several ayahs, so each candidate ayah is read with its neighbours."""
    try:
        import study
        book = study.mushaf()
        if not book:
            return 0
    except Exception:  # noqa: BLE001
        return 0
    n = 0
    for s in segs:
        toks = s["text"].split()
        if len(toks) < 4:
            continue
        a = [_mkey(t) for t in toks]
        best = None
        for su, ay in study._local_candidates(s["text"], limit=4):
            ex, refs = [], []
            for k in range(max(1, ay - 1), ay + 3):
                for t in (book.get(f"{su}:{k}") or "").split():
                    if _mkey(t):
                        ex.append(t)
                        refs.append(f"{su}:{k}")
            if not ex:
                continue
            sm = difflib.SequenceMatcher(None, a, [_mkey(t) for t in ex], autojunk=False)
            hit = sum(b.size for b in sm.get_matching_blocks())
            if hit >= 4 and (best is None or hit > best[0]):
                best = (hit, ex, refs, sm)
        if not best:
            continue
        hit, ex, refs, sm = best
        blocks = [b for b in sm.get_matching_blocks() if b.size]
        lo, hi = blocks[0].a, blocks[-1].a + blocks[-1].size
        if hit / max(1, hi - lo) < 0.6:  # too loose: this line is talk, not a recitation
            continue
        for op, i1, i2, j1, j2 in sm.get_opcodes():
            # inside the recited part, or the word just before/after it (often the last word of the ayah)
            if op != "replace" or i2 < lo or i1 > hi or (i2 - i1) > 3:
                continue
            same = (i2 - i1) == (j2 - j1)
            for k in range(i1, i2):
                # word for word when the spans match; else the mushaf word at the same place
                jj = j1 + (k - i1)
                if jj >= j2:
                    break
                alt = ex[jj] if (same or j2 - j1 > i2 - i1) else " ".join(ex[j1:j2])
                if difflib.SequenceMatcher(None, a[k], _mkey(alt)).ratio() >= 0.5:
                    _add(s, k, toks[k], [alt], "mushaf", refs[jj])
                    n += 1
    return n


def history(path=None) -> dict:
    """What you picked before, from transcripts/_fixes.jsonl: plain word -> how often you kept it,
    and which words you chose instead."""
    import collections
    import json
    if path is None:
        from config import TRANSCRIPT_CACHE
        path = TRANSCRIPT_CACHE / "_fixes.jsonl"
    out: dict[str, dict] = {}
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except OSError:
        return out
    for ln in lines:
        try:
            r = json.loads(ln)
        except ValueError:
            continue
        k = norm(r.get("heard", ""))
        if not k:
            continue
        h = out.setdefault(k, {"kept": 0, "picks": collections.Counter()})
        if r.get("kept"):
            h["kept"] += 1
        else:
            h["picks"][r.get("pick", "")] += 1
    return out


def learn(segs: list[dict], hist: dict) -> dict:
    """Use your earlier picks on a new transcript.
    - You chose another word for this word before: that word comes first, marked "you".
    - You kept this exact word twice or more, never changed it, and the mark is not from the mushaf:
      the mark goes (you said twice that the speech model heard it right).
    Marks from the mushaf are never removed. Returns {"first": n, "dropped": n}."""
    first = dropped = 0
    for s in segs:
        dl = s.get("doubt")
        if not dl:
            continue
        keep = []
        for d in dl:
            h = hist.get(norm(d.get("w", "")))
            if h:
                other = [(p, c) for p, c in h["picks"].most_common() if norm(p) != norm(d["w"])]
                if other:
                    p = other[0][0]
                    d["alts"] = ([p] + [a for a in d["alts"] if norm(a) != norm(p)])[:3]
                    d["you"] = p
                    if "you" not in d["why"]:
                        d["why"].append("you")
                    first += 1
                elif h["kept"] >= 2 and "mushaf" not in d["why"]:
                    dropped += 1
                    continue
            keep.append(d)
        if keep:
            s["doubt"] = keep
        else:
            del s["doubt"]
    return {"first": first, "dropped": dropped}


def rank(segs: list[dict], used: dict) -> int:
    """Say which marks matter most: d["top"] = True. `used` = word -> number of lessons that use it
    (learn.lesson_words). All marks stay; the page only draws the others more quietly.

    Measured 2026-12-22 on 2,977 marks of 8 re-heard lessons, with Whisper large-v3 as a third listener:
    a marked word that at most one other lesson uses was not confirmed 64% of the time, a common
    word 29%. A word that both checks doubt (the model itself and the second ear) was not confirmed 73%.
    Marks from the mushaf and words you changed before always come first."""
    if used.get("", 0) < 10:          # too few lessons to know which words are rare
        return sum(len(s.get("doubt") or []) for s in segs)
    n = 0
    for s in segs:
        for d in s.get("doubt") or []:
            why = d.get("why") or []
            d["top"] = bool("mushaf" in why or "you" in why or ("low" in why and "models" in why)
                            or used.get(norm(d.get("w", "")), 0) <= 2)     # this lesson and one more
            n += d["top"]
    return n


def finish(segs: list[dict], hist: dict | None = None) -> int:
    """Drop the internal word lists; return how many words are marked.
    With `hist` (from history()), your earlier picks are used first (see learn)."""
    if hist:
        learn(segs, hist)
    total = 0
    for s in segs:
        s.pop("_w", None)
        if s.get("doubt"):  # a disagreement only in spelling marks has nothing to offer: drop it
            s["doubt"] = [d for d in s["doubt"] if d["alts"] or d["why"] != ["models"]]
            if not s["doubt"]:
                del s["doubt"]
        total += len(s.get("doubt") or [])
    return total


def apply_fix(seg: dict, i: int, heard: str, pick: str) -> dict | None:
    """The student picked the right word for the marked word `i` of this line.
    Change the line, drop the mark, and shift later marks if the word count changed.
    `pick` may be the heard word itself ("it was right"), an alternative, or "(—)" (no word).
    Returns the removed mark, or None when the line no longer holds that word there."""
    toks = str(seg.get("text", "")).split(" ")
    if not (0 <= i < len(toks)) or norm(toks[i]) != norm(heard):
        return None
    dl = seg.get("doubt") or []
    mark = next((d for d in dl if d.get("i") == i), None)
    if mark is None:
        return None
    new = [] if pick.strip() in ("(—)", "—") else pick.split()
    if not new and len(toks) == 1:
        return None  # never empty a whole line
    toks[i:i + 1] = new or []
    seg["text"] = " ".join(toks)
    shift = len(new) - 1
    rest = []
    for d in dl:
        if d is mark:
            continue
        if d.get("i", -1) > i:
            d = {**d, "i": d["i"] + shift}
        rest.append(d)
    if rest:
        seg["doubt"] = rest
    else:
        seg.pop("doubt", None)
    return mark
