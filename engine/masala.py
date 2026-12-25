"""تصوير المسائل: one question of the Sharia, laid out from the books of the scholars.

The student names a مسألة (for example «القصر في السفر»). The engine reads the books and lays out: what the
question is, what is agreed, the views and who held them, the evidence and the answers of both sides, the
strength of the hadith, why the scholars differed, the early and the late scholars, and the ترجيح of the
scholars of the Salafi way in their own words. Then he can go on asking («ما ترجيح شيخ الإسلام؟»).

The one rule: nothing is invented.
  * every sentence is cut from a passage that this code opened (research.locate: the same words, or it is dropped);
  * who said it is checked too: the name must stand beside the quote, or he is the author of the book;
  * consensus and majority need the words of consensus and majority in the quote itself;
  * a second reading (another AI call, that sees the text around the quote) throws out what is misread:
    an opponent's words, a doubt the author answers, another question, the editor's preface;
  * verses come from the mushaf file, the places and gradings of hadith from the hadith data, by code;
  * the ترجيح is always the words of a named scholar. The app has no opinion, and says when it found nothing.
Our own words are only labels (names of views and headings), and the page says so.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time

import library
import llm
import research
import study
from aitext import parse_json_obj
from research import locate, norm

SCHEMA = 1
EARLY = 900                       # death year (AH) up to which a scholar is counted with the early ones

# id in the library -> (name on the page, death AH, group, other names a student may use).
# t = one of the scholars whose ترجيح is shown as such: the imams of the Sunnah, then the scholars of the Salafi way.
# h/m/s/n/z = the four schools and the Zahiris: their books give the views, the evidence and the answers.
# d = books of hadith and its gradings. Only authors on this list are read.
S = {
    214: ("الإمام مالك", 179, "tm", "مالك"), 20: ("الإمام الشافعي", 204, "ts", "الشافعي"),
    220: ("الإمام أحمد بن حنبل", 241, "tn", "أحمد|ابن حنبل"), 1134: ("إسحاق بن منصور الكوسج", 251, "n", "الكوسج"),
    59: ("ابن جرير الطبري", 310, "t", "الطبري|ابن جرير"), 236: ("ابن خزيمة", 311, "td", "ابن خزيمة"),
    286: ("ابن المنذر", 319, "t", "ابن المنذر"), 264: ("الآجري", 360, "t", "الآجري"), 143: ("ابن بطة", 387, "t", "ابن بطة"),
    144: ("اللالكائي", 418, "t", "اللالكائي"), 76: ("ابن عبد البر", 463, "tm", "ابن عبد البر"), 4: ("البغوي", 516, "ts", "البغوي"),
    474: ("ابن قدامة", 620, "tn", "ابن قدامة|الموفق"),
    54: ("شيخ الإسلام ابن تيمية", 728, "tn", "ابن تيمية|ابن تيميه|شيخ الإسلام"), 14: ("ابن القيم", 751, "tn", "ابن القيم|ابن قيم"),
    3: ("ابن كثير", 774, "t", "ابن كثير"), 184: ("ابن رجب", 795, "tn", "ابن رجب"),
    152: ("محمد بن عبد الوهاب", 1206, "tn", "محمد بن عبد الوهاب|ابن عبد الوهاب"),
    128: ("عبد الرحمن السعدي", 1376, "t", "السعدي|ابن سعدي"), 1226: ("فيصل آل مبارك", 1376, "t", "فيصل آل مبارك"),
    178: ("عبد الرحمن المعلمي", 1386, "td", "المعلمي"), 591: ("محمد بن إبراهيم آل الشيخ", 1389, "t", "محمد بن إبراهيم"),
    32: ("عبد الرحمن ابن قاسم", 1392, "tn", "ابن قاسم"), 114: ("محمد الأمين الشنقيطي", 1393, "t", "الشنقيطي"),
    593: ("تقي الدين الهلالي", 1407, "t", "الهلالي"), 1077: ("حمود التويجري", 1413, "t", "التويجري"),
    69: ("محمد أمان الجامي", 1415, "t", "الجامي"), 67: ("ابن باز", 1420, "t", "ابن باز"), 414: ("الألباني", 1420, "td", "الألباني|الالباني"),
    57: ("ابن عثيمين", 1421, "t", "ابن عثيمين|العثيمين"), 1224: ("مقبل الوادعي", 1422, "td", "الوادعي|مقبل"),
    599: ("عبد الله البسام", 1423, "t", "البسام"), 145: ("بكر أبو زيد", 1429, "t", "بكر أبو زيد"),
    445: ("محمد علي آدم الأثيوبي", 1442, "td", "الأثيوبي|الإثيوبي"), 147: ("اللجنة الدائمة للإفتاء", None, "t", "اللجنة الدائمة|اللجنة"),
    62: ("صالح الفوزان", None, "t", "صالح الفوزان|الفوزان"), 185: ("عبد المحسن العباد", None, "t", "العباد"),
    175: ("عبد الرحمن البراك", None, "t", "البراك"), 63: ("عبد العزيز الراجحي", None, "t", "الراجحي"),
    913: ("عبد الله بن صالح الفوزان", None, "t", "عبد الله الفوزان"), 1156: ("عبد الكريم الخضير", None, "t", "الخضير"),
    1068: ("عبد العزيز آل الشيخ", None, "t", "عبد العزيز آل الشيخ"), 61: ("صالح آل الشيخ", None, "t", "صالح آل الشيخ"),
    936: ("عبد الرزاق البدر", None, "t", "عبد الرزاق البدر"),
    277: ("محمد بن الحسن الشيباني", 189, "h", "محمد بن الحسن"), 169: ("الطحاوي", 321, "h", "الطحاوي"), 441: ("السرخسي", 483, "h", "السرخسي"),
    102: ("الكاساني", 587, "h", "الكاساني"), 1454: ("المرغيناني", 593, "h", "المرغيناني"), 1122: ("فخر الدين الزيلعي", 743, "h", "فخر الدين الزيلعي"),
    71: ("بدر الدين العيني", 855, "hd", "العيني"), 562: ("ابن الهمام", 861, "h", "ابن الهمام"), 564: ("ابن نجيم", 970, "h", "ابن نجيم"),
    558: ("ابن عابدين", 1252, "h", "ابن عابدين"),
    428: ("ابن أبي زيد القيرواني", 386, "m", "ابن أبي زيد"), 1047: ("القاضي عبد الوهاب", 422, "m", "القاضي عبد الوهاب"),
    1105: ("ابن رشد الجد", 520, "m", "ابن رشد الجد"), 336: ("ابن رشد الحفيد", 595, "m", "ابن رشد"), 615: ("القرافي", 684, "m", "القرافي"),
    568: ("خليل بن إسحاق", 776, "m", "خليل"), 570: ("الحطاب", 954, "m", "الحطاب"), 575: ("الدسوقي", 1230, "m", "الدسوقي"),
    429: ("المزني", 264, "s", "المزني"), 109: ("الماوردي", 450, "s", "الماوردي"), 1023: ("العمراني", 558, "s", "العمراني"),
    434: ("الرافعي", 623, "s", "الرافعي"), 44: ("النووي", 676, "sd", "النووي"), 136: ("الخطيب الشربيني", 977, "s", "الشربيني"),
    988: ("المجد ابن تيمية", 652, "n", "المجد"), 578: ("ابن أبي عمر", 682, "n", "ابن أبي عمر"), 579: ("ابن مفلح", 763, "n", "ابن مفلح"),
    1356: ("الزركشي الحنبلي", 772, "n", "الزركشي"), 580: ("المرداوي", 885, "n", "المرداوي"), 581: ("البهوتي", 1051, "n", "البهوتي"),
    2: ("ابن حزم", 456, "z", "ابن حزم"), 310: ("محمد بن نصر المروزي", 294, "x", "المروزي"), 1688: ("ابن هبيرة", 560, "x", "ابن هبيرة"),
    1100: ("ابن القطان", 628, "x", "ابن القطان"), 141: ("الصنعاني", 1182, "xd", "الصنعاني"), 100: ("الشوكاني", 1250, "xd", "الشوكاني"),
    313: ("الخطابي", 388, "d", "الخطابي"), 74: ("البيهقي", 458, "d", "البيهقي"), 223: ("الدارقطني", 385, "d", "الدارقطني"),
    119: ("ابن أبي حاتم", 327, "d", "ابن أبي حاتم"), 217: ("الترمذي", 279, "d", "الترمذي"), 79: ("ابن عبد الهادي", 744, "d", "ابن عبد الهادي"),
    362: ("الذهبي", 748, "d", "الذهبي"), 88: ("جمال الدين الزيلعي", 762, "d", "الزيلعي"), 709: ("ابن الملقن", 804, "d", "ابن الملقن"),
    202: ("ابن حجر العسقلاني", 852, "d", "ابن حجر"), 589: ("ابن دقيق العيد", 702, "d", "ابن دقيق العيد"), 1145: ("أحمد شاكر", 1377, "td", "أحمد شاكر"),
    170: ("ابن أبي العز", 792, "t", "ابن أبي العز"), 379: ("عثمان بن سعيد الدارمي", 280, "t", "الدارمي"), 1079: ("البربهاري", 329, "t", "البربهاري"),
    172: ("عبد الرحمن بن حسن آل الشيخ", 1285, "t", "عبد الرحمن بن حسن"), 1033: ("عبد الله الغنيمان", None, "t", "الغنيمان"),
}
FERKOUS = "f"                     # his fatwas come from his own site
F = ("محمد علي فركوس", None, "t", "فركوس")
SCHOOLS = {"h": "الحنفية", "m": "المالكية", "s": "الشافعية", "n": "الحنابلة", "z": "الظاهرية"}
SCHOOL_WORDS = {"h": r"حنف|حنيف|اصحاب الراي|ابي يوسف|اصحابنا", "m": r"مالك|اصحابنا", "s": r"شافع|اصحابنا", "n": r"حنبل|احمد|حنابل|اصحابنا",
                "z": r"ظاهر|داود|حزم|اصحابنا"}
# each of these is asked alone, so that a big library of one scholar does not hide the others
ALONE = [54, 14, 128, 591, 114, 67, 414, 57, 147, 1224, 62, 185, 599, 175, 63, 445]
TOGETHER = [1226, 178, 32, 593, 1077, 69, 145, 913, 1156, 1068, 61, 152, 184, 936, 1145, 1033]
IMAMS = [59, 236, 286, 76, 474, 4, 220, 20, 214, 264, 144, 3]
CREED = [379, 236, 264, 143, 1079, 144, 54, 14, 170, 172, 152, 936, 61, 1033, 69]

ROLES = {"tasawwur": "تصوير المسألة", "ittifaq": "محل الاتفاق", "ijma": "حكاية الإجماع", "jumhur": "قول الجمهور", "view": "من قال به",
         "dalil": "دليل", "radd": "جواب عن دليل", "sabab": "سبب الخلاف", "isnad": "الكلام على السند", "wajh": "وجه الترجيح", "tarjih": "ترجيح"}
KINDS = {"quran": "من القرآن", "sunnah": "من السنة", "ijma": "من الإجماع", "athar": "من آثار الصحابة والسلف", "qiyas": "من القياس",
         "aql": "من النظر والعقل", "lugha": "من اللغة والبيان", "other": "أدلة أخرى"}


def who(aid) -> tuple:
    return F if aid == FERKOUS else S.get(aid) or ("", None, "", "")


def is_t(aid) -> bool:
    return "t" in who(aid)[2]


def key_of(title: str) -> str:
    return "m-" + hashlib.sha1(norm(title).encode()).hexdigest()[:12]


# ------------------------------------------------------------ the AI (it plans, picks and checks; it never writes the content)
class Stopped(Exception):
    pass


def _req(system: str, prompt: str, max_tokens: int) -> dict:
    return {"system": system, "messages": [{"role": "user", "content": prompt}], "max_tokens": max_tokens, "temperature": 0.1, "task": "masala", "json": True}


LISTS = {"items": {"p", "quote", "role"}, "checks": {"id", "ok"}, "reads": {"id", "type"}, "groups": {"side", "dalil"}, "views": {"label"}}


def _rows(text: str, need: str) -> list:
    """The rows of a list that came without its name, under another name, or cut in many small lists. The reply must be whole."""
    start = re.search(r"[\[{]", text)
    if not start or need not in {*LISTS, "ids"}:
        return []
    try:
        top, _ = json.JSONDecoder().raw_decode(text, start.start())
    except ValueError:
        return []
    if need == "ids":
        return top if isinstance(top, list) and all(isinstance(x, str) for x in top) else []

    def walk(x):
        if isinstance(x, dict) and LISTS[need] <= set(x):
            return [x]
        return [r for y in (x.values() if isinstance(x, dict) else x if isinstance(x, list) else ()) for r in walk(y)]
    return walk(top)


def _one(req: dict, need: str) -> dict:
    last = None
    for more in ("", "\n\nأعد كائن JSON واحدًا كاملًا فقط، بلا أي نص قبله أو بعده."):
        r = dict(req)
        if more:
            r["messages"] = [{"role": "user", "content": req["messages"][0]["content"] + more}]
        try:
            text = llm.complete(r)["content"][0]["text"] or ""
            rows, out = _rows(text, need), {}
            try:
                out = parse_json_obj(text)
            except ValueError as e:
                last = e
            if need in out and len(rows) <= len(out[need] if isinstance(out[need], list) else [0]):
                return out
            if rows:
                return {need: rows}
            print("masala: not the right form:", need, text[:400])
        except ValueError as e:
            last = e
    raise ValueError(f"The AI did not answer in the right form. {last or ''}".strip())


def _all(reqs: list[dict], need: str, note, label: str) -> list[dict]:
    """The same kind of question for several parts, 3 at a time."""
    say = lambda n: note(f"{label} ({n}/{len(reqs)})") if len(reqs) > 1 else note(label)  # noqa: E731
    say(0)
    if getattr(llm, "warm", None):          # the phone: ask them side by side, then read the answers
        llm.warm(reqs, say)
        return [_one(r, need) for r in reqs]
    from concurrent.futures import ThreadPoolExecutor, as_completed
    out: list = [None] * len(reqs)
    with ThreadPoolExecutor(3) as ex:
        jobs = {ex.submit(_one, r, need): i for i, r in enumerate(reqs)}
        try:
            for n, f in enumerate(as_completed(jobs), 1):
                out[jobs[f]] = f.result()
                say(n)
        except BaseException:
            for f in jobs:
                f.cancel()
            raise
    return out


PLAN_SYSTEM = """أنت باحث في الفقه المقارن والعقيدة على منهج أهل السنة. مهمتك أن تخطط للبحث في كتب أهل العلم، لا أن تجيب.
لا تكتب حكمًا ولا قولًا ولا دليلًا على أنه ثابت: كل ما تكتبه كلمات بحث وتسميات فقط. أعد JSON فقط."""
PLAN = """طلب الطالب: «{q}»

