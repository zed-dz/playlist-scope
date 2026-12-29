"""The teaching guide («دليل التدريس»): the third file of a lesson pack, between the slides and the guidebook.

The slides are a recap and the guidebook is the whole explanation. This one is for teaching and for fast
reading: the lesson is a chain of stations (one per section). Each station has one line that says it all, a
diagram, short points with their proof right under them, links to the other stations, a question for the
class, and its own recap.

Nothing may be lost on the way from the guidebook to here. The AI only shortens; the code keeps the count:
  * every paragraph of the guidebook has a number, and every short point names the paragraphs it carries
  * tables and verses are not rewritten: the code puts them in as they are
  * the AI never writes an ayah or a hadith, only its number. The text comes from the pack (mushaf, source)
  * a saying quoted at length («…») is put under its point by the code, in its own words
  * a second reading looks for what was lost or changed, and is told what the code found missing
  * a last question reads all the stations together and ties them: a bridge into each one, and the links
  * what is still missing after that goes in word for word, by code
A number or a quotation that is not in the guidebook makes the point fall: its paragraph is shown instead.

make(pack) works on the PC and on the phone (src/lib/packWorker.js). With no AI (quick packs, or an answer
that did not come) from_code() makes the station from what the pack already has.
"""
from __future__ import annotations

import json
import re

import llm
from research import norm

VERSION = 1
KINDS = ("تعريف", "حكم", "دليل", "خلاف", "تنبيه", "فائدة", "مثال")
VISUALS = ("tree", "steps", "flow")
HARAKAT = re.compile(r"[\u064B-\u0652\u0670\u0653-\u0655]")
DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
MARK = re.compile(r"\[\[(qb|q|h):(\d+)\]\]")
NUMBERS = {1: "واحد اول مره", 2: "اثن ثان مرت ضرب نوع قسم قول", 3: "ثلاث ثالث", 4: "اربع رابع", 5: "خمس خامس", 6: "ست سادس", 7: "سبع سابع", 8: "ثمان ثامن",
           9: "تسع تاسع", 10: "عشر عاشر", 20: "عشر", 30: "ثلاث", 40: "اربع", 50: "خمس", 60: "ست", 70: "سبع", 80: "ثمان", 90: "تسع", 100: "مايه ميه", 1000: "الف"}

SYSTEM = """أنت معلم خبير تعد «دليل التدريس»: نسخة مختصرة من شرح درس شرعي، يدرس منها المعلم ويقرأها الطالب بسرعة.
عملك الاختصار والترتيب والربط فقط. لا تضف حكما ولا دليلا ولا قولا ولا اسما ولا رقما ليس في النص، ولا ترجح، ولا تغير قيدا أو استثناء أو درجة حكم.
لا تكتب نص آية ولا نص حديث أبدا: أشر إلى الدليل برقمه في ayat و ahadith، والبرنامج يعرض النص كاملا مع مصدره.
لا يضيع شيء: كل حكم، وكل دليل، وكل قول مع قائله، وكل قيد وشرط واستثناء، وكل علة ومثال ينبني عليه حكم، يبقى في نقطة.
اكتب بعربية فصيحة سهلة صحيحة الإملاء بلا تشكيل، والأرقام هكذا: 1 2 3. لا تذكر اسم شيخ معاصر، وقل «الشيخ» أو «الشارح». أعد JSON فقط."""

