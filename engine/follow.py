"""Follow a source: a Telegram channel, a YouTube channel or a YouTube playlist.

Teachers upload every day or every week. The PC checks each followed source on its own
(every few hours), finds what is new since the last check, and sends the new lessons
on: download -> listen (Whisper) -> study notes, the same way as a lesson added by hand.

The first check only records what is there already (nothing is made); from then on,
only new uploads are processed. "Also the old ones" is a choice when you add it.
State: DATA_DIR/follow.json
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid

from config import DATA_DIR

FILE = DATA_DIR / "follow.json"
TICK = 300            # look for due sources every 5 minutes
EVERY = (3, 6, 12, 24, 72, 168)   # hours the user can pick
TG_RE = re.compile(r"(^|//)(t\.me|telegram\.me)/", re.I)
YT_RE = re.compile(r"(youtube\.com|youtu\.be)/", re.I)


def kind_of(link: str) -> str | None:
    if TG_RE.search(link):
        return "telegram"
    if YT_RE.search(link):
        return "youtube"
    return None


def youtube_ids(link: str) -> tuple[str, list[dict]]:
    """Title and every video (id, title, url) of a YouTube channel or playlist, newest data,
    without downloading anything (flat list)."""
    import media
    url = link.strip()
    if re.search(r"youtube\.com/(@[^/?#]+|channel/[^/?#]+|c/[^/?#]+|user/[^/?#]+)/?$", url):
        url = url.rstrip("/") + "/videos"   # a channel's uploads tab
    info = media.extract(url, flat=True)
    out, seen = [], set()

    def walk(node):
        for e in node.get("entries") or []:
            if not e:
                continue
            if e.get("entries"):
                walk(e)
                continue
            vid = e.get("id") or ""
            if re.fullmatch(r"[\w-]{11}", vid) and vid not in seen:
                seen.add(vid)
                out.append({"id": vid, "title": e.get("title") or "", "url": f"https://www.youtube.com/watch?v={vid}"})
    walk(info)
    if not out and re.fullmatch(r"[\w-]{11}", info.get("id") or ""):
        out.append({"id": info["id"], "title": info.get("title") or "", "url": link})
    return info.get("title") or link, out


class Follows:
    """on_new(kind, follow, new_items) sends new lessons on; tg() returns the Telegram reader."""

    def __init__(self, on_new, tg):
        self.on_new = on_new
        self.tg = tg
        self.lock = threading.Lock()
        self.busy: set[str] = set()
        try:
            self.items: list[dict] = json.loads(FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.items = []
        threading.Thread(target=self._loop, daemon=True, name="follow").start()

    # ---- state
    def _save(self):
        tmp = FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.items, ensure_ascii=False), encoding="utf-8")
        tmp.replace(FILE)

    def _find(self, fid: str) -> dict | None:
        return next((f for f in self.items if f["id"] == fid), None)

    def public(self, f: dict) -> dict:
        return {k: v for k, v in f.items() if k != "seen"} | {"known": len(f.get("seen") or []),
                                                               "checking": f["id"] in self.busy}

    def list(self) -> list[dict]:
        with self.lock:
            return [self.public(f) for f in self.items]

    def add(self, link: str, every_h: int = 6, backfill: bool = False) -> dict:
        link = link.strip()
        if not re.match(r"https?://", link, re.I):
            link = "https://" + link
        kind = kind_of(link)
        if not kind:
            raise ValueError("Follow works for Telegram channels and YouTube channels or playlists.")
        with self.lock:
            same = next((f for f in self.items if f["link"].rstrip("/").lower() == link.rstrip("/").lower()), None)
            if same:
                return self.public(same)
            f = {"id": uuid.uuid4().hex[:10], "kind": kind, "link": link, "title": "", "every_h": int(every_h) if int(every_h) in EVERY else 6,
                 "paused": False, "made": time.time(), "last_check": 0, "last_new": 0, "new_total": 0,
                 "last_found": 0, "error": None, "seen": [], "baseline": not backfill}
            self.items.append(f)
            self._save()
        threading.Thread(target=self.check, args=(f["id"],), daemon=True).start()
        return self.public(f)

    def update(self, fid: str, every_h: int | None = None, paused: bool | None = None) -> dict:
        with self.lock:
            f = self._find(fid)
            if not f:
                raise KeyError(fid)
            if every_h is not None and int(every_h) in EVERY:
                f["every_h"] = int(every_h)
            if paused is not None:
                f["paused"] = bool(paused)
            self._save()
            return self.public(f)

    def remove(self, fid: str):
        with self.lock:
            self.items = [f for f in self.items if f["id"] != fid]
            self._save()

    # ---- checking
    def check(self, fid: str) -> dict:
        """Look for new uploads now. Returns the follow with last_found = how many were new."""
        with self.lock:
            f = self._find(fid)
            if not f or fid in self.busy:
                return self.public(f) if f else {}
            self.busy.add(fid)
        try:
            if f["kind"] == "telegram":
                title, items, ctx = self._telegram(f)
            else:
                title, items = youtube_ids(f["link"])
                ctx = None
            seen = set(f.get("seen") or [])
            new = [it for it in items if str(it["id"]) not in seen]
            if f.get("baseline"):   # first look: remember what is there, make nothing
                send = []
            else:
                send = new
            if send:
                self.on_new(f["kind"], f, send, ctx)
            with self.lock:
                f.update(title=title or f["title"], last_check=time.time(), error=None, baseline=False,
                         last_found=len(send), seen=sorted(seen | {str(it["id"]) for it in items}))
                if send:
                    f["last_new"] = time.time()
                    f["new_total"] = f.get("new_total", 0) + len(send)
                self._save()
        except Exception as e:  # noqa: BLE001 - one bad source must not stop the others
            msg = str(e)
            if "not_logged_in" in msg:
                msg = "Log in to Telegram in the Telegram tab, then check again."
            with self.lock:
                f.update(last_check=time.time(), error=f"{msg}"[:300])
                self._save()
        finally:
            with self.lock:
                self.busy.discard(fid)
        with self.lock:
            return self.public(f)

    def _telegram(self, f: dict):
        t = self.tg()
        data = t.scan(f["link"])    # reads the channel again, keeps series and lesson numbers right
        ch = data["channel"]
        items = [{**it, "id": it["msg_id"]} for it in data["items"]
                 if it.get("kind") in (None, "audio", "voice", "video") or it.get("duration")]
        return ch.get("title") or "", items, data

    def _loop(self):
        while True:
            time.sleep(TICK)
            now = time.time()
            with self.lock:
                due = [f["id"] for f in self.items if not f.get("paused") and f["id"] not in self.busy
                       and now - (f.get("last_check") or 0) >= f.get("every_h", 6) * 3600]
            for fid in due:   # one at a time: the PC is shared
                self.check(fid)
