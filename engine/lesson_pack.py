"""Lesson Pack autopilot: one lesson -> a slide deck + a guidebook (PDF + Word) + a proofreading report.

Pipeline (BRIEF-lesson-pack-autopilot.md):
  1. input: a link (YouTube, any page), files (PDF/text/audio) or a lesson already here
  2. transcript: the engine's own (Whisper on the PC, captions, text sources)
  3. structure pass (AI)          -> pack JSON
  4. proofread pass (AI, separate) -> list of corrections, applied by code -> fixed JSON
     + rules checked by code: Western digits, no tashkeel outside Quran/hadith,
       hadith sources and gradings (hadith_check.py: printed gradings, cited), contemporary names
  5. Quran check (code, never AI): every ayah from the mushaf JSON (semarketir/quranjson)
  6. matn check: verses against a printed source (the given PDF, else the Shamela
     books in the Turath library); a verse found nowhere is marked unverified
  7. our own research on the lesson's مسائل (research.py), with book credits
  8. render: deck HTML + PDF, guidebook HTML -> PDF, Word twin, page-count check,
     contact sheet + layout flags
Output folder: DATA_DIR/packs/<id>/
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from pathlib import Path

import httpx

import aitext
import hadith_check
import llm
import pack_office
import pack_render
import research
import study
import teach
import teach_page
from config import DATA_DIR

PACK_DIR = DATA_DIR / "packs"
PACK_DIR.mkdir(parents=True, exist_ok=True)
MUSHAF_DIR = DATA_DIR / "mushaf-quranjson"
MUSHAF_DIR.mkdir(parents=True, exist_ok=True)
MUSHAF_URL = "https://raw.githubusercontent.com/semarketir/quranjson/master/source/surah/surah_{}.json"
PAUSE_MARKS = " ۚۖۗۙۛۘ۞۩"
SURAHS = ("الفاتحة البقرة آل_عمران النساء المائدة الأنعام الأعراف الأنفال التوبة يونس هود يوسف الرعد إبراهيم الحجر النحل "
          "الإسراء الكهف مريم طه الأنبياء الحج المؤمنون النور الفرقان الشعراء النمل القصص العنكبوت الروم لقمان السجدة "
          "الأحزاب سبأ فاطر يس الصافات ص الزمر غافر فصلت الشورى الزخرف الدخان الجاثية الأحقاف محمد الفتح الحجرات ق "
          "الذاريات الطور النجم القمر الرحمن الواقعة الحديد المجادلة الحشر الممتحنة الصف الجمعة المنافقون التغابن "
          "الطلاق التحريم الملك القلم الحاقة المعارج نوح الجن المزمل المدثر القيامة الإنسان المرسلات النبأ النازعات "
          "عبس التكوير الانفطار المطففين الانشقاق البروج الطارق الأعلى الغاشية الفجر البلد الشمس الليل الضحى الشرح "
          "التين العلق القدر البينة الزلزلة العاديات القارعة التكاثر العصر الهمزة الفيل قريش الماعون الكوثر الكافرون "
          "النصر المسد الإخلاص الفلق الناس").split()
SURAH_NAME = {i + 1: n.replace("_", " ") for i, n in enumerate(SURAHS)}
assert len(SURAH_NAME) == 114
# Contemporary scholars: their names must not appear (the only allowed one is «الشيخ أبو عبد المعزّ»).
CONTEMPORARY = re.compile(r"(?<![\w])(?:ابن باز|ابن عثيمين|العثيمين|الألباني|الالباني|الفوزان|ابن جبرين|عبد الرزاق البدر|"
                          r"عبد المحسن العباد|مقبل بن هادي|الوادعي|ربيع المدخلي|فركوس|السعدي|الشنقيطي|"
                          r"صالح آل الشيخ|البراك|الراجحي|اللجنة الدائمة|ابن سعدي)(?![\w])")
ALLOWED_NAME = re.compile(r"الشيخ أبو عبد المع[زّ]+")
HARAKAT = re.compile(r"[\u064B-\u0652\u0670\u0653-\u0655]")
DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


# ------------------------------------------------------------ Quran (code only)
_mlock = threading.Lock()


def surah_json(n: int) -> dict:
    f = MUSHAF_DIR / f"surah_{n}.json"
    with _mlock:
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        r = httpx.get(MUSHAF_URL.format(n), timeout=30)
        r.raise_for_status()
        d = r.json()
        f.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        return d


def ayah_text(su: int, num: int) -> str | None:
    try:
        return (surah_json(su).get("verse") or {}).get(f"verse_{num}")
    except (httpx.HTTPError, ValueError):
        return None


def _edge(t: str) -> str:
    return t.strip(PAUSE_MARKS)


def words_window(full: str, said: str) -> str:
    """The part of the ayah the teacher quoted: the run of mushaf words that best matches
    the quoted words (pause marks inside are kept, at the edges stripped). Whole ayah when
    the quote covers most of it or cannot be placed."""
    toks = full.split(" ")
    real = [i for i, t in enumerate(toks) if research.norm(t)]
    want = [w for w in research.norm(said).split() if w]
    if len(want) < 2 or len(want) >= len(real) - 1:
        return _edge(full)
    nt = [research.norm(toks[i]) for i in real]
    import difflib
    # 1) word by word, in order: the quote may skip words (the teacher left part out) or the
    #    mushaf spelling may differ. Span = first to last matched word, never cut in between.
    sim = lambda x, y: x == y or difflib.SequenceMatcher(None, x, y).ratio() >= 0.75
    best_al = None
    for k0 in range(min(2, len(want))):
        for j0 in [j for j, t in enumerate(nt) if sim(want[k0], t)]:
            got, pos = [j0], j0 + 1
            for w in want[k0 + 1:]:
                for j in range(pos, min(len(nt), pos + 8)):
                    if sim(w, nt[j]):
                        got.append(j)
                        pos = j + 1
                        break
            key = (len(got), -(got[-1] - got[0]))
            if not best_al or key > best_al[0]:
                best_al = (key, got)
    if best_al and len(best_al[1]) >= 0.6 * len(want) and len(best_al[1]) >= 2:
        a0, a1 = best_al[1][0], best_al[1][-1]
        if a1 - a0 + 1 >= len(real) - 1:
            return _edge(full)
        return _edge(" ".join(toks[real[a0]:real[a1] + 1]))
    # 2) fallback: the best run of about the quote's length
    best, at = 0.0, None
    L = len(want)
    for s in range(0, len(nt) - L + 1):
        for ln in (L - 1, L, L + 1):
            if ln < 2 or s + ln > len(nt):
                continue
            sc = difflib.SequenceMatcher(None, " ".join(nt[s:s + ln]), " ".join(want)).ratio()
            if sc > best:
                best, at = sc, (s, ln)
    if not at or best < 0.6:
        return _edge(full)
    a, ln = at
    return _edge(" ".join(toks[real[a]:real[a + ln - 1] + 1]))


def fill_quran(pack: dict, report: dict) -> None:
    """Every ayah gets its text from the mushaf JSON. Wrong numbers are re-found from the
    quoted words; an ayah that cannot be found is removed and reported."""
    for sec in pack.get("sections") or []:
        for a in sec.get("ayat") or []:
            try:
                su, num = int(a.get("surah") or 0), int(a.get("num") or 0)
                to = int(a.get("num_to") or num)
            except (TypeError, ValueError):
                su = num = to = 0
            said = str(a.get("said") or "")
            full = ayah_text(su, num) if 1 <= su <= 114 and num >= 1 else None
            ok = bool(full) and (len(research.norm(said).split()) < 2 or study.matches(said, said, full))
            if not ok and said:
                hit = study.find_ayah(said, said)
                if hit:
                    report["quran"].append(f"[{su}:{num}] → [{hit[0]}:{hit[1]}] (رقم الآية صحح من كلماتها)")
                    su, num, to = hit[0], hit[1], hit[1]
                    full = ayah_text(su, num)
            if not full:
                a["text"] = ""
                report["quran"].append(f"آية لم توجد في المصحف وحذفت: {su}:{num} «{said[:50]}»")
                continue
            if to > num:
                parts = []
                for k in range(num, min(to, num + 10) + 1):
                    t = ayah_text(su, k)
                    if t:
                        parts.append(f"{_edge(t)} ({k})")
                a["text"] = " ".join(parts)
                a["num_to"] = min(to, num + 10)
            else:
                a["text"] = words_window(full, said)
            a.update(surah=su, num=num, surah_name=SURAH_NAME[su], source="mushaf")
            report["quran_ok"] += 1


def said_in_lesson(said: str, words: list[str]) -> float:
    """How much of the quoted ayah the teacher really said: share of the quote's words found,
    in a stretch of the lesson about the quote's length (0..1)."""
    import difflib
    want = [w for w in research.norm(said).split() if len(w) > 1]
    if not want or not words:
        return 0.0
    sim = lambda x, y: x == y or difflib.SequenceMatcher(None, x, y).ratio() >= 0.75
    n, best = len(want), 0.0
    first = {j for j, t in enumerate(words) if any(sim(w, t) for w in want[:3])}
    for j in first:
        win = words[max(0, j - 3): j + 2 * n + 4]
        got = sum(1 for w in want if any(sim(w, t) for t in win))
        best = max(best, got / n)
        if best >= 0.99:
            break
    return best