أعد كائن JSON بهذا الشكل:
{{"shari": true, "title": "اسم المسألة كما تسمى في كتب الفقه", "question": "سؤال المسألة الرئيس في جملة واحدة", "kind": "fiqh|aqida",
 "search": ["عبارة بحث", "عبارة ثانية", "عبارة ثالثة"], "sabab": "عبارة بحث عن سبب الخلاف فيها",
 "ayat": ["4:101"], "ahadith": ["أول ألفاظ حديث مشهور في المسألة"], "words": ["قصر", "سفر"],
 "related": ["مسألة قريبة"]}}
- shari: هل هذا سؤال في علم شرعي؟ إن لم يكن فأعد false.
- إن كان الطلب بابًا واسعًا فاختر أصل مسائله (حكمه)، واجعل بقية المسائل في related (من 3 إلى 8، كل واحدة تصلح طلبًا مستقلًا).
- search: كما يكتب الفقهاء، كل عبارة من 3 إلى 8 كلمات.
- ayat: أرقام الآيات التي يذكرها العلماء في المسألة (السورة:الآية). ahadith: أول 5 إلى 9 كلمات من متن الحديث، للبحث فقط. اتركهما فارغين إن لم تعرف.
- words: جذور الكلمات الأهم بلا «ال»، من 1 إلى 3، تكون كلها في عنوان فتوى عن المسألة نفسها."""

VIEWS_SYSTEM = """أنت باحث في الفقه المقارن. أمامك نصوص من كتب أهل العلم في مسألة واحدة. استخرج منها الأقوال التي قيلت في المسألة.
لا تزد قولًا ليس في النصوص، ولا ترجح. صياغة القول تسمية قصيرة فقط. أعد JSON فقط."""
VIEWS = """المسألة: {title}
السؤال: {question}

النصوص:
{body}

