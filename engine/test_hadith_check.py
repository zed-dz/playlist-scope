"""Hadith gradings: copied from the page, tied to the right hadith, never invented."""
import os

os.environ.setdefault("PS_NO_QUEUE", "1")

import hadith_check as H  # noqa: E402
import lesson_pack as L  # noqa: E402
import pack_render  # noqa: E402
import pytest  # noqa: E402

FAKHR = "أنا سيد ولد آدم ولا فخر"
MATN = ("٣٦١٥ - حَدَّثَنَا ابْنُ أَبِي عُمَرَ، عَنْ أَبِي سَعِيدٍ، قَالَ: قَالَ رَسُولُ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ: «أَنَا سَيِّدُ وَلَدِ آدَمَ يَوْمَ القِيَامَةِ "
        "وَلَا فَخْرَ، وَبِيَدِي لِوَاءُ الحَمْدِ وَلَا فَخْرَ» . وَفِي الحَدِيثِ قِصَّةٌ وَهَذَا حَدِيثٌ حَسَنٌ")


def page(matn=MATN, book="1435", attribution="only_grading_on_page"):
    return {"found": True, "book_id": book, "hadith_number": "3615", "matn": matn,
            "grading": {"grader": "الألباني", "verdict": "صحيح", "attribution": attribution},
            "citation": {"volume": "5", "printed_page": "587", "url": "https://shamela.ws/book/1435/5978"}}


@pytest.fixture(autouse=True)
def own_file(tmp_path, monkeypatch):
    monkeypatch.setattr(H, "GRADES", tmp_path / "g.json")


def rep():
    return {"rules": {"digits_fixed": 0, "tashkeel_removed": 0}, "hadith": [], "names": []}


def test_reads_both_gradings_with_their_place():
    g = H.gradings_in(FAKHR, page())
    assert [(x["by"], x["verdict"]) for x in g] == [("الألباني", "صحيح"), ("الترمذي", "حسن")]
    assert H.line(g[1]) == "الترمذي: حسن (سنن الترمذي 3615، 5/587؛ الحكم على حديث أطول فيه هذا اللفظ)" and g[0]["url"].startswith("https://shamela.ws/")


def test_another_hadith_under_the_same_number_gives_nothing():
    other = "٢٩٥٣ - «مَنْ صَلَّى صَلَاةً لَمْ يَقْرَأْ فِيهَا بِأُمِّ القُرْآنِ فَهِيَ خِدَاجٌ» هَذَا حَدِيثٌ حَسَنٌ"
    assert H.gradings_in("يا عدي ما يفرك أيفرك أن يقال الله أكبر فهل شيء أكبر من الله", page(other)) == []
    assert H.gradings_in("أنا سيد الناس يوم القيامة", page()) == []


def test_scattered_words_are_not_a_match():
    story = "قال أنا " + "كلمة أخرى " * 30 + "سيد " + "كلام طويل " * 30 + "ولد آدم ولا فخر"
    assert not H.same_hadith("أنا سيد ولد آدم ولا فخر", story)


def test_two_gradings_on_a_page_are_not_guessed():
    assert [x["by"] for x in H.gradings_in(FAKHR, page(attribution="ambiguous"))] == ["الترمذي"]


def test_tirmidhi_words_are_kept_whole():
    for tail, want in (("هَذَا حَدِيثٌ حَسَنٌ صَحِيحٌ", "حسن صحيح"), ("هذا حديث حسن غريب لا نعرفه إلا من حديث سماك", "حسن غريب"),
                       ("هذا حديث غريب، لا نعرفه", "غريب")):
        g = H.gradings_in(FAKHR, page("«أنا سيد ولد آدم ولا فخر» " + tail))
        assert g[-1]["by"] == "الترمذي" and g[-1]["verdict"] == want


def test_part_of_a_longer_hadith_is_said():
    long = "«تَسَوَّكُوا فَإِنَّ السِّوَاكَ مَطْهَرَةٌ لِلْفَمِ مَرْضَاةٌ لِلرَّبِّ، مَا جَاءَنِي جِبْرِيلُ إِلَّا أَوْصَانِي بِالسِّوَاكِ حَتَّى لَقَدْ خَشِيتُ»"
    g = H.gradings_in("السواك مطهرة للفم مرضاة للرب", page(long))
    assert g[0]["part"] and "حديث أطول" in H.line(g[0])
    same = H.gradings_in("السواك مطهرة للفم مرضاة للرب", page("«السِّوَاكُ مَطْهَرَةٌ لِلْفَمِ، مَرْضَاةٌ لِلرَّبِّ»"))
    assert "part" not in same[0]


