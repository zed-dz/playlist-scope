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


def test_pack_recap_and_tashkil_render():
    import pack_render
    p = {"title": "ت", "lesson": 1, "sections": [{"heading": "أ", "blocks": [{"p": "روت الربيع بنت معوذ"}]}],
         "recap": {"headline": "الدرس في سطر", "parts": [{"title": "الجزء الأول", "points": ["نقطة 1", "نقطة 2"]}, {"title": "", "points": []}],
                   "rulings": ["حكم"], "remember": ["بيت"], "stopped_at": "البيت 12", "next_time": ["نراجع البيت 12"]},
         "tashkil": [{"word": "الربيع بنت معوذ", "with": "الرُّبَيِّع بنت مُعَوِّذ"}, {"word": "معوذ", "with": "مُعَاذ"}]}
    rc = pack_render.recap_of(p)
    assert len(rc["parts"]) == 1  # the empty part is dropped, nothing else
    g = pack_render.guidebook(p)
    assert "خلاصة الدرس للمراجعة" in g and "للحصة القادمة" in g and "وقفنا عند:" in g
    assert "الرُّبَيِّع بنت مُعَوِّذ" in g and "مُعَاذ" not in g  # wrong letters are refused
    d = pack_render.deck(p)
    assert "خلاصة الدرس" in d and "نبدأ بها الدرس القادم" in d
    assert pack_render.recap_of({}) == {}


def test_tashkil_never_in_script():
    import aitext
    tk = aitext.clean_tashkil([{"word": "الدارقطني", "with": "الدَّارَقُطْنِيّ"}])
    out = aitext.apply_tashkil('<p>الدارقطني</p><script>x="الدارقطني"</script><style>/*الدارقطني*/</style><p>والدارقطني</p>', tk)
    assert out == '<p>الدَّارَقُطْنِيّ</p><script>x="الدارقطني"</script><style>/*الدارقطني*/</style><p>والدَّارَقُطْنِيّ</p>'


def test_code_rules_walk_keeps_tashkil():
    import lesson_pack
    pack = {"x": "نص", "tashkil": [{"word": "معوذ", "with": "مُعَوِّذ"}]}
    lesson_pack._walk(pack, lambda path, s: "CHANGED")
    assert pack["x"] == "CHANGED" and pack["tashkil"][0]["with"] == "مُعَوِّذ"


def test_tashkil_short_single_words_need_a_phrase():
    import aitext
    tk = aitext.clean_tashkil([{"word": "أبي", "with": "أُبَيّ"}, {"word": "أبي بن كعب", "with": "أُبَيّ بن كعب"},
                               {"word": "الدارقطني", "with": "الدَّارَقُطْنِيّ"}])
    out = aitext.apply_tashkil("<p>عن أبي هريرة وأبي بن كعب، رواه الدارقطني</p>", tk)
    assert out == "<p>عن أبي هريرة وأُبَيّ بن كعب، رواه الدَّارَقُطْنِيّ</p>"


def test_teacher_checked_hadith_is_not_flagged(tmp_path, monkeypatch):
    import lesson_pack
    monkeypatch.setattr(lesson_pack, "CHECKED_HADITH", tmp_path / "checked.json")
    pack = {"sections": [{"heading": "أ", "ahadith": [{"text": "أَنَا سَيِّدُ وَلَدِ آدَمَ وَلَا فَخْرَ", "source": "رواه الترمذي"}]}]}
    rep = {"rules": {"tashkeel_removed": 0, "digits_fixed": 0}, "hadith": [], "names": []}
    lesson_pack.code_rules(pack, rep)
    assert len(rep["hadith"]) == 1
    lesson_pack.mark_hadith_checked("أنا سيد ولد آدم ولا فخر", "رواه الترمذي")
    rep = {"rules": {"tashkeel_removed": 0, "digits_fixed": 0}, "hadith": [], "names": []}
    lesson_pack.code_rules(pack, rep)
    assert rep["hadith"] == [] and len(rep["hadith_checked"]) == 1