أعد كائن JSON بهذا الشكل:
{{"agreed": false, "views": [{{"label": "القصر واجب", "p": ["P2", "P5"]}}, {{"label": "القصر سنة مؤكدة", "p": ["P1"]}}]}}
- views: كل قول في جواب السؤال نفسه، من الأشهر إلى الأقل. القولان اللذان معناهما واحد قول واحد. p: النصوص التي ذكرت القول.
- لا تجعل الشروط والتفاصيل أقوالًا، ولا أقوالًا في مسألة أخرى. ولا تجعل قولين يصعب التمييز بينهما: اجمعهما في قول واحد، واذكر ما يفرقهما في صياغته.
- agreed: true إذا كانت النصوص تذكر أن المسألة لا خلاف فيها أصلًا (فتكون views قولًا واحدًا)."""

PICK_SYSTEM = """أنت باحث شرعي أمين. أمامك نصوص من كتب أهل العلم، لكل نص رمز مثل P3. تنقل منها حرفيًا ما يصور المسألة لطالب العلم.
قواعد لا استثناء فيها:
- quote كلمات متتالية من النص نفسه بلا أي تغيير، من 8 كلمات إلى 90. لا تلخص، ولا تكمل من حفظك، ولا تجمع بين موضعين، ولا تضع نقاطًا مكان كلام.
- خذ الجملة تامة المعنى حتى يفهمها من لم يقرأ ما قبلها.
- انتبه لمن يتكلم: قد يحكي المؤلف قول غيره، أو حجة مخالفه ثم يردها، أو يورد سؤالًا. لا تنسب إليه إلا ما يقوله هو.
- لا تأخذ شيئًا في مسألة أخرى ولو كانت قريبة. إن لم يكن في النص شيء عن المسألة فلا تأخذ منه.
- لا تكتب شيئًا من عندك. أعد JSON فقط."""
PICK_ROLES = """role واحد من:
- tasawwur: تعريف المسألة أو صورتها وتحرير محل النزاع.
- ittifaq: ما اتفقوا عليه قبل موضع الخلاف. ijma: نص صريح على الإجماع أو الاتفاق أو نفي الخلاف في المسألة أو في جزء منها.
- jumhur: نص صريح على أن قولًا هو قول الجمهور أو الأكثر.
- view: نسبة قول إلى قائله (مذهب أو إمام أو صحابي أو غيرهم). holder: القائل كما في النص. school: h حنفية، m مالكية، s شافعية، n حنابلة، z ظاهرية، c صحابة، f تابعون ومن بعدهم من الأئمة، أو "".
- dalil: دليل أو وجه استدلال لقول. kind: quran أو sunnah أو ijma أو athar أو qiyas أو aql أو lugha.
- radd: جواب أو اعتراض على دليل قول. side هنا هو القول الذي يُرَدُّ دليله. kind: نوع الدليل المردود.
- sabab: سبب اختلاف العلماء في المسألة.
- isnad: كلام على صحة حديث أو أثر في المسألة أو ضعفه أو علته أو رواته.
- wajh: قاعدة أو وجه من وجوه الترجيح يقوي به المؤلف قولًا (مثل: المثبت مقدم على النافي، حمل المطلق على المقيد، تقديم النص على القياس).
- tarjih: المؤلف نفسه يختار قولًا أو يفتي به بلفظه هو. لا تجعل حكاية المذهب ولا قول غيره ترجيحًا."""
PICK = """المسألة: {title}
السؤال: {question}
الأقوال:
{views}
{extra}
النصوص:
{body}

{roles}

أعد كائن JSON بهذا الشكل:
{{"items": [{{"p": "P3", "quote": "النص حرفيًا", "role": "dalil", "side": 1, "kind": "sunnah", "holder": "", "school": "", "about": "عنوان من كلمتين إلى سبع", "ayah": "4:101", "matn": "لفظ الحديث كما في quote"}}]}}
- side: رقم القول، أو 0 إذا لم يكن النص لقول بعينه.
- about: عنوان قصير للدليل نفسه أو الموضوع (مثل: حديث «صدقة تصدق الله بها عليكم»)، واستعمل العنوان نفسه للدليل نفسه ولجوابه.
- ما كان من «فتوى»: خذ منه جملة قصيرة تامة المعنى بقيودها وما استثني منها، لا تزيد على 45 كلمة.
- ayah: فقط إذا كانت الآية في quote. matn: فقط لفظ الحديث النبوي إذا كان في quote.
- من كل نص خذ أوضح نقل وأجمعه لكل باب، ولا تزد على 4 نقول من النص الواحد. اختيار المؤلف وكلامه على السند وجوابه عن أدلة غيره مقدم على ما يتكرر في كل كتاب."""

CHECK_SYSTEM = """أنت مراجع أمين، تعلم أن الخطأ في نسبة قول إلى عالم كذب عليه. أمامك نصوص نقلها باحث، كل نص داخل سياقه بين 【 و 】، ومع كل نص ما زعمه الباحث.
احكم على كل زعم من السياق المكتوب أمامك فقط، لا من حفظك. إذا شككت فالجواب false. أعد JSON فقط."""
CHECK = """المسألة: {title}
السؤال: {question}
الأقوال:
{views}

{body}

ok يكون true فقط إذا صحت هذه كلها:
1. {asked}
2. النص يدل فعلًا على ما زعمه الباحث: الباب، ورقم القول، والقائل.
3. إذا كان الباب «ترجيح» أو «وجه الترجيح»: المتكلم هو المؤلف المذكور نفسه، يقوله اختيارًا منه، وليس حكاية لقول غيره، ولا حجة للمخالف، ولا سؤالًا، ولا كلام محقق الكتاب في مقدمته أو حاشيته عن المؤلف.
4. إذا كان «دليل»: هو دليل لذلك القول لا لغيره. وإذا كان «جواب عن دليل»: يرد دليل ذلك القول.
5. النص مفهوم وحده، ولا يوهم خلاف مراد صاحبه إذا قرئ بلا سياقه.
أعد كائن JSON بهذا الشكل، لكل نص سطر: {{"checks": [{{"id": "Q1", "ok": true, "why": "سبب الرفض في كلمات إن كان false"}}]}}"""

BLIND_SYSTEM = """أنت تقرأ نصوصًا من كتب أهل العلم وتقول ماذا فيها فقط. كل نص بين 【 و 】 داخل سياقه. لا تعتمد على حفظك: احكم من المكتوب أمامك. أعد JSON فقط."""
BLIND = """المسألة: {title}
السؤال: {question}
الأقوال:
{views}

{body}

لكل نص بين 【 و 】 أجب:
- type: كلمة إنجليزية واحدة من هذه الخمس (choice أو report أو proof أو reply أو other)، ومعانيها:
  choice: مؤلف الكتاب نفسه يختار حكمًا أو يفتي به بلفظه.
  report: المؤلف يحكي حكمًا عن غيره (إمام أو مذهب أو صحابي أو الجمهور أو الإجماع).
  proof: استدلال أو تعليل أو رواية تذكر دليلًا، وليس فيها نسبة الحكم إلى أحد.
  reply: جواب أو اعتراض على دليل أو على قول مخالف، ومنه إلزام المخالف بلازم قوله.
  other: غير ذلك.
- side: رقم القول الذي ينص عليه المكتوب بين القوسين. في reply: رقم القول الذي يُرَدُّ دليله. إن كان النص يحتمل أكثر من قول، أو يذكر بعض القول دون بعضه حتى لا يتميز عن غيره، أو كان حكمًا آخر ليس في الأقوال، فاجعله 0.
- same: true إذا كان موضوع النص هو السؤال نفسه، وfalse إذا كان في مسألة قريبة منه.
أعد كائن JSON بهذا الشكل، لكل نص سطر: {{"reads": [{{"id": "Q1", "type": "report", "side": 2, "same": true}}]}}"""

ORDER_SYSTEM = """أنت ترتب أدلة جمعها غيرك في مسألة واحدة. لا تكتب كلامًا جديدًا، ولا تحكم بين الأقوال: ترتب الرموز فقط. أعد JSON فقط."""
ORDER = """المسألة: {title}
الأقوال:
{views}

الأدلة والأجوبة:
{body}

اجمع الأدلة: كل دليل (آية أو حديث أو وجه) مجموعة واحدة، فيها النصوص التي تذكره، ومعها الأجوبة عنه.
أعد كائن JSON بهذا الشكل:
{{"groups": [{{"side": 1, "kind": "sunnah", "about": "عنوان الدليل", "dalil": ["Q3", "Q9"], "radd": ["Q12"]}}]}}
- side: القول الذي يستدل بالدليل. كل رمز دليل في مجموعة واحدة من مجموعات قوله. الجواب يوضع مع الدليل الذي يرده، وإن لم تجد دليله فاجعل له مجموعة فيها radd وحده.
- قدم في كل قول أقوى الأدلة ذكرًا عند أهله: القرآن ثم السنة ثم الإجماع ثم غيرها."""

ASK_PLAN = """المسألة: {title} ({question})
سؤال الطالب عنها: «{q}»