ASK = """درس: «{title}»
محطات الدرس كلها:
{all}

المطلوب الآن المحطة {n}: «{heading}»

فقرات الشرح مرقمة:
{blocks}
{proofs}
أعد كائن JSON واحدا بهذا الشكل:
{{"idea": "المحطة كلها في سطر واحد (12 كلمة أو أقل)",
 "visual": {{"kind": "tree | steps | flow", "root": "عنوان قصير", "nodes": [{{"t": "كلمات قليلة", "sub": ["تفصيل قصير"]}}]}},
 "points": [{{"kind": "{kinds}", "h": "عنوان من كلمتين إلى 5", "p": "النقطة بأسلوب رؤوس الأقلام، 16 كلمة أو أقل", "ayat": [], "ahadith": [], "how": "وجه الدلالة في 12 كلمة أو أقل إن ذكره الشرح ولم يكن في p، وإلا فاتركه فارغا", "from": [1]}}],
 "skip": [{{"b": 1, "why": "تمهيد أو انتقال أو تكرار"}}],
 "links": [{{"to": 2, "why": "ما العلاقة بين المحطتين، في 12 كلمة"}}],
 "ask": [{{"q": "سؤال واحد قصير يطرح على الطلبة", "a": "جوابه من الشرح في 10 كلمات"}}],
 "tips": [{{"t": "اقتراح عملي للمعلم: مثال أو نشاط أو طريقة عرض، في 15 كلمة", "from": [1]}}],
 "recap": ["سطر أو سطران يحفظهما الطالب، كل سطر 14 كلمة أو أقل"]}}

القواعد:
- points: بترتيب الشرح. كل فقرة مرقمة تدخل في from لنقطة واحدة على الأقل، أو في skip إن خلت من حكم ودليل وقول وفائدة. اجمع الفقرات التي في معنى واحد في نقطة واحدة، والفوائد الصغيرة المتجاورة في نقطة واحدة. لا تعد العنوان h داخل p، ولا تعد في p لفظ الدليل، فهو معروض تحتها.
- الجداول [جدول] والأبيات [بيت] تعرض كما هي تحت النقاط: لا تكرر ما فيها، ولا تذكرها في from. إن كانت الفقرة تعيد ما في الجدول فقط فضعها في skip وقل: في الجدول.
- كل آية وكل حديث في القائمة يجب أن يظهر رقمه في نقطة، تحت المسألة التي يستدل بها عليها.
- إذا نقل الشرح كلام عالم بين « » فاذكر القائل ومعنى كلامه فقط، والبرنامج يضع لفظه تحت النقطة. واكتب «النبي ﷺ» بالصلاة عليه دائما.
- في الخلاف: اذكر كل قول وقائله ودليله، وما اختاره الشارح بلفظه (الصحيح، الراجح، الأقرب).
- visual: tree للأقسام والأنواع والأقوال، steps لما له ترتيب، flow لما فيه «إذا كان كذا فالحكم كذا» (t هو الحال، وsub[0] هو الحكم). من 2 إلى 6 عقد. لا بد من visual في كل محطة، وإن كان في القسم جدول فلا تنسخه، بل ارسم الصورة التي فوقه: ما الذي ينبني على ماذا، أو أين تقع المسألة، أو كيف تصل من الدليل إلى الحكم.
- links: ربط حقيقي واحد أو اثنان بمحطات أخرى من القائمة (حكم ينبني على حكم، أو فرق بين مسألتين). ولا تربط بمحطة لمجرد أنها التالية أو السابقة. إن لم توجد علاقة فاترك القائمة فارغة.
- ask: سؤال واحد، هو أهم ما في المحطة. tips: اقتراح واحد هو أنفع ما في صناديق [للمعلم]، ولا يلزم ذكر بقيتها.
- الطول: الغاية أن يدرس المعلم المحطة في نصف الوقت. مجموع كلمات p في النقاط كلها نحو {budget} كلمة. احذف الوعظ العام والتمهيد وتكرار المعنى، ولا يسقط حكم ولا دليل ولا قول ولا قيد ولا استثناء."""

CHECK_SYSTEM = """أنت مدقق شرعي دقيق. تقابل نسخة مختصرة على أصلها، وتبحث عن شيئين فقط: ما ضاع من الأصل، وما تغير معناه.
لا تكتب نص آية ولا حديث: أشر إلى الدليل برقمه. لا تضف شيئا ليس في الأصل. أعد JSON فقط."""

CHECK = """الأصل، فقراته مرقمة:
{blocks}
{proofs}
المختصر:
{short}

{gaps}
أعد كائن JSON واحدا:
{{"add": [{{"after": 0, "kind": "{kinds}", "h": "عنوان قصير", "p": "ما ضاع، بلفظ قريب من الأصل، في 16 كلمة أو أقل", "ayat": [], "ahadith": [], "how": "", "from": [1]}}],
 "fix": [{{"n": 1, "p": "النقطة بعد التصحيح، موجزة", "why": "الخطأ"}}],
 "drop": []}}

- add: حكم أو دليل أو قول وقائله أو قيد أو شرط أو استثناء أو علة ينبني عليها حكم، في الأصل وليس في المختصر ولا في الجداول. لا تعد نقطة موجودة بلفظ آخر. after رقم النقطة التي يأتي بعدها. لا تضف تمهيدا ولا تكرارا ولا موعظة عامة، ولا ما هو ظاهر من لفظ الدليل المعروض. إن كان الناقص قيدا أو كلمة في نقطة موجودة فاستعمل fix لا add.
- fix: نقطة خالفت الأصل في المعنى، أو سقط منها قيد، أو نسبت قولا إلى غير قائله، أو جعلت دليلا لغير مسألته، أو فيها خطأ إملائي.
- drop: ما كان خطأ مما ليس نقطة، ولا أصل له في النص. كل عنصر هكذا: {{"what": "الاسم كما كتب في المختصر", "why": "الخطأ"}}، والاسم واحد من: idea، visual، how:رقم، link:رقم، ask:رقم، tip:رقم، recap:رقم.
- إن كان المختصر سليما كاملا فأعد القوائم الثلاث فارغة."""


TIE_SYSTEM = """أنت معلم خبير تربط أجزاء الدرس الشرعي بعضها ببعض ليفهمه الطالب بناء واحدا.
اربط فقط بما هو مكتوب في المحطات. لا تضف حكما ولا دليلا ولا قولا ولا رقما ليس فيها، ولا تكتب نص آية ولا حديث، ولا ترجح. بلا تشكيل. أعد JSON فقط."""

TIE = """درس: «{title}». هذه محطاته بنقاطها:
{all}

أعد كائن JSON واحدا:
{{"bridges": [{{"n": 2, "t": "جملة يقولها المعلم لينتقل من المحطة السابقة إلى هذه، تبين لماذا جاءت بعدها، في 16 كلمة أو أقل"}}],
 "links": [{{"from": 3, "to": 1, "why": "ما الذي يجمع المسألتين أو يفرق بينهما، بأسمائهما، في 14 كلمة أو أقل"}}]}}

- bridges: جملة لكل محطة من الثانية إلى الأخيرة.
- links: الروابط التي تفتح الفهم: حكم ينبني على حكم، قاعدة تتكرر، دليل واحد في مسألتين، مسألتان تتشابهان ويفترق حكمهما، تعريف يحتاج إليه في محطة بعده. من رابط إلى رابطين لكل محطة إن وجد في النص ما يربطها، ولا تربط بالمحطة التي قبلها مباشرة بمثل ما في الجسر. ولا تخترع علاقة: إن لم توجد فاترك المحطة بلا رابط."""