def ayat_said_check(pack: dict, lines: list[dict], report: dict) -> None:
    """Never a verse the teacher did not recite: an ayah whose words are not in the lesson is
    removed; one only partly found is kept and reported for checking."""
    words = research.norm(" ".join(l.get("text", "") for l in lines)).split()
    for sec in pack.get("sections") or []:
        keep = []
        for i, a in enumerate(sec.get("ayat") or []):
            f = said_in_lesson(str(a.get("said") or ""), words)
            ref = f"[{a.get('surah_name') or a.get('surah')}: {a.get('num')}]"
            if f < 0.4:
                report["quran"].append(f"{ref} لم يتلها الشيخ في الدرس، فحذفت ({round(f * 100)}%)")
                a["text"], a["dropped"] = "", True
            elif f < 0.7:
                report["quran"].append(f"{ref} وجد بعض كلماتها فقط في الدرس ({round(f * 100)}%)، تراجع")
            keep.append(a)
        sec["ayat"] = keep


# ------------------------------------------------------------ the AI passes
STRUCT_SYSTEM = """أنت محرر مناهج في مدرسة أويس القرني للقرآن الكريم. تحول درسًا مفرغًا (أسطر مرقمة) إلى حقيبة تعليمية:
عرض شرائح للحصة، ودليل للطالب والمعلم (نحو 18 صفحة A4) فيه الشرح الكامل.
قواعد صارمة:
- اكتب شرح الشيخ بأسلوب مكتوب واضح، دون أن تزيد عليه أحكامًا أو أقوالًا من عندك.
- القرآن: لا تكتب نص أي آية أبدًا. اذكر رقم السورة ورقم الآية، وفي "said" الكلمات كما تلاها الشيخ فقط. الكود يجلب النص من المصحف.
- الحديث: النص كما قاله الشيخ، ومعه مصدره دائمًا. خارج البخاري ومسلم أضف الحكم: «وهو صحيح» أو «وهو حسن» إن ذكره الشيخ. لا تضف حديثًا لا تعرف مصدره.
- لا تذكر أسماء العلماء المعاصرين (المسموح الوحيد: «الشيخ أبو عبد المعزّ»). العلماء المتقدمون لا بأس (مالك، ابن أبي زيد...). لا تذكر اسم الشارح المعاصر نفسه.
- الأسلوب: ترغيب لا ترهيب.
- لا تشكيل في النص العادي ولا في العناوين وملاحظات المعلم. الأرقام غربية (1، 2، 3).
- أبيات المتن: كما تلاها الشيخ (ستقابل على المطبوع بالكود). لا تخترع بيتًا ولا تكمل بيتًا لم يقرأه.
- أعد JSON فقط."""

STRUCT_SCHEMA = """أعد كائن JSON بهذا الشكل:
{
 "title": "اسم الكتاب أو المنظومة المشروحة (قصير)",
 "subtitle": "سطر تعريفي قصير",
 "level": "المادة، مثل: العقيدة",
 "goals": ["5 أهداف للحصة، جملة قصيرة لكل هدف"],
 "teacher_timing": "مدة الدرس وتقسيم الحصة بالدقائق",
 "nazim_intro": {"heading": "الناظم والمنظومة", "author": ["فقرات عن المؤلف كما ذكرها الشيخ"],
                 "text_heading": "المنظومة", "text": ["فقرات عن الكتاب"],
                 "blocks": [{"h3": "عنوان فرعي"}, {"p": "فقرة"}, {"table": {"head": ["..", ".."], "rows": [["..", ".."]]}}],
                 "teacher_note": "للمعلم", "ayat": [], "ahadith": [{"text": "...", "source": "متفق عليه"}],
                 "cards": [{"h": "الناظم", "p": "سطر", "ex": "سطر إضافي"}, {"h": "المنظومة", "p": "سطر", "ex": "سطر"}]},
 "matn": [{"n": 1, "a": "الشطر الأول", "b": "الشطر الثاني"}],
 "matn_parts": [{"title": "عنوان القسم في المتن (إن وجد)", "from": 1}],
 "matn_teacher_note": "كيف تقرأ الأبيات وما يحفظ",
 "sections": [{
   "kicker": "الشرح",
   "heading": "عنوان القسم",
   "verses": [1, 2],
   "lines": [12, 140],
   "blocks": [{"verse": 1}, {"p": "فقرة الشرح مع العلامات"}, {"table": {"head": ["..."], "rows": [["..."]]}}, {"teacher": "صندوق للمعلم وسط القسم (اختياري)"}],
   "ayat": [{"surah": 46, "num": 24, "num_to": null, "said": "الكلمات كما تلاها الشيخ"}],
   "ahadith": [{"text": "نص الحديث بالتشكيل", "source": "متفق عليه"}],
   "teacher_note": "للمعلم: أسئلة يطرحها، فكرة للسبورة، ما يحفظ",
   "slide": {"kicker": "البيت الأول", "title": "عنوان الشريحة", "lead": "جملة (اختياري)",
             "points": [{"h": "عنوان قصير", "p": "سطر أو سطران"}], "ayah": 1, "hadith": null,
             "chips": [], "note": "ملاحظة المعلم للشريحة"}
 }],
 "words_slide": [{"word": "كلمة", "meaning": "معنى قصير"}],
 "glossary": [{"word": "كلمة", "meaning": "معناها"}],
 "fawaid": ["كل فوائد الدرس، كل فائدة جملة"],
 "questions": [{"q": "سؤال مراجعة", "a": "جواب مختصر"}],
 "recap": {"headline": "الدرس كله في سطر واحد",
           "parts": [{"title": "عنوان واضح لجزء من الدرس", "points": ["نقطة مراجعة قصيرة وواضحة"]}],
           "rulings": ["الحكم باختصار مع دليله في كلمات"],
           "remember": ["ما يحفظه الطالب: بيت أو تعريف أو قاعدة أو دليل"],
           "stopped_at": "أين توقف الشيخ في آخر الدرس (آخر بيت أو مسألة)",
           "next_time": ["ما نراجعه مع الطلاب في أول الدرس القادم قبل أن نكمل"]}
}
- recap: خلاصة للمراجعة تغطي الدرس كله بالترتيب، بعناوين واضحة ونقاط قصيرة، تصلح لمراجعة الدرس مع الطلاب في الحصة التالية دون البدء من الصفر.
علامات داخل الفقرات (p و lead و points):
- [[w:كلمات البيت]] لكلمات البيت المشروحة.
- [[q:1]] للآية رقم 1 من ayat هذا القسم داخل السطر، و[[qb:1]] لآية طويلة في صندوق مستقل.
- [[h:1]] للحديث رقم 1 من ahadith هذا القسم.
- **نص** للخط العريض. واكتب ﷺ بعد اسم النبي.
مثال فقرة: "[[w:فأدر العارض المطرا]]: العارض هو السحاب؛ سمي عارضا لأنه يعرض في الأفق، ومنه قول الله تعالى: [[q:1]]."
ملاحظات:
- lines: أول سطر وآخر سطر من أسطر الدرس المرقمة التي يغطيها القسم (الأقسام متتابعة وتغطي الدرس كله).
- sections: أقسام تغطي الدرس كله بالترتيب (عددها بحسب الدرس، 4 على الأقل)، في كل قسم أبياته ({"verse": n} قبل شرح البيت) وشرحه المفصل كما شرحه الشيخ،
  وجداول حيث تفيد المقارنة، وصندوق للمعلم في آخره. إن لم يكن الدرس شرح متن منظوم فاترك matn و verses فارغة.
- slide: لكل فكرة رئيسة في القسم نقطة مختصرة جدًا (كل النقاط، العرض يوزعها على شرائح).
- glossary: كل كلمة غريبة في الدرس (10 على الأقل). questions: أسئلة تغطي كل فوائد الدرس (8 على الأقل). words_slide: أهم الكلمات (6 على الأقل)."""

