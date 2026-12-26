"""تصوير المسائل: nothing that is not in the books may pass."""
import json

import pytest

import masala as M
import research

TEXT = ("اختلف أهل العلم في قصر الصلاة في السفر. فقال أبو حنيفة: القصر واجب على المسافر، ولا يجوز له الإتمام بحال. "
        "وقال الشافعي: المسافر مخير إن شاء قصر وإن شاء أتم الصلاة. وأجمع أهل العلم على أن المغرب لا تقصر في سفر ولا حضر. "
        "وليس القصر واجبا على كل مسافر عند أكثر أهل العلم إلا من خاف فوات الرفقة في سفره، والله أعلم. "
        "والصواب عندي أن القصر سنة مؤكدة لا ينبغي تركها في السفر.")


def page(aid=54, **k):
    return {"P1": {"p": "P1", "text": TEXT, "author_id": aid, "book": "كتاب", "vol": "1", "page": "2", "url": "https://x", "show": "show", "via": "qaf", **k}}


def got(quote, role, side=1, aid=54, **k):
    return M.checked({"p": "P1", "quote": quote, "role": role, "side": side, **k}, page(aid), 2)


def test_only_the_words_of_the_book_pass():
    q = got("والصواب عندي أن القصر سنة مؤكدة لا ينبغي تركها في السفر", "tarjih")
    assert q["text"] in TEXT and q["scholar"] == "شيخ الإسلام ابن تيمية" and q["review"] == "ai"
    assert got("والصواب عندي أن القصر فرض لازم على كل أحد من المسافرين", "tarjih") is None
    assert M.checked({"p": "P9", "quote": TEXT, "role": "tarjih", "side": 1}, page(), 2) is None


def test_ijma_and_majority_need_their_own_words():
    assert got("وقال الشافعي: المسافر مخير إن شاء قصر وإن شاء أتم الصلاة", "ijma") is None
    assert got("وقال الشافعي: المسافر مخير إن شاء قصر وإن شاء أتم الصلاة", "jumhur") is None
    assert got("وأجمع أهل العلم على أن المغرب لا تقصر في سفر ولا حضر", "ijma", 0)["role"] == "ijma"


def test_a_view_needs_its_holder_beside_it():
    line = "القصر واجب على المسافر، ولا يجوز له الإتمام بحال"
    assert got(line, "view", holder="أبو حنيفة", school="h")["school"] == "h"
    assert got(line, "view", holder="سفيان الثوري") is None
    assert got(line, "view", holder="قالوا") is None


def test_the_wording_of_a_hadith_and_its_places(monkeypatch):
    assert M._bare_matn("والحديث:»وإذا قرأ فأنصتوا") == "وإذا قرأ فأنصتوا"
    assert M._bare_matn("«صدقة تصدق الله بها عليكم»وكان") == "صدقة تصدق الله بها عليكم"
    whole = "لعلكم تقرؤون خلف إمامكم»، قلنا: نعم. قال: «لا تفعلوا إلا بفاتحة الكتاب"
    assert M._bare_matn(whole) == whole
    assert M._same_matn("من كان له إمام فقراءة الإمام له قراءة", "من كان له إمام فإن قراءة الإمام له قراءة", True)
    assert not M._same_matn("إنما جعل الإمام ليؤتم به فإذا كبر فكبروا وإذا قرأ فأنصتوا", "إنما جعل الإمام ليؤتم به فإذا كبر فكبروا", True)
    P = lambda k, n: {"book": k, "key": k, "number": n, "url": "https://x", "grades": []}  # noqa: E731
    short, long = "إنما جعل الإمام ليؤتم به فإذا كبر فكبروا", "إنما جعل الإمام ليؤتم به فإذا كبر فكبروا وإذا قرأ فأنصتوا"
    ans = {short: {"found": [P("bukhari", 378), P("nasai", 921)]}, long: {"found": [P("nasai", 921)], "near": [P("bukhari", 378)]}}
    monkeypatch.setattr(M.library, "many", lambda asks, step=None: [ans[a[1]["text"]] for a in asks])
    for order in ([short, long], [long, short]):          # the longer wording is on the card, so only its own places are
        g, = M._ahadith([{"id": f"Q{i}", "matn": t} for i, t in enumerate(order)], lambda s: None)
        assert g["matn"] == long and [p["key"] for p in g["places"]] == ["nasai"] and [p["key"] for p in g["near"]] == ["bukhari"] and not g["sahihayn"]


