"""Our own research next to a lesson on a Sharia topic (بحث إضافي).

The notes say what the speaker said. For a lesson on a ruling or a creed question
this module adds what the classical books say about the same مسائل:

  * الإجماع        – a book that reports consensus on the issue
  * قول الجمهور     – a book that names the majority view
  * فوائد نحوية     – grammar notes on the cited ayat, from the i'rab books
  * فوائد تفسيرية   – tafsir of the cited ayat, from the tafsir books
  * فوائد وآثار     – benefits and reports of the Salaf from well-known books

Nothing here is written by the AI. The AI only plans the searches and then picks
sentences from real book pages; code then checks that every picked sentence is
really on that page (same words, harakat ignored) and keeps only those. Each item
carries its book, author, death year and a link to the page.

Source: the Dalail library (Shamela books), public MCP over HTTP. Its terms ask
for light use and credit to the book and to the platform: every call is cached on
disk, there is a small pause between calls, and the page shows both credits.
Only books on the list below are used: classical Sunni works (author died before
1300 AH), so no contemporary names reach a lesson pack.
"""
from __future__ import annotations

import hashlib
import json
import re
import time
from pathlib import Path

import httpx

import llm
from config import DATA_DIR

DALAIL = "https://mcp.dalail.ai/mcp"
CACHE = DATA_DIR / "research" / "_cache"
CACHE.mkdir(parents=True, exist_ok=True)
CACHE_DAYS = 60
PAUSE = 0.35          # seconds between calls (light use)
VERSION = 2  # 2: no caps on masail, topics or items per kind

# book id (Shamela) -> group. Several editions of one book may be listed.
IJMA = {12445: "ijma", 151100: "ijma", 12446: "ijma", 13624: "ijma", 21113: "ijma"}
FIQH = {8463: "fiqh", 21739: "fiqh", 2186: "fiqh", 1722: "fiqh", 236: "fiqh", 1719: "fiqh", 1711: "hadith",
        1673: "hadith"}
AQIDA = {37437: "aqida", 37435: "aqida", 9200: "aqida", 13035: "aqida", 7289: "aqida"}
TAFSIR = {7798: "tafsir", 43: "tafsir", 8473: "tafsir", 1503: "tafsir", 23604: "tafsir", 1509: "tafsir",
          41: "tafsir", 12217: "tafsir", 8658: "tafsir"}
NAHW = {9057: "nahw", 22928: "nahw", 23587: "nahw", 6972: "nahw"}
FAWAID = {4268: "fawaid", 10443: "fawaid", 949: "fawaid", 8370: "fawaid", 199: "fawaid", 21713: "fawaid",
          197: "fawaid", 12003: "fawaid", 145410: "fawaid", 6832: "fawaid", 212: "fawaid", 1152: "fawaid",
          1151: "fawaid", 1144: "fawaid"}
ALLOWED = {**IJMA, **FIQH, **AQIDA, **TAFSIR, **NAHW, **FAWAID}
# Authors on these books, as Dalail spells them (a second check next to the id list).
AUTHOR_OK = re.compile(r"ابن المنذر|ابن حزم|ابن القطان|ابن قدامة|ابن رشد|النووي|ابن عبد البر|ابن حجر|"
                       r"اللالكائي|الآجري|ابن تيمية|الطبري|ابن كثير|البغوي|ابن أبي حاتم|السمين|العكبري|"
                       r"النحاس|ابن هشام|ابن رجب|ابن القيم|ابن قيم")

CATS = ("ijma", "jumhur", "nahw", "tafsir", "fawaid")
CAT_AR = {"ijma": "الإجماع", "jumhur": "قول الجمهور", "nahw": "فوائد نحوية", "tafsir": "فوائد تفسيرية",
          "fawaid": "فوائد قيمة وآثار"}
IJMA_WORDS = re.compile(r"اجمع|اجماع|اتفق|لا خلاف|لا نعلم خلاف|بلا خلاف|لم يختلف")
LOCAL_ONLY = re.compile(r"اصحابنا|عندنا|في المذهب|من المذهب|في مذهبنا|اهل المذهب")
CAT_GROUPS = {"ijma": {"ijma", "fiqh", "aqida", "hadith"}, "jumhur": {"ijma", "fiqh", "aqida", "hadith"},
              "nahw": {"nahw"}, "tafsir": {"tafsir"},
              "fawaid": {"ijma", "fiqh", "aqida", "hadith", "tafsir", "nahw", "fawaid"}}
