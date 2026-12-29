import json
import os

os.environ.setdefault("PS_NO_QUEUE", "1")

import lesson_pack as L  # noqa: E402
import llm  # noqa: E402
import teach as T  # noqa: E402
import teach_page  # noqa: E402

AYAH = {"text": "وَيُنَزِّلُ عَلَيْكُم مِّنَ ٱلسَّمَآءِ مَآءًۭ لِّيُطَهِّرَكُم بِهِۦ", "surah_name": "الأنفال", "num": 11}
HADITH = {"text": "هو الطهور ماؤه الحل ميتته", "source": "رواه الأربعة"}
SAYING = "الاستواء غير مجهول والكيف غير معقول والإيمان به واجب"


def pack(**more):
    return {"title": "الطهارة", "subtitle": "أقسام المياه", "lesson": 2, "matn": [], "fawaid": ["الأصل في الماء الطهارة", "العلم يرفع صاحبه درجات كثيرة"],
            "glossary": [{"word": "سما", "meaning": "علا"}, {"word": "الطهور", "meaning": "المطهر لغيره"}], "questions": [],
            "sections": [{"heading": "الماء الطهور", "ayat": [AYAH], "ahadith": [HADITH], "teacher_note": "أحضر كأس ماء",
                          "slide": {"title": "الماء", "lead": "الماء ثلاثة أقسام", "points": [{"h": "طهور", "p": "مطهر"}, {"h": "نجس", "p": "لا يستعمل"}]},
                          "blocks": [{"p": "الماء الطهور باق على خلقته، قال تعالى [[q:1]] وماء السماء منه."}, {"p": "وماء البحر طهور لقوله ﷺ [[h:1]]."},
                                     {"p": f"وسئل الإمام مالك فقال: «{SAYING}». ويغسل ثلاث مرات."}, {"table": {"head": ["القسم", "حكمه"], "rows": [["طهور", "يتطهر به"]]}}]},
                         {"heading": "الماء النجس", "ayat": [], "ahadith": [], "blocks": [{"p": "ما تغير بنجاسة فهو نجس إلا إذا زال تغيره."}]}], **more}


def ai(monkeypatch, first, check=None, tie=None):
    """The AI, played by the test: `first` for a station, `check` for the second reading."""
    asked = []

    def complete(req):
        asked.append(req)
        d = (check or {"add": [], "fix": [], "drop": []}) if req["system"] == T.CHECK_SYSTEM else tie if req["system"] == T.TIE_SYSTEM else first
        if d is None:
            raise llm.ProviderError("test", "down", 503, "no answer")
        return {"content": [{"type": "text", "text": json.dumps(d, ensure_ascii=False)}]}
    monkeypatch.setattr(llm, "complete", complete)
    return asked


def point(p, frm, **more):
    return {"kind": "حكم", "h": "", "p": p, "ayat": [], "ahadith": [], "how": "", "from": frm, **more}


GOOD = {"idea": "الماء الطهور يرفع الحدث.", "visual": None, "skip": [], "links": [{"to": 2, "why": "ضده"}, {"to": 9, "why": "لا وجود لها"}], "ask": [], "tips": [], "recap": [],
        "points": [point("الطهور باق على خلقته", [1], ayat=[1]), point("ماء البحر طهور", [2], ahadith=[1]), point("أثر الإمام مالك في الاستواء، والغسل 3 مرات", [3])]}


def test_nothing_is_lost_when_the_ai_is_down(monkeypatch):
    ai(monkeypatch, None)
    p = pack()
    p["teach"] = T.make(p)
    assert [s["made"] for s in p["teach"]["stations"]] == ["code", "code"]
    c = T.count(p)
    assert c["ayat"] == [1, 1] and c["ahadith"] == [1, 1] and c["blocks"] == [4, 4] and c["tables"] == [1, 1]
    html = teach_page.page(p)
    assert AYAH["text"] in html and "الحل ميتته" in html and "ما تغير بنجاسة فهو نجس" in html


def test_a_good_answer_is_short_and_keeps_the_proofs(monkeypatch):
    ai(monkeypatch, GOOD)
    p = pack()
    p["teach"] = T.make(p)
    st = p["teach"]["stations"][0]
    assert st["made"] == "ai" and st["read_twice"] and not any("raw" in x for x in st["points"])
    assert st["links"] == [{"to": 2, "why": "ضده"}]                       # a station that is not there cannot be linked
    assert st["idea"] == "الماء الطهور يرفع الحدث" and st["visual"]["nodes"][0]["t"] == "طهور"      # no diagram from the AI: the slide's
    assert st["recap"] == ["الطهور باق على خلقته", "ماء البحر طهور"]       # the AI gave none: the first rulings
    assert T.count(p)["blocks"] == [4, 4]
    assert "العلم يرفع صاحبه درجات كثيرة" in p["teach"]["left"]          # a benefit no station says


