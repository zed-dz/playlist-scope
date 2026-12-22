"""Bugs found in the review of 22 Dec 2026: each one lost work or showed something wrong."""
import json
import os

import cloud_sync
import hadith_check
import transcribe


def test_double_check_keeps_a_word_the_student_fixed(tmp_path, monkeypatch):
    f = tmp_path / "v.json"
    monkeypatch.setattr(transcribe, "cache_path", lambda v: f)
    monkeypatch.setattr(transcribe, "load_cached", lambda v: json.loads(f.read_text(encoding="utf-8")))
    old = [{"text": "one"}, {"text": "two"}]
    before = [transcribe._seg_key(s) for s in old]
    f.write_text(json.dumps({"title": "T", "segments": [{"text": "one"}, {"text": "TWO fixed"}]}), encoding="utf-8")
    n = transcribe.save_check("v", [{"text": "one", "doubt": [{"i": 0}]}, {"text": "two", "doubt": [{"i": 0}]}], before, {"model": "m"})
    d = json.loads(f.read_text(encoding="utf-8"))
    assert n == 1 and d["title"] == "T"
    assert [s["text"] for s in d["segments"]] == ["one", "TWO fixed"]


def _side(monkeypatch, root):
    monkeypatch.setattr(cloud_sync, "DATA_DIR", root)
    monkeypatch.setattr(cloud_sync, "STATE", root / "cloud_sync.json")


def _put(p, text, t):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")
    os.utime(p, (t, t))


def test_pull_updates_untouched_files_but_never_a_changed_one(tmp_path, monkeypatch):
    cloud, pc = tmp_path / "cloud", tmp_path / "pc"
    pc.mkdir()
    for n in ("a", "b"):
        _put(cloud / "study" / f"{n}.json", "v1", 1_700_000_000)
    _side(monkeypatch, cloud); z = cloud_sync.export_zip()
    _side(monkeypatch, pc); assert cloud_sync.import_zip(z)["added"] == 2
    _put(pc / "study" / "b.json", "my fix", 1_700_000_100)
    for n in ("a", "b"):
        _put(cloud / "study" / f"{n}.json", "v2", 1_700_000_900)
    _side(monkeypatch, cloud); z = cloud_sync.export_zip(1_700_000_500)
    _side(monkeypatch, pc); assert cloud_sync.import_zip(z) == {"added": 0, "updated": 1, "kept": 1}
    assert (pc / "study" / "a.json").read_text() == "v2" and (pc / "study" / "b.json").read_text() == "my fix"


def test_a_pack_travels_whole_and_only_when_ready(tmp_path, monkeypatch):
    cloud, pc = tmp_path / "cloud", tmp_path / "pc"
    pc.mkdir()
    _put(cloud / "packs" / "p" / "guide.html", "x", 1_700_000_000)
    _put(cloud / "packs" / "p" / "job.json", '{"id":"p","status":"working"}', 1_700_000_100)
    _side(monkeypatch, cloud); z1 = cloud_sync.export_zip()
    _put(cloud / "packs" / "p" / "job.json", '{"id":"p","status":"done"}', 1_700_000_900)
    z2 = cloud_sync.export_zip(1_700_000_500)
    _side(monkeypatch, pc)
    assert cloud_sync.import_zip(z1)["added"] == 0 and cloud_sync.import_zip(z2)["added"] == 2


def test_not_authentic_is_weak():
    assert [hadith_check.level(x) for x in ("ليس بصحيح", "غير صحيح", "بعضه صحيح", "حسن غريب", "ضعيف")] == ["weak", "weak", "other", "good", "weak"]