def test_an_answer_may_stand_outside_the_views():
    assert got(TEXT, "tarjih", side=0) is None
    q = M.checked({"p": "P1", "quote": TEXT, "role": "tarjih", "side": 0}, page(), 2, asked=True)
    assert q and q["role"] == "tarjih" and q["side"] == 0
    assert M.checked({"p": "P1", "quote": "كلام ليس في الكتاب أصلا ولا قاله أحد", "role": "tarjih", "side": 0}, page(), 2, asked=True) is None


def test_a_name_is_put_on_a_view_only_when_the_second_reader_agrees(monkeypatch):
    m = {"title": "t", "question": "q", "views": [{"n": 1, "label": "a"}, {"n": 2, "label": "b"}]}
    q = lambda i, role, side: {"id": i, "role": role, "side": side, "book": "b", "scholar": "s", "before": "", "after": "", "text": i}  # noqa: E731
    qs = [q("Q1", "tarjih", 1), q("Q2", "tarjih", 1), q("Q3", "view", 2), q("Q4", "radd", 2), q("Q5", "ijma", 0), q("Q6", "view", 1), q("Q7", "sabab", 0)]
    reads = [("Q1", "choice", 1, True), ("Q2", "report", 1, True), ("Q3", "report", 1, True), ("Q4", "reply", 2, True), ("Q5", "report", 0, False)]
    monkeypatch.setattr(M, "_all", lambda reqs, key, note, label: [{"reads": [dict(zip(("id", "type", "side", "same"), r)) for r in reads]}])
    assert [x["id"] for x in M._blind(m, qs, lambda s: None, False)] == ["Q1", "Q4", "Q7"]        # Q6 was not read again: out
    reads[:] = [("Q1", "choice", 2, True), ("Q2", "choice", 1, False)]
    got = M._blind(m, [q("Q1", "tarjih", 1), q("Q2", "tarjih", 2)], lambda s: None, False)
    assert [(x["id"], x["side"]) for x in got] == [("Q1", 0)]        # his choice, with no view number


def test_a_name_is_a_whole_name():
    n = M.norm
    assert not M._named("ابن مسعود", n("قال أبو مسعود رضي الله عنه"))
    assert not M._named("الشافعي في القديم", n("وقال الشافعي وهو بالعراق"))
    assert M._named("أبو حنيفة ومالك", n("وهذا قول مالك وأبي حنيفة")) and M._named("عبد الله بن عمر", n("عن عبد الله ابن عمر"))
    assert M._school("m", "ابن وهب وأشهب", 474) == "" and M._school("m", "مالك وأصحابه", 474) == "m"
    assert M._school("m", "أنس بن مالك", 474) == "" and M._school("s", "أصحابنا", 44) == "s" and M._school("h", "أصحابنا", 44) == ""


def test_a_list_without_its_name_is_read(monkeypatch):
    say = lambda t: monkeypatch.setattr(M.llm, "complete", lambda r: {"content": [{"text": t}]})  # noqa: E731
    say('```json\n[{"id": "Q2", "type": " مؤلف الكتاب نفسه يختار حكمًا"}]\n```')
    got = M._one({"messages": [{"content": ""}]}, "reads")["reads"]
    for t in ('{"id": "Q2", "type": "choice"}', 'هذا الجواب: {"results": [{"id": "Q2", "type": "choice"}]} تم'):
        say(t)
        assert M._one({"messages": [{"content": ""}]}, "reads")["reads"][0]["id"] == "Q2"
    say('[{"checks": [{"id": "Q1", "ok": true}]}, {"checks": [{"id": "Q2", "ok": true}]}]')
    assert len(M._one({"messages": [{"content": ""}]}, "checks")["checks"]) == 2
    say('[{"id": "Q1", "ok": true}, {"id": "Q2", "o')                # cut off: asked again, never half used
    try:
        M._one({"messages": [{"content": ""}]}, "checks")
        raise AssertionError
    except ValueError:
        pass
    assert got[0]["id"] == "Q2" and M._type(got[0]["type"]) == "choice" and M._type("choice") == "choice" and M._type("x") == ""


def test_the_wording_alone():
    assert M._bare_matn("السلام):»اجعلوا آخر صلاتكم وترًا").startswith("اجعلوا") and M._bare_matn("يَقُولُ»الْوِتْرُ حَقٌّ فَمَنْ لَمْ يُوتِرْ").startswith("الْوِتْرُ")
    assert M._bare_matn("خمس صلوات كتبهن الله على العباد") == "خمس صلوات كتبهن الله على العباد"