أعد كائن JSON: {{"search": ["عبارة بحث في كتب العلماء", "عبارة ثانية"]}}
كل عبارة من 3 إلى 9 كلمات، فيها اسم المسألة وموضوع السؤال، بلا اسم العالم."""


# ------------------------------------------------------------ reading the books
def _stems(words) -> list[str]:
    """Words as patterns: «سفر» also finds مسافر and أسفار (a long vowel may stand between the letters)."""
    out = []
    for x in words or []:
        w = re.sub(r"^(وال|بال|لل|ال)", "", norm(str(x)))
        if len(w) >= 2 and w not in ("حكم", "في", "من", "عن", "على", "علي", "هل", "ما", "هو", "هي", "ام", "او", "قول", "الشيخ", "شيخ", "ترجيح", "فركوس", "راي", "هذه", "مساله", "المساله"):
            out.append("[اوي]?".join(map(re.escape, w)))
    return list(dict.fromkeys(out))


FERKOUS_PICK = """المسألة: {title}
السؤال: {question}

عناوين فتاوى للشيخ محمد علي فركوس:
{body}

أي هذه الفتاوى في المسألة نفسها أو تجيب عن السؤال؟ أعد كائن JSON: {{"ids": ["F3"]}}، من صفر إلى {limit}، الأقرب أولًا. إن لم تكن فيها فتوى في المسألة فأعد قائمة فارغة."""


def _ferkous(title: str, question: str, words: list[str], limit: int = 4) -> list[dict]:
    """His fatwas about the question: code finds titles with its words, the AI picks among them, then his site is read."""
    st = _stems([*words, *title.split(), *question.split()])
    scored = []
    for t in library.titles():
        n = norm(t["title"])
        k = sum(1 for w in st if re.search(w, n))
        if k:
            scored.append((-k, len(n), t))
    top = {f"F{i}": t for i, (_, _, t) in enumerate(sorted(scored, key=lambda x: x[:2])[:60], 1)}
    if not top:
        return []
    try:
        got = _one(_req(PLAN_SYSTEM, FERKOUS_PICK.format(title=title, question=question, limit=limit, body="\n".join(f"{k}: {t['title']}" for k, t in top.items())), 1000), "ids")
    except (ValueError, llm.ProviderError):
        return []
    out = []
    for i in [str(x) for x in got["ids"] or []][:limit]:
        t = top.get(i)
        if not t or any(o["id"] == t["id"] for o in out):
            continue
        f = library.fatwa(t["id"])
        out.append({"id": t["id"], "text": (f or {}).get("text") or "", "title": t["title"], "book": f"فتوى: {t['title']}", "author_id": FERKOUS, "author": F[0],
                    "vol": None, "page": None, "number": t["id"].removeprefix("fatwa-"), "url": library.FERKOUS + t["id"], "via": "ferkous", "show": "link_only"})
    return out


def _searches(plan: dict) -> list[tuple[str, dict]]:
    qs = [str(q) for q in plan["search"] if str(q).strip()][:4] or [plan["title"]]
    q = qs[0]
    A = lambda query, authors, limit: ("search", {"q": query, "authors": authors, "limit": limit})  # noqa: E731
    out = []
    if plan.get("kind") == "aqida":
        out += [A(x, CREED, 12) for x in qs]
        out.append(A(f"إجماع أهل السنة والسلف {plan['title']}", CREED + [286, 59], 10))
    else:
        out += [A(x, [474, 44, 336, 76, 2, 286], 10) for x in qs[:3]]
        for g in "hmsn":
            out.append(A(q, [a for a, v in S.items() if g in v[2] and "t" not in v[2]][:20], 5))
        out.append(A(f"أجمعوا اتفقوا {plan['title']} لا خلاف بين أهل العلم", [286, 2, 1100, 76, 474, 44, 1688], 10))
    out.append(A(q, IMAMS, 10))
    out.append(A(str(plan.get("sabab") or f"سبب الخلاف في {plan['title']}"), [336, 474, 54, 14, 57, 202], 5))
    out.append(A(q, [202, 44, 313, 709, 589, 100, 141, 71], 8))
    out += [A(f"الراجح في {plan['title']} {qs[-1]}", [a], 4) for a in ALONE]
    out.append(A(q, TOGETHER, 12))
    out += [A(str(h), [414, 202, 88, 709, 79, 74, 223, 119, 362, 1224], 5) for h in (plan.get("ahadith") or [])[:5]]
    return out


def _passages(answers: list, start: int = 0, seen: list[str] | None = None, stems: list[str] = ()) -> list[dict]:
    """One list of passages: only our authors, each text once (many books are printed twice)."""
    out, seen = [], seen if seen is not None else []
    ids = set()
    for d in answers:
        for h in (d or {}).get("hits") or []:
            aid = h.get("author_id")
            if h["id"] in ids or (aid != FERKOUS and aid not in S) or len(h.get("text") or "") < 60:
                continue
            ids.add(h["id"])
            n = norm(h["text"])
            if stems and not any(re.search(s, n) for s in stems):
                continue
            probe = n[len(n) // 3:len(n) // 3 + 160]
            if len(probe) > 60 and any(probe in o for o in seen):
                continue
            seen.append(n)
            out.append({**h, "show": h.get("show") or "show", "p": f"P{start + len(out) + 1}"})
    return out


def _head(p: dict) -> str:
    name, death, *_ = who(p["author_id"])
    return f"### {p['p']} — {p['book']} ({name}{f'، ت {death}' if death else ''})"


def _batches(items: list, size, cap: int) -> list[list]:
    out, cur, n = [], [], 0
    for it in items:
        k = size(it)
        if cur and n + k > cap:
            out.append(cur)
            cur, n = [], 0
        cur.append(it)
        n += k
    return out + [cur] if cur else out


def _views_text(m: dict) -> str:
    return "\n".join(f"{v['n']}. {v['label']}" for v in m["views"]) or "-"


# ------------------------------------------------------------ the checks made by code
def _sentence_edges(text: str, a: int, b: int, size: int = 240) -> tuple[str, str]:
    """The words before and after the quote (up to a sentence), for the reader who wants the context."""
    before, after = text[max(0, a - size):a], text[b:b + size]
    if a > size:
        before = before[before.find(" ") + 1:]
    if b + size < len(text):
        after = after[:after.rfind(" ")] if " " in after else after
    clean = lambda s: re.sub(r"\s+", " ", s).strip()  # noqa: E731
    return clean(before), clean(after)


SAME = {"ابن": "بن", "ابو": "ابي", "ابا": "ابي"}
PLAIN = {"الامام", "الشيخ", "شيخ", "رضي", "عنه", "عنها", "عنهما", "رحمه", "رحمهم", "و", "مذهب", "قول", "بعض", "من", "في", "عن", "عند"}


def _forms(w: str) -> set[str]:
    """A word with and without the letters that are written on to it."""
    out = {w}
    for p in ("و", "ف"):
        if w.startswith(p) and len(w) > 3:
            out.add(w[1:])
    for x in list(out):
        out |= {x[len(p):] for p in ("بال", "كال", "لل", "ال", "ب", "ل", "ك") if x.startswith(p) and len(x) - len(p) >= 2}
    return {SAME.get(x, x) for x in out}


def _named(name: str, around: str) -> bool:
    """Every word of the name stands in the text around the quote, as a whole word: «ابن مسعود» is not «أبو مسعود»."""
    text = [_forms(w) for w in re.findall(r"\w+", around)]
    ws = [_forms(w) for w in re.findall(r"\w+", norm(name)) if w not in PLAIN]
    if not ws:
        return False
    for i, w in enumerate(ws):
        if w & {"بن", "ابي"} and i + 1 < len(ws):
            if not any(a & w & {"بن", "ابي"} and b & ws[i + 1] for a, b in zip(text, text[1:])):
                return False
        elif not any(w & t for t in text):
            return False
    return True


def _school(school: str, holder: str, aid) -> str:
    """A school is named only when the holder is the school, its imam, or «our companions» in a book of that school."""
    n = norm(holder)
    if school in ("c", "f"):
        return school
    if school not in SCHOOLS or re.search(r"(انس|كعب) بن مالك|احمد شاكر", n) or not re.search(SCHOOL_WORDS[school], n):
        return ""
    return school if "اصحابنا" not in n or school in who(aid)[2] else ""


NOT = {"لا", "ليس", "ليست", "لم", "لن", "ولا", "وليس", "فليس", "ولم", "ولن", "فلا"}
BUT = {"الا", "غير", "سوي", "بشرط", "لكن", "ولكن"}
NOBODY = {"قالوا", "قال", "قيل", "بعضهم", "اخرون", "قوم", "طائفه", "المخالف", "القائلون", "هولاء", "من قال", "غيرهم", "المولف", "الاول", "الثاني"}


def _whole(text: str, exact: str) -> str:
    """A quote must not be cut after a «not» (then it is dropped) nor before an «except» (then it goes on to the end)."""
    a = text.find(exact)
    before = text[max(0, a - 30):a]
    if before.split() and not re.search(r"[.،؛:؟!\n»«]\s*$", before) and norm(before.split()[-1]) in NOT:
        return ""
    after = text[a + len(exact):a + len(exact) + 400]
    nxt = after.split()
    if nxt and not re.match(r"\s*[.؛:؟!\n]", after) and norm(nxt[0].strip("،")) in BUT or (len(nxt) > 1 and nxt[0] == "،" and norm(nxt[1]) in BUT):
        end = re.search(r"[.؛؟!\n]", after)
        return text[a:a + len(exact) + end.start()].rstrip() if end else ""
    return exact


def checked(raw: dict, pages: dict[str, dict], nviews: int, asked: bool = False) -> dict | None:
    """One picked quote, or None when a check by code fails. An answer to a question may stand outside the views of the page."""
    p = pages.get(str(raw.get("p") or "").strip())
    role = raw.get("role")
    if not p or role not in ROLES or not p.get("text"):
        return None
    exact = locate(str(raw.get("quote") or ""), p["text"])
    if not exact or len(exact.split()) < 5:
        return None
    exact = _whole(p["text"], exact)
    if not exact or (p["show"] == "link_only" and len(exact.split()) > 60):       # his site keeps its rights: short and whole, never cut
        return None
    a = p["text"].find(exact)
    n, near = norm(exact), norm(p["text"][max(0, a - 500):a + len(exact) + 300])
    try:
        side = int(raw.get("side") or 0)
    except (TypeError, ValueError):
        side = 0
    side = side if 0 <= side <= nviews else 0
    aid = p["author_id"]
    if role in ("ijma", "ittifaq") and not research.IJMA_WORDS.search(n):
        if role == "ijma":
            return None
        role = "tasawwur"
    if role == "jumhur" and not research.JUMHUR_WORDS.search(n):
        return None
    if role in ("ijma", "ittifaq", "jumhur") and research.LOCAL_ONLY.search(n):        # one school agrees: that is not the scholars
        return None
    if role in ("view", "dalil", "radd", "wajh", "tarjih") and not side and nviews and not asked:
        return None
    if role in ("tarjih", "wajh") and not is_t(aid):
        role, raw = "view", {**raw, "holder": who(aid)[0], "own": True}
    holder, school = "", str(raw.get("school") or "")
    if role == "view":
        holder = str(raw.get("holder") or "").strip()[:80]
        mine = raw.get("own") or _named(holder, norm(who(aid)[0] + " " + who(aid)[3].replace("|", " ")))
        if not holder or norm(holder) in NOBODY or not (mine or _named(holder, near)):
            return None
        school = _school(school, holder, aid)
    before, after = _sentence_edges(p["text"], a, a + len(exact))
    kind = raw.get("kind") if raw.get("kind") in KINDS else "other"
    q = {"text": re.sub(r"\s*\n\s*", " ", exact).strip(" ،؛"), "before": before, "after": after, "role": role, "side": side, "about": str(raw.get("about") or "").strip()[:90],
         "scholar": who(aid)[0], "scholar_id": aid, "death": who(aid)[1], "book": p["book"], "vol": p.get("vol"), "page": p.get("page"),
         "number": p.get("number"), "url": p.get("url"), "print_url": p.get("print_url") or "", "library": p.get("via"), "show": p["show"], "review": "ai", "p": p["p"]}
    if role in ("dalil", "radd"):
        q["kind"] = kind
    if role == "view":
        q["holder"], q["school"] = holder, school
    m = re.fullmatch(r"(\d{1,3}):(\d{1,3})", str(raw.get("ayah") or "").strip())
    if m:
        full = study.quran(int(m[1]), int(m[2]), int(m[2]))
        if full and study.matches(exact, exact, full):
            q["ayah"] = f"{int(m[1])}:{int(m[2])}"
    matn = locate(str(raw.get("matn") or ""), exact) if raw.get("matn") else None
    if matn and len(norm(matn).split()) >= 4:
        q["matn"] = matn
    return q


def _context(q: dict, size: int = 420) -> str:
    return f"…{q['before'][-size:]} 【{q['text']}】 {q['after'][:size]}…"


def _claim(q: dict, asked: bool = False) -> str:
    c = f"الباب: {ROLES[q['role']]}"
    if q["side"] and not asked:       # the answer to a question may be on a branch: its view number is set by the second reader
        c += f" · القول رقم {q['side']}"
    if q.get("holder"):
        c += f" · القائل: {q['holder']}"
    if q["role"] in ("tarjih", "wajh"):
        c += f" · المتكلم: {q['scholar']}"
    return c


def _pick_and_check(m: dict, pages: list[dict], note, asked: str = "") -> tuple[list[dict], int]:
    """Quotes from these passages that pass every check, and how many were thrown out."""
    by_p = {p["p"]: p for p in pages}
    base, extra, rule = {"title": m["title"], "question": m["question"], "views": _views_text(m)}, "", "النص في هذه المسألة نفسها، لا في مسألة أخرى."
    if asked:                         # the student's own question leads; the page is only its background
        base = {"title": f"سؤال طالب بعد قراءة مسألة «{m['title']}»", "question": f"«{asked}» (و«هذه المسألة» في كلامه هي: {m['question']})", "views": f"(أقوال المسألة التي قرأها، للسياق فقط)\n{base['views']}"}
        extra = "خذ ما يجيب عن سؤال الطالب هذا وحده، ولو كان في فرع من فروع المسألة. side: رقم القول إن كان النص يختاره أو يدل له، وإلا فاجعله 0.\n"
        rule = "النص يجيب عن سؤال الطالب نفسه، أو عن جزء منه صراحة. ولا يضر أن لا يدخل في الأقوال المذكورة إذا لم يذكر الباحث رقم قول."
    clip = lambda p: p["text"][:9000]  # noqa: E731
    reqs = [_req(PICK_SYSTEM, PICK.format(**base, extra=extra, roles=PICK_ROLES, body="\n\n".join(f"{_head(p)}\n{clip(p)}" for p in b)), 16000)
            for b in _batches([p for p in pages if p["text"]], lambda p: len(clip(p)), 15000)]
    raws = [x for d in _all(reqs, "items", note, "استخراج النصوص من الكتب") for x in d.get("items") or [] if isinstance(x, dict)]
    good, seen = [], []
    for x in raws:
        q = checked(x, by_p, len(m["views"]), bool(asked))
        n = norm(q["text"]) if q else ""
        if not q or any(n in o and q["role"] == r for o, r in seen):
            continue
        seen.append((n, q["role"]))
        good.append(q)
    if not good:
        return [], len(raws)
    for i, q in enumerate(good, 1):
        q["id"] = f"Q{i}"
    parts = _batches(good, lambda q: len(_context(q)) + 150, 14000)
    if asked:                         # a question on a branch is judged alone, not by the views of the page
        base["views"] = "-"
    reqs = [_req(CHECK_SYSTEM, CHECK.format(**base, asked=rule, body="\n\n".join(
        f"[{q['id']}] من: {q['book']} — {q['scholar']}\nزعم الباحث: {_claim(q, bool(asked))}\n{_context(q)}" for q in b)), 8000) for b in parts]
    said = _by_id(parts, _all(reqs, "checks", note, "مراجعة كل نص في سياقه"), "checks")
    kept = _blind(m, [q for q in good if said.get(q["id"], {}).get("ok") is True], note, bool(asked))
    return kept, len(raws) - len(kept)


def _by_id(parts: list[list[dict]], answers: list[dict], key: str) -> dict[str, dict]:
    """The answers by id. An answer counts only for the quotes that were in its own question, and once."""
    out: dict[str, dict] = {}
    for part, d in zip(parts, answers):
        mine, twice = {q["id"] for q in part}, set()
        for r in d.get(key) or []:
            i = str(r.get("id")) if isinstance(r, dict) else ""
            if i in mine:
                twice |= {i} & set(out)
                out[i] = r
        for i in twice:
            out.pop(i)
    return out


def _type(t) -> str:
    """The word that was asked for. Some AIs give back its meaning in place of the word."""
    n = norm(str(t or "")).strip()
    for w, start in {"choice": "مولف الكتاب نفسه", "report": "المولف يحكي", "proof": "استدلال", "reply": "جواب"}.items():
        if n == w or n.startswith(start):
            return w
    return ""


def _agrees(q: dict, r: dict, asked: bool) -> bool:
    """The second reader did not see the claim. A name is put on a view only when he read the same thing."""
    kind, side = _type(r.get("type")), r.get("side")
    if q["role"] == "tarjih":
        return kind == "choice" and (side == q["side"] or not q["side"])
    if q["role"] == "view":
        return kind in ("choice", "report") and (side == q["side"] or (asked and not q["side"]))
    if q["role"] == "radd":
        return kind == "reply" and (side == q["side"] or not q["side"])
    if not q["side"]:                 # an إجماع or a جمهور on the question itself, or on a part of it
        return kind != "reply" and (asked or r.get("same") is True)
    return kind != "reply" and side == q["side"]


def _blind(m: dict, kept: list[dict], note, asked: bool) -> list[dict]:
    """Every quote that puts a word on somebody is read again by one who is not told what was claimed."""
    todo = [q for q in kept if q["role"] in ("tarjih", "view", "radd", "ijma", "jumhur")]
    if not todo or not m["views"]:
        return kept
    body = lambda b: "\n\n".join(f"[{q['id']}] من: {q['book']} — {q['scholar']}\n{_context(q)}" for q in b)  # noqa: E731
    parts = _batches(todo, lambda q: len(_context(q)) + 80, 14000)
    reqs = [_req(BLIND_SYSTEM, BLIND.format(title=m["title"], question=m["question"], views=_views_text(m), body=body(b)), 6000) for b in parts]
    reads = _by_id(parts, _all(reqs, "reads", note, "قراءة ثانية لكل نسبة إلى عالم"), "reads")
    ids = {q["id"] for q in todo}
    for q in kept:
        r = reads.get(q["id"]) or {}
        # his own choice, but the two readers do not put it under the same view: his words are shown, with no view number
        unsure = q["role"] == "tarjih" and _type(r.get("type")) == "choice" and r.get("same") is True
        if q["side"] and r.get("side") != q["side"] and (asked or unsure):
            q["side"] = r["side"] = 0
    return [q for q in kept if q["id"] not in ids or _agrees(q, reads.get(q["id"]) or {}, asked)]


# ------------------------------------------------------------ hadith, verses, order
def _same_matn(a: str, b: str, full: bool = False) -> bool:
    """The same hadith in nearly the same words. Strict: another wording can have another grading."""
    bag = lambda s: {re.sub(r"^[وف](?=\w{3,}$)", "", w) for w in norm(s).split() if len(w) > 2 or w in NOT} - {"فان", "رسول", "الله", "النبي", "وسلم", "عليه", "صلي", "السلام", "الصلاه", "والسلام", "قال", "قالت", "حديث", "بلفظ", "علي"}  # noqa: E731
    x, y = sorted((bag(a), bag(b)), key=len)
    if full and len(x & y) < 0.95 * len(y):        # the other one has a place: an added word may be the disputed one
        return False
    return len(x) >= 2 and len(x & y) / len(x) >= (0.99 if len(x) < 5 else 0.8)


def _bare_matn(t: str) -> str:
    """The wording alone: without «قال:» or «بحديث:» before its marks, and a word or two after them."""
    t = re.sub(r"^(?:[\s\-:.،ﷺ]|و?[بل]?(?:ال)?حديث|لعموم|و?قال|قوله|النبي)+[»«\":]+", "", t)
    head = re.match(r"([^»«\"]{1,40})[»«\"]+(?=\s*\S+\s+\S)", t)
    if head and set(re.findall(r"\w+", norm(head[1]))) <= {"يقول", "قال", "فقال", "انه", "النبي", "رسول", "الله", "صلي", "عليه", "وسلم", "الصلاه", "والسلام", "السلام"}:
        t = t[head.end():]
    return re.sub(r"[»«\"(]+(?:\s*[^\s»«]+){0,2}\s*$", "", t).strip(" »«\"") or t


def _ahadith(quotes: list[dict], note, name: str = "H") -> list[dict]:
    """Every hadith in the quotes: where it stands in the six books and the scholars' gradings (from the data, by code)."""
    groups: list[dict] = []
    todo = [q for q in quotes if q.get("matn")]
    if todo:
        note("تخريج الأحاديث ودرجاتها")
    pairs = list(zip(todo, library.many([("hadith", {"text": _bare_matn(q["matn"]), "v": 2}) for q in todo])))
    for q, d in sorted(pairs, key=lambda x: not (x[1] or {}).get("found")):        # the ones with a place first: the others join them
        found, near = (d or {}).get("found") or [], (d or {}).get("near") or []
        places = {(f["key"], f["number"]) for f in found}
        g = next((g for g in groups if places & g["_p"]), None) if places else None
        if not found:
            g = next((g for g in groups if _same_matn(q["matn"], g["matn"], bool(g["places"]))), None)
        if not g:
            g = {"id": f"{name}{len(groups) + 1}", "matn": q["matn"], "_p": set(), "places": [], "near": [], "quotes": []}
            groups.append(g)
        g["quotes"].append(q["id"])
        q["hadith"] = g["id"]
        fresh = not g["quotes"][1:]
        if fresh or (found and len(q["matn"]) > len(g["matn"]) and len(q["matn"]) < 400):
            # the card shows the longest wording, so its places are the ones where that wording stands
            g["matn"], g["_p"] = _bare_matn(q["matn"]), places
            g["places"] = [{k: f.get(k) for k in ("book", "key", "number", "url", "grades")} for f in found]
            g["near"] = [{k: f.get(k) for k in ("book", "key", "number", "url")} for f in near]
    for g in groups:
        g.pop("_p")
        g["sahihayn"] = any(p["key"] in ("bukhari", "muslim") for p in g["places"])
    return groups


