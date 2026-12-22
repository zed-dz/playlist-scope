"""Follow: the first look only remembers what is there; later looks send only new uploads.
No network: the Telegram reader and the YouTube list are replaced with test data."""
import follow


class FakeTG:
    def __init__(self):
        self.items = [{"msg_id": 1, "kind": "voice", "title": "درس 1"}, {"msg_id": 2, "kind": "audio", "title": "درس 2"}]

    def scan(self, link):
        return {"channel": {"id": 5, "title": "قناة"}, "items": list(self.items)}


def make(monkeypatch, tmp_path, kind="telegram", backfill=False):
    monkeypatch.setattr(follow, "FILE", tmp_path / "follow.json")
    monkeypatch.setattr(follow.threading, "Thread", lambda *a, **k: type("T", (), {"start": lambda self: None})())
    sent, tg = [], FakeTG()
    fs = follow.Follows(lambda kind, f, items, ctx: sent.append([it["id"] for it in items]), lambda: tg)
    f = {"id": "f1", "kind": kind, "link": "https://t.me/x" if kind == "telegram" else "https://www.youtube.com/playlist?list=PLx",
         "title": "", "every_h": 6, "paused": False, "made": 0, "last_check": 0, "last_new": 0, "new_total": 0,
         "last_found": 0, "error": None, "seen": [], "baseline": not backfill}
    fs.items.append(f)
    return fs, tg, sent


def test_first_look_sends_nothing_then_only_new_uploads(monkeypatch, tmp_path):
    fs, tg, sent = make(monkeypatch, tmp_path)
    r = fs.check("f1")
    assert sent == [] and r["known"] == 2 and r["last_found"] == 0
    tg.items.append({"msg_id": 3, "kind": "voice", "title": "درس 3"})
    r = fs.check("f1")
    assert sent == [[3]] and r["last_found"] == 1 and r["new_total"] == 1
    r = fs.check("f1")              # nothing new: nothing sent again
    assert sent == [[3]] and r["last_found"] == 0


def test_backfill_sends_the_old_lessons_too(monkeypatch, tmp_path):
    fs, tg, sent = make(monkeypatch, tmp_path, backfill=True)
    fs.check("f1")
    assert sent == [[1, 2]]


def test_photos_and_text_posts_are_not_lessons(monkeypatch, tmp_path):
    fs, tg, sent = make(monkeypatch, tmp_path)
    fs.check("f1")
    tg.items.append({"msg_id": 4, "kind": "photo"})
    fs.check("f1")
    assert sent == []


def test_youtube_playlist_new_video(monkeypatch, tmp_path):
    vids = [{"id": "aaaaaaaaaaa", "title": "1", "url": "u1"}]
    monkeypatch.setattr(follow, "youtube_ids", lambda link: ("قائمة", list(vids)))
    fs, tg, sent = make(monkeypatch, tmp_path, kind="youtube")
    fs.check("f1")
    vids.insert(0, {"id": "bbbbbbbbbbb", "title": "2", "url": "u2"})
    fs.check("f1")
    assert sent == [["bbbbbbbbbbb"]]


def test_an_error_is_kept_and_does_not_stop_later_checks(monkeypatch, tmp_path):
    fs, tg, sent = make(monkeypatch, tmp_path)
    tg.scan = lambda link: (_ for _ in ()).throw(RuntimeError("not_logged_in"))
    r = fs.check("f1")
    assert "Log in to Telegram" in r["error"]


def test_kind_of():
    assert follow.kind_of("https://t.me/abououbay1418") == "telegram"
    assert follow.kind_of("https://www.youtube.com/@x") == "youtube"
    assert follow.kind_of("https://example.com") is None