# ------------------------------------------------------------ the sections, as the AI and the page see them
def sections(pack: dict) -> list[dict]:
    """The parts of the lesson in order. The introduction (the book, its author) is a part too when it says something."""
    it = pack.get("nazim_intro") if isinstance(pack.get("nazim_intro"), dict) else {}
    blocks = [{"p": x} for x in it.get("author") or [] if str(x or "").strip()]
    text = [{"p": x} for x in it.get("text") or [] if str(x or "").strip()]
    if text and it.get("text_heading"):
        blocks.append({"h3": it["text_heading"]})
    blocks += text + [b for b in it.get("blocks") or [] if isinstance(b, dict)]
    out = []
    if any(b.get("p") or b.get("table") for b in blocks):
        out.append({"intro": True, "heading": it.get("heading") or "التعريف", "blocks": blocks, "ayat": it.get("ayat") or [],
                    "ahadith": it.get("ahadith") or [], "teacher_note": it.get("teacher_note") or "", "verses": []})
    for s in pack.get("sections") or []:
        if isinstance(s, dict):
            out.append(s)
    return out


def blocks_of(sec: dict) -> list[dict]:
    """The section's blocks, with its closing note for the teacher as the last one. A block's number is its place + 1."""
    bs = [b for b in sec.get("blocks") or [] if isinstance(b, dict)]
    shown = {str(b.get("verse")) for b in bs if "verse" in b}
    num = lambda v: int(v) if str(v).isdigit() else 0  # noqa: E731
    early = []
    for v in sec.get("verses") or []:       # a verse the text does not place: before the first one, or after the verse it follows in the poem
        if str(v) not in shown:
            at = max((i + 1 for i, b in enumerate(bs) if "verse" in b and num(b["verse"]) < num(v)), default=None)
            early.append({"verse": v}) if at is None else bs.insert(at, {"verse": v})
    return early + bs + ([{"teacher": sec["teacher_note"]}] if sec.get("teacher_note") else [])


def _kind(b: dict) -> str:
    return next((k for k in ("verse", "table", "h3", "list", "teacher", "p") if b.get(k)), "")


def _words_of(b: dict) -> str:
    k = _kind(b)
    if k == "table":
        t = b["table"]
        return "\n".join(" | ".join(str(c) for c in r) for r in [t.get("head") or [], *(t.get("rows") or [])])
    if k == "list":
        return "\n".join(str(x) for x in b["list"])
    return str(b.get(k) or "")


def _proof_ids(sec: dict) -> tuple[list[int], list[int]]:
    ok = lambda key: [i + 1 for i, x in enumerate(sec.get(key) or []) if isinstance(x, dict) and str(x.get("text") or "").strip()]  # noqa: E731
    return ok("ayat"), ok("ahadith")


def _source(sec: dict, bs: list[dict], verses: dict) -> tuple[str, str]:
    label = {"table": "[جدول] ", "teacher": "[للمعلم] ", "h3": "[عنوان] ", "verse": "[بيت] "}
    rows = []
    for i, b in enumerate(bs, 1):
        k = _kind(b)
        t = _words_of(b)
        if k == "verse":
            v = verses.get(str(b["verse"])) or {}
            t = f"{v.get('a', '')} ... {v.get('b', '')}"
        if t.strip():
            rows.append(f"({i}) {label.get(k, '')}{t}")
    ay, hd = _proof_ids(sec)
    proofs = []
    if ay:
        proofs.append("الآيات (ayat)، وعلامتها في الشرح [[q:رقمها]]:\n" + "\n".join(
            f"{i}: {sec['ayat'][i - 1]['text']} [{sec['ayat'][i - 1].get('surah_name', '')} {sec['ayat'][i - 1].get('num')}]" for i in ay))
    if hd:
        proofs.append("الأحاديث والآثار (ahadith)، وعلامتها في الشرح [[h:رقمها]]:\n" + "\n".join(
            f"{i}: {sec['ahadith'][i - 1]['text']} [{sec['ahadith'][i - 1].get('source', '')}]" for i in hd))
    return "\n".join(rows), ("\n" + "\n\n".join(proofs) + "\n" if proofs else "")


# ------------------------------------------------------------ what the code can check by itself
def _clean(t) -> str:
    t = re.sub(r"\[\[[^\]]*\]\]", "", str(t or ""))
    t = re.sub(r"﴿[^﴾]*﴾|[\[(](?:ال)?(?:آية|حديث) \d+[\])]", "", t).replace("**", "")
    return re.sub(r"\s+([،.؛:؟])", r"\1", re.sub(r"\s+", " ", HARAKAT.sub("", t).translate(DIGITS))).strip()


def _nums(xs, allowed) -> list[int]:
    out = []
    for x in xs if isinstance(xs, list) else [xs]:
        if str(x).strip().isdigit() and int(x) in allowed and int(x) not in out:
            out.append(int(x))
    return out