def _ayat(quotes: list[dict]) -> list[dict]:
    out: dict[str, dict] = {}
    for q in quotes:
        if q.get("ayah"):
            su, ay = map(int, q["ayah"].split(":"))
            e = out.setdefault(q["ayah"], {"ref": q["ayah"], "surah": study.surah_name(su), "ayah": ay, "text": study.quran(su, ay, ay), "url": f"https://quran.com/{su}/{ay}", "quotes": []})
            e["quotes"].append(q["id"])
    return list(out.values())


def _order(m: dict, note) -> list[dict]:
    """Evidence in groups: each proof with the answers to it. The AI only sorts ids; what it forgets is added by code."""
    ev = [q for q in m["quotes"].values() if q["role"] in ("dalil", "radd") and not q.get("asked")]
    groups, left = [], {q["id"]: q for q in ev}
    if len(ev) > 2:
        body = "\n".join(f"[{q['id']}] {ROLES[q['role']]} · القول {q['side']} · {KINDS[q['kind']]} · {q['about']} · «{q['text'][:220]}»" for q in ev)
        try:
            got = _all([_req(ORDER_SYSTEM, ORDER.format(title=m["title"], views=_views_text(m), body=body), 6000)], "groups", note, "ترتيب الأدلة وأجوبتها")[0]
        except (ValueError, llm.ProviderError):
            got = {}
        for g in got.get("groups") or []:
            if not isinstance(g, dict):
                continue
            d = [i for i in g.get("dalil") or [] if i in left and left[i]["role"] == "dalil" and left[i]["side"] == g.get("side")]
            d = [left.pop(i) and i for i in dict.fromkeys(d)]
            r = [i for i in g.get("radd") or [] if i in left and left[i]["role"] == "radd" and left[i]["side"] == g.get("side")]
            r = [left.pop(i) and i for i in dict.fromkeys(r)]
            if d or r:
                groups.append({"side": g["side"], "kind": g.get("kind") if g.get("kind") in KINDS else "other", "about": str(g.get("about") or "").strip()[:90], "dalil": d, "radd": r})
    for q in left.values():
        groups.append({"side": q["side"], "kind": q["kind"], "about": q["about"], "dalil": [q["id"]] if q["role"] == "dalil" else [], "radd": [q["id"]] if q["role"] == "radd" else []})
    rank = list(KINDS)
    return sorted(groups, key=lambda g: (g["side"], not g["dalil"], rank.index(g["kind"])))


