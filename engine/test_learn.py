"""Cards, tests, asking and progress: made from the notes, never invented."""
import json

import learn
import study_page

DOC = {"video_id": "v1", "title": "الدرس", "ui": "ar", "terms": [{"term": "الفذ", "meaning": "الفرد"}],
       "key_points": ["صلاة الجماعة أفضل من صلاة الفذ بسبع وعشرين درجة", "حكم صلاة الجماعة"],
       "questions": ["ما فضل صلاة الجماعة على صلاة الفذ؟", "سؤال لا جواب له إطلاقا"],
       "lines": [{"n": i + 1, "start": i, "text": t} for i, t in enumerate(["بسم الله", "صلاة الجماعة أفضل من صلاة الفذ", "بسبع وعشرين درجة", "انتهى"])],
       "evidence": [{"type": "quran", "verified": False, "said": "كلام", "line_from": 1, "line_to": 1},
                    {"type": "hadith", "said": "نص", "source": "مسلم", "line_from": 2, "line_to": 2}]}


def test_answers_come_from_the_notes():
    d = learn.light(DOC)
    assert len(d["questions"]) == 1
    q = d["questions"][0]
    assert q["a"] == DOC["key_points"][0] and q["at"] == 1 and "بسبع وعشرين" in q["said"]


def test_unchecked_verse_makes_no_card():
    assert [e["type"] for e in learn.light(DOC)["evidence"]] == ["hadith"]


def test_same_words_in_two_surahs_is_no_question(monkeypatch):
    monkeypatch.setattr(learn, "_bare", {})
    monkeypatch.setattr(learn.study, "mushaf", lambda: {"2:5": "أولئك على هدى من ربهم وأولئك هم المفلحون", "31:5": "أولئك على هدى من ربهم وأولئك هم المفلحون",
                                                        "112:1": "قل هو الله أحد الله الصمد"})
    assert not learn._only_here(2, "أولئك على هدى من ربهم")
    assert learn._only_here(112, "قل هو الله أحد الله الصمد")


def test_newest_answer_wins(tmp_path, monkeypatch):
    monkeypatch.setattr(learn, "REVIEW", tmp_path / "review.json")
    learn.save_review({"cards": {"a": {"at": 5, "card": 1}}, "days": {"2026-12-22": 3, "bad": 9}})
    out = learn.save_review({"cards": {"a": {"at": 4, "card": 2}, "b": {"at": 1}}, "days": {"2026-12-22": 2}})
    assert out["cards"]["a"]["card"] == 1 and "b" in out["cards"] and out["days"] == {"2026-12-22": 3}
    learn.mark("v1", 2, "سطر")
    learn.mark("v1", 2, "سطر", off=True)
    assert json.loads((tmp_path / "review.json").read_text(encoding="utf-8"))["marks"]["v1:2"]["off"] is True


def test_passages_find_the_line(tmp_path, monkeypatch):
    monkeypatch.setattr(learn.study, "STUDY_DIR", tmp_path)
    monkeypatch.setattr(learn, "_words_cache", {})
    (tmp_path / "v1.json").write_text(json.dumps(DOC, ensure_ascii=False), encoding="utf-8")
    hits = learn.passages("كم درجة صلاة الجماعة")
    assert hits and hits[0]["id"] == "v1"
    assert learn.passages("من في") == [] and learn.passages("درجة", {"other"}) == []


def test_page_can_save_a_line():
    h = study_page.render({**DOC, "sections": [{"title": "باب", "from": 1, "to": 4, "start": 0}]})
    assert "fahmMark" in h and 'id="keep"' in h
