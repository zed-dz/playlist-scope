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


def test_parse_json_obj_mends_a_left_out_meaning():
    import lesson_pack
    t = '{"title": "t", "words_slide": [{"word": "الحدث",  وصف للأمر المعنوي}, {"word": "الخبث", "meaning": "النجاسة"}], "sections": []}'
    assert lesson_pack.parse_json_obj(t) == {"title": "t", "sections": [], "words_slide": [{"word": "الحدث", "meaning": "وصف للأمر المعنوي"}, {"word": "الخبث", "meaning": "النجاسة"}]}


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


# ------------------------------------------------------------ the pack made at once from the notes (phone, no internet)
def _notes():
    return {
        "title": "باب المياه", "series": "الفقه الميسر", "lesson": 1, "video_id": "v1",
        "lines": [{"n": 1, "text": "الحمد لله"}, {"n": 2, "text": "الماء [[الطهور]] باق على خلقته"}, {"n": 3, "text": "والله أعلم"}],
        "sections": [{"title": "الماء الطهور", "from": 1, "to": 2, "summary": "تعريفه"}, {"title": "الخاتمة", "from": 3, "to": 3}],
        "evidence": [
            {"type": "quran", "verified": True, "exact": "وَأَنزَلْنَا مِنَ ٱلسَّمَآءِ مَآءًۭ طَهُورًۭا ﴿٤٨﴾", "surah": 25, "ayah_from": 48, "ayah_to": 48,
             "said": "وأنزلنا من السماء ماء طهورا", "point": "الماء طهور", "line_from": 2},
            {"type": "quran", "verified": False, "exact": "", "surah": 1, "ayah_from": 1, "said": "آية لم تطابق", "point": "نقطة", "line_from": 2}],
        "rulings": [{"issue": "الوضوء به", "ruling": "يصح", "evidence": "الآية"}],
        "terms": [{"term": "الطهور", "meaning": "المطهّر لغيره"}], "questions": ["ما الماء الطهور؟"], "benefits": ["فائدة"]}


def test_quick_pack_uses_only_checked_verses_and_every_word():
    pack, rep = L.pack_from_notes(_notes())
    assert pack["quick"] and rep["quran_ok"] == 1
    ayat = [a for s in pack["sections"] for a in s["ayat"]]
    assert len(ayat) == 1 and ayat[0]["text"] == "وَأَنزَلْنَا مِنَ ٱلسَّمَآءِ مَآءًۭ طَهُورًۭا" and ayat[0]["surah"] == 25
    said = " ".join(b.get("p", "") for s in pack["sections"] for b in s["blocks"])
    for words in ("الحمد لله", "الماء الطهور باق على خلقته", "والله أعلم"):
        assert words in said                       # nothing the teacher said is lost, and our own marks are gone
    assert "آية لم تطابق" not in said              # a verse that did not match the mushaf is not shown as a verse


def test_quick_pack_draws_slides_guidebook_and_report():
    import pack_render
    pack, rep = L.pack_from_notes(_notes())
    deck, guide = pack_render.deck(pack), pack_render.guidebook(pack)
    assert "<section" in deck and "الماء الطهور" in deck and "الفرقان" in guide and "المطهر لغيره" in guide


def test_quick_pack_of_almost_empty_notes():
    pack, _ = L.pack_from_notes({"title": "درس", "lines": [{"text": "كلمة واحدة"}]})
    assert len(pack["sections"]) == 1 and pack["sections"][0]["slide"]["points"]


def test_phone_note_is_a_transcript_for_the_pack(tmp_path, monkeypatch):
    import json
    (tmp_path / "phone-notes").mkdir()
    (tmp_path / "phone-notes" / "my1.json").write_text(json.dumps({"doc": {"title": "ت", "lines": [{"n": 1, "text": "قال الشيخ"}]}}), encoding="utf-8")
    monkeypatch.setattr(L, "DATA_DIR", tmp_path)
    monkeypatch.setattr(L.study, "load_cached", lambda vid: None)
    assert L._transcript("my1")["segments"][0]["text"] == "قال الشيخ"
    assert L._transcript("../my1") and L._transcript("nothing") is None


def test_make_pack_runs_every_step_in_order(monkeypatch):
    done = []
    monkeypatch.setattr(L, "structure", lambda lines, meta, matn="": done.append("structure") or {"title": "ت", "sections": [], "matn": []})
    for n in ("expand", "proofread", "code_rules", "fill_quran", "ayat_said_check"):
        monkeypatch.setattr(L, n, lambda *a, _n=n, **k: done.append(_n))
    monkeypatch.setattr(L.hadith_check, "apply", lambda *a, **k: done.append("hadith"))
    pack, rep = L.make_pack([{"n": 1, "text": "ا"}], {"title": "ت", "lesson": 3, "video_id": "v"})
    assert done == ["structure", "expand", "proofread", "code_rules", "hadith", "fill_quran", "ayat_said_check"]
    assert pack["lesson"] == 3 and pack["research"] is None
