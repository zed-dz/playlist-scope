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
