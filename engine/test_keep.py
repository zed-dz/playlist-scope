"""The backup, the saved place, the quieter marks and the page copy for the phone."""
import json
import os
import re
import time

import pytest
from fastapi.testclient import TestClient

import backup
import config
import doubts
import learn
import server
import study_page

DOC = {"video_id": "v1", "title": "الدرس", "ui": "ar", "terms": [], "key_points": ["نقطة"], "questions": [], "evidence": [],
       "sections": [{"title": "باب", "from": 1, "to": 6, "start": 0}],
       "lines": [{"n": i + 1, "start": i * 5, "text": f"سطر {i}"} for i in range(6)]}


@pytest.fixture
def data(tmp_path, monkeypatch):
    d = tmp_path / "data"
    monkeypatch.setattr(config, "DATA_DIR", d)
    monkeypatch.setenv("PS_BACKUP_DIR", str(tmp_path / "bk"))
    monkeypatch.setattr(backup, "_last", {})
    for n in range(12):
        for sub in ("study", "transcripts"):
            f = d / sub / f"L{n}.json"
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(json.dumps({"title": f"درس {n}", "in": sub}), encoding="utf-8")
    (d / "review.json").write_text("{}", encoding="utf-8")
    (d / "phone-token.txt").write_text("x", encoding="utf-8")
    return d


def test_backup_copies_the_exact_files_and_no_secret(data, tmp_path):
    r = backup.run()
    assert (r["new"], r["failed"]) == (25, [])
    assert (tmp_path / "bk/latest/study/L3.json").read_bytes() == (data / "study/L3.json").read_bytes()
    assert not list((tmp_path / "bk").rglob("*token*"))
    r = backup.run()
    assert (r["new"], r["changed"], r["removed"]) == (0, 0, 0)


def test_a_changed_and_a_deleted_lesson_can_come_back(data, tmp_path):
    backup.run()
    f = data / "study/L1.json"
    before = f.read_bytes()
    f.write_text('{"title": "new"}', encoding="utf-8")
    os.utime(f, (time.time() + 50, time.time() + 50))
    assert backup.run()["changed"] == 1
    assert next((tmp_path / "bk/older").rglob("L1.json")).read_bytes() == before
    backup.keep("L2")
    for sub in ("study", "transcripts"):
        (data / sub / "L2.json").unlink()
    assert backup.run()["removed"] == 2
    assert [m["id"] for m in backup.status()["missing"]] == ["L2"]
    assert backup.restore(["L2"]) == {"restored": 1}
    assert (data / "study/L2.json").exists() and (data / "transcripts/L2.json").exists()
    assert json.loads(f.read_text(encoding="utf-8"))["title"] == "new"      # what is in the app is never replaced


def test_a_wiped_folder_does_not_empty_the_backup(data, tmp_path):
    backup.run()
    for f in list(data.rglob("L*.json")):
        f.unlink()
    r = backup.run()
    assert r["wiped"] == 24 and r["removed"] == 0
    assert backup.restore()["restored"] == 12


def test_two_versions_on_one_day_are_both_kept(data, tmp_path):
    f = data / "study/L1.json"
    backup.run()
    first = f.read_bytes()
    f.write_text('{"title": "second"}', encoding="utf-8")
    os.utime(f, (time.time() + 50, time.time() + 50))
    backup.run()
    f.unlink()
    backup.run()
    olds = [p.read_bytes() for p in (tmp_path / "bk/older").rglob("L1.json")]
    assert first in olds and b'{"title": "second"}' in olds and len(olds) == 2
    backup.restore(["L1"])
    assert json.loads(f.read_text(encoding="utf-8"))["title"] == "second"     # the newest one comes back


def test_a_new_pc_gets_lessons_and_progress(data, tmp_path, monkeypatch):
    monkeypatch.setattr(learn, "REVIEW", data / "review.json")
    learn.save_review({"cards": {"a": {"at": 5, "card": 1}, "b": {"at": 9, "card": 2}}, "days": {"2026-12-20": 7}})
    backup.run()
    for f in list(data.rglob("*.json")):
        f.unlink()
    learn.save_review({"cards": {"b": {"at": 99, "card": 3}}})
    os.utime(data / "review.json", (time.time() + 50, time.time() + 50))
    backup.run()                                                             # the new, empty app is backed up over it
    assert backup.restore()["restored"] == 12
    r = learn.load_review()
    assert r["cards"]["a"]["card"] == 1 and r["cards"]["b"]["card"] == 3 and r["days"]["2026-12-20"] == 7