PROOF_SYSTEM = """أنت مدقق لغوي وشرعي لحقيبة تعليمية عربية. تطبق «طريقة الكلمات نفسها»: لا تعيد الصياغة، بل تصحح الأخطاء فقط.
صحح:
- الإملاء والنحو العربي، وأخطاء التفريغ الآلي الشائعة (مثل: الصبي→الصبا، الجس→الجص، المهيم→المهيمن، العلا/العلى كما في المصدر).
- الأبيات: إن بدا شطر محرفًا في التفريغ فصححه إلى لفظه المطبوع المعروف فقط إن كنت متيقنًا، وإلا فلا تغيره.
- الحديث: يجب أن يكون معه مصدر. خارج البخاري ومسلم يذكر الحكم «وهو صحيح» أو «وهو حسن» إن كان معروفًا يقينًا.
- احذف أي اسم لعالم معاصر (المسموح: «الشيخ أبو عبد المعزّ» فقط) بتعديل الجملة تعديلًا يسيرًا.
- الأسلوب ترغيب لا ترهيب. الأرقام غربية. لا تشكيل في النص العادي والعناوين.
- لا تلمس علامات [[...]] ولا أرقام الآيات.
وأعد كذلك tashkil: الكلمات الصعبة القراءة فقط مما في المدخل: أسماء الأعلام (مثل الربيع بنت معوذ ← الرُّبَيِّع بنت مُعَوِّذ)، والكلمات الغريبة، والكلمات التي يتغير معناها بتغير الحركات. لا تشكل المعروف، وشكّل بيقين فقط. الحروف في with هي حروف word نفسها. والكلمة التي تحتمل أكثر من قراءة أو اسم (مثل أبي، سلمة، حزم، عقيل) لا تأتي وحدها أبدا: أعط العبارة كاملة كما وردت مع ما حولها (مثل «أبي بن كعب» ← «أُبَيّ بن كعب»، «بني سلمة» ← «بني سَلِمة»).
أعد JSON فقط: {"corrections": [{"before": "نص موجود حرفيًا في المدخل", "after": "النص المصحح", "why": "السبب باختصار"}],
 "tashkil": [{"word": "الكلمة بلا تشكيل", "with": "الكلمة نفسها مشكولة"}]}
اجعل before قصيرًا (كلمة إلى جملة) وموجودًا بنصه في المدخل."""


def _request(system: str, prompt: str, max_tokens: int, task: str = "pack") -> dict:
    return {"system": system, "messages": [{"role": "user", "content": prompt}],
            "max_tokens": max_tokens, "temperature": 0.2, "task": task, "json": True}


def _ask(system: str, prompt: str, max_tokens: int, task: str = "pack", need: tuple = ()) -> dict:
    """Ask the AI for one JSON object. It must hold the keys in `need`; if not, ask
    again, twice at most. The raw reply of a failed try is kept in last_bad_reply.txt."""
    last = ""
    for attempt in range(3):
        p = prompt if attempt == 0 else prompt + "\n" * (attempt - 1) + "\n\nأعد كائن JSON واحدًا كاملًا فقط، بلا أي نص قبله أو بعده."
        res = llm.complete(_request(system, p, max_tokens, task))
        last = res["content"][0]["text"] or ""
        try:
            out = parse_json_obj(last)
        except ValueError:
            out = None
        if out is not None and all(k in out for k in need):
            out["_provider"] = res.get("provider")
            return out
        try:
            (DATA_DIR / "last_bad_reply.txt").write_text(last, encoding="utf-8")
        except OSError:
            pass
    raise ValueError(f"the AI did not return the expected JSON ({', '.join(need) or 'object'})")


parse_json_obj = llm.parse_json_obj


def structure(lines: list[dict], meta: dict, matn_source: str = "") -> dict:
    body = "\n".join(f"[{l['n']}] {l['text']}" for l in lines)
    extra = f"\n\nنص المتن المطبوع (الأبيات منه لا من التفريغ):\n{matn_source}" if matn_source else ""
    prompt = (f"السلسلة: {meta.get('series') or ''}\nعنوان المقطع: {meta.get('title') or ''}\nرقم الدرس: {meta.get('lesson') or ''}"
              f"{extra}\n\nأسطر الدرس:\n{body}\n\n{STRUCT_SCHEMA}")
    return _ask(STRUCT_SYSTEM, prompt, 48000, need=("title", "sections"))


EXPAND_SYSTEM = STRUCT_SYSTEM + """
مهمتك الآن: كتابة شرح قسم واحد من الدليل كاملا، من أسطر الدرس الخاصة به.
- اكتب ما شرحه الشيخ في هذه الأسطر: معاني الكلمات، والمعنى الإجمالي، والأدلة، والتنبيهات والأمثلة. أبق كل فائدة، واحذف التكرار والاستطراد.
- ayat: الآيات التي تلاها الشيخ في هذه الأسطر فقط، لا تضف آية من عندك. اذكرها كلها.
- الطول: بقدر ما شرحه الشيخ، بلا حد للصفحات. أبق كل فائدة ودليل ومثال، واحذف التكرار فقط، في فقرات واضحة (3 إلى 6 أسطر لكل فقرة).
- قبل شرح كل بيت ضع {"verse": رقمه}، ثم فقرة تبدأ بكلمات البيت المشروحة [[w:...]].
- ضع جدولا {"table":...} حيث يذكر الشيخ أقساما أو فروقا أو تعدادا.
- يمكن أن تضع صندوقا {"teacher": "..."} وسط القسم إن كان مفيدا، وصندوق teacher_note في آخره دائما."""

