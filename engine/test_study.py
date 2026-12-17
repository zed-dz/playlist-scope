import study


def test_partial_recitation_matches_long_ayah():
    exact = "وَلَقَدْ كَرَّمْنَا بَنِىٓ ءَادَمَ وَحَمَلْنَٰهُمْ فِى ٱلْبَرِّ وَٱلْبَحْرِ وَرَزَقْنَٰهُم مِّنَ ٱلطَّيِّبَٰتِ ﴿70﴾"
    assert study.matches("ولقد كرمنا بني آدم", "", exact)


def test_unrelated_words_do_not_match():
    exact = "وَلَقَدْ كَرَّمْنَا بَنِىٓ ءَادَمَ وَحَمَلْنَٰهُمْ فِى ٱلْبَرِّ وَٱلْبَحْرِ ﴿70﴾"
    assert not study.matches("وليس الذكر كالأنثى", "", exact)


def test_clean_mushaf_drops_joined_basmala():
    import study
    b = "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ"
    d = study._clean_mushaf({"1:1": "\ufeff" + b, "2:1": b + " الٓمٓ", "9:1": "بَرَآءَةٌ", "name:2": "x"})
    assert d["1:1"] == b and d["2:1"] == "الٓمٓ" and d["9:1"] == "بَرَآءَةٌ"


def test_quick_ai_makes_notes_without_ai():
    lines = [{"n": i + 1, "start": i * 5.0, "text": t} for i, t in enumerate(
        ["الأضحية سنة مؤكدة عند جمهور العلماء وهذا قول الشافعية والحنابلة"] * 2 +
        [f"وقت ذبح الأضحية يبدأ بعد صلاة العيد في اليوم العاشر رقم {i}" for i in range(30)] +
        ["ولا تجزئ الأضحية بالعوراء البين عورها ولا العرجاء البين ضلعها"] * 3)]
    q = study.quick_ai(lines, "الأضحية")
    assert q["_provider"] == "quick" and q["summary"] and len(q["key_points"]) >= 2
    assert 3 <= len(q["sections"]) <= 8 and q["sections"][0]["from"] == 1
    doc = study.assemble("q1", {"title": "الأضحية"}, {"segments": []}, lines, q, save=False)
    assert doc["provider"] == "quick"
    merged = study.merge_polish(q, '{"summary": "ملخص جديد للدرس عن الأضحية ووقتها", "questions": ["س1؟", "س2؟"]}')
    assert merged["_provider"] == "phone" and merged["summary"].startswith("ملخص") and merged["questions"] == ["س1؟", "س2؟"]
    assert study.merge_polish(q, "not json")["_provider"] == "quick"