class Facts:
    """What the section holds, so a short point can be held against it."""

    def __init__(self, sec: dict, bs: list[dict], more: str = ""):
        raw = "\n".join([str(sec.get("heading") or ""), more, *(_words_of(b) for b in bs),
                         *(f"{x.get('text')} {x.get('source')} {x.get('grade') or ''}" for x in sec.get("ahadith") or [] if isinstance(x, dict)),
                         *(f"{x.get('text')} {x.get('num')} {x.get('num_to')}" for x in sec.get("ayat") or [] if isinstance(x, dict))])
        self.text = " " + norm(raw.replace("[[", " ").replace("]]", " ").translate(DIGITS)) + " "
        self.digits = set(re.findall(r"\d+", raw.translate(DIGITS)))
        self.ayat = {t for x in sec.get("ayat") or [] if isinstance(x, dict) for t in self._runs(str(x.get("text") or ""))}

    @staticmethod
    def _runs(t: str) -> set[str]:
        ws = norm(t).split()
        return {" ".join(ws[i:i + 4]) for i in range(len(ws) - 3)}

    def types_ayah(self, t: str) -> bool:
        """Four words in a row of an ayah: only the mushaf may write them."""
        return bool(self._runs(t) & self.ayat)

    def ok(self, t: str) -> bool:
        """No number and no quotation that the section does not have."""
        for n in set(re.findall(r"\d+", t)) - self.digits:
            if not any(w in self.text for w in NUMBERS.get(int(n), "").split()):
                return False
        return all(norm(q).strip() in self.text for q in re.findall(r"[«\"]([^»\"]{6,})[»\"]", t))


def _point(x, bs: list[dict], ay: list[int], hd: list[int], facts: Facts) -> dict | None:
    """One short point, or None when it does not hold."""
    if not isinstance(x, dict) or not _clean(x.get("p")):
        return None
    texts = [i for i, b in enumerate(bs, 1) if _kind(b) in ("p", "list", "teacher", "h3", "table")]
    pt = {"kind": x.get("kind") if x.get("kind") in KINDS else "", "h": _clean(x.get("h")), "p": _clean(x.get("p")), "ayat": _nums(x.get("ayat"), ay),
          "ahadith": _nums(x.get("ahadith"), hd), "how": _clean(x.get("how")), "from": _nums(x.get("from"), texts)}
    if pt["h"] and norm(pt["p"]).startswith(norm(pt["h"]).strip()) and ":" in pt["p"][:len(pt["h"]) + 3]:      # the title said twice
        pt["p"] = pt["p"].split(":", 1)[1].strip()
    pt["p"], pt["how"] = pt["p"].rstrip(" ."), pt["how"].rstrip(" .")
    if len(re.findall(r"[^\W\d_]{2,}", pt["how"])) < 2 or not facts.ok(pt["how"]) or facts.types_ayah(pt["how"]):
        pt["how"] = ""
    return pt if facts.ok(f"{pt['h']} {pt['p']}") else {**pt, "bad": True}


def _visual(v, facts: Facts) -> dict | None:
    if not isinstance(v, dict):
        return None
    nodes = []
    for n in v.get("nodes") or []:
        n = n if isinstance(n, dict) else {"t": n}
        t, sub = _clean(n.get("t")), n.get("sub") or []
        sub = [_clean(s) for s in (sub if isinstance(sub, list) else [sub])]
        if t:
            nodes.append({"t": t, "sub": [s for s in sub if s and s != t]})
    kind = v.get("kind") if v.get("kind") in VISUALS else "tree"
    if kind == "flow" and any(not n["sub"] for n in nodes):
        kind = "tree"
    if not 2 <= len(nodes) <= 8 or not facts.ok(json.dumps(nodes, ensure_ascii=False).replace('"', " ") + _clean(v.get("root"))):
        return None
    return {"kind": kind, "root": _clean(v.get("root")), "nodes": nodes}


def _slide_visual(sec: dict) -> dict | None:
    """The diagram with no AI: the section's own slide already names its parts."""
    sl = sec.get("slide") if isinstance(sec.get("slide"), dict) else {}
    nodes = [{"t": _clean(x["h"]), "sub": [_clean(x.get("p"))] if _clean(x.get("p")) else []} for x in sl.get("points") or [] if isinstance(x, dict) and _clean(x.get("h"))]
    return {"kind": "tree", "root": _clean(sl.get("title") or sec.get("heading")), "nodes": nodes} if 2 <= len(nodes) <= 8 else None


def missing(st: dict, sec: dict, bs: list[dict]) -> tuple[list[int], list[int], list[int]]:
    """(paragraphs, ayat, ahadith) of the section that this station does not carry."""
    ay, hd = _proof_ids(sec)
    raw = {i for p in st["points"] for i in ([p["raw"]] if p.get("raw") else [])}
    has = {i for p in st["points"] for i in p.get("from") or []} | raw | {s["b"] for s in st.get("skip") or []} | {i for t in st.get("tips") or [] for i in t.get("from") or []}
    lost = [i for i, b in enumerate(bs, 1) if _kind(b) in ("p", "list") and i not in has]
    marks = [m for i, b in enumerate(bs, 1) if i in raw or _kind(b) == "table" for m in MARK.findall(_words_of(b))]
    seen_a = {i for p in st["points"] for i in p.get("ayat") or []} | {int(n) for k, n in marks if k != "h"}
    seen_h = {i for p in st["points"] for i in p.get("ahadith") or []} | {int(n) for k, n in marks if k == "h"}
    return lost, [i for i in ay if i not in seen_a], [i for i in hd if i not in seen_h]