def test_an_answer_counts_only_for_its_own_question():
    parts = [[{"id": "Q1"}, {"id": "Q2"}], [{"id": "Q3"}, {"id": "Q4"}]]
    got = M._by_id(parts, [{"c": [{"id": "Q1", "ok": False}, {"id": "Q2", "ok": True}]}, {"c": [{"id": "Q1", "ok": True}, {"id": "Q3", "ok": True}, {"id": "Q3", "ok": False}]}], "c")
    assert got["Q1"]["ok"] is False and set(got) == {"Q1", "Q2"}


def test_made_again_the_views_have_new_numbers():
    q = {"id": "Q1", "text": "x", "side": 1, "asked": "A1"}
    old = {"made": 1, "views": [{"n": 1, "label": "واجب"}], "quotes": {"Q1": q}, "asked": [{"id": "A1", "q": "?", "at": 5, "quotes": ["Q1"]}]}
    new = lambda *l: {"made": 2, "views": [{"n": i, "label": x} for i, x in enumerate(l, 1)], "quotes": {}, "asked": []}  # noqa: E731
    assert M.merge(new("سنة", "واجب"), old)["quotes"]["Q1"]["side"] == 2
    assert M.merge(new("سنة"), old)["quotes"]["Q1"]["side"] == 0


def test_a_quote_is_not_cut_after_a_not_or_before_an_except():
    assert got("القصر واجبا على كل مسافر عند أكثر أهل العلم", "jumhur") is None
    q = got("وليس القصر واجبا على كل مسافر عند أكثر أهل العلم", "jumhur")
    assert q["text"].endswith("والله أعلم") and "إلا من خاف" in q["text"]


def test_the_preference_of_a_scholar_outside_the_list_is_only_a_view():
    q = got("والصواب عندي أن القصر سنة مؤكدة لا ينبغي تركها في السفر", "tarjih", aid=441)
    assert q["role"] == "view" and q["holder"] == "السرخسي"


def test_named_scholars_and_word_forms():
    assert M.named_in("ما ترجيح شيخ الإسلام في هذه المسألة؟") == [54]
    assert M.named_in("ما ترجيح شيخ فركوس في هذه المسألة؟") == [M.FERKOUS]
    assert M.named_in("ما قول محمد بن إبراهيم؟") == [591]
    import re
    assert re.search(M._stems(["سفر"])[0], research.norm("في أحكام قصر المسافر صلاته"))


def test_the_same_hadith_is_one_card_but_another_one_is_not():
    assert M._same_matn("فرضت الصلاة ركعتين ركعتين في الحضر والسفر فأقرت صلاة السفر", "فرضت الصلاة ركعتين ركعتين فأقرت صلاة السفر وزيد في صلاة الحضر")
    assert not M._same_matn("كان يقصر في السفر ويتم ويفطر ويصوم", "صحبت رسول الله فكان لا يزيد في السفر على ركعتين")


def doc(asked=()):
    q = got("والصواب عندي أن القصر سنة مؤكدة لا ينبغي تركها في السفر", "tarjih")
    m = {"schema": 1, "id": M.key_of("القصر"), "title": "القصر", "question": "؟", "views": [{"n": 1, "label": "سنة"}], "quotes": {"Q1": {**q, "id": "Q1"}}, "asked": [], "ahadith_asked": [], "related": [], "made": 5.0}
    for i, t in enumerate(asked, 1):
        aid = f"A{i}"
        ids = M._use(m, [{**q, "hadith": f"{aid}H1"}], aid)
        m["ahadith_asked"].append({"id": f"{aid}H1", "matn": t, "places": [], "quotes": ids})
        m["asked"].append({"id": aid, "q": t, "at": float(ord(t)), "scholars": [], "quotes": ids, "read": 1, "dropped": 0, "links": []})
    return m


def test_two_copies_keep_the_questions_of_both():
    a, b = doc("xy"), doc("xz")
    m = M.merge(a, b)
    assert [x["q"] for x in m["asked"]] == ["x", "y", "z"] and [x["id"] for x in m["asked"]] == ["A1", "A2", "A3"]
    z = m["quotes"][m["asked"][2]["quotes"][0]]
    assert z["asked"] == "A3" and next(h for h in m["ahadith_asked"] if h["id"] == z["hadith"])["matn"] == "z"
    assert len(M.merge(m, b)["asked"]) == 3


