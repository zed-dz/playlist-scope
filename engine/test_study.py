import study


def test_partial_recitation_matches_long_ayah():
    exact = "وَلَقَدْ كَرَّمْنَا بَنِىٓ ءَادَمَ وَحَمَلْنَٰهُمْ فِى ٱلْبَرِّ وَٱلْبَحْرِ وَرَزَقْنَٰهُم مِّنَ ٱلطَّيِّبَٰتِ ﴿70﴾"
    assert study.matches("ولقد كرمنا بني آدم", "", exact)


def test_unrelated_words_do_not_match():
    exact = "وَلَقَدْ كَرَّمْنَا بَنِىٓ ءَادَمَ وَحَمَلْنَٰهُمْ فِى ٱلْبَرِّ وَٱلْبَحْرِ ﴿70﴾"
    assert not study.matches("وليس الذكر كالأنثى", "", exact)