RULING = re.compile(r"(?<!\w)[وفب]?(?:ال)?(?:[اإ]جماع|اتفق\w*|اتفاق|خلاف|راجح|صحيح|معتمد|يجوز|يحرم|حرام|محرم|واجب|يجب|يلزم|مستحب|مكروه|يشترط|يصح|تصح|نجس|طاهر|هديه|حكمة|أدب)(?!\w)|لا بد|قال (?:الإمام|ابن|النووي|أبو|الشافعي|مالك|أحمد)")
LIMITS = re.compile(r"(?<!\w)[وف]?(?:إلا|إذا|لا|لم|ليس|غير|بشرط|قبل|بعد|عند|لكن|سواء|فقط|لو|إن|حتى|مع|دون)(?!\w)")


def _bare(w: str) -> str:
    return re.sub(r"^(?:وال|فال|بال|لل|ال|و|ف|ب|ل)(?=...)", "", w)


def _share(hay: str, line: str) -> float:
    """How much of this line is already said in `hay` (0 to 1)."""
    ws = [w for w in norm(line).split() if len(w) > 2]
    return sum(_bare(w) in hay for w in ws) / len(ws) if ws else 1.0


def _told(p: dict, points: list[dict]) -> bool:
    """This added point only repeats one that is here. A new proof, paragraph or limit (إلا، إذا، قبل …) is never a repeat."""
    for q in points:
        if q.get("raw") or set(p["ayat"]) - set(q["ayat"]) or set(p["ahadith"]) - set(q["ahadith"]):
            continue
        mine, his = f"{p['h']} {p['p']} {p['how']}", f"{q['h']} {q['p']} {q['how']}"
        if _share(norm(his), mine) >= 0.75 and not set(LIMITS.findall(mine)) - set(LIMITS.findall(his)):
            q["from"] += [i for i in p["from"] if i not in q["from"]]
            return True
    return False


def _may_skip(s: dict, said: str, bs: list[dict]) -> bool:
    """A paragraph that speaks of a ruling is left out only when most of it is said in the station."""
    t = _words_of(bs[s["b"] - 1])
    odd = re.search(r"تعريف|لطيفة|فائدة|نقل|قاعدة|دليل", s["why"]) and not re.search(r"تكر|مكرر|سبق|الجدول", s["why"])
    return _kind(bs[s["b"] - 1]) == "teacher" or not (odd or RULING.search(t)) or _share(said, t) >= 0.6


def _skips(d: dict, bs: list[dict]) -> list[dict]:
    """A paragraph may be left out only when it holds no proof and no quotation."""
    out = []
    for x in d.get("skip") or []:
        n = _nums(x.get("b") if isinstance(x, dict) else x, range(1, len(bs) + 1))
        if n and _kind(bs[n[0] - 1]) in ("p", "teacher") and not re.search(r"\[\[[qh]|«", _words_of(bs[n[0] - 1])):
            out.append({"b": n[0], "why": _clean(x.get("why")) if isinstance(x, dict) else ""})
    return out


def _station(d: dict, i: int, secs: list[dict], bs: list[dict], facts: Facts) -> dict:
    """The AI's answer, held against the section. A point that does not hold is taken out, so its paragraph counts as missing."""
    sec = secs[i]
    ay, hd = _proof_ids(sec)
    pts = [p for p in (_point(x, bs, ay, hd, facts) for x in d.get("points") or []) if p and not p.get("bad")]
    lines = lambda xs: [t for t in (_clean(x) for x in (xs if isinstance(xs, list) else [xs])) if t and facts.ok(t)]  # noqa: E731
    teach = [j for j, b in enumerate(bs, 1) if _kind(b) == "teacher"]
    tips = [{"t": _clean(x.get("t")), "from": _nums(x.get("from"), teach)} for x in d.get("tips") or [] if isinstance(x, dict) and _clean(x.get("t")) and facts.ok(_clean(x.get("t")))]
    links = []
    for x in d.get("links") or []:
        to = _nums(x.get("to"), range(1, len(secs) + 1)) if isinstance(x, dict) else []
        if to and to[0] != i + 1 and _clean(x.get("why")) and all(k["to"] != to[0] for k in links):
            links.append({"to": to[0], "why": _clean(x["why"]).rstrip(" .")})
    qs = [{"q": _clean(x.get("q")), "a": _clean(x.get("a")).rstrip(" .")} for x in d.get("ask") or [] if isinstance(x, dict) and _clean(x.get("q")) and _clean(x.get("a"))]
    idea = _clean(d.get("idea")).rstrip(" .")
    st = {"made": "ai", "idea": idea if facts.ok(idea) else "", "visual": _visual(d.get("visual"), facts) or _slide_visual(sec), "points": pts, "skip": _skips(d, bs), "links": links[:2],
            "ask": [q for q in qs if facts.ok(q["q"] + " " + q["a"])][:1], "tips": tips[:1], "recap": [t.rstrip(" .") for t in lines(d.get("recap") or [])[:2]]}
    said = norm(_said(st, bs))
    st["skip"] = [s for s in st["skip"] if _may_skip(s, said, bs)]
    return st