def _year(q: dict) -> int:
    return q["death"] or 1450


def _count(m: dict) -> None:
    """What the page says in numbers is counted here, from the quotes that passed. Never by the AI."""
    qs = [q for q in m["quotes"].values() if not q.get("asked")]
    by: dict = {}
    for q in qs:
        if q["role"] in ("tarjih", "wajh"):
            e = by.setdefault(q["scholar_id"], {"scholar": q["scholar"], "scholar_id": q["scholar_id"], "death": q["death"], "sides": [], "quotes": []})
            e["quotes"].append(q["id"])
            if q["role"] == "tarjih" and q["side"] and q["side"] not in e["sides"]:
                e["sides"].append(q["side"])
    rows = sorted((e for e in by.values() if any(m["quotes"][i]["role"] == "tarjih" for i in e["quotes"])), key=lambda e: (e["death"] or 1450))
    early = lambda e: bool(e["death"] and e["death"] <= EARLY)  # noqa: E731
    m["tarjih"] = [{**e, "early": early(e)} for e in rows]
    m["counts"] = {v["n"]: sum(1 for e in rows if e["sides"] == [v["n"]]) for v in m["views"]}
    m["both"] = [e["scholar"] for e in rows if len(e["sides"]) > 1]
    m["missing"] = [k for k in ("tasawwur", "ijma", "jumhur", "sabab", "isnad", "tarjih") if not any(q["role"] == k for q in qs)]
    m["schools"] = {s: sorted({q["side"] for q in qs if q["role"] == "view" and q.get("school") == s and q["side"]}) for s in SCHOOLS}


