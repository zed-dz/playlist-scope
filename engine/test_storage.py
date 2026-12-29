"""The clean-up takes only what can come back, and the names of saved files say what is inside."""
import json
import os
import time

import pytest

import aitext
import backup
import config
import server  # noqa: F401  loaded with the real settings, before a test puts its own in place
import storage

OLD = time.time() - 90 * 86400


class Downloads:
    def __init__(self, jobs):
        self.jobs = jobs

    def list(self):
        return list(self.jobs)

    def remove(self, jid):
        self.jobs = [j for j in self.jobs if j["id"] != jid]


class Telegram:
    def __init__(self, there):
        self.there = there

    def still_there(self, ids):
        if self.there is None:
            raise RuntimeError("no internet")
        return self.there


@pytest.fixture
def pc(tmp_path, monkeypatch):
    d, dl = tmp_path / "data", tmp_path / "files"
    monkeypatch.setattr(config, "DATA_DIR", d)
    monkeypatch.setattr(config, "AUDIO_CACHE", d / "audio")
    monkeypatch.setattr(config, "TRANSCRIPT_CACHE", d / "transcripts")
    monkeypatch.setattr(config, "load_settings", lambda: {"download_dir": str(dl), "storage_auto": True})
    monkeypatch.setenv("PS_BACKUP_DIR", str(tmp_path / "bk"))

    def put(p, text="0123456789", old=True):
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        if old:
            os.utime(p, (OLD, OLD))
        return p
    jobs = []
    for n in (1, 2, 3, 4):
        f = put(dl / f"Telegram/قناة/سلسلة/{n}.m4a")
        jobs.append({"id": f"j{n}", "video_id": f"tg-9-{n}", "status": "done", "filepath": str(f), "created": OLD})
        put(d / f"transcripts/tg-9-{n}.json", "{}")
        if n != 4:                                  # lesson 4 has no notes yet
            put(d / f"study/tg-9-{n}.json", "{}")
    mine = put(dl / "Uploads/my-recording.m4a")
    jobs.append({"id": "u", "video_id": "file-abc", "status": "done", "filepath": str(mine), "created": OLD})
    put(d / "audio/yt1.m4a"), put(d / "transcripts/yt1.json", "{}"), put(d / "study/yt1.json", "{}")
    put(d / "audio/yt2.m4a")                        # not written out yet
    put(d / "research/_cache/a.json"), put(d / "research/keep.json")
    put(d / "transcripts/lost.json", "{}")
    put(d / storage.USED, json.dumps({storage.SINCE: OLD}))    # the list began long ago
    return d, dl, Downloads(jobs), put


def left(dl):
    return sorted(p.stem for p in (dl / "Telegram").rglob("*.m4a"))


def test_auto_takes_only_old_sound_that_telegram_still_has(pc):
    d, dl, downloads, put = pc
    storage.played("tg-9-2")                        # played today: it stays
    freed = storage.auto(downloads, Telegram({"tg-9-1": 10, "tg-9-2": 10, "tg-9-3": 999, "tg-9-4": 10}))
    assert left(dl) == ["2", "3", "4"]              # 3 is another file in Telegram now, 4 has no notes
    assert [j["id"] for j in downloads.jobs] == ["j2", "j3", "j4", "u"]
    assert (dl / "Uploads/my-recording.m4a").exists()
    assert not (d / "audio/yt1.m4a").exists() and (d / "audio/yt2.m4a").exists()
    assert not (d / "research/_cache/a.json").exists() and (d / "research/keep.json").exists()
    assert (d / "transcripts/lost.json").exists()   # words never go by themselves
    assert freed == 30


def test_nothing_goes_when_telegram_does_not_answer_or_the_switch_is_off(pc, monkeypatch):
    d, dl, downloads, _ = pc
    storage.auto(downloads, Telegram(None))
    assert len(left(dl)) == 4
    r = storage.clean(["sound"], downloads, lambda: Telegram(None))
    assert r["freed"] == 0 and r["error"] and len(left(dl)) == 4
    monkeypatch.setattr(config, "load_settings", lambda: {"download_dir": str(dl), "storage_auto": False})
    assert storage.auto(downloads, Telegram({"tg-9-1": 10})) == 0 and len(left(dl)) == 4


def test_the_button_takes_only_what_you_ticked(pc):
    d, dl, downloads, _ = pc
    rows = {r["key"]: r for r in storage.report(downloads.list())["rows"]}
    assert (rows["sound"]["free"], rows["cache"]["free"], rows["words"]["n"]) == (30, 10, 1)
    r = storage.clean(["cache"], downloads, lambda: Telegram({}))
    assert r["freed"] == 10 and len(left(dl)) == 4 and (d / "transcripts/lost.json").exists()
    r = storage.clean(["sound", "words"], downloads, lambda: Telegram({f"tg-9-{n}": 10 for n in (1, 2, 3)}))
    assert left(dl) == ["4"] and not (d / "transcripts/lost.json").exists()