JUMHUR_WORDS = re.compile(r"جمهور|اكثر اهل العلم|اكثر العلماء|عامه اهل العلم|عامه العلماء|اكثر الفقهاء")


# ------------------------------------------------------------ text helpers
_HARAKAT = re.compile(r"[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]")


def norm_map(s: str) -> tuple[str, list[int]]:
    """Normalized text (no harakat, one alef, ى=ي, ة=ه, no hamza seats, punctuation = space)
    and, for every normalized char, its index in the original string."""
    out, idx = [], []
    prev_space = True
    for i, ch in enumerate(s or ""):
        if _HARAKAT.match(ch):
            continue
        if ch in "إأآٱ":
            ch = "ا"
        elif ch == "ى":
            ch = "ي"
        elif ch == "ة":
            ch = "ه"
        elif ch == "ؤ":
            ch = "و"
        elif ch == "ئ":
            ch = "ي"
        elif ch == "ء":
            continue
        if not (ch.isalnum() or ch == "_") or ch == "_":
            if prev_space:
                continue
            ch, prev_space = " ", True
        else:
            prev_space = False
        out.append(ch)
        idx.append(i)
    while out and out[-1] == " ":
        out.pop()
        idx.pop()
    return "".join(out), idx


def norm(s: str) -> str:
    return norm_map(s)[0]


def locate(quote: str, text: str) -> str | None:
    """The sentence as printed on the page (with its harakat) if `quote` is really there,
    word for word (harakat and hamza seats ignored). A short slip of the AI (one or two
    words) is allowed only if 90% of the quote is one unbroken run of the page text."""
    nq, nt = norm(quote).strip(), None
    if len(nq) < 12:
        return None
    nt, idx = norm_map(text)
    pos = nt.find(nq)
    if pos < 0:
        import difflib
        m = difflib.SequenceMatcher(None, nt, nq, autojunk=False).find_longest_match(0, len(nt), 0, len(nq))
        if m.size < max(30, int(0.9 * len(nq))):
            return None
        pos, nq = m.a, nt[m.a:m.a + m.size]
    a, b = idx[pos], idx[pos + len(nq) - 1] + 1
    while a > 0 and not text[a - 1].isspace() and text[a - 1] not in "«(\"﴿[":  # start of the word
        a -= 1
    while b < len(text) and (_HARAKAT.match(text[b]) or not text[b].isspace()) and text[b] not in "»)\"﴾],.،؛:":
        b += 1
    return text[a:b].strip()


# ------------------------------------------------------------ the library
def _cache_file(name: str, args: dict) -> Path:
    h = hashlib.sha1(json.dumps([name, args], ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:20]
    return CACHE / f"{name}-{h}.json"


_last_call = [0.0]


def tool(name: str, args: dict, timeout: float = 60) -> dict | None:
    """Call one Dalail tool. Cached on disk; None when the library does not answer."""
    f = _cache_file(name, args)
    try:
        if time.time() - f.stat().st_mtime < CACHE_DAYS * 86400:
            return json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    wait = PAUSE - (time.time() - _last_call[0])
    if wait > 0:
        time.sleep(wait)
    _last_call[0] = time.time()
    try:
        r = httpx.post(DALAIL, json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                     "params": {"name": name, "arguments": args}},
                       headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream"},
                       timeout=timeout)
        t = r.text
        if "data:" in t:
            t = [ln[5:] for ln in t.splitlines() if ln.startswith("data:")][-1]
        res = json.loads(t).get("result") or {}
        out = res.get("structuredContent")
        if out is None:
            txt = ((res.get("content") or [{}])[0] or {}).get("text") or ""
            try:
                out = json.loads(txt)
            except ValueError:
                out = {"text": txt}
    except (httpx.HTTPError, ValueError, KeyError, IndexError):
        return None
    try:
        f.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass
    return out


