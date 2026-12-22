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