def test_saved_files(tmp_path, monkeypatch):
    monkeypatch.setattr(M, "_dir", lambda: tmp_path)
    m = doc("x")
    assert M.take(m)["id"] == m["id"] and M.listing()[0]["asked"] == 1
    assert len(M.take(json.loads(json.dumps(doc("y"))))["asked"]) == 2
    for bad in ({}, {**m, "id": "../x"}, {**m, "quotes": None}):
        with pytest.raises((ValueError, KeyError)):
            M.take(bad)
    M.delete(m["id"])
    assert M.listing() == []


def test_the_library_gives_nothing_is_said_plainly(monkeypatch):
    monkeypatch.setattr(M, "_one", lambda r, need: {"shari": True, "title": "القصر في السفر", "question": "؟", "search": ["القصر"]})
    monkeypatch.setattr(M.library, "many", lambda asks, step=None: [None] * len(asks))
    with pytest.raises(ConnectionError):
        M.build("القصر في السفر")


# ------------------------------------------------------------ the summary (m["path"])
def _q(i, role, side, text, aid=54, **k):
    return {"id": i, "role": role, "side": side, "text": text, "before": "", "after": "", "about": "حديث عائشة", "kind": "sunnah", "scholar": M.who(aid)[0], "scholar_id": aid, "death": M.who(aid)[1], "book": "كتاب", "show": "show", **k}


def _small():
    qs = [_q("Q1", "dalil", 1, "فرضت الصلاة ركعتين ركعتين فأقرت صلاة السفر وزيد في صلاة الحضر"),
          _q("Q2", "radd", 1, "وأجاب الجمهور عن حديث عائشة بأنه من كلامها ولم ترفعه", 599),
          _q("Q3", "dalil", 2, "نفي الجناح في الآية يدل على الرخصة لا على العزيمة", 474),
          _q("Q4", "tarjih", 2, "والصواب عندي أن القصر سنة مؤكدة لأن النبي داوم عليه", 57),
          _q("Q5", "sabab", 0, "وسبب اختلافهم معارضة المعنى المعقول لصيغة اللفظ المنقول", 336)]
    return {"title": "القصر", "question": "ما حكم القصر؟", "views": [{"n": 1, "label": "واجب"}, {"n": 2, "label": "سنة"}], "quotes": {q["id"]: q for q in qs}, "evidence": [], "asked": []}


def test_a_sentence_of_the_summary_holds_only_what_its_texts_hold():
    m = _small()
    s = lambda slot, t, q, side=0: M._sentence(m, slot, {"t": t, "q": q}, side)  # noqa: E731
    assert s("proof", "فرضت الصلاة ركعتين وبقيت صلاة السفر على ذلك", ["Q1"], 1)["q"] == ["Q1"]
    for bad in (s("proof", "فرضت الصلاة ركعتين وبقيت صلاة السفر على ذلك", ["Q3"], 1),               # a text of the other view
                s("proof", "حديث صحيح يدل على أن فرض المسافر ركعتان", ["Q1"], 1),                    # a grading that is not there
                s("proof", "أجمعوا على أن صلاة السفر بقيت ركعتين كما فرضت", ["Q1"], 1),              # a consensus that is not there
                s("proof", "قال ابن باز إن صلاة السفر بقيت ركعتين كما فرضت", ["Q1"], 1),             # a name that is not there
                s("proof", "قال النبي «صلاة السفر ركعتان تمام غير قصر» فهي فرض المسافر", ["Q1"], 1),  # words that are not there
                s("weigh", "الراجح أن القصر سنة لأن النبي داوم عليه", ["Q4"], 2),                     # a ruling of our own
                s("reply", "أجابوا بأن الحديث من كلام عائشة ولم ترفعه", ["Q1"], 1)):
        assert not isinstance(bad, dict)