def test_a_test_copy_never_touches_the_real_backup(monkeypatch, tmp_path):
    monkeypatch.delenv("PS_BACKUP_DIR", raising=False)
    monkeypatch.setenv("PS_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    assert backup.folder() == tmp_path / "backup"


def test_a_deleted_phone_note_stays_deleted(data, monkeypatch):
    monkeypatch.setattr(server, "PHONE_NOTES", data / "phone-notes")
    c = TestClient(server.app, base_url="http://127.0.0.1", headers={"Authorization": f"Bearer {server.ACCESS_TOKEN}", "x-ps-client": "1"})
    assert c.post("/api/backup/phone/n1", json={"row": {"id": "n1", "made": 5}, "html": "x"}).status_code == 200
    assert "n1" in c.get("/api/backup/phone").json()["notes"]
    assert c.post("/api/backup/phone/n1/delete").status_code == 200
    r = c.get("/api/backup/phone").json()
    assert "n1" not in r["notes"] and r["gone"]["n1"] > 5
    assert list((data / "deleted").rglob("n1.json"))                        # a copy waits in the deleted folder
    assert c.post("/api/backup/phone/_gone", json={"row": {}}).status_code == 400


def test_the_place_is_kept_and_the_newest_wins(tmp_path, monkeypatch):
    monkeypatch.setattr(learn, "REVIEW", tmp_path / "review.json", raising=False)
    kept = {"places": {}}
    monkeypatch.setattr(learn, "load_review", lambda: kept)
    monkeypatch.setattr(learn, "save_review", lambda d: kept["places"].update(d["places"]))
    learn.place({"id": "v1", "part": "text", "line": 40, "pct": 0.5, "title": "الدرس"})
    p = learn.place({"id": "v1", "part": "text", "sec": 61.5})
    assert (p["line"], p["sec"], p["pct"], p["title"]) == (40, 61.5, 0.5, "الدرس")
    with pytest.raises(KeyError):
        learn.place({"line": 1})


def test_rare_words_come_first_and_every_mark_stays():
    segs = [{"doubt": [{"w": "الصلاة", "why": ["models"]}, {"w": "المجد", "why": ["models"]}, {"w": "قال", "why": ["low", "models"]}]}]
    used = {"": 20, doubts.norm("الصلاة"): 18, doubts.norm("قال"): 20, doubts.norm("المجد"): 1}
    assert doubts.rank(segs, used) == 2
    assert [d.get("top") for d in segs[0]["doubt"]] == [False, True, True]
    assert len(segs[0]["doubt"]) == 3
    assert doubts.rank([{"doubt": [{"w": "x"}]}], {"": 3}) == 1              # too few lessons: all marks count


def test_the_page_has_parts_and_opens_at_the_place():
    html = study_page.render(DOC, place={"part": "matn", "line": 4, "sec": 15, "pct": 0.5})
    assert "fahmPlace" in html and 'id="l5"' in html and html.count('class="part') >= 2
    assert re.search(r'PLACE={[^}]*"line": ?4', html)
    assert "undefined" not in study_page.render(DOC)


def test_the_phone_copy_has_no_key_and_no_sound(monkeypatch):
    monkeypatch.setattr(server.study, "load", lambda v: dict(DOC))
    monkeypatch.setattr(server.study, "recap_later", lambda v: pytest.fail("a copy starts no work"))
    r = TestClient(server.app, base_url="http://127.0.0.1", headers={"Authorization": f"Bearer {server.ACCESS_TOKEN}"}).get("/api/study/v1.html?copy=1&token=SECRETZZ")
    assert r.status_code == 200 and "SECRETZZ" not in r.text and "<audio" not in r.text


def test_health_does_not_wait_for_a_slow_look(monkeypatch):
    monkeypatch.setattr(server, "_health_slow", {"at": 0.0, "data": {}, "run": None})
    monkeypatch.setattr(server.llm, "find_local", lambda start=False: time.sleep(2))
    t = time.time()
    assert server._health_static()["gpu"] is None
    assert time.time() - t < 1.5