EXPAND_SCHEMA = """أعد JSON فقط:
{"blocks": [{"verse": 1}, {"p": "..."}, {"table": {"head": [".."], "rows": [[".."]]}}, {"teacher": "..."}],
 "ayat": [{"surah": 0, "num": 0, "num_to": null, "said": "كلمات الآية كما تلاها الشيخ"}],
 "ahadith": [{"text": "...", "source": "..."}],
 "teacher_note": "..."}
العلامات [[q:N]] و[[qb:N]] و[[h:N]] تشير إلى ترتيب العنصر في ayat و ahadith التي تعيدها أنت هنا (تبدأ من 1)."""


# No page or word target: the guidebook is as long as the lesson needs (owner 12-22).
# The reference guidebook sets only the style and branding.


def _words(blocks) -> int:
    return sum(len(str(x.get("p") or "").split()) for x in blocks or [] if isinstance(x, dict))


def expand(pack: dict, lines: list[dict], note=lambda s: None) -> None:
    """A second AI pass per section: the full explanation from that section's own lines,
    so the guidebook carries everything the teacher said (the first pass only plans).
    Sections run 3 at a time; results are applied in order."""
    secs = pack.get("sections") or []
    n = len(lines)
    verses = {int(v["n"]): v for v in pack.get("matn") or [] if str(v.get("n", "")).isdigit()}
    jobs = []
    for i, sec in enumerate(secs):
        try:
            a, b = (int(x) for x in (sec.get("lines") or [])[:2])
        except (TypeError, ValueError):
            continue
        a, b = max(1, a - 2), min(n, b + 2)
        if b - a < 5:
            continue
        body = "\n".join(f"[{l['n']}] {l['text']}" for l in lines[a - 1:b])
        vs = "\n".join(f"{k}: {verses[k]['a']} ... {verses[k]['b']}" for k in sec.get("verses") or [] if k in verses)
        prompt = (f"عنوان الدليل: {pack.get('title')}\nالقسم: {sec.get('heading')}\n"
                  f"{('أبيات القسم:' + chr(10) + vs) if vs else ''}\n\nأسطر الدرس لهذا القسم:\n{body}\n\n{EXPAND_SCHEMA}")
        jobs.append((i, sec, prompt))
    warm = getattr(llm, "warm", None)   # the phone has no threads: it asks for all the sections at once
    if warm:
        warm([_request(EXPAND_SYSTEM, prompt, 32000) for _, _, prompt in jobs], lambda k: note(f"شرح الأقسام: {k} من {len(jobs)}"))

    def run(job):
        i, sec, prompt = job
        if not warm:
            note(f"شرح القسم {i + 1} من {len(secs)}")
        try:
            return _ask(EXPAND_SYSTEM, prompt, 32000, need=("blocks",))
        except (llm.ProviderError, ValueError):
            return None  # keep the first pass for this section

    if warm:
        outs = [run(j) for j in jobs]
    else:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=3) as pool:
            outs = list(pool.map(run, jobs))
    for (i, sec, _), out in zip(jobs, outs):
        if not out:
            continue
        if _words(out.get("blocks")) > _words(sec.get("blocks")):
            # [[q:N]] / [[h:N]] point into the new lists, so all three move together
            sec["blocks"] = out["blocks"]
            sec["ayat"] = out.get("ayat") or []
            sec["ahadith"] = out.get("ahadith") or []
            if out.get("teacher_note"):
                sec["teacher_note"] = out["teacher_note"]


def _walk(obj, fn, path=()):
    """Apply fn(path, str) -> str to every string in a JSON tree."""
    if isinstance(obj, dict):
        for k in list(obj):
            if not k.startswith("_") and k != "tashkil":  # tashkil keeps its harakat
                obj[k] = _walk(obj[k], fn, path + (k,))
        return obj
    if isinstance(obj, list):
        return [_walk(x, fn, path + (i,)) for i, x in enumerate(obj)]
    if isinstance(obj, str):
        return fn(path, obj)
    return obj


def _is_hadith_text(path: tuple) -> bool:
    return "ahadith" in path and path[-1] == "text"


def proofread(pack: dict, report: dict) -> None:
    """Separate AI pass: a list of corrections; code applies them where the words are found."""
    slim = json.loads(json.dumps(pack, ensure_ascii=False))
    for s in slim.get("sections") or []:
        for a in s.get("ayat") or []:
            a.pop("text", None)
    slim.pop("research", None)
    text = json.dumps(slim, ensure_ascii=False)
    corrections, tashkil = [], []
    for i in range(0, len(text), 100000):   # the whole pack, piece by piece
        out = _ask(PROOF_SYSTEM, text[i:i + 100000], 16000, "proofread", need=("corrections",))
        corrections += out.get("corrections") or []
        tashkil += out.get("tashkil") or []
    for c in corrections:
        if not isinstance(c, dict):
            continue
        before, after = str(c.get("before") or ""), str(c.get("after") or "")
        if not before or before == after or "[[" in before:
            continue
        hits = [0]

        def rep(path, s):
            if path and path[-1] in ("text",) and "ayat" in path:
                return s  # never touch the mushaf text
            if before in s:
                hits[0] += s.count(before)
                return s.replace(before, after)
            return s
        _walk(pack, rep)
        report["corrections"].append({"before": before, "after": after, "why": str(c.get("why") or ""),
                                      "applied": hits[0]})
    pack["tashkil"] = aitext.clean_tashkil(tashkil)


CHECKED_HADITH = DATA_DIR / "checked_hadith.json"


def _hadith_key(text) -> str:
    """A hadith's letters only (no harakat, marks or spaces), first 40, to match the same text."""
    t = HARAKAT.sub("", str(text or ""))
    return re.sub(r"[^\u0621-\u064A]", "", t)[:40]