def _short(st: dict) -> str:
    """The station as plain words, for the second reading."""
    out = [f"idea: {st['idea']}"]
    if st["visual"]:
        out.append("visual: " + st["visual"]["root"] + " <- " + "؛ ".join(n["t"] + (": " + "، ".join(n["sub"]) if n["sub"] else "") for n in st["visual"]["nodes"]))
    for n, p in enumerate(st["points"], 1):
        proof = " ".join([*(f"[آية {k}]" for k in p["ayat"]), *(f"[حديث {k}]" for k in p["ahadith"])])
        out.append(f"نقطة {n} ({p['kind'] or '-'}) {p['h']}: {p['p']} {proof}" + (f" | how:{n} {p['how']}" if p["how"] else ""))
    out += [f"skip: الفقرة {s['b']} ({s['why']})" for s in st["skip"]]
    for key, name, text in (("links", "link", lambda x: f"المحطة {x['to']}: {x['why']}"), ("ask", "ask", lambda x: f"{x['q']} - {x['a']}"), ("tips", "tip", lambda x: x["t"]), ("recap", "recap", str)):
        out += [f"{name}:{n} {text(x)}" for n, x in enumerate(st[key], 1)]
    return "\n".join(out)


def _apply_check(st: dict, d: dict, sec: dict, bs: list[dict], facts: Facts) -> None:
    ay, hd = _proof_ids(sec)
    drop = {str(x.get("what")).strip().lower() for x in d.get("drop") or [] if isinstance(x, dict) and _clean(x.get("why"))}
    for x in d.get("fix") or []:
        n = _nums(x.get("n"), range(1, len(st["points"]) + 1)) if isinstance(x, dict) else []
        if n and _clean(x.get("p")):
            t = _clean(x["p"]).rstrip(" .")
            st["points"][n[0] - 1] = {**st["points"][n[0] - 1], "p": t} if facts.ok(t) else {**st["points"][n[0] - 1], "bad": True}
    for n, p in enumerate(st["points"], 1):
        if f"how:{n}" in drop:
            p["how"] = ""
    if "idea" in drop:
        st["idea"] = ""
    if "visual" in drop:
        st["visual"] = _slide_visual(sec)
    for key, name in (("links", "link"), ("ask", "ask"), ("tips", "tip"), ("recap", "recap")):
        st[key] = [x for n, x in enumerate(st[key], 1) if f"{name}:{n}" not in drop]
    after: dict[int, list] = {}
    for x in d.get("add") or []:
        p = _point(x, bs, ay, hd, facts)
        if p and not p.get("bad") and not _told(p, st["points"] + [q for qs in after.values() for q in qs]):
            n = _nums(x.get("after"), range(0, len(st["points"]) + 1))
            after.setdefault(n[0] if n else len(st["points"]), []).append(p)
    out = after.get(0, [])
    for n, p in enumerate(st["points"], 1):
        out += ([] if p.get("bad") else [p]) + after.get(n, [])
    st["points"] = out


def _fill(st: dict, sec: dict, bs: list[dict]) -> None:
    """What is still missing goes in word for word, at its own place."""
    lost, a, h = missing(st, sec, bs)
    for k, ids in (("q", a), ("h", h)):          # a proof that no point carries brings its own paragraph
        for n in ids:
            home = next((i for i, b in enumerate(bs, 1) if _kind(b) != "table" and any(int(m[1]) == n and (m[0] == "h") == (k == "h") for m in MARK.findall(_words_of(b)))), None)
            if home is None:
                st["points"].append({"kind": "دليل", "h": "", "p": "", "ayat": [n] if k == "q" else [], "ahadith": [n] if k == "h" else [], "how": "", "from": []})
            elif home not in lost:
                carrier = next((p for p in st["points"] if home in (p.get("from") or [])), None)
                if carrier:                      # its paragraph is here in short: the proof goes under that point
                    carrier["ayat" if k == "q" else "ahadith"].append(n)
                else:
                    lost.append(home)
    for i in sorted(set(lost)):
        at = next((n for n, p in enumerate(st["points"]) if min([p["raw"]] if p.get("raw") else p.get("from") or [10 ** 6]) > i), len(st["points"]))
        st["points"].insert(at, {"raw": i, "from": [i]})


def _sayings(st: dict, sec: dict, bs: list[dict], verses: dict) -> None:
    """A saying the lesson quotes at length («…», 5 words or more) stands under its point in its own words, unless it is here already."""
    have = norm(" ".join([_said(st, bs)] + [str(x.get("text")) for k in ("ahadith", "ayat") for x in sec.get(k) or [] if isinstance(x, dict)]
                         + [f"{v.get('a')} {v.get('b')}" for b in bs if "verse" in b for v in [verses.get(str(b["verse"])) or {}]]))
    for i, b in enumerate(bs, 1):
        carrier = next((p for p in reversed(st["points"]) if not p.get("raw") and i in (p.get("from") or [])), None)
        for q in re.findall(r"«([^«»]+)»", _words_of(b)) if _kind(b) in ("p", "list") and carrier else []:
            q = _clean(q).rstrip(" .")
            if len(q.split()) >= 5 and norm(q).strip() not in have:
                near = [p for p in st["points"] if not p.get("raw") and i in (p.get("from") or [])]
                best = max(near, key=lambda p: len(set(norm(f"{p['h']} {p['p']} {p['how']}").split()) & set(norm(q).split())))
                best.setdefault("say", []).append(q)
                have += " " + norm(q)