def test_what_the_second_reading_refuses_is_written_again_or_left_out(monkeypatch):
    m = _small()
    first = {"sabab": {"t": "اختلفوا لأن المعنى المعقول عارض صيغة اللفظ المنقول", "q": ["Q5"]},
             "proofs": [{"side": 1, "t": "فرضت الصلاة ركعتين وبقيت صلاة السفر على ذلك", "q": ["Q1"], "reply": {"t": "أجابوا بأن هذا نسخ بآية القصر في السفر", "q": ["Q2"]}}],
             "best": [{"side": 2, "q": ["Q4", "Q1"]}, {"side": 1, "q": ["Q4"]}]}
    again = {"proofs": [{"side": 1, "t": "فرضت الصلاة ركعتين وبقيت صلاة السفر على ذلك", "q": ["Q1"], "reply": {"t": "أجابوا بأن الحديث من كلام عائشة ولم ترفعه", "q": ["Q2"]}}]}
    turns, prompts = [first, again], []

    def ai(req, need):
        prompts.append(req["messages"][0]["content"])
        if need == "proofs":
            return turns.pop(0)
        body = prompts[-1]
        return {"checks": [{"id": f"S{i}", "ok": f"[S{i}]" in body and "نسخ" not in body.split(f"[S{i}]")[1].split("نصوصها")[0], "why": "ليس في النص"} for i in range(1, 9)]}
    monkeypatch.setattr(M, "_one", ai)
    M.lay(m)
    p = m["path"]
    assert p["sabab"] and len(p["proofs"]) == 1 and p["proofs"][0]["reply"]["t"] == "أجابوا بأن الحديث من كلام عائشة ولم ترفعه"
    assert p["best"] == {"2": ["Q4"], "1": []} and any("نسخ" in x and "ليس في النص" in x for x in prompts[2:])


def test_one_remark_does_not_put_a_scholar_under_a_view():
    # شيخ الإسلام on الفاتحة: a side remark stood under view 1, his plain choice («وهذا أعدل الأقوال») is view 2
    remark = _q("Q1", "tarjih", 1, "لكن الإمام يتحمل القراءة عن المأموم فالقراءة الواحدة تجزي")
    plain = _q("Q2", "tarjih", 2, "فيقرأ في حال السر ولا يقرأ في حال الجهر وهذا أعدل الأقوال")
    kept = [dict(remark), dict(plain)]
    M._settle(kept)
    assert [q["side"] for q in kept] == [0, 2] and "loose" not in kept[0]
    alone = [dict(remark)]
    assert not M._known(alone, 54)
    M._settle(alone)
    assert alone[0]["side"] == 0
    twice = [dict(remark), {**remark, "id": "Q3", "text": "وقراءة الإمام قراءة له فلا تجب عليه"}]
    M._settle(twice)
    assert [q["side"] for q in twice] == [1, 1]


def test_the_shared_point_needs_every_view_and_sees_every_choice(monkeypatch):
    m = _small()
    m["quotes"]["Q6"] = _q("Q6", "tarjih", 1, "والراجح وجوب القصر على المسافر في سفره", 414)
    m["quotes"]["Q7"] = _q("Q7", "tarjih", 1, "ولا يجزئه غير الركعتين", 76)
    m["tarjih"] = [{"sides": [2]}, {"sides": [1]}]
    say = {"t": "القصر مشروع للمسافر عند أصحاب هذه الترجيحات", "q": ["Q4"]}
    assert not isinstance(M._sentence(m, "common", say), dict)
    assert M._sentence(m, "common", {**say, "q": ["Q4", "Q6"]})["q"] == ["Q4", "Q6"]
    assert "ولا يجزئه" in M._others(m, ["Q4", "Q6"]) and "وجوب القصر" not in M._others(m, ["Q4", "Q6"])
    m["tarjih"] = [{"sides": [2]}]
    assert M._sentence(m, "common", say) is None


def test_a_slip_of_a_small_ai_is_caught():
    m = _small()
    assert M._slip("ضعيف عند الحفاص", "وهو ضعيف عند جميع الحفاظ") == ("الحفاص", "الحفاظ")
    assert M._slip("تقراون خلف الامام", "يقراون خلف الامام") is None          # another form of the word is no slip
    assert M._slip("لا يققال فيه", "والواجب لا يقال فيه ذلك") == ("يققال", "يقال")
    assert M._slip("المغرب والعصبح", "المغرب لا تقصر ولا الصبح") == ("والعصبح", "والصبح")
    assert "رقم قول" in M._sentence(m, "reply", {"t": "أجاب أصحاب القول الثاني بأن الحديث من كلام عائشة ولم ترفعه", "q": ["Q2"]}, 1)
    assert "ليست عربية" in M._sentence(m, "proof", {"t": "فرضت الصلاة ركعتين فأస్قرت صلاة السفر", "q": ["Q1"]}, 1)


def test_no_summary_is_no_loss(monkeypatch):
    def ai(req, need):
        raise ValueError("no")
    monkeypatch.setattr(M, "_one", ai)
    m = _small()
    M.lay(m)
    assert "path" not in m
