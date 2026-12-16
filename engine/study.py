"""Study notes: one lesson's transcript -> a full reading document.

The transcript is for the AI, not for the reader. From it one AI pass makes:
summary, key points, a mind map, the lesson's sections, every piece of
evidence the speaker cites (Quran, hadith, athar, poetry, scholars' words),
terms, benefits (فوائد) and review questions.

Word for word is kept in code, not trusted to the AI: the full text is the
speaker's own words (Whisper segments), cut into the AI's sections. The AI
only says WHERE things are (segment numbers), never rewrites the text.
Quran: the AI names surah:ayah, the exact mushaf text is fetched from
api.alquran.cloud, and it is shown only if it really matches what was said.

Runs on the PC in a background thread, so it keeps going when the phone
is closed. Results: DATA_DIR/study/<video_id>.json
"""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path

import httpx

import llm
from config import DATA_DIR
from transcribe import load_cached

STUDY_DIR = DATA_DIR / "study"
STUDY_DIR.mkdir(parents=True, exist_ok=True)
QURAN_CACHE = STUDY_DIR / "_quran.json"
VERSION = 1

HARAKAT = re.compile(r"[ؐ-ًؚ-ٰٟۖ-ۭـ]")


def _norm(s: str) -> list[str]:
    s = HARAKAT.sub("", s or "")
    s = re.sub("[إأآٱا]", "ا", s).replace("ى", "ي").replace("ة", "ه").replace("ۥ", "").replace("ۦ", "")
    s = s.replace("ء", "").replace("ؤ", "و").replace("ئ", "ي")
    s = re.sub(r"[^\w\s]|_", " ", s)
    return [w for w in s.split() if len(w) > 1]


def _overlap(said: str, exact: str) -> float:
    a, b = set(_norm(said)), set(_norm(exact))
    return len(a & b) / max(1, len(b))


def _contained(said: str, exact: str) -> float:
    """Share of the recited words found in the mushaf text (fuzzy, spelling-tolerant).
    A teacher often recites only part of a long verse, so this is the main test."""
    import difflib
    a, b = _norm(said), set(_norm(exact))
    if len(a) < 2 or not b:
        return 0.0
    hit = sum(1 for w in a if w in b or difflib.get_close_matches(w, b, 1, 0.75))
    return hit / len(a)


def matches(said: str, spoken: str, exact: str) -> bool:
    return (max(_overlap(spoken, exact), _overlap(said, exact)) >= 0.35
            or _contained(said, exact) >= 0.7)


def find_ayah(said: str, spoken: str = "") -> tuple[int, int, str] | None:
    """Look the recited words up in the mushaf (alquran.cloud search) when the AI's
    surah/ayah number is wrong or missing. Returns (surah, ayah, exact) only on a real match."""
    import urllib.parse
    words = [re.sub(r"[^\w]", "", w) for w in HARAKAT.sub("", said or "").split()]
    words = sorted({w for w in words if len(w) >= 4}, key=len, reverse=True)[:4]
    seen = set()
    for w in words:
        try:
            r = httpx.get(f"https://api.alquran.cloud/v1/search/{urllib.parse.quote(w)}/all/quran-simple", timeout=20)
            found = (r.json().get("data") or {}).get("matches") or [] if r.status_code == 200 else []
        except (httpx.HTTPError, ValueError):
            continue
        for m in found[:6]:
            key = (m["surah"]["number"], m["numberInSurah"])
            if key in seen:
                continue
            seen.add(key)
            exact = quran(key[0], key[1], key[1])
            if exact and matches(said, spoken, exact):
                return key[0], key[1], exact
    return None


