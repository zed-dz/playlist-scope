import os

os.environ.setdefault("PS_NO_QUEUE", "1")

import lesson_pack as L  # noqa: E402
import research as R  # noqa: E402

AYAH = "فَلَمَّا رَأَوْهُ عَارِضًۭا مُّسْتَقْبِلَ أَوْدِيَتِهِمْ قَالُوا۟ هَٰذَا عَارِضٌۭ مُّمْطِرُنَا ۚ بَلْ هُوَ مَا ٱسْتَعْجَلْتُم بِهِۦ ۖ رِيحٌۭ فِيهَا عَذَابٌ أَلِيمٌۭ"


def test_norm_ignores_harakat_and_alef_forms():
    assert R.norm("إِنَّ ٱلْعِلْمَ") == R.norm("ان العلم")


def test_locate_finds_quote_without_harakat():
    page = "قَالَ رَحِمَهُ اللَّهُ: وَأَجْمَعُوا عَلَى أَنَّ اللَّهَ وَاحِدٌ لَا شَرِيكَ لَهُ، ثُمَّ قَالَ"
    got = R.locate("واجمعوا على ان الله واحد لا شريك له", page)
    assert got and "وَأَجْمَعُوا" in got


def test_dedupe_drops_numbered_repeat():
    it = lambda q: {"quote": q, "book": "x"}
    out = R.dedupe({"ijma": [it("٨٥ - وأجمعوا على إثبات حياة لله"), it("وأجمعوا على إثبات حياة لله")], "jumhur": []})
    assert len(out["ijma"]) == 1 and out["ijma"][0]["quote"].startswith("وأجمعوا")


def test_words_window_takes_only_the_quoted_words():
    w = L.words_window(AYAH, "عارضا مستقبل اوديتهم")
    assert w.startswith("عَارِضًۭا") and w.endswith("أَوْدِيَتِهِمْ")


def test_words_window_whole_ayah_when_not_found():
    assert L.words_window(AYAH, "كلام لا علاقة له بالآية هنا") == L._edge(AYAH)


def test_edge_strips_pause_marks():
    assert L._edge("ۖ هُوَ ٱلسَّمِيعُ ۚ") == "هُوَ ٱلسَّمِيعُ"


def test_printed_half_fixes_a_misheard_word():
    page = ("الحمد لله حمدا ليس منحصرا ... على أياديه ما يخفى وما ظهرا\n"
            "ثم الصلاة وتسليم المهيمن ما ... هب الصبا فأدر العارض المطرا")
    got = L._printed_half("على أوايه ما يخفى وما ظهرا", [(page, "كتاب")])
    assert got and got[0] == "على أياديه ما يخفى وما ظهرا"


def test_contemporary_names_need_whole_words():
    assert not L.CONTEMPORARY.search("إخلاص العبادة لله")
    assert L.CONTEMPORARY.search("قال ابن باز")


def test_code_rules_digits_tashkeel_and_hadith_source():
    pack = {"sections": [{"heading": "عُنْوَان ٣", "ayat": [{"text": "بِسْمِ"}],
                          "ahadith": [{"text": "إِنَّمَا الأَعْمَالُ", "source": ""}, {"text": "مَنْ", "source": "رواه أبو داود"}]}]}
    rep = {"rules": {"digits_fixed": 0, "tashkeel_removed": 0}, "hadith": [], "names": []}
    L.code_rules(pack, rep)
    sec = pack["sections"][0]
    assert sec["heading"] == "عنوان 3"           # no tashkeel, Western digits
    assert sec["ayat"][0]["text"] == "بِسْمِ"     # mushaf text untouched
    assert sec["ahadith"][0]["text"] == ""        # no source: removed
    assert sec["ahadith"][1]["text"] == "مَنْ"    # hadith keeps its tashkeel
    assert any("بلا حكم" in h for h in rep["hadith"])


AYAT_FROM_THE_TEST_LESSON = [
    # (surah, ayah, what the teacher said, first and last mushaf word that must be shown)
    (9, 33, "هو الذي أرسل رسوله بالهدى ليظهره على الدين كله", "هو", "كله"),
    (2, 255, "الله لا إله إلا هو الحي القيوم له ما في السماوات وما في الأرض", "الله", "الارض"),
    (2, 255, "ولا يحيطون بشيء من علمه إلا بما شاء", "ولا", "شاء"),
    (21, 92, "وأنا ربكم فاعبدون", "وانا", "فاعبدون"),
]


def test_words_window_never_cuts_the_start_or_end_of_a_quote():
    import research
    for su, n, said, first, last in AYAT_FROM_THE_TEST_LESSON:
        full = L.ayah_text(su, n)
        if not full:
            continue  # mushaf not cached on this machine
        got = research.norm(L.words_window(full, said)).split()
        assert got[0] == research.norm(first) and got[-1] == research.norm(last), (su, n, got)


def test_parse_json_obj_ignores_text_after_the_object():
    import lesson_pack
    txt = 'Here it is:\n```json\n{"a": [1, 2,], "b": {"c": "x}"}}\n```\nNote: {not json}'
    assert lesson_pack.parse_json_obj(txt) == {"a": [1, 2], "b": {"c": "x}"}}
    assert lesson_pack.parse_json_obj('{"x": 1}\n{"y": 2}') == {"x": 1}


def test_parse_json_obj_never_returns_a_piece_of_a_broken_object():
    import lesson_pack
    broken = '{"title": "x", "matn": [{"verse": 7}, {"verse": 8}], "sections": [ oops'
    assert lesson_pack.parse_json_obj(broken + ' {"a": 1, "b": 2, "c": 3}') == {"a": 1, "b": 2, "c": 3}
    whole = '{"title": "x", "sections": [{"heading": "h"}]}'
    assert lesson_pack.parse_json_obj("intro " + whole + ' then {"z": 1}')["title"] == "x"


def test_ask_retries_when_keys_are_missing(monkeypatch):
    import lesson_pack
    replies = iter(['{"verse": 7}', '{"title": "t", "sections": []}'])
    monkeypatch.setattr(lesson_pack.llm, "complete", lambda req: {"content": [{"text": next(replies)}], "provider": "p"})
    out = lesson_pack._ask("s", "q", 100, need=("title", "sections"))
    assert out["title"] == "t" and out["_provider"] == "p"
