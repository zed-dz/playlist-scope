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
import os
import re
import threading
import time
from pathlib import Path

import httpx

import aitext
import llm
from config import DATA_DIR, TRANSCRIPT_CACHE


def load_cached(video_id: str) -> dict | None:
    """The transcript record Whisper (or a text source) saved (same file as transcribe.load_cached)."""
    safe = re.sub(r"[^A-Za-z0-9_\-]", "_", video_id)
    try:
        return json.loads((TRANSCRIPT_CACHE / f"{safe}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None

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


MUSHAF_FILE = STUDY_DIR / "_mushaf.json"
_mushaf_data: dict | None = None
_mushaf_index: dict | None = None
_mlock = threading.Lock()




def _clean_mushaf(d: dict) -> dict:
    """The API joins the basmala to ayah 1 of every surah (and adds a BOM). Ayah 1 of
    al-Fatiha IS the basmala; for the other surahs it is not part of the ayah."""
    basmala = (d.get("1:1") or "").lstrip("\ufeff").strip()
    for k, t in list(d.items()):
        if k.startswith("name:"):
            continue
        t = t.lstrip("\ufeff")
        if basmala and k.endswith(":1") and k != "1:1" and t.startswith(basmala + " "):
            t = t[len(basmala):].strip()
        d[k] = t
    return d


def mushaf() -> dict:
    """The whole mushaf (Uthmani), downloaded once (~2 MB) so checks work offline and fast.
    Keys: "surah:ayah" -> text, "name:surah" -> surah name. Empty dict if not yet available."""
    global _mushaf_data
    if _mushaf_data is not None:
        return _mushaf_data
    with _mlock:
        if _mushaf_data is not None:
            return _mushaf_data
        try:
            _mushaf_data = _clean_mushaf(json.loads(MUSHAF_FILE.read_text(encoding="utf-8")))
            return _mushaf_data
        except (OSError, ValueError):
            pass
        try:
            r = httpx.get("https://api.alquran.cloud/v1/quran/quran-uthmani", timeout=60)
            out = {}
            for su in r.json()["data"]["surahs"]:
                out[f"name:{su['number']}"] = su.get("name", "")
                for a in su["ayahs"]:
                    out[f"{su['number']}:{a['numberInSurah']}"] = a["text"]
            if len(out) > 6000:
                out = _clean_mushaf(out)
                MUSHAF_FILE.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
                _mushaf_data = out
                return out
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            pass
        return {}


def _index() -> dict:
    global _mushaf_index
    if _mushaf_index is None:
        idx: dict[str, set] = {}
        for k, t in mushaf().items():
            if k.startswith("name:"):
                continue
            for w in set(_norm(t)):
                idx.setdefault(w, set()).add(k)
        if idx:
            _mushaf_index = idx
    return _mushaf_index or {}


def _local_candidates(said: str, limit: int = 8) -> list[tuple[int, int]]:
    idx = _index()
    if not idx:
        return []
    score: dict[str, int] = {}
    for w in set(_norm(said)):
        keys = idx.get(w)
        if keys and len(keys) < 400:          # skip very common words
            for k in keys:
                score[k] = score.get(k, 0) + 1
    best = sorted(score.items(), key=lambda kv: -kv[1])[:limit]
    return [tuple(int(x) for x in k.split(":")) for k, n in best if n >= 2]


def find_ayah(said: str, spoken: str = "") -> tuple[int, int, str] | None:
    """Look the recited words up in the mushaf (alquran.cloud search) when the AI's
    surah/ayah number is wrong or missing. Returns (surah, ayah, exact) only on a real match."""
    seen = set()
    for key in _local_candidates(said):
        seen.add(key)
        exact = quran(key[0], key[1], key[1])
        if exact and matches(said, spoken, exact):
            return key[0], key[1], exact
    if mushaf():
        return None
    import urllib.parse
    words = [re.sub(r"[^\w]", "", w) for w in HARAKAT.sub("", said or "").split()]
    words = sorted({w for w in words if len(w) >= 4}, key=len, reverse=True)[:4]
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
    local = mushaf().get(f"name:{surah}")
    if local:
        return local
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
        if k in mushaf():
            cache[k] = mushaf()[k]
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
 "summary": "ملخص الدرس بقدر ما يحتاج (فقرة على الأقل)",
 "key_points": ["كل المسائل والنقاط المهمة (5 على الأقل)، كل نقطة جملة كاملة"],
 "mindmap": {"label": "موضوع الدرس", "children": [{"label": "محور", "children": [{"label": "فرع"}]}]},
 "sections": [{"title": "عنوان القسم", "from": 1}],
 "evidence": [{"type": "quran|hadith|athar|poem|scholar", "line_from": 12, "line_to": 13,
               "said": "النص كما قاله الشيخ", "surah": 2, "ayah_from": 255, "ayah_to": 255,
               "source": "المصدر إن ذكره الشيخ أو اسم العالم القائل", "point": "وجه الاستدلال في جملة"}],
 "terms": [{"term": "مصطلح", "meaning": "معناه كما شرحه الشيخ"}],
 "benefits": ["كل الفوائد واللطائف التي ذكرها الشيخ"],
 "rulings": [{"issue": "المسألة", "ruling": "الحكم أو القول الراجح كما قرره الشيخ", "evidence": "دليله باختصار"}],
 "questions": ["أسئلة مراجعة لطالب العلم تغطي الدرس كله (4 على الأقل)، أجوبتها في الدرس"],
 "recap": {"headline": "الدرس كله في سطر واحد",
           "parts": [{"title": "عنوان واضح لجزء من الدرس", "points": ["نقطة مراجعة قصيرة وواضحة"]}],
           "rulings": ["الحكم باختصار مع دليله في كلمات"],
           "remember": ["ما يحفظه الطالب: تعريف أو قاعدة أو دليل"],
           "stopped_at": "أين توقف الشيخ في آخر الدرس (آخر مسألة أو بيت أو حديث)",
           "next_time": ["ما نراجعه مع الطلاب في أول الدرس القادم قبل أن نكمل"]},
 "tashkil": [{"word": "الكلمة كما كتبت بلا تشكيل", "with": "الكلمة نفسها مشكولة"}]
}
ملاحظات:
- sections: أقسام تغطي الدرس كله بالترتيب (3 على الأقل، وعددها بحسب الدرس)؛ "from" رقم أول سطر في القسم؛ القسم الأول يبدأ من 1.
- mindmap: عمقان أو ثلاثة، كل محاور الدرس، عبارات قصيرة.
- evidence: كل آية وحديث وأثر وبيت شعر وقول عالم استشهد به الشيخ، بالترتيب. للآيات املأ surah و ayah_from و ayah_to.
- rulings: إن لم يكن في الدرس أحكام فأعد قائمة فارغة.
- recap: خلاصة للمراجعة تغطي الدرس كله بالترتيب، بعناوين واضحة ونقاط قصيرة، تصلح لمراجعة الدرس مع الطلاب في الحصة التالية دون البدء من الصفر.
- tashkil: الكلمات الصعبة القراءة فقط مما ورد في الدرس أو الملخص: أسماء الأعلام (مثل الربيع بنت معوذ ← الرُّبَيِّع بنت مُعَوِّذ)، والكلمات الغريبة، والكلمات التي يتغير معناها بتغير الحركات. لا تشكل الكلمات المعروفة. شكّل بيقين فقط، وإن شككت فاترك الكلمة. الحروف في with هي حروف word نفسها. والكلمة التي تحتمل أكثر من قراءة أو اسم (مثل أبي، سلمة، حزم، عقيل) لا تأتي وحدها أبدا: أعط العبارة كاملة كما وردت مع ما حولها (مثل «أبي بن كعب» ← «أُبَيّ بن كعب»، «بني سلمة» ← «بني سَلِمة»)."""


SYSTEM_EN = """You are an expert study-notes editor. You work on the text of a talk, lesson, article or book
(numbered lines). Your job: extract its structure, key ideas, evidence and lessons precisely, adding nothing of your own.
Strict rules:
- Never attribute to the author/speaker anything they did not say. Never invent quotes, sources or references.
- Everything you write must be in the text; point to the line numbers where it appears.
- Quran verses: give the surah and verse numbers exactly; if unsure, leave them empty.
- Hadith, quotes and sayings of scholars: give the text as written/said, and the source only if it is given.
- Write in the SAME LANGUAGE as the text, clearly and well, for a serious student.
- Return JSON only, no text before or after it."""

SCHEMA_EN = """Return one JSON object exactly in this shape:
{
 "title": "a short title for the content",
 "summary": "a summary in one or two paragraphs (80-180 words)",
 "key_points": ["the main points, 5-12, each a full sentence"],
 "mindmap": {"label": "main topic", "children": [{"label": "branch", "children": [{"label": "leaf"}]}]},
 "sections": [{"title": "section title", "from": 1}],
 "evidence": [{"type": "quran|hadith|athar|poem|scholar|other", "line_from": 12, "line_to": 13,
               "said": "the quote exactly as in the text", "surah": 2, "ayah_from": 255, "ayah_to": 255,
               "source": "the source if given, or who said it", "point": "why it is quoted, in one sentence"}],
 "terms": [{"term": "term", "meaning": "its meaning as explained in the text"}],
 "benefits": ["practical takeaways, 3-10"],
 "rulings": [{"issue": "the question", "ruling": "the ruling or conclusion the text reaches", "evidence": "its evidence in brief"}],
 "questions": ["review questions, 4-8, answered in the text"]
}
Notes:
- sections: 3 to 12 sections covering the whole text in order; "from" is the first line of the section; the first starts at 1.
- mindmap: two or three levels, 3-7 branches, short phrases.
- evidence: every verse, hadith, report, poem line, scholar's saying or important quote, in order. For verses fill surah, ayah_from, ayah_to.
- rulings: an empty list if the text has none."""


def _arabic(lines: list[dict]) -> bool:
    txt = " ".join(l["text"] for l in lines[:200])
    letters = re.findall(r"[A-Za-z\u0600-\u06FF]", txt)
    return bool(letters) and sum(1 for c in letters if "\u0600" <= c <= "\u06FF") / len(letters) > 0.4


def _lines(tr: dict) -> list[dict]:
    segs = [s for s in (tr.get("segments") or []) if str(s.get("text", "")).strip()]
    if segs:
        return [{"n": i + 1, "start": s.get("start"), "text": str(s["text"]).strip()} for i, s in enumerate(segs)]
    parts = re.split(r"(?<=[.!?؟])\s+", tr.get("text", ""))
    return [{"n": i + 1, "start": None, "text": p.strip()} for i, p in enumerate(parts) if p.strip()]


SCHEMA_LITE = """أعد كائن JSON مختصرًا بهذا الشكل تمامًا (لا تزد على ذلك):
{
 "title": "عنوان قصير",
 "summary": "ملخص في 60-120 كلمة",
 "key_points": ["5-8 نقاط، كل نقطة جملة"],
 "sections": [{"title": "عنوان القسم", "from": 1}],
 "evidence": [{"type": "quran|hadith", "line_from": 12, "line_to": 12, "said": "النص كما قيل", "surah": 2, "ayah_from": 255, "ayah_to": 255}],
 "questions": ["4-6 أسئلة مراجعة"]
}
- sections: من 3 إلى 8 أقسام بالترتيب، "from" رقم أول سطر، الأول يبدأ من 1.
- evidence: الآيات والأحاديث فقط."""

SCHEMA_LITE_EN = """Return one SHORT JSON object exactly in this shape (nothing more):
{
 "title": "a short title",
 "summary": "a summary of 60-120 words",
 "key_points": ["5-8 points, each a sentence"],
 "sections": [{"title": "section title", "from": 1}],
 "evidence": [{"type": "quran|hadith|other", "line_from": 12, "line_to": 12, "said": "the quote as in the text", "surah": 2, "ayah_from": 255, "ayah_to": 255}],
 "questions": ["4-6 review questions"]
}
- sections: 3 to 8 sections in order; "from" is the first line; the first starts at 1.
- evidence: verses, hadith and key quotes only."""


def prompt_for(lines: list[dict], title: str, lite: bool = False) -> tuple[str, str, bool]:
    """(system, user prompt, is_arabic). lite = the short version a phone's small AI can write in minutes."""
    body = "\n".join(f"[{l['n']}] {l['text']}" for l in lines)
    ar = _arabic(lines)
    schema = (SCHEMA_LITE if lite else SCHEMA) if ar else (SCHEMA_LITE_EN if lite else SCHEMA_EN)
    prompt = (f"عنوان المنشور: {title}\n\nأسطر الدرس:\n{body}\n\n{schema}" if ar
              else f"Title: {title}\n\nNumbered lines:\n{body}\n\n{schema}")
    return (SYSTEM if ar else SYSTEM_EN), prompt, ar


def clean_recap(r) -> dict:
    """The revision recap, with empty parts and points left out."""
    if not isinstance(r, dict):
        return {}
    strs = lambda xs: [str(x).strip() for x in xs or [] if str(x).strip()]  # noqa: E731
    parts = [{"title": str(p.get("title") or "").strip(), "points": strs(p.get("points"))}
             for p in r.get("parts") or [] if isinstance(p, dict)]
    out = {"headline": str(r.get("headline") or "").strip(), "parts": [p for p in parts if p["points"]],
           "rulings": strs(r.get("rulings")), "remember": strs(r.get("remember")),
           "stopped_at": str(r.get("stopped_at") or "").strip(), "next_time": strs(r.get("next_time"))}
    return out if (out["headline"] or out["parts"]) else {}


def parse_ai(text: str, provider: str | None, ar: bool) -> dict:
    data = aitext.parse_json_obj(text or "")
    data["_provider"] = provider
    data["_ui"] = "ar" if ar else "en"
    return data


# ---------------------------------------------------------------- quick notes (no AI)
# Made in under a second on any phone: the lesson's most central sentences, in the
# speaker's own words, plus sections and review questions. The phone's small AI can
# then polish the summary from these few lines only (a short prompt = a fast answer).

_AR_STOP = set("""في من على إلى الى عن مع هذا هذه ذلك تلك التي الذي الذين اللذين ما ماذا لا لم لن إن ان أن كان كانت يكون
هو هي هم هن انا أنا نحن انت أنت انتم أنتم كل بعض قد لقد ثم او أو بل لكن حتى إذا اذا إذ لو كما أي اي غير بين عند عندما
فيه فيها منه منها عليه عليها اليه إليه له لها لهم به بها يعني يعني يقول قال قالوا يا ايضا أيضا هنا هناك الان الآن وهو
وهي وهذا وهذه ولا ولم وما ومن وفي وعلى فإن فان فهو فهي اذن إذن نعم طيب يعني شي شيء جدا اللي الي لما
الله صلي صلى عليه وسلم سلم رحمه تعالي تعالى رضي عنه عنهم عنها النبي نبي رسول قوله يقول قلنا قالوا وقال فقال اما أما
كذلك بعد قبل لان لأن يعني ايش هل حيث مثل عليهم شيخ الشيخ رحمهم سبحانه وتعالي""".split())
_EN_STOP = set("""the a an and or but if of to in on at for with from by as is are was were be been it this that these those
he she they we you i his her their our your its not no so do does did have has had will would can could should
there here what which who whom when where why how all any some more most very just also then than into about""".split())


def _norm_ar(w: str) -> str:
    w = re.sub(r"[\u064B-\u0652\u0640\u0670]", "", w)
    w = re.sub("[إأآا]", "ا", w).replace("ى", "ي").replace("ة", "ه")
    if len(w) > 4 and w.startswith("ال"):
        w = w[2:]
    for pre in ("وال", "بال", "فال", "كال", "لل"):
        if len(w) > 5 and w.startswith(pre):
            w = w[len(pre):]
            break
    return w


def _words(text: str, ar: bool) -> list[str]:
    out = []
    for w in re.findall(r"[\w\u0600-\u06FF]+", text.lower()):
        if w.isdigit():
            continue
        n = _norm_ar(w) if ar else w
        if len(n) < 3 or n in _AR_STOP or w in _AR_STOP or n in _EN_STOP:
            continue
        out.append(n)
    return out


def _short(text: str, words: int) -> str:
    ws = text.split()
    return " ".join(ws[:words]) + ("…" if len(ws) > words else "")


def quick_ai(lines: list[dict], title: str = "") -> dict:
    """An AI-shaped answer made without AI (summary, points, sections, questions)."""
    ar = _arabic(lines)
    toks = [_words(l["text"], ar) for l in lines]
    freq: dict[str, int] = {}
    for t in toks:
        for w in set(t):
            freq[w] = freq.get(w, 0) + 1
    n = max(1, len(lines))
    # a word that is in nearly every line says little; one said a few times says a lot
    weight = {w: c * (1.0 if c / n < 0.5 else 0.3) for w, c in freq.items() if c >= 2}
    def score(i: int) -> float:
        t = toks[i]
        if len(t) < 4 or len(lines[i]["text"].split()) < 7:
            return 0.0
        return sum(weight.get(w, 0) for w in set(t)) / (len(t) ** 0.5)
    scores = [score(i) for i in range(len(lines))]
    order = sorted(range(len(lines)), key=lambda i: -scores[i])
    picked, seen = [], []
    for i in order:
        st = set(toks[i])
        if not st or any(len(st & o) / max(1, len(st | o)) > 0.5 for o in seen):
            continue  # nearly the same sentence again
        picked.append(i); seen.append(st)
        if len(picked) >= 8:
            break
    top_kw = sorted(weight, key=lambda w: -weight[w])[:6]
    surface: dict[str, str] = {}
    for l in lines:
        for w in re.findall(r"[\w\u0600-\u06FF]+", l["text"]):
            k = _norm_ar(w.lower()) if ar else w.lower()
            if k in top_kw and k not in surface:
                surface[k] = w
    kws = [surface.get(k, k) for k in top_kw]

    summary_idx = sorted(picked[:4])
    summary = _short(" ".join(lines[i]["text"] for i in summary_idx), 110)
    points = [_short(lines[i]["text"], 32) for i in sorted(picked[:7])]

    k = max(3, min(8, n // 25 or 3))
    size = max(1, -(-n // k))
    sections = []
    for c in range(0, n, size):
        idx = range(c, min(n, c + size))
        best = max(idx, key=lambda i: scores[i])
        sections.append({"title": _short(lines[best]["text"], 8), "from": lines[c]["n"]})
    if ar:
        qs = [f"ما الذي قيل في «{w}»؟" for w in kws[:4]]
    else:
        qs = [f"What does the lesson say about “{w}”?" for w in kws[:4]]
    return {
        "title": title or (kws[0] if kws else ""),
        "summary": summary,
        "key_points": points,
        "sections": sections,
        "evidence": [],
        "questions": qs,
        "_provider": "quick",
        "_ui": "ar" if ar else "en",
        "_picked": [lines[i]["n"] for i in sorted(picked)],
    }


def polish_prompt(lines: list[dict], quick: dict, title: str = "") -> tuple[str, str, bool]:
    """A SHORT prompt for the phone's small AI: only the central lines, a small JSON back.
    Kept under ~1,500 tokens so a 0.6B model answers in about a minute."""
    ar = _arabic(lines)
    keep = set(quick.get("_picked") or [])
    # the central lines plus their neighbours, in order, capped
    nums = sorted({m for k in keep for m in (k - 1, k, k + 1) if 1 <= m <= len(lines)})
    body, size = [], 0
    for m in nums:
        t = lines[m - 1]["text"]
        if size + len(t) > 3500:
            break
        body.append(t); size += len(t)
    text = "\n".join(body)
    if ar:
        system = "أنت مساعد دراسي. اكتب بالعربية الفصحى. لا تخترع شيئًا غير موجود في النص. /no_think"
        prompt = (f"عنوان الدرس: {title}\n\nمقاطع من الدرس:\n{text}\n\n"
                  'أعد JSON فقط بهذا الشكل: {"title": "عنوان قصير", "summary": "ملخص في 50-90 كلمة", '
                  '"key_points": ["4-6 نقاط قصيرة"], "questions": ["3-4 أسئلة مراجعة"]}')
    else:
        system = "You are a study assistant. Use only what is in the text. /no_think"
        prompt = (f"Lesson title: {title}\n\nParts of the lesson:\n{text}\n\n"
                  'Return JSON only, in this shape: {"title": "short title", "summary": "50-90 words", '
                  '"key_points": ["4-6 short points"], "questions": ["3-4 review questions"]}')
    return system, prompt, ar


def merge_polish(quick: dict, text: str) -> dict:
    """Quick notes + the phone AI's short answer. Keeps the quick parts if the AI's JSON is bad."""
    out = dict(quick)
    try:
        ai = parse_ai(re.sub(r"<think>.*?</think>", "", text or "", flags=re.S), "phone", quick.get("_ui") == "ar")
    except ValueError:
        return out
    for key in ("title", "summary"):
        if isinstance(ai.get(key), str) and len(ai[key].strip()) > 10:
            out[key] = ai[key].strip()
    for key in ("key_points", "questions"):
        v = [x for x in (ai.get(key) or []) if isinstance(x, str) and x.strip()]
        if len(v) >= 2:
            out[key] = v
    out["_provider"] = "phone"
    return out


def _ask(lines: list[dict], title: str) -> dict:
    system, prompt, ar = prompt_for(lines, title)
    req = {"system": system, "messages": [{"role": "user", "content": prompt}], "max_tokens": 32000, "temperature": 0.2}
    req["task"] = "notes_ar" if ar else "notes"  # the AI router picks the best AI + model for it
    res = llm.complete(req)
    return parse_ai(res["content"][0]["text"], res.get("provider"), ar)


def build(video_id: str, meta: dict | None = None, tr: dict | None = None, save: bool = True) -> dict:
    """Make (or remake) the study document of one transcribed lesson.
    `tr` (a transcript record) may be given directly, as the cloud function does."""
    meta = meta or {}
    tr = tr or load_cached(video_id)
    if not tr:
        raise RuntimeError("no transcript yet")
    lines = _lines(tr)
    if not lines:
        raise RuntimeError("the transcript is empty")
    return assemble(video_id, meta, tr, lines, _ask(lines, meta.get("title") or ""), save=save)


def assemble(video_id: str, meta: dict, tr: dict, lines: list[dict], ai: dict, save: bool = False) -> dict:
    """Turn the AI's answer into the study document (sections over the speaker's own words,
    Quran checked against the mushaf). Also run on the phone, in the browser, for offline notes."""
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
        secs.insert(0, {"title": "مقدمة" if ai.get("_ui") == "ar" else "Introduction", "from": 1})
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
        "duration": tr.get("duration"), "lang": tr.get("lang"), "ui": ai.get("_ui") or "ar",
        "source": meta.get("source") or tr.get("source") or ("telegram" if video_id.startswith("tg-") else ""),
        "summary": ai.get("summary") or "", "key_points": ai.get("key_points") or [],
        "mindmap": ai.get("mindmap") or {}, "sections": secs, "evidence": ev,
        "terms": ai.get("terms") or [], "benefits": ai.get("benefits") or [],
        "rulings": ai.get("rulings") or [], "questions": ai.get("questions") or [],
        "recap": clean_recap(ai.get("recap")), "tashkil": aitext.clean_tashkil(ai.get("tashkil")),
        "lines": lines,
    }
    if save:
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

    def _set(self, video_id: str, frm: tuple, to: str):
        with self.lock:
            it = self.items.get(video_id)
            if it and it["status"] in frm:
                it["status"] = to

    def pause(self, video_id: str):
        self._set(video_id, ("waiting",), "paused")

    def resume(self, video_id: str):
        self._set(video_id, ("paused", "stopped"), "waiting")

    def stop(self, video_id: str):
        self._set(video_id, ("waiting", "paused", "working"), "stopped")

    def forget(self, video_id: str):
        with self.lock:
            self.items.pop(video_id, None)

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
                if it["status"] != "waiting":  # paused or stopped meanwhile
                    continue
                it["status"] = "working"
                try:
                    build(vid, it["meta"])
                    if it["status"] == "stopped" or vid not in self.items:
                        continue  # stopped or deleted while the AI wrote: keep nothing new
                    it["status"] = "done"
                    add_research(vid)  # our own research for Sharia lessons (extra; never fails the notes)
                except Exception as e:  # noqa: BLE001
                    it["tries"] += 1
                    # all AI keys busy: wait and try again a few times
                    if it["tries"] < 4:
                        it.update(status="waiting", error=str(e)[:200])
                        time.sleep(20 * it["tries"])
                    else:
                        it.update(status="error", error=str(e)[:300])


def add_research(video_id: str, force: bool = False) -> dict | None:
    """For an Arabic Sharia lesson: look up ijma, the majority view, grammar and tafsir benefits
    and other benefits in classical books (research.py) and save them with the notes.
    The research is extra: an error leaves the notes as they are."""
    doc = load(video_id)
    import research
    old = (doc or {}).get("research")
    if not doc or (old and not force and (old.get("version") or 1) >= research.VERSION):
        return old
    try:
        import research
        res = research.run(doc)
    except Exception as e:  # noqa: BLE001
        print(f"[research] {video_id}: {type(e).__name__}: {e}"[:300], flush=True)
        return None
    doc = load(video_id)  # it may have changed meanwhile (a word fix)
    if not doc:
        return None
    doc["research"] = res or {"shari": False, "items": {}}
    path(video_id).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return doc["research"]


RECAP_SYSTEM = """أنت مساعد لمعلم شرعي. تكتب خلاصة مراجعة لدرس من ملاحظاته ونصه، بالعربية الفصحى، دون أن تخترع شيئا ليس في الدرس.
أعد JSON فقط."""

RECAP_SCHEMA = """أعد كائن JSON بهذا الشكل:
{"recap": {"headline": "الدرس كله في سطر واحد",
           "parts": [{"title": "عنوان واضح لجزء من الدرس", "points": ["نقطة مراجعة قصيرة وواضحة"]}],
           "rulings": ["الحكم باختصار مع دليله في كلمات"],
           "remember": ["ما يحفظه الطالب: تعريف أو قاعدة أو دليل"],
           "stopped_at": "أين توقف الشيخ في آخر الدرس",
           "next_time": ["ما نراجعه مع الطلاب في أول الدرس القادم قبل أن نكمل"]},
 "tashkil": [{"word": "الكلمة كما كتبت بلا تشكيل", "with": "الكلمة نفسها مشكولة"}]}
- recap: تغطي الدرس كله بالترتيب، بعناوين واضحة ونقاط قصيرة، تصلح لمراجعة الدرس مع الطلاب في الحصة التالية دون البدء من الصفر.
- tashkil: الكلمات الصعبة القراءة فقط: أسماء الأعلام (مثل الربيع بنت معوذ ← الرُّبَيِّع بنت مُعَوِّذ)، والكلمات الغريبة، والكلمات التي يتغير معناها بتغير الحركات. لا تشكل المعروف. شكّل بيقين فقط. الحروف في with هي حروف word نفسها. والكلمة التي تحتمل أكثر من قراءة أو اسم (مثل أبي، سلمة، حزم، عقيل) لا تأتي وحدها أبدا: أعط العبارة كاملة كما وردت مع ما حولها (مثل «أبي بن كعب» ← «أُبَيّ بن كعب»، «بني سلمة» ← «بني سَلِمة»)."""


def add_recap(video_id: str, force: bool = False) -> dict | None:
    """Notes made before the recap existed get one (and the hard-word tashkil) in one AI pass.
    An error leaves the notes as they are."""
    doc = load(video_id)
    if not doc or (doc.get("recap") and not force):
        return (doc or {}).get("recap")
    if (doc.get("ui") or "ar") != "ar":
        return None
    notes = {k: doc.get(k) for k in ("title", "summary", "key_points", "rulings", "benefits", "terms", "questions")}
    notes["sections"] = [s.get("title") for s in doc.get("sections") or []]
    text = "\n".join(l.get("text", "") for l in doc.get("lines") or [])
    prompt = (f"ملاحظات الدرس:\n{json.dumps(notes, ensure_ascii=False)}\n\nنص الدرس كاملا:\n{text}\n\n{RECAP_SCHEMA}")
    try:
        res = llm.complete({"system": RECAP_SYSTEM, "messages": [{"role": "user", "content": prompt}],
                            "max_tokens": 16000, "temperature": 0.2, "task": "notes_ar"})
        ai = aitext.parse_json_obj(res["content"][0]["text"] or "")
    except (llm.ProviderError, ValueError) as e:
        print(f"[recap] {video_id}: {e}"[:300], flush=True)
        return None
    doc = load(video_id)
    if not doc:
        return None
    doc["recap"] = clean_recap(ai.get("recap"))
    if not doc.get("tashkil"):
        doc["tashkil"] = aitext.clean_tashkil(ai.get("tashkil"))
    path(video_id).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return doc["recap"]


_recap_busy: set = set()


def recap_later(video_id: str) -> None:
    """Make the recap in the background, one lesson at a time, once."""
    if video_id in _recap_busy:
        return
    _recap_busy.add(video_id)

    def run():
        with _recap_lock:
            try:
                add_recap(video_id)
            finally:
                _recap_busy.discard(video_id)
    threading.Thread(target=run, daemon=True, name="recap").start()


_recap_lock = threading.Lock()


queue = StudyQueue() if os.environ.get("PS_NO_QUEUE") != "1" else None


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
