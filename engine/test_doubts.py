import doubts


def seg(text, words):
    return {"start": 0, "end": 1, "text": text, "_w": [{"word": w, "start": 0, "end": 1, "p": p} for w, p in words]}


def test_second_model_marks_disagreement_with_alternative():
    s = [seg("النحو يهتم باللفظ", [(" النحو", .9), (" يهتم", .9), (" باللفظ", .9)])]
    n = doubts.from_second_model(s, [" النحو", " يهتم", " باللفل"])
    assert n == 1
    d = s[0]["doubt"][0]
    assert d["i"] == 2 and d["w"] == "باللفظ" and d["alts"] == ["باللفل"] and d["why"] == ["models"]


def test_spelling_only_difference_is_not_a_doubt():
    s = [seg("تسليما كثيرا", [(" تسليما", .9), (" كثيرا", .9)])]
    assert doubts.from_second_model(s, [" تسليماً", " كثيراً"]) == 0


def test_low_probability_and_finish():
    s = [seg("أو الألف", [(" أو", .36), (" الألف", .9)])]
    doubts.from_low_probability(s)
    assert s[0]["doubt"][0]["i"] == 0 and s[0]["doubt"][0]["why"] == ["low"]
    assert doubts.finish(s) == 1 and "_w" not in s[0]


def test_mushaf_word_offered_for_a_recited_line():
    import study
    if not study.mushaf():
        return  # no mushaf file on this machine yet
    s = [{"text": "قال الله تعالى قد افلح المؤمنون الذين هم في صلاتهم خاشعين", "start": 0, "end": 1}]
    doubts.from_mushaf(s)
    d = s[0]["doubt"]
    assert len(d) == 1 and d[0]["w"] == "خاشعين" and d[0]["why"] == ["mushaf"] and d[0]["ref"] == "23:2"
    assert d[0]["alts"][0] == study.mushaf()["23:2"].split()[-1]


def test_plain_talk_gets_no_mushaf_mark():
    s = [{"text": "عندنا النحو هو العلم بالقواعد التي يعرف بها أحوال أواخر الكلم", "start": 0, "end": 1}]
    doubts.from_mushaf(s)
    assert not s[0].get("doubt")


def test_second_model_alternative_gets_normal_spelling():
    # the second ear writes plain letters (ه for ة); the student sees the normal spelling
    segs = [{"start": 0, "end": 2, "text": "هذه الصلاة واجبة",
             "_w": [{"word": " هذه"}, {"word": " الصلاة"}, {"word": " واجبة"}]}]
    spelled = {"لازمه": "لازمة"}
    doubts.from_second_model(segs, ["هذه", "الصلاه", "لازمه"], fix=lambda w: spelled.get(w, w))
    doubts.finish(segs)
    marks = {d["w"]: d["alts"] for d in segs[0]["doubt"]}
    assert marks == {"واجبة": ["لازمة"]}  # الصلاه = الصلاة in spelling only: no mark


def test_second_ear_pieces_cut_between_lines():
    import second_ear
    segs = [{"start": 0, "end": 7}, {"start": 7.5, "end": 14}, {"start": 14.2, "end": 21}, {"start": 22, "end": 25}]
    assert second_ear.pieces(segs) == [(0.0, 14.0), (14.2, 25.0)]


def test_second_model_only_real_words_and_closest_in_uneven_span():
    segs = [{"start": 0, "end": 3, "text": "طائفة ليتفقه في الدين ولينذر",
             "_w": [{"word": w} for w in (" طائفة", " ليتفقه", " في", " الدين", " ولينذر")]}]
    real = {"طايفه", "ليتفقهوا", "فيكم"}
    doubts.from_second_model(segs, ["طايفه", "ليتفقهوا", "فيكم", "ولينذوا"],
                             known=lambda w: doubts.norm(w) in real, inserts=False, deletes=False)
    doubts.finish(segs)
    marks = {d["w"]: d["alts"] for d in segs[0].get("doubt", [])}
    assert marks.get("ليتفقه") == ["ليتفقهوا"]
    assert "ولينذر" not in marks  # "ولينذوا" is not a real word: no alternative shown


def test_second_ear_joins_loose_waw():
    import second_ear
    assert second_ear.join_clitics(["صلى", "الله", "عليه", "و", "سلم", "ف"]) == ["صلى", "الله", "عليه", "وسلم", "ف"]


def test_apply_fix_alt_and_shift():
    seg = {"text": "قال الله تعالي في كتابه", "doubt": [
        {"i": 2, "w": "تعالي", "alts": ["تعالى"], "why": ["models"]},
        {"i": 4, "w": "كتابه", "alts": ["كتاب ه"], "why": ["models"]}]}
    m = doubts.apply_fix(seg, 2, "تعالي", "سبحانه وتعالى")
    assert m and m["w"] == "تعالي"
    assert seg["text"] == "قال الله سبحانه وتعالى في كتابه"
    assert seg["doubt"] == [{"i": 5, "w": "كتابه", "alts": ["كتاب ه"], "why": ["models"]}]


def test_apply_fix_keep_and_delete_and_stale():
    seg = {"text": "هذا هو الحق", "doubt": [{"i": 1, "w": "هو", "alts": ["(—)"], "why": ["models"]}]}
    assert doubts.apply_fix(seg, 1, "هي", "هي") is None  # the line changed since
    assert doubts.apply_fix(seg, 1, "هو", "(—)")
    assert seg["text"] == "هذا الحق" and "doubt" not in seg
    seg2 = {"text": "الحق", "doubt": [{"i": 0, "w": "الحق", "alts": [], "why": ["low"]}]}
    assert doubts.apply_fix(seg2, 0, "الحق", "الحق") and seg2["text"] == "الحق" and "doubt" not in seg2


def test_history_and_learn(tmp_path):
    import json
    f = tmp_path / "_fixes.jsonl"
    rows = [{"heard": "فوسا", "pick": "فوزا", "kept": False},
            {"heard": "عظيمة", "pick": "عظيمة", "kept": True},
            {"heard": "عظيمة", "pick": "عظيمة", "kept": True},
            {"heard": "الحق", "pick": "الحق", "kept": True},
            {"heard": "الحق", "pick": "الحق", "kept": True}]
    f.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\nbad line\n", encoding="utf-8")
    h = doubts.history(f)
    assert h[doubts.norm("فوسا")]["picks"]["فوزا"] == 1 and h[doubts.norm("عظيمة")]["kept"] == 2
    segs = [{"text": "فاز فوسا عظيمة والحق", "doubt": [
        {"i": 1, "w": "فوسا", "alts": ["فوسى"], "why": ["models"]},
        {"i": 2, "w": "عظيمة", "alts": ["عظيما"], "why": ["models"]},
        {"i": 3, "w": "والحق", "alts": [], "why": ["low"]}]},
        {"text": "الحق", "doubt": [{"i": 0, "w": "الحق", "alts": ["الخلق"], "why": ["mushaf"], "ref": "1:1"}]}]
    r = doubts.learn(segs, h)
    assert r == {"first": 1, "dropped": 1}
    d0 = segs[0]["doubt"]
    assert d0[0]["alts"][0] == "فوزا" and d0[0]["you"] == "فوزا" and "you" in d0[0]["why"]
    assert [d["w"] for d in d0] == ["فوسا", "والحق"]  # «عظيمة» kept twice: mark gone; «والحق» is another word
    assert segs[1]["doubt"][0]["w"] == "الحق"  # mushaf marks are never dropped