def test_the_second_reading_cannot_say_a_point_twice(monkeypatch):
    again, limit = point("الماء الطهور باق على خلقته", [1], ayat=[1]), point("الطهور باق على خلقته إلا إذا تغير", [1])
    ai(monkeypatch, GOOD, {"add": [again, limit], "fix": [], "drop": []})
    p = pack()
    p["teach"] = T.make(p)
    assert [x["p"] for x in p["teach"]["stations"][0]["points"]].count("الماء الطهور باق على خلقته") == 0
    assert "الطهور باق على خلقته إلا إذا تغير" in [x["p"] for x in p["teach"]["stations"][0]["points"]]      # a limit is not a repeat


def test_the_ai_never_types_an_ayah(monkeypatch):
    how = ["1", "قوله وينزل عليكم من السماء ماء ليطهركم به", "الماء المنزل مطهر"]
    ai(monkeypatch, {**GOOD, "points": [{**x, "how": h} for x, h in zip(GOOD["points"], how)]})
    p = pack()
    p["sections"][0]["ayat"][0] = {**AYAH, "text": "وينزل عليكم من السماء ماء ليطهركم به"}
    p["teach"] = T.make(p)
    assert [x["how"] for x in p["teach"]["stations"][0]["points"]] == ["", "", how[2]]


def test_a_ruling_is_not_skipped_as_an_introduction(monkeypatch):
    p = pack()
    p["sections"][0]["blocks"][:0] = [{"p": "بدأ الشيخ الدرس بالتحية وشكر الحاضرين"}, {"p": "ذكر الشيخ أن النووي نقل عدم خلاف في غسل البول"}]
    ai(monkeypatch, {**GOOD, "points": [{**x, "from": [x["from"][0] + 2]} for x in GOOD["points"]], "skip": [{"b": 1, "why": "تمهيد"}, {"b": 2, "why": "مقدمة"}]})
    p["teach"] = T.make(p)
    st = p["teach"]["stations"][0]
    assert [s["b"] for s in st["skip"]] == [1] and st["points"][0]["raw"] == 2


def test_the_stations_are_tied_together(monkeypatch):
    ai(monkeypatch, GOOD, tie={"bridges": [{"n": 1, "t": "لا جسر قبل الأولى"}, {"n": 2, "t": "عرفنا الطهور فما ضده؟"}],
                               "links": [{"from": 2, "to": 1, "why": "النجس ضد الطهور"}, {"from": 1, "to": 1, "why": "نفسها"}, {"from": 1, "to": 2, "why": "بعد 99 يوما"}]})
    p = pack()
    p["teach"] = T.make(p)
    a, b = p["teach"]["stations"]
    assert "bridge" not in a and b["bridge"] == "عرفنا الطهور فما ضده؟" and b["links"] == [{"to": 1, "why": "النجس ضد الطهور"}]
    assert a["links"] == [{"to": 2, "why": "ضده"}] and "عرفنا الطهور" in teach_page.page(p)      # the invented number fell, the old link stays


def test_a_long_saying_stays_word_for_word(monkeypatch):
    ai(monkeypatch, GOOD)
    p = pack()
    p["teach"] = T.make(p)
    assert p["teach"]["stations"][0]["points"][2]["say"] == [SAYING]
    assert f"«{SAYING}»" in teach_page.page(p)


def test_what_the_ai_left_out_comes_back_word_for_word(monkeypatch):
    ai(monkeypatch, {**GOOD, "points": GOOD["points"][:1]})
    p = pack()
    p["teach"] = T.make(p)
    st = p["teach"]["stations"][0]
    assert [x.get("raw") for x in st["points"]] == [None, 2, 3]
    assert T.count(p)["ahadith"] == [1, 1]


def test_an_invented_number_or_quotation_never_gets_in(monkeypatch):
    ai(monkeypatch, {**GOOD, "points": [point("يغسل 7 مرات", [1], ayat=[1]), point("قال «هذا قول لم يقله أحد في الدرس»", [2]), GOOD["points"][2]]})
    p = pack()
    p["teach"] = T.make(p)
    said = json.dumps(p["teach"], ensure_ascii=False)
    assert "7 مرات" not in said and "لم يقله أحد" not in said
    assert "3 مرات" in said                                               # «ثلاث» in the text holds the number 3
    assert T.count(p)["blocks"] == [4, 4]


def test_a_paragraph_with_a_proof_cannot_be_skipped(monkeypatch):
    ai(monkeypatch, {**GOOD, "points": GOOD["points"][:1], "skip": [{"b": 2, "why": "تكرار"}, {"b": 3, "why": "تمهيد"}]})
    p = pack()
    p["teach"] = T.make(p)
    assert p["teach"]["stations"][0]["skip"] == [] and T.count(p)["ahadith"] == [1, 1]