def _ok_book(hit: dict) -> bool:
    bid = int(hit.get("bookId") or 0)
    death = hit.get("death")
    if death is not None and isinstance(death, (int, float)) and death >= 1300:
        return False
    return bid in ALLOWED and bool(AUTHOR_OK.search(hit.get("author") or ""))


def search(query: str, books: dict, limit: int = 8, mode: str = "words") -> list[dict]:
    q = norm(query)[:110]
    if len(q) < 2:
        return []
    r = tool("search_text", {"query": q, "book_ids": list(books)[:50], "mode": mode, "limit": limit})
    return [h for h in ((r or {}).get("hits") or []) if _ok_book(h)]


def page(book_id: int, page_id: int) -> dict | None:
    r = tool("get_page", {"book_id": int(book_id), "page_id": int(page_id)})
    p = (r or {}).get("page")
    return p if p and p.get("text") else None


def _clip(text: str, around: str, size: int = 3200) -> str:
    """The part of a long page around the search term, centred on a consensus or
    majority sentence near it when there is one (pages can be 6000+ chars)."""
    text = re.sub(r"\r", "\n", text or "")
    if len(text) <= size:
        return text
    nt, idx = norm_map(text)
    pos = -1
    for w in norm(around).split():
        if len(w) > 2:
            pos = nt.find(w)
            if pos >= 0:
                break
    marks = [m.start() for m in IJMA_WORDS.finditer(nt)] + [m.start() for m in JUMHUR_WORDS.finditer(nt)]
    if marks:
        ref = pos if pos >= 0 else 0
        best = min(marks, key=lambda x: abs(x - ref))
        if pos < 0 or abs(best - pos) < 1800:
            pos = best
    c = idx[pos] if pos >= 0 else 0
    a = max(0, c - size // 2)
    return text[a:a + size]


# ------------------------------------------------------------ the AI steps
PLAN_SYSTEM = """أنت باحث شرعي. تقرأ ملخص درس، وتحدد المسائل الشرعية فيه، وتقترح كلمات بحث قصيرة في كتب الفقه والعقيدة.
لا تكتب أحكامًا ولا أقوالًا من عندك. أعد JSON فقط."""

PLAN_SCHEMA = """أعد كائن JSON بهذا الشكل:
{
 "shari": true,
 "masail": [{"issue": "المسألة في جملة قصيرة", "kind": "fiqh|aqida", "search": ["كلمتان أو ثلاث للبحث", "صيغة ثانية"]}],
 "topics": ["موضوع عام في كلمتين يصلح للبحث عن فوائد وآثار"]
}
- shari: هل الدرس في علم شرعي (فقه، عقيدة، تفسير، حديث، آداب شرعية)؟ إن لم يكن فأعد false والقوائم فارغة.
- masail: كل المسائل المحددة التي تكلم فيها الشيخ (حكم أو اعتقاد)، لا عناوين عامة.
- search: كلمات بحث بالعربية بلا تشكيل، من كلمتين إلى أربع، كما تكتب في كتب الفقهاء (مثال: "الصلاة على النبي التشهد").
- topics: كل الموضوعات العامة في الدرس."""

PICK_SYSTEM = """أنت باحث شرعي دقيق. أمامك صفحات من كتب أهل العلم، ولكل صفحة رمز مثل P3.
مهمتك أن تختار من هذه الصفحات فقط جملًا تفيد طالب العلم في مسائل الدرس، وأن تنقلها حرفيًا.
قواعد صارمة:
- quote: كلمات متتالية منقولة حرفيًا من الصفحة نفسها، من 8 إلى 70 كلمة. لا تغير كلمة، ولا تلخص، ولا تجمع من موضعين.
- لا تنسب إلى كتاب ما ليس في صفحته. إن لم تجد شيئًا مناسبًا فاترك القائمة فارغة.
- ijma: فقط إذا نصت الصفحة على الإجماع أو الاتفاق أو نفي الخلاف في هذه المسألة بعينها.
- jumhur: فقط إذا نصت الصفحة على أنه قول الجمهور أو أكثر أهل العلم في هذه المسألة بعينها.
- nahw: إعراب أو نكتة نحوية في آية من آيات الدرس، من كتب الإعراب.
- tafsir: معنى آية من آيات الدرس أو أثر عن السلف في تفسيرها، من كتب التفسير.
- fawaid: فائدة قيمة أو أثر عن السلف يتصل بموضوع الدرس.
- أعد JSON فقط."""

PICK_SCHEMA = """أعد كائن JSON بهذا الشكل:
{
 "ijma": [{"issue": "المسألة", "quote": "النص حرفيًا", "p": "P1"}],
 "jumhur": [{"issue": "المسألة", "quote": "النص حرفيًا", "p": "P2"}],
 "nahw": [{"ayah": "4:1", "about": "الكلمة المعربة", "quote": "النص حرفيًا", "p": "P5"}],
 "tafsir": [{"ayah": "4:1", "about": "موضوع الفائدة", "quote": "النص حرفيًا", "p": "P7"}],
 "fawaid": [{"about": "الموضوع", "quote": "النص حرفيًا", "p": "P9"}]
}
- issue في ijma و jumhur: انسخ نص المسألة من «مسائل الدرس» كما هو حرفيًا. لا تذكر مسألة ليست في القائمة.
- ayah في nahw و tafsir: رقم الآية من «آيات الدرس» بالصيغة السورة:الآية، والنص يجب أن يتكلم عن هذه الآية نفسها.
في كل قائمة 4 عناصر على الأكثر."""


def _ask_json(system: str, prompt: str, max_tokens: int = 4000) -> dict:
    res = llm.complete({"system": system, "messages": [{"role": "user", "content": prompt}],
                        "max_tokens": max_tokens, "temperature": 0.1, "task": "research"})
    text = res["content"][0]["text"]
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        raise ValueError("the AI did not return JSON")
    try:
        return json.loads(m.group(0))
    except ValueError:
        return json.loads(re.sub(r",\s*([}\]])", r"\1", m.group(0)))


def lesson_brief(doc: dict) -> str:
    """What the planner reads: the notes, not the whole transcript (short and cheap)."""
    parts = [f"العنوان: {doc.get('title') or doc.get('ai_title') or ''}", f"الملخص: {doc.get('summary') or ''}"]
    if doc.get("key_points"):
        parts.append("النقاط: " + " | ".join(str(x) for x in doc["key_points"][:12]))
    for r in (doc.get("rulings") or [])[:10]:
        if isinstance(r, dict):
            parts.append(f"مسألة: {r.get('issue', '')} — {r.get('ruling', '')}")
    ev = [e.get("said", "")[:120] for e in (doc.get("evidence") or []) if e.get("type") in ("hadith", "athar", "scholar")]
    if ev:
        parts.append("أدلة: " + " | ".join(ev[:8]))
    return "\n".join(parts)


def _ayat(doc: dict, limit: int = 5) -> list[tuple[int, int, str]]:
    out, seen = [], set()
    for e in doc.get("evidence") or []:
        if e.get("type") == "quran" and e.get("verified") and e.get("surah") and e.get("ayah_from"):
            k = (int(e["surah"]), int(e["ayah_from"]))
            if k not in seen:
                seen.add(k)
                out.append((k[0], k[1], e.get("exact") or e.get("said") or ""))
    return out[:limit]


def _hadith(doc: dict, limit: int = 4) -> list[str]:
    return [e.get("said") for e in (doc.get("evidence") or []) if e.get("type") == "hadith" and e.get("said")][:limit]


def collect(doc: dict, plan: dict, note=lambda s: None) -> list[dict]:
    """Find the book pages: ijma/majority books for each issue, tafsir and i'rab for each
    cited ayah, hadith commentaries for each hadith, benefits books for each topic."""
    pages: dict[tuple, dict] = {}

    def add(hit: dict, cat: str, about: str, around: str):
        key = (int(hit["bookId"]), int(hit["pageId"]))
        if key in pages or len(pages) >= 34:
            return
        p = page(*key)
        if not p:
            return
        pages[key] = {"cat": cat, "group": ALLOWED.get(key[0], ""), "about": about, "book": p.get("book") or hit.get("book"),
                      "author": p.get("author") or hit.get("author"), "death": hit.get("death"),
                      "death_label": p.get("deathLabel") or hit.get("deathLabel") or "",
                      "part": p.get("part"), "page": p.get("page"), "url": p.get("shamelaUrl") or hit.get("shamelaUrl"),
                      "dalail_url": p.get("dalailUrl") or "", "text": p.get("text") or "",
                      "clip": _clip(p.get("text") or "", around)}

    for m in plan.get("masail") or []:
        issue = str(m.get("issue") or "")
        aq = m.get("kind") == "aqida"
        groups = ([IJMA, AQIDA] if aq else
                  [IJMA, {8463: 1, 21739: 1}, {2186: 1, 1722: 1, 236: 1, 1719: 1}, {1711: 1, 1673: 1}])
        everything = {**IJMA, **(AQIDA if aq else FIQH)}
        note(f"الإجماع وقول الجمهور: {issue[:40]}")
        hits, seen_pg = [], set()
        for q in (m.get("search") or [])[:2]:
            for g in groups:  # one search per group of books, so one big book does not fill the list
                hits += search(q, g, limit=4)
            for marker in ("اجمع", "الجمهور", "اكثر اهل العلم", "اتفقوا"):
                hits += search(f"{q} {marker}", everything, limit=3)
        cands = []
        for h in hits:
            k = (int(h["bookId"]), int(h["pageId"]))
            if k not in seen_pg:
                seen_pg.add(k)
                cands.append(h)
        # read a few pages; keep the ones that speak of consensus / the majority
        scored = []
        for h in cands[:9]:
            p = page(int(h["bookId"]), int(h["pageId"]))
            if not p:
                continue
            n = norm(p["text"])
            sc = (2 if IJMA_WORDS.search(n) else 0) + (1 if JUMHUR_WORDS.search(n) else 0) + (1 if int(h["bookId"]) in IJMA else 0)
            scored.append((sc, h))
        scored.sort(key=lambda x: -x[0])
        for sc, h in scored[:4]:
            if sc > 0 or len([1 for x in scored if x[0] > 0]) == 0:
                add(h, "fiqh", issue, (m.get("search") or [issue])[0])

    for su, ay, text in _ayat(doc):
        note(f"التفسير والإعراب: {su}:{ay}")
        r = tool("study_ayah", {"surah": su, "ayah": ay, "context": 0, "limit": 12}) or {}
        n = 0
        for loc in r.get("loci") or []:
            if _ok_book(loc) and int(loc["bookId"]) in TAFSIR:
                add(loc, "tafsir", f"{su}:{ay}", text[:60])
                n += 1
        imla = norm(((r.get("ayah") or {}).get("textImlaei")) or text).split()
        tries = []
        if len(imla) >= 3:
            mid = max(0, len(imla) // 2 - 1)
            tries = [" ".join(imla[mid:mid + 3]), " ".join(imla[:4])]
        got = set()
        for q in tries:
            for h in search(q, NAHW, limit=6, mode="phrase"):
                if int(h["bookId"]) not in got:
                    got.add(int(h["bookId"]))
                    add(h, "nahw", f"{su}:{ay}", q)

    for said in _hadith(doc):
        words = [w for w in norm(said).split() if len(w) > 2][:5]
        if len(words) >= 3:
            note("شروح الحديث")
            for h in search(" ".join(words), {1711: 1, 1673: 1, 4268: 1, 10443: 1, 949: 1}, limit=4)[:2]:
                add(h, "fawaid", said[:60], " ".join(words))

    for t in plan.get("topics") or []:
        note(f"فوائد وآثار: {t}")
        for h in search(str(t), FAWAID, limit=6)[:2]:
            add(h, "fawaid", str(t), str(t))
    return list(pages.values())


def candidates(pages: list[dict]) -> list[dict]:
    """Every sentence on the fiqh/creed pages that speaks of consensus or the majority,
    cut from the page itself (so the words are exact by construction)."""
    out, seen = [], set()
    for pi, p in enumerate(pages, 1):
        if p.get("group") not in CAT_GROUPS["ijma"]:
            continue
        text = re.sub(r"\r", "\n", p["text"])
        nt, idx = norm_map(text)
        for m in list(IJMA_WORDS.finditer(nt)) + list(JUMHUR_WORDS.finditer(nt)):
            c = idx[m.start()]
            a = max([text.rfind(x, 0, c) for x in ".\n؛"] + [c - 320])
            a = max(a + 1, 0)
            ends = [e for e in (text.find(x, c) for x in ".\n؛") if e > 0]
            b = min(ends + [c + 380, len(text)])
            sent = text[a:b + 1].strip(" .\n")
            key = norm(sent)
            if len(key) < 25 or key in seen or LOCAL_ONLY.search(key):
                continue
            seen.add(key)
            out.append({"p": pi, "text": sent, "kind": "ijma" if IJMA_WORDS.search(key) else "jumhur"})
    return out[:60]


CAND_SYSTEM = """أنت باحث شرعي دقيق. أمامك جمل منقولة من كتب الفقه والعقيدة، كل جملة فيها ذكر إجماع أو قول الجمهور، ولكل جملة رمز مثل C4.
اختر فقط الجمل التي تنص على الإجماع أو قول الجمهور في مسألة من مسائل الدرس بعينها. لا تختر جملة في مسألة أخرى، ولا جملة فيها حكاية خلاف داخل مذهب واحد.
أعد JSON فقط بهذا الشكل:
{"ijma": [{"c": "C4", "issue": "نص المسألة من القائمة"}], "jumhur": [{"c": "C9", "issue": "نص المسألة من القائمة"}]}
في كل قائمة 4 عناصر على الأكثر، وأعد قوائم فارغة إن لم تجد."""


def pick_consensus(plan: dict, pages: list[dict]) -> dict:
    cands = candidates(pages)
    if not cands:
        return {"ijma": [], "jumhur": []}
    issues = "\n".join(f"- {m.get('issue')}" for m in plan.get("masail") or [])
    body = "\n".join(f"C{i}: [{pages[c['p'] - 1]['book']}] {c['text']}" for i, c in enumerate(cands, 1))
    got = _ask_json(CAND_SYSTEM, f"مسائل الدرس:\n{issues}\n\nالجمل:\n{body}", 8000)
    out = {"ijma": [], "jumhur": []}
    for cat in out:
        for it in got.get(cat) or []:
            m = re.match(r"C?(\d+)", str((it or {}).get("c") or ""))
            if m and 1 <= int(m.group(1)) <= len(cands):
                c = cands[int(m.group(1)) - 1]
                out[cat].append({"issue": it.get("issue") or "", "quote": c["text"], "p": f"P{c['p']}"})
    return out


def pick(doc: dict, plan: dict, pages: list[dict]) -> dict:
    blocks = []
    for i, p in enumerate(pages, 1):
        blocks.append(f"### P{i} — {p['book']} ({p['author']}) — بحث: {p['about']}\n{p['clip']}")
    issues = "\n".join(f"- {m.get('issue')}" for m in plan.get("masail") or [])
    ayat = "\n".join(f"- {su}:{ay}" for su, ay, _ in _ayat(doc))
    prompt = (f"الدرس: {doc.get('title') or ''}\nمسائل الدرس:\n{issues or '-'}\nآيات الدرس:\n{ayat or '-'}\n\n"
              f"الصفحات:\n\n" + "\n\n".join(blocks) + "\n\n" + PICK_SCHEMA)
    return _ask_json(PICK_SYSTEM, prompt, 16000)


def _about_ayah(n: str, words: set) -> bool:
    return len(set(n.split()) & words) >= 2


def _stems(text: str) -> set:
    out = set()
    for w in norm(text).split():
        w = re.sub(r"^(وال|بال|فال|كال|لل|ال|و|ف|ب)", "", w) if len(w) > 4 else w
        if len(w) >= 3 and w not in ("حكم", "الحكم", "مسأله", "مساله"):
            out.add(w)
    return out


def _about_issue(n: str, words: set) -> bool:
    return any(w in n for w in words)


def verify(picked: dict, pages: list[dict], ayat: list | None = None, masail: list | None = None) -> dict:
    """Keep only sentences that are really on their page; attach the book data."""
    out = {c: [] for c in CATS}
    issues = {norm(str(m.get("issue") or "")): _stems(" ".join([str(m.get("issue") or "")] + list(m.get("search") or [])))
              for m in (masail or [])}
    ayah_words = {f"{su}:{ay}": {w for w in norm(t).split() if len(w) > 2} for su, ay, t in (ayat or [])}
    all_ayah = set().union(*ayah_words.values()) if ayah_words else set()
    seen = set()
    for cat in CATS:
        for it in picked.get(cat) or []:
            if not isinstance(it, dict):
                continue
            m = re.match(r"P?(\d+)", str(it.get("p") or ""))
            if not m or not (1 <= int(m.group(1)) <= len(pages)):
                continue
            p = pages[int(m.group(1)) - 1]
            exact = locate(str(it.get("quote") or ""), p["text"])
            if not exact:
                continue
            if p.get("group") not in CAT_GROUPS[cat]:
                continue
            n = norm(exact)
            if cat in ("nahw", "tafsir") and not _about_ayah(n, ayah_words.get(str(it.get("ayah") or "").strip()) or all_ayah):
                continue  # a page holds several ayat: the sentence must be about one of the lesson's
            if LOCAL_ONLY.search(n) and cat != "nahw":
                continue  # "no disagreement among OUR companions" is one school, not consensus
            if cat in ("ijma", "jumhur"):
                said = _stems(str(it.get("issue") or ""))
                iss = max(issues.values(), key=lambda w: len(w & said), default=set())
                if not (iss & said) or not _about_issue(n, iss):
                    continue  # consensus on another question is not research for this lesson
            if cat == "ijma" and not IJMA_WORDS.search(n):
                continue
            if cat == "jumhur" and not JUMHUR_WORDS.search(n):
                continue
            if n in seen:
                continue
            seen.add(n)
            out[cat].append({"about": str(it.get("issue") or it.get("about") or "").strip(), "quote": exact,
                             "book": p["book"], "author": p["author"], "death": p["death_label"],
                             "part": p["part"], "page": p["page"], "url": p["url"], "dalail_url": p["dalail_url"]})
    return out


LEAD_NUM = re.compile(r"^[\s\d٠-٩۰-۹]+\s*[-–:.)]\s*")


def dedupe(items: dict) -> dict:
    """One quote once: the same sentence picked twice (or once with its list number in the
    book) is kept one time, in the first category that has it. Up to 4 per category."""
    seen: list[str] = []
    out = {}
    for cat in CATS:
        keep = []
        for it in items.get(cat) or []:
            it["quote"] = LEAD_NUM.sub("", it.get("quote") or "").strip()
            n = norm(it["quote"])
            if not n or any(n in o or o in n for o in seen):
                continue
            seen.append(n)
            keep.append(it)
        out[cat] = keep
    return out


def run(doc: dict, note=lambda s: None) -> dict | None:
    """The research block for one study document, or None when the lesson is not a Sharia
    topic or is not in Arabic. Raises only when the AI cannot be reached at all."""
    if (doc.get("ui") or "ar") != "ar":
        return None
    note("تحديد المسائل")
    plan = _ask_json(PLAN_SYSTEM, lesson_brief(doc) + "\n\n" + PLAN_SCHEMA, 6000)
    if not plan.get("shari"):
        return {"version": VERSION, "made": time.time(), "shari": False, "items": {c: [] for c in CATS}}
    pages = collect(doc, plan, note)
    items = {c: [] for c in CATS}
    if pages:
        note("اختيار النصوص من الكتب")
        picked = pick(doc, plan, pages)
        try:  # consensus / majority: chosen from sentences cut out of the pages by code
            cons = pick_consensus(plan, pages)
            for cat in ("ijma", "jumhur"):
                picked[cat] = cons[cat] + [x for x in (picked.get(cat) or []) if isinstance(x, dict)]
        except (llm.ProviderError, ValueError):
            pass
        items = dedupe(verify(picked, pages, _ayat(doc), plan.get("masail") or []))
        dropped = sum(len(picked.get(c) or []) for c in CATS) - sum(len(v) for v in items.values())
    return {"version": VERSION, "made": time.time(), "shari": True,
            "masail": [m.get("issue") for m in plan.get("masail") or [] if m.get("issue")],
            "items": items, "pages_read": len(pages), "dropped": dropped if pages else 0,
            "credit": "النصوص منقولة من كتبها في المكتبة الشاملة، عبر مكتبة دلائل (dalail.ai)."}