def verify_quran(item: dict, spoken: str) -> None:
    """Fill exact mushaf text on a quran evidence item, or mark it unverified."""
    su, af = item.get("surah") or 0, item.get("ayah_from") or 0
    at = max(af, item.get("ayah_to") or af)
    exact = quran(su, af, at) if 1 <= su <= 114 and af >= 1 else None
    if exact and matches(item.get("said", ""), spoken, exact):
        item.update(exact=exact, verified=True, surah_name=surah_name(su))
        return
    hit = find_ayah(item.get("said", ""), spoken)
    if hit:
        item.update(surah=hit[0], ayah_from=hit[1], ayah_to=hit[1], exact=hit[2], verified=True,
                    surah_name=surah_name(hit[0]), ref_fixed=bool(su))
        return
    item.pop("exact", None)
    item.update(verified=False, surah_name=surah_name(su) if 1 <= su <= 114 else "")


def surah_name(surah: int) -> str:
    try:
        cache = json.loads(QURAN_CACHE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        cache = {}
    name = cache.get(f"name:{surah}")
    if name is None:
        try:
            r = httpx.get(f"https://api.alquran.cloud/v1/ayah/{surah}:1", timeout=20)
            name = (r.json()["data"].get("surah") or {}).get("name", "") if r.status_code == 200 else ""
        except (httpx.HTTPError, ValueError, KeyError):
            return ""
        with _qlock:
            cache[f"name:{surah}"] = name
            QURAN_CACHE.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    return name


def path(video_id: str) -> Path:
    return STUDY_DIR / f"{re.sub(r'[^A-Za-z0-9_-]', '_', video_id)}.json"


def load(video_id: str) -> dict | None:
    try:
        return json.loads(path(video_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


# ------------------------------------------------------------ Quran text (exact, from the mushaf)
_qlock = threading.Lock()


def quran(surah: int, a_from: int, a_to: int) -> str | None:
    with _qlock:
        try:
            cache = json.loads(QURAN_CACHE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            cache = {}
    out = []
    for a in range(a_from, min(a_to, a_from + 15) + 1):
        k = f"{surah}:{a}"
        if k not in cache:
            try:
                r = httpx.get(f"https://api.alquran.cloud/v1/ayah/{k}/quran-uthmani", timeout=20)
                if r.status_code != 200:
                    return None
                data = r.json()["data"]
                cache[k] = data["text"]
                cache[f"name:{surah}"] = (data.get("surah") or {}).get("name", "")
            except (httpx.HTTPError, ValueError, KeyError):
                return None
        out.append(f"{cache[k]} ﴿{str(a).translate(str.maketrans('0123456789', '٠١٢٣٤٥٦٧٨٩'))}﴾")
    with _qlock:
        QURAN_CACHE.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    return " ".join(out)


# ------------------------------------------------------------ the AI pass
SYSTEM = """أنت مُفرِّغ ومحرِّر علمي متخصص في الدروس الشرعية والعلمية. تعمل على نصّ درس مُفرَّغ آليًّا (أسطر مرقّمة).
مهمتك: أن تستخرج بنية الدرس وفوائده ودلائله بدقة، دون أن تزيد على كلام الشيخ شيئًا من عندك.
قواعد صارمة:
- لا تنسب إلى الشيخ ما لم يقله. لا تخترع أحاديث ولا تخريجات ولا أقوال علماء.
- كل ما تذكره يجب أن يكون في النص، وتشير إلى أرقام الأسطر التي ورد فيها.
- الآيات: اذكر رقم السورة ورقم الآية بدقة (من حفظك للقرآن)؛ إن لم تتيقن فاترك الرقم فارغًا.
- الأحاديث والآثار: اذكر النص كما قاله الشيخ، والمصدر فقط إن ذكره الشيخ.
- اكتب بالعربية الفصحى، بأسلوب واضح جميل مناسب لطالب العلم.
- أعد JSON فقط، بلا أي نص قبله أو بعده."""

SCHEMA = """أعد كائن JSON بهذا الشكل تمامًا:
{
 "title": "عنوان الدرس كما يُفهم من الكلام (قصير)",
 "summary": "ملخص الدرس في فقرة أو فقرتين (80-180 كلمة)",
 "key_points": ["أهم المسائل والنقاط، 5-12 نقطة، كل نقطة جملة كاملة"],
 "mindmap": {"label": "موضوع الدرس", "children": [{"label": "محور", "children": [{"label": "فرع"}]}]},
 "sections": [{"title": "عنوان القسم", "from": 1}],
 "evidence": [{"type": "quran|hadith|athar|poem|scholar", "line_from": 12, "line_to": 13,
               "said": "النص كما قاله الشيخ", "surah": 2, "ayah_from": 255, "ayah_to": 255,
               "source": "المصدر إن ذكره الشيخ أو اسم العالم القائل", "point": "وجه الاستدلال في جملة"}],
 "terms": [{"term": "مصطلح", "meaning": "معناه كما شرحه الشيخ"}],
 "benefits": ["فوائد ولطائف ذكرها الشيخ، 3-10"],
 "rulings": [{"issue": "المسألة", "ruling": "الحكم أو القول الراجح كما قرره الشيخ", "evidence": "دليله باختصار"}],
 "questions": ["أسئلة مراجعة لطالب العلم، 4-8، أجوبتها في الدرس"]
}
ملاحظات:
- sections: من 3 إلى 12 قسمًا يغطي الدرس كله بالترتيب؛ "from" رقم أول سطر في القسم؛ القسم الأول يبدأ من 1.
- mindmap: عمقان أو ثلاثة، 3-7 محاور، عبارات قصيرة.
- evidence: كل آية وحديث وأثر وبيت شعر وقول عالم استشهد به الشيخ، بالترتيب. للآيات املأ surah و ayah_from و ayah_to.
- rulings: إن لم يكن في الدرس أحكام فأعد قائمة فارغة."""


def _lines(tr: dict) -> list[dict]:
    segs = [s for s in (tr.get("segments") or []) if str(s.get("text", "")).strip()]
    if segs:
        return [{"n": i + 1, "start": s.get("start"), "text": str(s["text"]).strip()} for i, s in enumerate(segs)]
    parts = re.split(r"(?<=[.!?؟])\s+", tr.get("text", ""))
    return [{"n": i + 1, "start": None, "text": p.strip()} for i, p in enumerate(parts) if p.strip()]


def _ask(lines: list[dict], title: str) -> dict:
    body = "\n".join(f"[{l['n']}] {l['text']}" for l in lines)
    prompt = f"عنوان المنشور: {title}\n\nأسطر الدرس:\n{body}\n\n{SCHEMA}"
    req = {"system": SYSTEM, "messages": [{"role": "user", "content": prompt}], "max_tokens": 12000, "temperature": 0.2}
    res = llm.complete(req)
    text = res["content"][0]["text"]
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError("the AI did not return JSON")
    raw = m.group(0)
    try:
        data = json.loads(raw)
    except ValueError:
        data = json.loads(re.sub(r",\s*([}\]])", r"\1", raw))  # trailing commas
    data["_provider"] = res.get("provider")
    return data


def build(video_id: str, meta: dict | None = None) -> dict:
    """Make (or remake) the study document of one transcribed lesson."""
    meta = meta or {}
    tr = load_cached(video_id)
    if not tr:
        raise RuntimeError("no transcript yet")
    lines = _lines(tr)
    if not lines:
        raise RuntimeError("the transcript is empty")
    ai = _ask(lines, meta.get("title") or "")
    n = len(lines)

    # sections -> ranges over the speaker's own lines (word for word)
    secs = []
    for s in ai.get("sections") or []:
        try:
            f = max(1, min(n, int(s.get("from") or 1)))
        except (TypeError, ValueError):
            continue
        if not secs or f > secs[-1]["from"]:
            secs.append({"title": str(s.get("title") or "").strip() or "…", "from": f})
    if not secs or secs[0]["from"] != 1:
        secs.insert(0, {"title": "مقدمة", "from": 1})
    for i, s in enumerate(secs):
        s["to"] = (secs[i + 1]["from"] - 1) if i + 1 < len(secs) else n
        s["start"] = lines[s["from"] - 1]["start"]

    # evidence: check every Quran reference against the real mushaf text
    ev = []
    for e in ai.get("evidence") or []:
        try:
            lf = max(1, min(n, int(e.get("line_from") or 0) or 1))
            lt = max(lf, min(n, int(e.get("line_to") or lf)))
        except (TypeError, ValueError):
            lf = lt = 1
        said = " ".join(l["text"] for l in lines[lf - 1:lt])
        item = {"type": e.get("type") or "other", "line_from": lf, "line_to": lt, "start": lines[lf - 1]["start"],
                "said": (e.get("said") or "").strip(), "source": (e.get("source") or "").strip(),
                "point": (e.get("point") or "").strip()}
        if item["type"] == "quran":
            try:
                su, af = int(e.get("surah") or 0), int(e.get("ayah_from") or 0)
                at = int(e.get("ayah_to") or af)
            except (TypeError, ValueError):
                su = af = at = 0
            if 1 <= su <= 114 and af >= 1:
                item.update(surah=su, ayah_from=af, ayah_to=max(af, at))
            verify_quran(item, said)
        ev.append(item)

    doc = {
        "version": VERSION, "video_id": video_id, "made": time.time(), "provider": ai.get("_provider"),
        "title": meta.get("title") or ai.get("title") or "", "ai_title": ai.get("title") or "",
        "series": meta.get("series") or "", "channel": meta.get("channel") or "", "link": meta.get("link") or "",
        "date": meta.get("date") or "", "lesson": meta.get("lesson"),
        "duration": tr.get("duration"), "lang": tr.get("lang"),
        "summary": ai.get("summary") or "", "key_points": ai.get("key_points") or [],
        "mindmap": ai.get("mindmap") or {}, "sections": secs, "evidence": ev,
        "terms": ai.get("terms") or [], "benefits": ai.get("benefits") or [],
        "rulings": ai.get("rulings") or [], "questions": ai.get("questions") or [],
        "lines": lines,
    }
    path(video_id).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return doc


# ------------------------------------------------------------ background queue
class StudyQueue:
    """Waits for each lesson's transcript, then makes its notes, one at a time."""

    def __init__(self):
        self.items: dict[str, dict] = {}  # video_id -> {meta, status, error, since}
        self.lock = threading.Lock()
        threading.Thread(target=self._run, daemon=True, name="study").start()

    def add(self, video_id: str, meta: dict, force: bool = False):
        with self.lock:
            cur = self.items.get(video_id)
            if cur and cur["status"] in ("waiting", "working") and not force:
                return
            if load(video_id) and not force:
                return
            self.items[video_id] = {"meta": meta, "status": "waiting", "error": None, "since": time.time(), "tries": 0}

    def state(self, video_id: str) -> dict | None:
        with self.lock:
            return dict(self.items[video_id]) if video_id in self.items else None

    def _run(self):
        while True:
            time.sleep(3)
            with self.lock:
                todo = [(v, i) for v, i in self.items.items() if i["status"] == "waiting"]
            for vid, it in todo:
                if not load_cached(vid):
                    if time.time() - it["since"] > 6 * 3600:
                        it.update(status="error", error="The audio was not written out in 6 hours.")
                    continue
                it["status"] = "working"
                try:
                    build(vid, it["meta"])
                    it["status"] = "done"
                except Exception as e:  # noqa: BLE001
                    it["tries"] += 1
                    # all AI keys busy: wait and try again a few times
                    if it["tries"] < 4:
                        it.update(status="waiting", error=str(e)[:200])
                        time.sleep(20 * it["tries"])
                    else:
                        it.update(status="error", error=str(e)[:300])


queue = StudyQueue()


def recheck_quran(video_id: str) -> int:
    """Re-run the mushaf check on a saved document (no AI call). Returns verified count."""
    doc = load(video_id)
    if not doc:
        return 0
    lines, n = doc["lines"], len(doc["lines"])
    for e in doc.get("evidence") or []:
        if e.get("type") != "quran":
            continue
        spoken = " ".join(l["text"] for l in lines[e["line_from"] - 1:min(n, e["line_to"])])
        verify_quran(e, spoken)
    path(video_id).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return sum(1 for e in doc["evidence"] if e.get("verified"))