def _use(m: dict, kept: list[dict], asked: str = "") -> list[str]:
    """Put the quotes in the document with ids of their own."""
    n = max([int(k[1:]) for k in m["quotes"]] or [0])
    ids = []
    for q in kept:
        n += 1
        q["id"] = f"Q{n}"
        if asked:
            q["asked"] = asked
        m["quotes"][q["id"]] = q
        ids.append(q["id"])
    return ids


# ------------------------------------------------------------ the whole مسألة, and a question about it
def build(request: str, note=lambda s: None) -> dict:
    request = re.sub(r"\s+", " ", str(request or "")).strip()[:300]
    note("فهم المسألة")
    plan = _one(_req(PLAN_SYSTEM, PLAN.format(q=request), 3000), "shari")
    if not plan.get("shari") or not plan.get("title"):
        raise ValueError("This is not a question of the Sharia. Write a مسألة, for example: القصر في السفر")
    plan["search"] = [str(x) for x in plan.get("search") or []]
    m = {"schema": SCHEMA, "id": key_of(plan["title"]), "request": request, "title": str(plan["title"]).strip(), "question": str(plan.get("question") or "").strip(),
         "kind": "aqida" if plan.get("kind") == "aqida" else "fiqh", "views": [], "quotes": {}, "asked": [],
         "related": [str(x) for x in plan.get("related") or [] if str(x).strip()][:8]}
    asks = _searches(plan)
    note("البحث في كتب أهل العلم")
    answers = library.many(asks, lambda n: note(f"البحث في كتب أهل العلم ({n}/{len(asks)})"))
    if not any(answers):
        raise ConnectionError("The library did not answer. Check the internet and try again.")
    refs = []
    for a in (plan.get("ayat") or [])[:4]:
        x = re.fullmatch(r"(\d{1,3}):(\d{1,3})", str(a).strip())
        if x:
            refs.append(("tafsir", {"surah": int(x[1]), "ayah": int(x[2])}))
    note("كتب التفسير وفتاوى الشيخ فركوس")
    stems = _stems(plan.get("words"))
    fk = _ferkous(m["title"], m["question"], plan.get("words") or [])
    names = {"ابن كثير": 3}
    taf = [{"hits": [{**h, "author_id": h.get("author_id") or names.get(h["author"]), "text": research._clip(h["text"], " ".join(stems), 6000)} for h in (d or {}).get("hits") or []]} for d in library.many(refs)]
    pages = _passages([{"hits": [f for f in fk if f["text"]]}] + answers + taf, stems=stems)
    if len(pages) < 3:
        raise ValueError("The books on our list hold too little about this. Write the مسألة in the words of the fiqh books and try again.")

    note("تحديد الأقوال")
    top = sorted(pages, key=lambda p: (not re.search(r"اختلف|خلاف|اقوال|قولان|القول الاول|ذهب", norm(p["text"])), int(p["p"][1:])))[:22]
    got = _one(_req(VIEWS_SYSTEM, VIEWS.format(title=m["title"], question=m["question"], body="\n\n".join(f"{_head(p)}\n{p['text'][:2600]}" for p in top)), 3000), "views")
    m["agreed"] = bool(got.get("agreed"))
    m["views"] = [{"n": i, "label": str(v["label"]).strip()[:120]} for i, v in enumerate([v for v in got["views"] if isinstance(v, dict) and v.get("label")][:7], 1)]

    kept, dropped = _pick_and_check(m, pages, note)
    more, k, d = _missing_key(m, plan, kept, pages, note)
    kept, pages, dropped = kept + k, pages + more, dropped + d
    if not kept:
        raise ValueError("No text passed the checks for this مسألة. Write it in other words and try again.")
    _use(m, kept)
    alive = {q["side"] for q in kept if q["role"] != "radd"}          # a view with no text behind it is not shown
    order = {n: i for i, n in enumerate([v["n"] for v in m["views"] if v["n"] in alive], 1)}
    m["quotes"] = {k: {**q, "side": order.get(q["side"], 0)} for k, q in m["quotes"].items() if not q["side"] or q["side"] in order}
    m["views"] = [{**v, "n": order[v["n"]]} for v in m["views"] if v["n"] in order]
    m["ahadith"] = _ahadith(list(m["quotes"].values()), note)
    m["ayat"] = _ayat(list(m["quotes"].values()))
    m["evidence"] = _order(m, note)
    m["links"] = [{"title": f["title"], "url": f["url"], "scholar": F[0]} for f in fk if not any(q["url"] == f["url"] for q in m["quotes"].values())]
    m["read"] = {"passages": len(pages), "books": len({p["book"] for p in pages}), "scholars": len({p["author_id"] for p in pages}), "dropped": dropped}
    m["review"] = "ai"                # chosen and checked by AI and code; no scholar has read this page
    m["checked_at"] = time.strftime("%Y-%m-%d")
    m["made"] = time.time()
    _count(m)
    return m


KEY = [54, 14, 67, 414, 57]                # ابن تيمية، ابن القيم، ابن باز، الألباني، ابن عثيمين: a student asks for these first


def _missing_key(m: dict, plan: dict, kept: list[dict], pages: list[dict], note) -> tuple[list[dict], list[dict], int]:
    """A main scholar with no ترجيح yet: his own books are searched once more, for that alone."""
    have = {q["scholar_id"] for q in kept if q["role"] == "tarjih"}
    ids = [a for a in KEY if a not in have]
    if not ids or len(m["views"]) < 2:
        return [], [], 0
    note("البحث عن ترجيح " + "، ".join(who(a)[0] for a in ids))
    qs = [*plan["search"][:2], f"الصواب أظهر الأقوال أصح القولين في {m['title']}"]
    seen = [norm(p["text"]) for p in pages]
    more = _passages(library.many([("search", {"q": q, "authors": [a], "limit": 6}) for a in ids for q in qs]), len(pages), seen, _stems(plan.get("words")))
    if not more:
        return [], [], 0
    k, d = _pick_and_check(m, more, note, f"ما ترجيح {' و'.join(who(a)[0] for a in ids)} في هذه المسألة؟")
    k = [q for q in k if q["side"] or q["role"] in ("tarjih", "ijma", "ittifaq", "jumhur", "tasawwur", "sabab", "isnad")]
    return more, k, d


def named_in(question: str) -> list:
    """The scholars the student named («ترجيح شيخ الإسلام»). The longest name wins («محمد بن إبراهيم»)."""
    n, hits = f" {norm(question)} ", []
    for aid, v in [*S.items(), (FERKOUS, F)]:
        for a in v[3].split("|"):
            x = norm(a)
            m = re.search(rf"[ ولبف]{re.escape(x)} ", n)
            if m:
                hits.append((len(x), m.start(), m.end(), aid))
    out, used = [], []
    for ln, a, b, aid in sorted(hits, key=lambda h: -h[0]):
        if not any(a < y and x < b - 1 for x, y in used):
            used.append((a, b))
            out.append(aid)
    return out