def test_words_in_the_authors_comment_are_not_this_hadith():
    m = ("٢١٧ - عَنْ أَبِي هُرَيْرَةَ، قَالَ: «لَقَدْ هَمَمْتُ أَنْ آمُرَ فِتْيَتِي أَنْ يَجْمَعُوا حُزَمَ الحَطَبِ» . وَفِي البَابِ عَنْ ابْنِ مَسْعُودٍ. حَدِيثُ أَبِي هُرَيْرَةَ حَدِيثٌ حَسَنٌ صَحِيحٌ، "
         "وَقَدْ رُوِيَ عَنْ غَيْرِ وَاحِدٍ أَنَّهُمْ قَالُوا: مَنْ سَمِعَ النِّدَاءَ فَلَمْ يُجِبْ فَلَا صَلَاةَ لَهُ")
    assert H.gradings_in("من سمع النداء فلم يجب فلا صلاة له", page(m)) == []
    assert H.gradings_in("لقد هممت أن آمر فتيتي أن يجمعوا حزم الحطب", page(m))[-1]["verdict"] == "حسن صحيح"
    assert len(H.gradings_in("لقد هممت أن آمر فتيتي أن يجمعوا حزم الحطب", page(m.replace("حَدِيثُ أَبِي هُرَيْرَةَ", "حَدِيثُ عَائِشَةَ")))) == 1


def test_levels():
    assert H.level("حسن غريب") == "good" and H.level("ضعيف") == "weak" and H.level("بعضه صحيح") == "other"
    assert H.level("إسناده ضعيف") == "weak" and H.level("بإسناد جيد") == "good" and H.level("غريب") == "other"


def test_pack_gets_the_grade_and_the_flag_goes(monkeypatch):
    H.remember(FAKHR, H.gradings_in(FAKHR, page()))
    pack = {"sections": [{"heading": "x", "ahadith": [{"text": FAKHR, "source": "رواه الترمذي"}, {"text": "بني الإسلام على خمس", "source": "متفق عليه"}]}]}
    r = rep()
    monkeypatch.setattr(L, "checked_hadith_keys", lambda: [])
    L.code_rules(pack, r)
    assert r["hadith"]
    H.apply(pack, r)
    assert not r["hadith"] and not r["hadith_grades"][0]["differ"]
    a, b = pack["sections"][0]["ahadith"]
    assert a["grade"] == "قال الترمذي: حسن" and "grade" not in b
    html = pack_render.inline("[[h:1]]", pack["sections"][0])
    assert "[رواه الترمذي، قال الترمذي: حسن]" in html and "الألباني" not in html


def test_scholars_who_differ_are_all_shown():
    H.remember("قول طويل للاختبار فقط هنا", [{"by": "أ", "verdict": "حسن", "book": "ك", "number": "1", "place": "", "url": ""},
                                             {"by": "ب", "verdict": "ضعيف", "book": "ل", "number": "2", "place": "", "url": ""}])
    r = rep()
    for _ in range(2):   # a second run does not write the line twice
        H.apply({"sections": [{"ahadith": [{"text": "قول طويل للاختبار فقط هنا", "source": "رواه أحمد"}]}]}, r)
    assert len(r["hadith"]) == 1
    assert r["hadith_grades"][0]["differ"] and "أ: حسن" in r["hadith"][0] and "ب: ضعيف" in r["hadith"][0]


def test_no_internet_never_stops_the_pack_and_is_not_kept(monkeypatch):
    calls = []
    monkeypatch.setattr(H.research, "tool", lambda *a, **k: calls.append(1))
    r = rep()
    H.apply({"sections": [{"ahadith": [{"text": f"نص حديث رقم {w} للاختبار", "source": "رواه أحمد"} for w in ("واحد", "اثنان", "ثلاثة")]}]}, r)
    assert r["hadith_offline"] and r["hadith_grades"] == [] and len(calls) == 1 and not H.GRADES.exists()


@pytest.mark.skipif(not os.environ.get("PS_LIVE"), reason="asks the real libraries (PS_LIVE=1)")
@pytest.mark.parametrize("text,want", [
    (FAKHR, {("الألباني", "صحيح"), ("الترمذي", "حسن")}),
    ("من سمع النداء فلم يأت فلا صلاة له إلا من عذر", {("الألباني", "صحيح")}),
    ("السواك مطهرة للفم مرضاة للرب", {("الألباني", "ضعيف")}),   # of a longer hadith: see below
    ("المؤمن القوي يسبح في الفضاء كل يوم", set()),
])
def test_live(text, want):
    got = H.look_up(text)
    print(text, [H.line(g) + " " + g["url"] for g in got])
    assert {(g["by"], g["verdict"]) for g in got} == want
    # a weak grading of a longer hadith must say so: the short wording itself may be sound
    assert all(g.get("part") for g in got if H.level(g["verdict"]) == "weak")