def from_code(pack: dict, i: int, secs: list[dict]) -> dict:
    """A station with no AI. A full pack keeps its paragraphs; a quick pack (made from the notes) keeps the notes'
    points and proofs, and leaves the word-for-word text to the guidebook."""
    sec, bs = secs[i], blocks_of(secs[i])
    sl = sec.get("slide") if isinstance(sec.get("slide"), dict) else {}
    st = {"made": "code", "idea": _clean(sl.get("lead")), "visual": _slide_visual(sec), "points": [], "skip": [], "links": [], "ask": [], "tips": [], "recap": []}
    if not pack.get("quick"):
        st["tips"] = [{"t": _clean(b["teacher"]), "from": [j]} for j, b in enumerate(bs, 1) if _kind(b) == "teacher"]
        _fill(st, sec, bs)
        return st
    for j, b in enumerate(bs, 1):
        t = _words_of(b)
        if _kind(b) == "p" and (MARK.search(t) or "»" in t):
            st["points"].append({"raw": j, "from": [j]})
    said = norm(" ".join(_words_of(bs[p["raw"] - 1]) for p in st["points"]))
    for x in sl.get("points") or []:
        t = _clean(x.get("p")) if isinstance(x, dict) else ""
        if t and norm(t).strip() not in said:
            st["points"].append({"kind": "", "h": _clean(x.get("h")), "p": t, "ayat": [], "ahadith": [], "how": "", "from": []})
    return st


def make(pack: dict, note=lambda s: None, ai: bool = True) -> dict:
    """The teaching guide of a finished pack: {v, stations[], left[]}. It never fails: a station the AI did not answer is made by code."""
    secs = sections(pack)
    verses = {str(v.get("n")): v for v in pack.get("matn") or [] if isinstance(v, dict)}
    if not ai or pack.get("quick"):
        return _close(pack, secs, [from_code(pack, i, secs) for i in range(len(secs))])
    lead = lambda s: _clean((s.get("slide") or {}).get("lead")) if isinstance(s.get("slide"), dict) else ""  # noqa: E731
    names = "\n".join(f"{i}. {s.get('heading')}" + (f" ({lead(s)})" if lead(s) else "") for i, s in enumerate(secs, 1))
    kinds = " | ".join(KINDS)
    work = []
    for i, s in enumerate(secs):
        bs = blocks_of(s)
        src, proofs = _source(s, bs, verses)
        work.append({"i": i, "sec": s, "bs": bs, "src": src, "proofs": proofs, "facts": Facts(s, bs, names),
                     "ask": ASK.format(title=pack.get("title"), all=names, n=i + 1, heading=s.get("heading"), blocks=src, proofs=proofs, kinds=kinds, budget=_budget(bs))})
    got = _all([(SYSTEM, w["ask"], "points") for w in work], note, "دليل التدريس")
    for w, d in zip(work, got):
        w["st"] = _station(d, w["i"], secs, w["bs"], w["facts"]) if d else None
        if w["st"] and not w["st"]["points"]:
            w["st"] = None
    second = [w for w in work if w["st"]]
    asks = []
    for w in second:
        lost, a, h = missing(w["st"], w["sec"], w["bs"])
        gaps = [f"الفقرة {n}" for n in lost] + [f"الآية {n}" for n in a] + [f"الحديث {n}" for n in h]
        asks.append((CHECK_SYSTEM, CHECK.format(blocks=w["src"], proofs=w["proofs"], short=_short(w["st"]), kinds=kinds,
                     gaps=f"وجد البرنامج أن هذا لم يذكر في المختصر، فأضفه في add: {'، '.join(gaps)}\n" if gaps else ""), "add"))
    for w, d in zip(second, _all(asks, note, "مراجعة دليل التدريس")):
        if d:
            _apply_check(w["st"], d, w["sec"], w["bs"], w["facts"])
        w["st"]["read_twice"] = bool(d)
    _connect(pack, secs, [w for w in work if w["st"]], note)
    out = []
    for w in work:
        st = w["st"] or from_code(pack, w["i"], secs)
        if w["st"]:                          # every station has its one line and its recap, also when the AI forgot them
            st["idea"] = st["idea"] or lead(w["sec"]).rstrip(" .")
            top = [p for p in st["points"] if p["kind"] in ("حكم", "تعريف")] or st["points"]
            st["recap"] = st["recap"] or [f"{p['h']}: {p['p']}" if p["h"] else p["p"] for p in top[:2]]
        _fill(st, w["sec"], w["bs"])
        _sayings(st, w["sec"], w["bs"], verses)
        out.append(st)
    return _close(pack, secs, out)