def test_a_deleted_lesson_comes_back_without_a_backup_and_leaves_after_30_days(pc):
    d, dl, downloads, _ = pc
    backup.keep("yt1")
    for sub in ("study", "transcripts"):
        (d / sub / "yt1.json").unlink()
    assert not (backup.folder()).exists()
    storage.auto(downloads, Telegram({}))           # just deleted: not 30 days yet, although the file is old
    assert [m["id"] for m in backup.missing()] == ["yt1"]
    assert backup.restore(["yt1"]) == {"restored": 1} and (d / "transcripts/yt1.json").exists()
    f = d / "deleted/study/yt1.json"
    os.utime(f, (OLD, OLD))
    storage.auto(downloads, Telegram({}))
    assert not f.exists()


def test_the_backup_of_a_pack_is_only_its_words(pc):
    d, _, _, put = pc
    for n in ("pack.json", "result.json", "deck.pdf", "guide.html"):
        put(d / "packs/p1" / n)
    backup.run()
    assert sorted(p.name for p in (backup.folder() / "latest/packs/p1").iterdir()) == ["pack.json", "result.json"]


def test_file_names_say_what_is_inside():
    row = {"series": "عمدة الأحكام", "lesson": 3, "topic": "", "title": "عمدة الأحكام - الدرس 3 - باب المسح على الخفين"}
    a, b = aitext.file_name(row, "guide", "pdf"), aitext.file_name(row, "slides", "pdf")
    assert a != b and "الدرس 3" in a and "المسح على الخفين" in a and a.endswith(".pdf")
    long = {"title": "القرآن الكريم " * 40}
    n = aitext.file_name(long, "notes", "pdf")
    assert len(n.encode()) <= 200 and n.split(" - ")[0].split()[-1] in ("القرآن", "الكريم")
    assert ".txt" not in aitext.file_name({"title": "باب المسح.txt", "topic": "باب المسح.txt"}, "notes", "pdf")


def test_the_phone_gets_every_engine_file_that_its_notes_import():
    """The phone runs these files in its browser. One missing import stops all offline notes."""
    import ast
    from pathlib import Path
    here = Path(__file__).parent
    js = (here.parent / "src/lib/offlineStudy.js").read_text(encoding="utf-8")
    sent = {m for m in __import__("re").findall(r"/pslib/(\w+)\.py", js)}
    stubs = {m for m in __import__("re").findall(r'sys\.modules\["(\w+)"\]', js)}
    assert {"study", "study_page", "aitext"} <= sent
    for name in sent:
        for node in ast.parse((here / f"{name}.py").read_text(encoding="utf-8")).body:
            mods = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module] if isinstance(node, ast.ImportFrom) else []
            for m in mods:
                if (here / f"{m}.py").exists():
                    assert m in sent | stubs, f"{name}.py imports {m}.py, but the phone does not get it"


def test_the_first_run_does_not_take_sound_played_before_the_list_began(pc):
    d, dl, downloads, _ = pc
    (d / storage.USED).unlink()
    storage.auto(downloads, Telegram({f"tg-9-{n}": 10 for n in (1, 2, 3)}))
    assert len(left(dl)) == 4
    storage.played("tg-9-1")
    assert storage._used()[storage.SINCE] and len(left(dl)) == 4


def test_words_with_no_notes_go_to_the_30_day_folder_and_come_back(pc, monkeypatch):
    d, dl, downloads, _ = pc
    r = storage.clean(["words"], downloads, lambda: Telegram({}))
    assert r["moved"] == 1 and not (d / "transcripts/lost.json").exists()
    assert [m["id"] for m in backup.missing()] == ["lost"]
    assert backup.restore(["lost"]) == {"restored": 1} and (d / "transcripts/lost.json").exists()
    monkeypatch.setattr(backup, "keep", lambda i: (_ for _ in ()).throw(OSError("disk full")))
    assert storage.clean(["words"], downloads, lambda: Telegram({}))["moved"] == 0
    assert (d / "transcripts/lost.json").exists()


def test_a_lesson_stays_when_its_30_day_copy_fails(pc, monkeypatch):
    from fastapi.testclient import TestClient
    import server
    import study
    d, *_ = pc
    monkeypatch.setattr(study, "path", lambda v: d / "study" / f"{v}.json")
    monkeypatch.setattr(server, "cache_path", lambda v: d / "transcripts" / f"{v}.json")
    monkeypatch.setattr(backup, "keep", lambda i: (_ for _ in ()).throw(OSError("disk full")))
    c = TestClient(server.app, headers={"x-ps-client": "1"}, base_url="http://127.0.0.1:8775", client=("127.0.0.1", 5))
    r = c.post("/api/study/yt1/control", json={"action": "delete"})
    assert r.status_code == 507 and (d / "study/yt1.json").exists() and (d / "transcripts/yt1.json").exists()


def test_a_channel_that_was_never_read_does_not_stop_the_others():
    import telegram_src
    t = telegram_src.TG.__new__(telegram_src.TG)
    t.cached = lambda ch: {"channel": {"id": 1}} if ch == "1" else None
    seen = []
    t.run = lambda co, s: (seen.append(1), co.close())
    assert t.still_there(["tg-2-5", "tg-1-7"]) == {} and seen == [1]
    with pytest.raises(ValueError):
        t.still_there(["tg-2-5"])