def checked_hadith_keys() -> list[str]:
    try:
        items = json.loads(CHECKED_HADITH.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    return [k for k in (_hadith_key(x.get("text")) for x in items if isinstance(x, dict)) if len(k) >= 12]


def mark_hadith_checked(text: str, source: str = "", by: str = "teacher") -> dict:
    """The teacher graded this hadith as fine: later packs do not flag it again."""
    try:
        items = json.loads(CHECKED_HADITH.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        items = []
    k = _hadith_key(text)
    if len(k) < 12:
        raise ValueError("the hadith text is too short to match")
    if not any(_hadith_key(x.get("text")) == k for x in items):
        items.append({"text": str(text).strip(), "source": str(source or "").strip(), "by": by, "at": time.time()})
        CHECKED_HADITH.write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"ok": True, "count": len(items)}


def code_rules(pack: dict, report: dict) -> None:
    """Rules code can enforce exactly."""
    def fix(path, s):
        if "ayat" in path and path[-1] == "text":
            return s  # mushaf text: untouched
        t = s.translate(DIGITS)
        if not _is_hadith_text(path):
            t2 = HARAKAT.sub("", t)
            if t2 != t and path[-1] not in ("said",):
                report["rules"]["tashkeel_removed"] += 1
            t = t2
        if t != s and s.translate(DIGITS) != s:
            report["rules"]["digits_fixed"] += 1
        return t
    _walk(pack, fix)
    # hadith: a source always; a grading outside al-Bukhari and Muslim (unless the teacher checked it)
    checked = checked_hadith_keys()
    for where, sec in [("nazim_intro", pack.get("nazim_intro") or {})] + [(s.get("heading", ""), s) for s in pack.get("sections") or []]:
        keep = []
        for h in sec.get("ahadith") or []:
            src = str(h.get("source") or "").strip()
            if not src:
                report["hadith"].append(f"حذف حديث بلا مصدر: «{str(h.get('text'))[:60]}»")
                h["text"] = ""
            elif len(_hadith_key(h.get("text"))) >= 12 and any(k in _hadith_key(h.get("text")) or _hadith_key(h.get("text")) in k for k in checked):
                report.setdefault("hadith_checked", []).append(f"«{str(h.get('text'))[:50]}» [{src}]")
            elif not re.search(r"البخاري|مسلم|متفق|صحيح|حسن", src):
                report["hadith"].append(f"حديث خارج الصحيحين بلا حكم، يراجع: «{str(h.get('text'))[:50]}» [{src}]")
            keep.append(h)
        sec["ahadith"] = keep
    # contemporary names
    def names(path, s):
        for m in CONTEMPORARY.finditer(s):
            if not ALLOWED_NAME.search(s[max(0, m.start() - 20):m.end() + 5]):
                report["names"].append(f"اسم معاصر في {'/'.join(str(x) for x in path[:3])}: «{s[max(0, m.start() - 25):m.end() + 25]}»")
        return s
    _walk(pack, names)


# ------------------------------------------------------------ matn against a printed edition
def _book_label(hit: dict) -> str:
    """Book title with its author, as the library gives them: credit where credit is due."""
    book, author = (hit.get("book") or "").strip(), (hit.get("author") or "").strip()
    return f"{book}، تأليف {author}" if author and author not in book else book


def check_matn(pack: dict, source_text: str, report: dict) -> None:
    """Every verse half is looked up in the printed text given by the user, else in the
    Shamela books (Turath). When found, the printed wording replaces the transcript's.
    A verse found nowhere is kept but marked unverified (never 'reconstructed')."""
    import difflib
    src_lines = [l.strip() for l in re.split(r"[\n\r]+|\s{3,}", source_text or "") if len(l.strip()) > 6]
    src_norm = [research.norm(l) for l in src_lines]
    printed_pages: set = set()
    for v in pack.get("matn") or []:
        found_in = None
        for half in ("a", "b"):
            said = str(v.get(half) or "")
            ns = research.norm(said)
            if len(ns) < 6:
                continue
            best = None
            if src_norm:  # the printed source PDF / text the teacher gave
                for i, ln in enumerate(src_norm):
                    if ns in ln:
                        best = (1.0, src_lines[i], "المتن المطبوع المرفق")
                        break
                    r = difflib.SequenceMatcher(None, ns, ln).ratio()
                    if r > 0.82 and (not best or r > best[0]):
                        best = (r, src_lines[i], "المتن المطبوع المرفق")
            if not best:  # the printed books in Shamela
                hits = research.search(ns, None, 3, "phrase")
                if hits:
                    best = (1.0, None, f"{_book_label(hits[0])} (المكتبة الشاملة)")
                    printed_pages.add((hits[0].get("bookId"), hits[0].get("pageId"), _book_label(hits[0])))
                else:
                    words = ns.split()
                    if len(words) >= 4:  # one wrong word in the transcript: search the rest
                        for cut in range(len(words)):
                            q = " ".join(w for k, w in enumerate(words) if k != cut)
                            for h in research.search(q, None, 3):
                                sn = h["text"]
                                place = research.locate(" ".join(words[max(0, cut - 2):cut + 3]), sn) if cut else None
                                if place or research.norm(q) in research.norm(sn):
                                    best = (0.9, None, f"{_book_label(h)} (المكتبة الشاملة)")
                                    break
                            if best:
                                break
            if best:
                found_in = best[2]
                if best[1] and best[0] < 1.0:
                    # take the printed wording of this half (the closest stretch of the line)
                    m = difflib.SequenceMatcher(None, research.norm(best[1]), ns).find_longest_match(0, len(research.norm(best[1])), 0, len(ns))
                    if m.size > 0.7 * len(ns):
                        pass  # close enough; keep the transcript's spelling, report it
                    report["matn"].append(f"البيت {v.get('n')}: قريب من المطبوع «{best[1][:60]}» — يراجع")
            else:
                found_in = None
                break
        v["verified"] = bool(found_in)
        v["verified_in"] = found_in or ""
        if not found_in:
            report["matn"].append(f"البيت {v.get('n')} لم يوجد في متن مطبوع؛ وضعت عليه علامة «غير مقابل».")
    # second chance: the pages of the printed book where the other verses were found usually
    # hold the whole matn; a verse half the transcript got wrong is taken from there.
    texts = []
    for bid, pid, book in list(printed_pages):
        for d in (0, 1):
            pg = research.page(bid, pid + d) if bid and pid else None
            if pg and pg.get("text"):
                texts.append((pg["text"], book))
    for v in pack.get("matn") or []:
        if v.get("verified") or not texts:
            continue
        fixed = {}
        for half in ("a", "b"):
            got = _printed_half(str(v.get(half) or ""), texts)
            if not got:
                break
            fixed[half] = got
        if len(fixed) == 2:
            for half, (txt, book) in fixed.items():
                if research.norm(txt) != research.norm(v[half]):
                    report["matn"].append(f"البيت {v.get('n')}: «{v[half]}» ← «{txt}» (من {book})")
                    v[half] = txt
            v["verified"], v["verified_in"] = True, f"{fixed['a'][1]} (المكتبة الشاملة)"
            report["matn"] = [m for m in report["matn"] if not m.startswith(f"البيت {v.get('n')} لم يوجد")]
    n_ok = sum(1 for v in pack.get("matn") or [] if v.get("verified"))
    total = len(pack.get("matn") or [])
    places = sorted({v["verified_in"] for v in pack.get("matn") or [] if v.get("verified_in")})
    pack["matn_note"] = (f"الأبيات مقابلة على المطبوع ({'، '.join(places)})" if total and n_ok == total else
                         f"قوبل {n_ok} من {total} بيتا على المطبوع، والباقي عليه علامة" if total else "")


def _printed_half(said: str, texts: list[tuple[str, str]]) -> tuple[str, str] | None:
    """The run of words in a printed page that best matches one verse half (>= 0.8 alike)."""
    import difflib
    want = research.norm(said)
    k = len(want.split())
    if k < 3:
        return None
    best = (0.0, None, None)
    for text, book in texts:
        toks = re.sub(r"[()\[\]«»*\d٠-٩]", " ", text).split()
        nt = [research.norm(t) for t in toks]
        for i in range(len(toks)):
            for ln in (k - 1, k, k + 1):
                if ln < 2 or i + ln > len(toks):
                    continue
                r = difflib.SequenceMatcher(None, " ".join(nt[i:i + ln]), want).ratio()
                if r > best[0]:
                    best = (r, " ".join(toks[i:i + ln]), book)
    if best[0] >= 0.8:
        return HARAKAT.sub("", best[1]).strip(" ,.،:؛"), best[2]
    return None


# ------------------------------------------------------------ the job
def _phone_note(vid: str) -> dict:
    """The notes of a lesson the phone made alone (sent here for safety), or {}."""
    try:
        return json.loads((DATA_DIR / "phone-notes" / f"{Path(vid).name}.json").read_text(encoding="utf-8")).get("doc") or {}
    except (OSError, ValueError, AttributeError):
        return {}


def _transcript(vid: str) -> dict | None:
    tr = study.load_cached(vid)
    if tr:
        return tr
    d = _phone_note(vid)
    return {"title": d.get("title") or "", "segments": d["lines"]} if d.get("lines") else None


def _lines(vid: str) -> tuple[list[dict], dict]:
    tr = _transcript(vid)
    if not tr:
        raise RuntimeError("no transcript yet")
    return study._lines(tr), tr


def _grades_html(rep: dict) -> str:
    """Every grading as printed, with its book and a link. Scholars who differ are all shown."""
    e, out = pack_render.esc, []
    for h in rep.get("hadith_grades") or []:
        gs = "".join(f'<li>{e(hadith_check.line(g))}' + (f' <a href="{e(g["url"])}">المصدر</a>' if g.get("url") else "") + "</li>" for g in h["gradings"])
        tag = " — <b>اختلفت الأحكام عليه، تراجع كلها</b>" if h.get("differ") else ""
        out.append(f"<li>«{e(h['text'])}» [{e(h['source'])}]{tag}<ul>{gs}</ul></li>")
    if rep.get("hadith_offline"):
        out.append("<li>لم تتم مراجعة بعض الأحاديث: تعذر الاتصال بالمكتبة.</li>")
    return "".join(out) or "<li>لا شيء</li>"


def _report_html(pack: dict, rep: dict, checks: dict) -> str:
    e = pack_render.esc
    if checks.get("docx_pages") is None:     # made on the phone: Word and the PDF are drawn when they are saved
        pages = '<p>صنعت هذه الحقيبة على الهاتف: لم يفتحها برنامج Word لعد الصفحات. فحصت الشرائح فقط.</p>'
        if pack.get("quick"):
            pages += '<p class="bad">نسخة سريعة من ملخص الدرس، بلا تدقيق آلي. النسخة الكاملة تحتاج الإنترنت.</p>'
    else:
        pages = (f"<p class=\"{'ok' if checks.get('pages_match') else 'bad'}\">عدد الصفحات: PDF = {checks.get('pdf_pages')}، Word = {checks.get('docx_pages')} "
                 f"({e(checks.get('docx_counted_by'))}) — {'متطابق' if checks.get('pages_match') else 'غير متطابق'}</p>")
    guide = f" · صفحات الدليل: {checks.get('pdf_pages')}" if checks.get("pdf_pages") else ""
    rows = "".join(f"<tr><td>{e(c['before'])}</td><td>{e(c['after'])}</td><td>{e(c['why'])}</td><td>{c['applied']}</td></tr>"
                   for c in rep["corrections"])
    lst = lambda xs: "".join(f"<li>{e(x)}</li>" for x in xs) or "<li>لا شيء</li>"
    r = rep["rules"]
    return f"""<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>تقرير التدقيق · {e(pack.get('title'))}</title><style>
body{{font-family:'IBM Plex Sans Arabic',Tahoma,sans-serif;color:#1E2B26;background:#F3F6F0;margin:0;padding:20px;line-height:1.8}}
h1{{font-family:'Reem Kufi',Tahoma,sans-serif;color:#2E5446;margin:0 0 8px}}h2{{color:#2E5446;font-size:18px;margin:22px 0 6px}}
table{{width:100%;border-collapse:collapse;background:#fff;font-size:14px}}th{{background:#2E5446;color:#FBF7EE;text-align:right;padding:6px}}
td{{border-bottom:1px solid #A7BBA8;padding:6px;vertical-align:top}}.ok{{color:#2E5446}}.bad{{color:#8E3B32}}
.box{{background:#fff;border:1px solid #A7BBA8;border-radius:8px;padding:10px 14px}}@media(max-width:600px){{table{{font-size:12px}}}}
</style></head><body><h1>تقرير التدقيق</h1><p>{e(pack.get('title'))} · الدرس {e(pack.get('lesson'))}</p>
<div class="box">
{pages}
<p>الآيات: {rep['quran_ok']} آية من المصحف (quranjson، الرسم العثماني).</p>
<p>شرائح العرض: {checks.get('slides')}{guide}</p>
<p>قواعد الكود: أرقام صححت {r['digits_fixed']} · تشكيل أزيل من {r['tashkeel_removed']} نصا</p></div>
<h2>التصحيحات (قبل ← بعد، والسبب)</h2><table><tr><th>قبل</th><th>بعد</th><th>السبب</th><th>طبق</th></tr>{rows or '<tr><td colspan=4>لا تصحيحات</td></tr>'}</table>
<h2>القرآن</h2><ul>{lst(rep['quran'])}</ul>
<h2>المتن</h2><ul>{lst(rep['matn'])}</ul>
<h2>الأحاديث</h2><ul>{lst(rep['hadith'])}</ul>
<h2>أحكام أهل العلم على الأحاديث (منقولة من الكتب)</h2><ul>{_grades_html(rep)}</ul>
<h2>أسماء المعاصرين</h2><ul>{lst(rep['names'])}</ul>
<h2>الفحص البصري</h2><ul>{lst(checks.get('flags') or [])}</ul>
{'' if checks.get('docx_pages') is None else '<p>صورة كل الصفحات: contact.jpg</p>'}</body></html>"""


def new_report() -> dict:
    return {"corrections": [], "quran": [], "quran_ok": 0, "matn": [], "hadith": [], "names": [],
            "rules": {"digits_fixed": 0, "tashkeel_removed": 0}}


def make_pack(lines: list[dict], meta: dict, matn_text: str = "", research_step=lambda pack: None,
              note=lambda s: None) -> tuple[dict, dict]:
    """The whole thinking part: lesson lines -> (pack, report). No files are drawn here.
    The PC and the phone (src/lib/packWorker.js) both run this same function."""
    rep = new_report()
    note("بناء هيكل الدرس (الذكاء الاصطناعي)")
    pack = structure(lines, meta, matn_text)
    pack["lesson"] = meta["lesson"]
    pack["video_id"] = meta.get("video_id") or ""
    expand(pack, lines, note)
    note("تدقيق لغوي وشرعي (مرور ثان)")
    try:
        proofread(pack, rep)
    except (llm.ProviderError, ValueError) as e:
        rep["corrections"].append({"before": "-", "after": "-", "why": f"لم يتم التدقيق الآلي: {e}"[:200], "applied": 0})
    code_rules(pack, rep)
    hadith_check.apply(pack, rep, note)
    note("الآيات من المصحف")
    fill_quran(pack, rep)
    ayat_said_check(pack, lines, rep)
    if pack.get("matn"):
        note("مقابلة الأبيات على المطبوع")
        check_matn(pack, matn_text, rep)
    note("بحث إضافي في كتب أهل العلم")
    res = research_step(pack)
    pack["research"] = res if res and res.get("items") else None
    note("دليل التدريس")
    pack["teach"] = teach.make(pack, note)
    return pack, rep


def research_for(pack: dict, meta: dict, note=lambda s: None) -> dict | None:
    """Our own research when the lesson has no notes to start from."""
    try:
        return research.run({"title": meta["title"], "summary": " ".join(pack.get("fawaid") or [])[:800], "ui": "ar",
                             "evidence": []}, note)
    except Exception:  # noqa: BLE001 - research is extra; the pack still gets made
        return None


def build(pid: str, src: dict, note=lambda s: None) -> dict:
    """Make the pack for a lesson whose transcript is ready. src: {video_id, title, series, lesson, matn_text}."""
    (PACK_DIR / pid).mkdir(parents=True, exist_ok=True)
    vid = src["video_id"]
    lines, tr = _lines(vid)
    here = study.load(vid)
    old = here or _phone_note(vid)
    meta = {"title": src.get("title") or old.get("title") or tr.get("title") or "", "video_id": vid,
            "series": src.get("series") or old.get("series") or "", "lesson": src.get("lesson") or old.get("lesson") or 1}

    def research_step(pack):
        res = old.get("research")
        if res and (res.get("version") or 1) < research.VERSION:
            res = None   # made by an older research step: redo it
        if res:
            return res
        return study.add_research(vid) if here else research_for(pack, meta, note)   # add_research also saves it with the notes
    pack, rep = make_pack(lines, meta, src.get("matn_text") or "", research_step, note)
    return render(pid, pack, rep, meta["title"], note)


def pack_from_notes(doc: dict) -> tuple[dict, dict]:
    """A short pack made at once from the study notes, by code: no AI and no internet.
    Everything in it is already in the notes: verses that were checked against the mushaf,
    and the notes' own points, rulings, words and benefits. The full pack replaces it later."""
    rep = new_report()
    txt = lambda x: str(x or "").replace("[[", "").replace("]]", "").strip()
    lines = {int(l.get("n") or i + 1): txt(l.get("text")) for i, l in enumerate(doc.get("lines") or [])}
    evidence = [e for e in doc.get("evidence") or [] if isinstance(e, dict)]
    left_rulings = [r for r in doc.get("rulings") or [] if isinstance(r, dict) and txt(r.get("issue"))]
    secs, n_all = [], len(lines)
    raw = [s for s in doc.get("sections") or [] if isinstance(s, dict)] or [{"title": doc.get("title"), "from": 1, "to": n_all}]
    for s in raw:
        a, b = int(s.get("from") or 1), int(s.get("to") or n_all)
        sec = {"kicker": "الشرح", "heading": txt(s.get("title")) or "الدرس", "verses": [], "lines": [a, b],
               "blocks": [], "ayat": [], "ahadith": [], "teacher_note": ""}
        points = []
        if txt(s.get("summary")):
            sec["blocks"].append({"p": txt(s["summary"])})
        for e in evidence:
            if not a <= int(e.get("line_from") or 0) <= b:
                continue
            said, src = txt(e.get("said")), txt(e.get("source"))
            if e.get("type") == "quran" and e.get("verified") and e.get("exact"):
                su, num = int(e.get("surah") or 0), int(e.get("ayah_from") or 0)
                sec["ayat"].append({"surah": su, "num": num, "num_to": e.get("ayah_to"), "said": said, "text": re.sub(r"\s*﴿[^﴾]*﴾\s*$", "", e["exact"]),
                                    "surah_name": SURAH_NAME.get(su, ""), "source": "mushaf"})
                rep["quran_ok"] += 1
                sec["blocks"].append({"p": f"{txt(e.get('point'))} [[q:{len(sec['ayat'])}]]".strip()})
            elif e.get("type") == "hadith" and said and src:
                sec["ahadith"].append({"text": said, "source": src})
                sec["blocks"].append({"p": f"{txt(e.get('point'))} [[h:{len(sec['ahadith'])}]]".strip()})
            elif said and e.get("type") != "quran":
                who = f" ({src})" if src else ""
                sec["blocks"].append({"p": f"{txt(e.get('point'))}: «{said}»{who}".lstrip(": ")})
            if txt(e.get("point")) and all(x["p"] != txt(e["point"]) for x in points):
                points.append({"h": "", "p": txt(e["point"])})
        body = " ".join(lines[k] for k in range(a, b + 1) if k in lines)
        words = body.split()          # what the teacher said, in his own words, in short paragraphs
        for i in range(0, len(words), 70):
            sec["blocks"].append({"p": " ".join(words[i:i + 70])})
        sec["slide"] = {"kicker": "", "title": sec["heading"], "lead": txt(s.get("summary")), "points": points or
                        [{"h": "", "p": " ".join(words[:40]) + ("…" if len(words) > 40 else "")}] if words or points else [],
                        "ayah": 1 if sec["ayat"] else None, "hadith": 1 if sec["ahadith"] else None, "chips": [], "note": ""}
        secs.append(sec)
    if left_rulings and secs:
        secs[-1]["blocks"].append({"table": {"head": ["المسألة", "الحكم", "الدليل"], "rows": [
            [txt(r.get("issue")), txt(r.get("ruling")), txt(r.get("evidence"))] for r in left_rulings]}})
    terms = [{"word": txt(t.get("term")), "meaning": txt(t.get("meaning"))} for t in doc.get("terms") or [] if isinstance(t, dict) and txt(t.get("term"))]
    qs = [q if isinstance(q, dict) else {"q": q, "a": ""} for q in doc.get("questions") or []]
    pack = {"title": txt(doc.get("series") or doc.get("title") or doc.get("ai_title")), "subtitle": txt(doc.get("ai_title") or doc.get("title")),
            "level": "", "goals": [txt(x) for x in (doc.get("key_points") or [])[:5]], "teacher_timing": "", "matn": [], "matn_parts": [],
            "sections": secs, "words_slide": terms[:8], "glossary": terms, "fawaid": [txt(b) for b in doc.get("benefits") or [] if txt(b)],
            "questions": [{"q": txt(q.get("q")), "a": txt(q.get("a"))} for q in qs if txt(q.get("q"))],
            "recap": doc.get("recap") if isinstance(doc.get("recap"), dict) else None,
            "research": doc.get("research") if (doc.get("research") or {}).get("items") else None,
            "tashkil": doc.get("tashkil") or [], "lesson": doc.get("lesson") or 1, "video_id": doc.get("video_id") or "", "quick": True}
    code_rules(pack, rep)
    pack["teach"] = teach.make(pack, ai=False)
    return pack, rep


def teach_html(pack: dict) -> str:
    """The page of the teaching guide, or "" when this pack has none. A fault here never costs the slides or the guidebook."""
    if not pack.get("teach"):
        return ""
    try:
        return teach_page.page(pack)
    except Exception as e:  # noqa: BLE001
        print(f"teaching guide: {type(e).__name__}: {e}", flush=True)
        return ""


def draw_teach(out: Path, pack: dict, name: str) -> tuple[dict, dict]:
    """teach.html and its PDF. -> (files, {pages, flags})"""
    html = teach_html(pack)
    if not html:
        return {}, {}
    page, pdf = out / "teach.html", out / f"تدريس-{name}.pdf"
    page.write_text(html, encoding="utf-8")
    drawn = pack_office.guide_pdf(page, pdf)
    for old in out.glob("تدريس-*.pdf"):
        if old != pdf:
            old.unlink(missing_ok=True)
    return {"teach": page.name, "teach_pdf": pdf.name}, {"teach_pages": pack_office.pdf_pages(pdf), "teach_flags": [f"teaching guide, overflow: {x}" for x in drawn["overflow"]]}


def add_teach(pid: str, note=lambda s: None, go=lambda: True) -> dict | None:
    """The teaching guide for a pack that is finished already. The slides and the guidebook stay as they are, file by file."""
    out = PACK_DIR / pid
    pack = json.loads((out / "pack.json").read_text(encoding="utf-8"))
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    pack["teach"] = teach.make(pack, note)
    if not go():
        return None
    note("رسم دليل التدريس")
    files, checks = draw_teach(out, pack, pack_office.safe_name(pack.get("title") or result.get("title")))
    if not files:
        raise ValueError("The teaching guide could not be drawn.")
    (out / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=1), encoding="utf-8")
    result["files"].update(files)
    result["checks"].update(checks)
    (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    return result


def rerender(pid: str, note=lambda s: None) -> dict:
    """Look up the hadith gradings again and draw the files of a finished pack. No AI."""
    out = PACK_DIR / pid
    pack = json.loads((out / "pack.json").read_text(encoding="utf-8"))
    rep = json.loads((out / "result.json").read_text(encoding="utf-8"))["report"]
    hadith_check.apply(pack, rep, note)
    return render(pid, pack, rep, pack.get("title") or "", note)


def render(pid: str, pack: dict, rep: dict, title: str = "", note=lambda s: None) -> dict:
    """pack JSON -> deck, guidebook (PDF + Word), checks and report."""
    out = PACK_DIR / pid
    (out / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=1), encoding="utf-8")
    name = pack_office.safe_name(pack.get("title") or title)
    note("رسم الشرائح")
    deck_html = out / "deck.html"
    deck_html.write_text(pack_render.deck(pack), encoding="utf-8")
    dk = pack_office.deck_pdf(deck_html, out / "deck.pdf")
    if dk.get("html"):  # keep the shrunk slides in the HTML deck too
        deck_html.write_text(dk["html"], encoding="utf-8")
    note("رسم الدليل PDF")
    guide_html = out / "guide.html"
    guide_html.write_text(pack_render.guidebook(pack), encoding="utf-8")
    pdf = out / f"دليل-{name}.pdf"
    gd = pack_office.guide_pdf(guide_html, pdf)
    note("نسخة Word")
    docx = out / f"دليل-{name}.docx"
    pack_office.word_twin(pdf, docx)
    for old in out.glob("دليل-*"):  # a rebuilt pack keeps one guidebook, not one per old title
        if old.suffix in (".pdf", ".docx") and old not in (pdf, docx):
            old.unlink(missing_ok=True)
    pdf_n = pack_office.pdf_pages(pdf)
    docx_n, how = pack_office.word_pages(docx)
    note("الفحص البصري")
    heads = [s.get("heading", "") for s in pack.get("sections") or []] + ["معاني الكلمات", "فوائد الدرس", "أسئلة المراجعة"] + (["خلاصة الدرس للمراجعة"] if pack.get("recap") else [])
    verses = [v.get("a", "") for v in pack.get("matn") or []]
    vis = pack_office.visual_check(pdf, out / "contact.jpg", heads, verses)
    flags = [f"overflow: {x}" for x in gd["overflow"]] + vis["flags"] + [f"slide {i} is too full" for i in dk["too_full"]]
    checks = {"pdf_pages": pdf_n, "docx_pages": docx_n, "docx_counted_by": how, "pages_match": pdf_n == docx_n,
              "slides": pack_office.pdf_pages(out / "deck.pdf"), "flags": flags}
    note("رسم دليل التدريس")
    t_files, t_checks = draw_teach(out, pack, name)
    checks.update(t_checks)
    flags += t_checks.get("teach_flags") or []
    if not checks["pages_match"]:
        flags.append(f"PDF has {pdf_n} pages but Word shows {docx_n}")
    (out / "report.html").write_text(_report_html(pack, rep, checks), encoding="utf-8")
    result = {"files": {"deck": "deck.html", "deck_pdf": "deck.pdf", "pdf": pdf.name, "docx": docx.name,
                        "report": "report.html", "contact": "contact.jpg", **t_files},
              "checks": checks, "report": rep, "title": pack.get("title"), "lesson": pack.get("lesson"),
              "provider": pack.get("_provider")}
    (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    return result


# ------------------------------------------------------------ background jobs
class PackJobs:
    """One pack at a time (it uses the browser and Word). A job first waits for the
    lesson's transcript (a new link is listened to by the engine), then builds."""

    def __init__(self, source_job=lambda jid: None):
        self.source_job = source_job  # reads a Sources job (the link being read)
        self.jobs: dict[str, dict] = {}
        self.lock = threading.Lock()
        self._load()
        threading.Thread(target=self._run, daemon=True, name="packs").start()

    def _load(self):
        for f in PACK_DIR.glob("*/job.json"):
            try:
                j = json.loads(f.read_text(encoding="utf-8"))
                if j.get("status") in ("waiting", "working"):
                    j["status"] = "waiting"  # the engine restarted: carry on
                self.jobs[j["id"]] = j
            except (OSError, ValueError):
                continue

    def adopt(self):
        """Lesson packs copied from the cloud engine: show them without a restart."""
        for f in PACK_DIR.glob("*/job.json"):
            try:
                j = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            with self.lock:
                mine = self.jobs.get(j.get("id"))
                if j.get("id") and j.get("status") not in ("waiting", "working") and (not mine or mine["status"] not in ("waiting", "working")):
                    self.jobs[j["id"]] = j

    def _save(self, j: dict):
        d = PACK_DIR / j["id"]
        d.mkdir(parents=True, exist_ok=True)
        (d / "job.json").write_text(json.dumps(j, ensure_ascii=False), encoding="utf-8")

    def add(self, src: dict) -> dict:
        pid = uuid.uuid4().hex[:10]
        j = {"id": pid, "src": src, "status": "waiting", "stage": "ينتظر التفريغ", "error": None,
             "created": time.time(), "result": None}
        with self.lock:
            self.jobs[pid] = j
        self._save(j)
        return dict(j)

    def get(self, pid: str) -> dict | None:
        with self.lock:
            j = self.jobs.get(pid)
            return json.loads(json.dumps(j)) if j else None

    def list(self) -> list[dict]:
        with self.lock:
            return sorted((json.loads(json.dumps(j)) for j in self.jobs.values()), key=lambda j: -j["created"])

    def stop(self, pid: str):
        with self.lock:
            j = self.jobs.get(pid)
            if j and j["status"] in ("waiting", "working"):
                # stopping the teaching guide of a finished pack: the pack itself stays ready
                j["status"] = "done" if j.pop("want", None) else "stopped"
                self._save(j)

    def teach(self, pid: str) -> dict | None:
        """Make (or make again) the teaching guide of a finished pack."""
        with self.lock:
            j = self.jobs.get(pid)
            if not j or not j.get("result") or not (PACK_DIR / pid / "pack.json").exists():
                return None
            if j["status"] not in ("waiting", "working"):
                j.update(status="waiting", stage="دليل التدريس", error=None, want=f"teach:{time.time()}")
                self._save(j)
            return dict(j)

    def _teach(self, j: dict):
        want = j["want"]
        go = lambda: j.get("want") == want  # noqa: E731   False when it was stopped

        def note(s):
            if go():
                j["stage"] = s
        try:
            res, err = add_teach(j["id"], note, go), None
        except Exception as e:  # noqa: BLE001
            res, err = None, f"{type(e).__name__}: {e}"[:400]
        with self.lock:
            if go():
                j.pop("want", None)
                j.update(status="done", stage="جاهز", error=err, result=res or j["result"])
                self._save(j)

    def delete(self, pid: str):
        import shutil
        with self.lock:
            self.jobs.pop(pid, None)
        shutil.rmtree(PACK_DIR / pid, ignore_errors=True)

    def _run(self):
        while True:
            time.sleep(3)
            with self.lock:
                todo = [j for j in self.jobs.values() if j["status"] == "waiting"]
            for j in sorted(todo, key=lambda x: x["created"]):
                if j.get("want"):
                    j["status"] = "working"
                    self._save(j)
                    self._teach(j)
                    continue
                src = j["src"]
                if not src.get("video_id") and src.get("source_job"):
                    sj = self.source_job(src["source_job"]) or {}
                    if sj.get("status") == "error":
                        j.update(status="error", error=sj.get("error") or "The link could not be read.")
                        self._save(j)
                        continue
                    if sj.get("status") == "done" and sj.get("items"):
                        it0 = sj["items"][0]
                        src["video_id"] = it0 if isinstance(it0, str) else (it0.get("video_id") or it0.get("id"))
                        src.setdefault("title", sj.get("title") or "")
                    else:
                        continue
                if not src.get("video_id") or not _transcript(src["video_id"]):
                    if time.time() - j["created"] > 6 * 3600:
                        j.update(status="error", error="The lesson was not written out in 6 hours.")
                        self._save(j)
                    continue
                j.update(status="working", stage="بدء")
                self._save(j)

                def note(s, j=j):
                    j["stage"] = s
                try:
                    res = build(j["id"], src, note)
                    if j["status"] == "stopped":
                        continue
                    j.update(status="done", stage="جاهز", result=res)
                except Exception as e:  # noqa: BLE001
                    j.update(status="error", error=f"{type(e).__name__}: {e}"[:400])
                self._save(j)


jobs = None


def start(source_job=lambda jid: None):
    global jobs
    if jobs is None:
        jobs = PackJobs(source_job)
    return jobs