def _connect(pack: dict, secs: list[dict], work: list[dict], note) -> None:
    """The bridges and the links, from one reading of all the stations. Without an answer the stations keep the links they have."""
    if len(work) < 2:
        return
    told = lambda w: f"{w['i'] + 1}. {w['sec'].get('heading')}: {w['st']['idea']}\n" + "\n".join(f"  - {p['h']}: {p['p']}" for p in w["st"]["points"])  # noqa: E731
    d = _all([(TIE_SYSTEM, TIE.format(title=pack.get("title"), all="\n".join(told(w) for w in work)), "bridges")], note, "ربط المحطات")[0]
    if not d:
        return
    at = {w["i"] + 1: w for w in work}
    for x in d["bridges"]:
        n = _nums(x.get("n"), at) if isinstance(x, dict) else []
        t = _clean(x.get("t")).rstrip(" .") if n else ""
        if t and n[0] > 1 and (at[n[0]]["facts"].ok(t) or (n[0] - 1 in at and at[n[0] - 1]["facts"].ok(t))):
            at[n[0]]["st"]["bridge"] = t
    links: dict[int, list] = {}
    for x in d.get("links") if isinstance(d.get("links"), list) else []:
        a, b = (_nums(x.get("from"), at), _nums(x.get("to"), at)) if isinstance(x, dict) else ([], [])
        why = _clean(x.get("why")).rstrip(" .") if a and b else ""
        mine = links.setdefault(a[0], []) if why and a != b else None
        if mine is not None and len(mine) < 2 and all(k["to"] != b[0] for k in mine) and (at[a[0]]["facts"].ok(why) or at[b[0]]["facts"].ok(why)):
            mine.append({"to": b[0], "why": why})
    for n, ks in links.items():
        if ks:
            at[n]["st"]["links"] = ks


def _budget(bs: list[dict]) -> int:
    """About a fifth of the words of the explanation, to the nearest ten."""
    return max(40, round(sum(len(_words_of(b).split()) for b in bs if _kind(b) in ("p", "list")) * 0.2 / 10) * 10)


def _all(asks: list[tuple], note, label: str) -> list[dict | None]:
    """The same kind of question for every station, 3 at a time. None where no good answer came."""
    if not asks:
        return []
    say = lambda k: note(f"{label}: {k} من {len(asks)}")  # noqa: E731
    req = lambda s, p: {"system": s, "messages": [{"role": "user", "content": p}], "max_tokens": 16000, "temperature": 0.2, "task": "pack", "json": True}  # noqa: E731

    def one(a):
        for more in ("", "\n\nأعد كائن JSON واحدا كاملا فقط، بلا أي نص قبله أو بعده."):
            try:
                d = llm.parse_json_obj(llm.complete(req(a[0], a[1] + more))["content"][0]["text"] or "")
                if isinstance(d, dict) and isinstance(d.get(a[2]), list):
                    return d
            except ValueError:
                continue
            except llm.ProviderError:
                return None
        return None
    say(0)
    if getattr(llm, "warm", None):          # the phone has no threads: ask them side by side, then read the answers
        llm.warm([req(a[0], a[1]) for a in asks], say)
        return [one(a) for a in asks]
    from concurrent.futures import ThreadPoolExecutor, as_completed
    out: list = [None] * len(asks)
    with ThreadPoolExecutor(3) as ex:
        jobs = {ex.submit(one, a): i for i, a in enumerate(asks)}
        for n, f in enumerate(as_completed(jobs), 1):
            out[jobs[f]] = f.result()
            say(n)
    return out


def _has(hay: str, line: str) -> bool:
    """Most of the words of this line are already said."""
    return _share(hay, line) >= 0.75


def _close(pack: dict, secs: list[dict], stations: list[dict]) -> dict:
    """The lesson's benefits that no station says yet, and the count of what is here."""
    said = norm(" ".join([_said(st, blocks_of(s)) for st, s in zip(stations, secs)]
                         + [str(x) for x in (pack.get("recap") or {}).get("rulings") or []] + [f"{q.get('q')} {q.get('a')}" for q in pack.get("questions") or [] if isinstance(q, dict)]))
    left = [_clean(x) for x in pack.get("fawaid") or [] if _clean(x) and not _has(said, _clean(x))]
    return {"v": VERSION, "stations": stations, "left": left}


def _said(st: dict, bs: list[dict]) -> str:
    out = [st.get("idea") or "", *(st.get("recap") or [])]
    for p in st["points"]:
        out.append(_words_of(bs[p["raw"] - 1]) if p.get("raw") else " ".join([p["h"], p["p"], p["how"], *(p.get("say") or [])]))
    out += [_words_of(b) for b in bs if _kind(b) == "table"]
    out += [f"{n['t']} {' '.join(n['sub'])}" for n in (st.get("visual") or {}).get("nodes") or []]
    return " ".join(out)


def count(pack: dict) -> dict:
    """What the lesson has and what the teaching guide shows: {ayat: [shown, all], ...}. Counted from the guide itself."""
    secs, t = sections(pack), pack.get("teach") or {}
    out = {"ayat": [0, 0], "ahadith": [0, 0], "blocks": [0, 0], "tables": [0, 0]}
    for s, st in zip(secs, t.get("stations") or []):
        bs = blocks_of(s)
        ay, hd = _proof_ids(s)
        lost, a, h = missing(st, s, bs)
        text = [i for i, b in enumerate(bs, 1) if _kind(b) in ("p", "list")]
        tables = sum(_kind(b) == "table" for b in bs)
        for key, whole, gone in (("ayat", len(ay), len(a)), ("ahadith", len(hd), len(h)), ("blocks", len(text), len(lost)), ("tables", tables, 0)):
            out[key][0] += whole - gone
            out[key][1] += whole
    return out