def test_the_second_reading_adds_fixes_and_drops(monkeypatch):
    asked = ai(monkeypatch, {**GOOD, "points": GOOD["points"][:2], "recap": ["سطر خطأ"]},
               {"add": [{"after": 1, **point("سئل مالك عن الاستواء فأنكر السؤال", [3])}], "fix": [{"n": 2, "p": "ماء البحر طهور وميتته حلال"}], "drop": [{"what": "recap:1", "why": "خطأ"}, "idea", {"what": "visual", "why": ""}]})
    p = pack()
    p["teach"] = T.make(p)
    st = p["teach"]["stations"][0]
    assert [x["p"] for x in st["points"]] == ["الطهور باق على خلقته", "سئل مالك عن الاستواء فأنكر السؤال", "ماء البحر طهور وميتته حلال"] and "سطر خطأ" not in st["recap"]
    assert st["idea"]                                                     # a drop with no reason is not obeyed
    assert any("الفقرة 3" in r["messages"][0]["content"] for r in asked if r["system"] == T.CHECK_SYSTEM)     # it was told what is missing


def test_a_hard_word_goes_to_the_station_that_says_it():
    p = pack()
    per, rest = teach_page._words(p, T.sections(p))
    assert [g["word"] for g in per[0]] == ["الطهور"] and [g["word"] for g in rest] == ["سما"]       # «سما» is not in «السماء»


def test_verses_stand_in_the_order_of_the_poem():
    kinds = lambda s: [b.get("verse") or "p" for b in T.blocks_of(s)]  # noqa: E731
    assert kinds({"verses": [12, 13], "blocks": [{"verse": 12}, {"p": "شرح"}]}) == [12, 13, "p"]
    assert kinds({"verses": [1, 2], "blocks": [{"p": "شرح"}]}) == [1, 2, "p"]


def test_quick_pack_has_one_without_ai(monkeypatch):
    monkeypatch.setattr(llm, "complete", lambda req: (_ for _ in ()).throw(AssertionError("no AI in a quick pack")))
    doc = {"title": "درس", "lines": [{"n": 1, "text": "كلام طويل في الدرس"}], "sections": [{"title": "باب", "from": 1, "to": 1, "summary": "ملخص"}],
           "evidence": [{"type": "hadith", "said": HADITH["text"], "source": "رواه الأربعة", "point": "ماء البحر طهور", "line_from": 1}]}
    p, _ = L.pack_from_notes(doc)
    assert T.count(p)["ahadith"] == [1, 1]
    assert "الحل ميتته" in L.teach_html(p)


def test_an_old_pack_gets_only_the_teaching_guide(monkeypatch, tmp_path):
    ai(monkeypatch, GOOD)
    monkeypatch.setattr(L, "PACK_DIR", tmp_path)
    monkeypatch.setattr(L.pack_office, "guide_pdf", lambda page, pdf: pdf.write_bytes(b"x") and {"overflow": []}, raising=False)
    monkeypatch.setattr(L.pack_office, "pdf_pages", lambda pdf: 3, raising=False)
    d = tmp_path / "abcd12"
    d.mkdir()
    (d / "pack.json").write_text(json.dumps(pack()), encoding="utf-8")
    (d / "result.json").write_text(json.dumps({"files": {"deck": "deck.html"}, "checks": {"pdf_pages": 9}, "title": "الطهارة"}), encoding="utf-8")
    (d / "deck.html").write_text("mine", encoding="utf-8")
    assert L.add_teach("abcd12", go=lambda: False) is None and not (d / "teach.html").exists()          # stopped: nothing changed
    r = L.add_teach("abcd12")
    assert r["files"] == {"deck": "deck.html", "teach": "teach.html", "teach_pdf": "تدريس-الطهارة.pdf"} and r["checks"]["teach_pages"] == 3 and r["checks"]["pdf_pages"] == 9
    assert (d / "deck.html").read_text(encoding="utf-8") == "mine" and json.loads((d / "pack.json").read_text(encoding="utf-8"))["teach"]["stations"]


def _jobs(tmp_path, monkeypatch):
    monkeypatch.setattr(L, "PACK_DIR", tmp_path)
    q = L.PackJobs.__new__(L.PackJobs)
    q.jobs, q.lock = {"abcd12": {"id": "abcd12", "src": {}, "status": "done", "created": 1, "result": {"files": {}}}}, L.threading.Lock()
    (tmp_path / "abcd12").mkdir()
    (tmp_path / "abcd12" / "pack.json").write_text("{}", encoding="utf-8")
    return q


def test_the_job_keeps_the_pack_when_it_fails_or_is_stopped(monkeypatch, tmp_path):
    q = _jobs(tmp_path, monkeypatch)
    assert q.teach("nope") is None
    assert q.teach("abcd12")["status"] == "waiting"
    q.stop("abcd12")
    assert q.get("abcd12")["status"] == "done"
    q.teach("abcd12")

    def broken(*a):
        raise ValueError("no internet")
    monkeypatch.setattr(L, "add_teach", broken)
    q._teach(q.jobs["abcd12"])
    j = q.get("abcd12")
    assert j["status"] == "done" and j["result"] == {"files": {}} and "no internet" in j["error"] and "want" not in j


def test_the_blessing_sign_is_not_boxed_inside_a_flow():
    """The sign is a span inside the box: the box style must reach the box only."""
    assert ".flw div>span{" in teach_page.CSS and ".flw span" not in teach_page.CSS
