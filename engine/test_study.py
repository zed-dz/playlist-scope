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