def ask(m: dict, question: str, note=lambda s: None) -> dict:
    """One more question about a finished مسألة. The answer is quotes only; m gets it under `asked`."""
    question = re.sub(r"\s+", " ", str(question or "")).strip()[:300]
    if not question:
        raise ValueError("Write a question.")
    names = named_in(question)
    note("فهم السؤال")
    plan = _one(_req(PLAN_SYSTEM, ASK_PLAN.format(title=m["title"], question=m["question"], q=question), 1000), "search")
    qs = [str(x) for x in plan["search"] if str(x).strip()][:3] or [m["title"]]
    ids = [a for a in names if a != FERKOUS]
    asks = []
    for q in qs:
        if ids:
            asks += [("search", {"q": q, "authors": [a], "limit": 8}) for a in ids[:5]]
        elif not names:
            asks += [("search", {"q": q, "authors": x, "limit": 8}) for x in ([474, 44, 336, 76, 2, 286, 202, 100], ALONE)]
    note("البحث في كتب أهل العلم")
    answers = library.many(asks)
    fk = _ferkous(m["title"], question, [], 5) if FERKOUS in names else []
    if asks and not any(answers) and not fk:
        raise ConnectionError("The library did not answer. Check the internet and try again.")
    pages = _passages([{"hits": [f for f in fk if f["text"]]}] + answers)
    kept, dropped = [], 0
    if pages:
        kept, dropped = _pick_and_check(m, pages, note, question)
        if not kept and dropped:      # texts were found but none passed: one more look, before «not found» is said
            kept, more = _pick_and_check(m, pages, note, f"{question} (انقل جملًا قصيرة تامة المعنى)")
            dropped += more
        first = ["tarjih", "ijma", "jumhur", "ittifaq", "view", "wajh", "dalil", "radd", "sabab", "isnad", "tasawwur"]
        kept.sort(key=lambda q: first.index(q["role"]))
    aid = f"A{len(m['asked']) + 1}"
    new = _use(m, kept, aid)
    m["ahadith_asked"] = (m.get("ahadith_asked") or []) + _ahadith([m["quotes"][i] for i in new], note, f"{aid}H")
    m["asked"].append({"id": aid, "q": question, "at": time.time(), "scholars": [who(a)[0] for a in names], "quotes": new, "read": len(pages), "dropped": dropped,
                       "links": [{"title": f["title"], "url": f["url"]} for f in fk if not any(m["quotes"][i]["url"] == f["url"] for i in new)]})
    return m


def merge(m: dict, old: dict) -> dict:
    """The questions asked in another copy of the same مسألة (the phone, or before it was made again) go in this one."""
    have = {(a["q"], a["at"]) for a in m["asked"]}
    hadith = {h["id"]: h for h in old.get("ahadith_asked") or []}
    now = {norm(v["label"]): v["n"] for v in m["views"]}       # the views of another making have other numbers: the same words, or no number
    side = {v["n"]: v["n"] if old.get("made") == m.get("made") else now.get(norm(v["label"]), 0) for v in old.get("views") or []}
    for a in old.get("asked") or []:
        if (a["q"], a["at"]) in have:
            continue
        aid = f"A{len(m['asked']) + 1}"
        qs = [{**old["quotes"][i], "side": side.get(old["quotes"][i]["side"], 0)} for i in a["quotes"] if i in old["quotes"]]
        names: dict = {}
        for q in qs:
            h = hadith.get(q.get("hadith"))
            if h:
                q["hadith"] = names.setdefault(h["id"], f"{aid}H{len(names) + 1}")
        ids = _use(m, qs, aid)
        m["ahadith_asked"] = (m.get("ahadith_asked") or []) + [{**hadith[k], "id": v} for k, v in names.items()]
        m["asked"].append({**a, "id": aid, "quotes": ids})
    return m


# ------------------------------------------------------------ the PC: saved files and one worker
_lock = threading.Lock()


def _dir():
    from config import DATA_DIR
    d = DATA_DIR / "masail"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _file(mid: str):
    if not re.fullmatch(r"m-[0-9a-f]{12}", str(mid or "")):
        raise KeyError(mid)
    return _dir() / f"{mid}.json"


def save(m: dict) -> None:
    f = _file(m["id"])
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(m, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(f)


def load(mid: str) -> dict | None:
    try:
        return json.loads(_file(mid).read_text(encoding="utf-8"))
    except (OSError, ValueError, KeyError):
        return None


def row(m: dict) -> dict:
    """The line in the list."""
    return {"id": m["id"], "title": m["title"], "question": m["question"], "views": len(m["views"]), "quotes": len(m["quotes"]), "scholars": len({q["scholar_id"] for q in m["quotes"].values()}),
            "made": m["made"], "at": max([m["made"]] + [a["at"] for a in m["asked"]]), "asked": len(m["asked"]), "related": m["related"]}


class Jobs:
    """One at a time: a new مسألة, or a question about a saved one. Stop ends it at the next step."""

    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.wake = threading.Event()
        threading.Thread(target=self._run, daemon=True, name="masail").start()

    def add(self, text: str, mid: str = "") -> dict:
        text = re.sub(r"\s+", " ", str(text or "")).strip()[:300]
        if len(text) < 3:
            raise ValueError("Write a مسألة, for example: القصر في السفر")
        if mid and not load(mid):
            raise ValueError("This مسألة is not here any more.")
        with _lock:
            for j in self.jobs.values():
                if j["text"] == text and j["mid"] == mid and j["status"] in ("waiting", "working"):
                    return dict(j)
            j = {"id": hashlib.sha1(f"{time.time_ns()}{text}".encode()).hexdigest()[:10], "text": text, "mid": mid, "status": "waiting", "stage": "", "error": None, "created": time.time(), "result": None}
            self.jobs[j["id"]] = j
            for old in sorted((x for x in self.jobs.values() if x["status"] not in ("waiting", "working")), key=lambda x: x["created"])[:-20]:
                self.jobs.pop(old["id"])
        self.wake.set()
        return dict(j)

    def list(self) -> list[dict]:
        with _lock:
            return [dict(j) for j in self.jobs.values()]

    def stop(self, jid: str) -> None:
        with _lock:
            j = self.jobs.get(jid)
            if j and j["status"] in ("waiting", "working"):
                j["status"] = "stopped"

    def _run(self):
        while True:
            self.wake.wait(5)
            self.wake.clear()
            while True:
                with _lock:
                    j = next((x for x in self.jobs.values() if x["status"] == "waiting"), None)
                    if j:
                        j["status"] = "working"
                if not j:
                    break

                def note(s, j=j):
                    if j["status"] == "stopped":
                        raise Stopped
                    j["stage"] = s
                try:
                    m = ask(load(j["mid"]) or {}, j["text"], note) if j["mid"] else build(j["text"], note)
                    note("حفظ")
                    with _lock:                               # the phone may have sent its copy while this one worked
                        old = load(m["id"])
                        if j["mid"] and not old:
                            raise ValueError("This مسألة is not here any more.")
                        save(_both(m, old))
                        j.update(status="done", result=m["id"], stage="")
                except Stopped:
                    pass
                except Exception as e:  # noqa: BLE001
                    with _lock:
                        if j["status"] != "stopped":
                            j.update(status="error", error=str(e)[:300] or type(e).__name__)


def _both(a: dict, b: dict | None) -> dict:
    """The newer making, with the questions of both."""
    if not b:
        return a
    return merge(a, b) if a["made"] >= b["made"] else merge(b, a)


def take(d: dict) -> dict:
    """A copy from the phone. The newer one stays, with the questions of both."""
    if not isinstance(d, dict) or d.get("schema") != SCHEMA or not isinstance(d.get("quotes"), dict) or not isinstance(d.get("asked"), list):
        raise ValueError("This is not a مسألة of Fahm.")
    row(d)                              # every field the list needs is there
    with _lock:
        d = _both(d, load(d["id"]))
        save(d)
    return d


def listing() -> list[dict]:
    out = []
    for f in _dir().glob("m-*.json"):
        m = load(f.stem)
        if m:
            out.append(row(m))
    return sorted(out, key=lambda r: -r["at"])


def delete(mid: str) -> None:
    _file(mid).unlink(missing_ok=True)
