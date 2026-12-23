"""What uses space on this PC, and a clean-up that only takes what is not needed.

By itself, once a day:
  - leftovers: half downloads, temporary files, old answers of the book search, lessons deleted 30 days ago
  - sound the app can get again: a Telegram lesson you did not play for 30 days, YouTube sound already written out.
    A Telegram file goes only after Telegram says that the same file is still there.
Never by itself: your own files and recordings, the notes, the words, the lesson packs.
Nothing here makes a second copy of anything.
"""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path

import config

DAY = 86400
SOUND_DAYS = 30
CACHE_DAYS = 14
USED = "sound_used.json"
SINCE = "_since"
_lock = threading.Lock()
_going = threading.Lock()


def size(p: Path) -> int:
    try:
        return p.stat().st_size if p.is_file() else sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
    except OSError:
        return 0


def _age(p: Path) -> float:
    try:
        return (time.time() - p.stat().st_mtime) / DAY
    except OSError:
        return 0


def _root() -> Path:
    return Path(config.load_settings()["download_dir"])


# ------------------------------------------------------------ when a sound was last played
def _used() -> dict:
    try:
        d = json.loads((config.DATA_DIR / USED).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def played(video_id: str) -> None:
    """Also called with SINCE: the day this list began. What was played before that day is not known, so every
    sound counts as played then, and nothing goes in the first 30 days."""
    with _lock:
        d = _used()
        d.setdefault(SINCE, time.time())
        if time.time() - d.get(video_id, 0) < 3600 and (config.DATA_DIR / USED).exists():
            return
        if video_id != SINCE:
            d[video_id] = time.time()
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = config.DATA_DIR / (USED + ".tmp")
        tmp.write_text(json.dumps(d), encoding="utf-8")
        tmp.replace(config.DATA_DIR / USED)


# ------------------------------------------------------------ what is there
def leftovers() -> list[Path]:
    """Files nobody needs any more. Each rule names its own folder: nothing else is ever touched."""
    d, out = config.DATA_DIR, []
    out += [f for f in (d / "research" / "_cache").glob("*") if f.is_file() and _age(f) > 60]   # research.py asks again after 60
    out += [f for f in (d / "clips-tmp").glob("*") if f.is_file() and _age(f) > 1]
    out += [f for f in (d / "deleted").glob("*/*.json") if _age(f) > 30]
    for name in ("", "study", "transcripts", "phone-notes"):
        out += [f for f in (d / name).glob("*.tmp") if f.is_file() and _age(f) > 1]
    out += [f for f in config.AUDIO_CACHE.glob("*.part") if _age(f) > 7]
    root = _root()
    if root.is_dir():
        for name in ("Telegram", "Uploads"):
            out += [f for f in (root / name).rglob("*.part") if f.is_file() and _age(f) > 7]
    return out


def _done(video_id: str) -> bool:
    return (config.TRANSCRIPT_CACHE / f"{video_id}.json").exists() and (config.DATA_DIR / "study" / f"{video_id}.json").exists()


def sounds(jobs: list[dict]) -> list[dict]:
    """Telegram lessons on this PC that are written out: the sound can be fetched again."""
    used, root, out = _used(), (_root() / "Telegram").resolve(), {}
    for j in jobs:
        v, p = str(j.get("video_id") or ""), Path(j.get("filepath") or "?")
        if j.get("status") != "done" or not re.fullmatch(r"tg-\d+-\d+", v) or not p.is_file() or root not in p.resolve().parents or not _done(v):
            continue
        out[v] = {"id": v, "path": p, "bytes": size(p), "used": max(used.get(v, 0), used.get(SINCE, 0), j.get("created") or 0, p.stat().st_mtime)}
    return sorted(out.values(), key=lambda r: r["used"])


def cached_sounds(days: float = 0) -> list[Path]:
    """YouTube sound, only used to write the words: when they are written, it is done."""
    return [f for f in config.AUDIO_CACHE.glob("*") if f.is_file() and f.suffix != ".part" and _age(f) >= days
            and (config.TRANSCRIPT_CACHE / f"{f.stem}.json").exists()]


def orphans(jobs: list[dict]) -> list[Path]:
    """Words with no notes and no sound file: the lesson was deleted, or was never made."""
    import study
    waiting = set(study.queue.items) if study.queue else set()
    waiting |= {re.sub(r"[^A-Za-z0-9_-]", "_", str(j.get("video_id")))[:120] for j in jobs if Path(j.get("filepath") or "?").is_file()}
    return [f for f in config.TRANSCRIPT_CACHE.glob("*.json") if not (config.DATA_DIR / "study" / f.name).exists()
            and f.stem not in waiting and not f.name.startswith("_") and _age(f) > 1]


def report(jobs: list[dict]) -> dict:
    import backup
    d, root = config.DATA_DIR, _root()
    snd, cache, left, orph = sounds(jobs), cached_sounds(), leftovers(), orphans(jobs)
    total = lambda fs: sum(size(f) for f in fs)     # noqa: E731
    rows = [
        {"key": "sound", "label": "Lesson sound from Telegram", "bytes": size(root / "Telegram"), "free": sum(s["bytes"] for s in snd), "n": len(snd),
         "why": "The app can get it again from Telegram."},
        {"key": "cache", "label": "Sound from YouTube, already written out", "bytes": size(config.AUDIO_CACHE), "free": total(cache), "n": len(cache),
         "why": "Only needed to write the words."},
        {"key": "left", "label": "Leftovers", "bytes": total(left), "free": total(left), "n": len(left), "why": "Half downloads and temporary files."},
        {"key": "words", "label": "Words with no lesson", "bytes": total(orph), "free": total(orph), "n": len(orph), "why": "No notes were made from them. They stay 30 days in Backup."},
        {"key": "backup", "label": "Backup (a second copy)", "bytes": size(backup.folder()), "free": 0, "n": 0, "why": "Only made when you press Back up now."},
        {"key": "own", "label": "Your own files, videos and clips", "bytes": sum(size(p) for p in root.iterdir() if p.name != "Telegram") if root.is_dir() else 0, "free": 0, "n": 0, "why": ""},
        {"key": "notes", "label": "Notes, words and lesson packs", "bytes": sum(size(d / n) for n in ("study", "transcripts", "packs", "research", "phone-notes", "deleted")), "free": 0, "n": 0, "why": ""},
        {"key": "models", "label": "Speech models", "bytes": size(d / "models"), "free": 0, "n": 0, "why": ""},
    ]
    return {"rows": rows, "auto": bool(config.load_settings().get("storage_auto", True)), "days": SOUND_DAYS}


# ------------------------------------------------------------ cleaning
def _drop(fs: list[Path]) -> int:
    n = 0
    for f in fs:
        b = size(f)
        try:
            f.unlink()
            n += b
        except OSError:        # in use: next time
            pass
    return n


def _drop_sounds(rows: list[dict], downloads, tg) -> tuple[int, int]:
    """(bytes freed, files kept because Telegram does not have them any more)."""
    freed = kept = 0
    there = tg.still_there([r["id"] for r in rows]) if rows else {}
    for r in rows:
        if there.get(r["id"]) != r["bytes"]:
            kept += 1
            continue
        got = _drop([r["path"]])
        if got:
            freed += got
            for j in downloads.list():
                if j.get("video_id") == r["id"] and Path(j.get("filepath") or "?") == r["path"]:
                    downloads.remove(j["id"])
            try:
                r["path"].parent.rmdir()       # only an empty folder goes
            except OSError:
                pass
    return freed, kept


def clean(keys: list[str], downloads, tg) -> dict:
    """The Free up space button: exactly the groups you ticked."""
    with _going:
        freed = kept = moved = 0
        error = ""
        for key, get in (("cache", cached_sounds), ("left", leftovers)):
            if key in keys:
                freed += _drop(get())
        if "words" in keys:         # it can be the only copy: to the 30-day folder, never straight away
            import backup
            for f in orphans(downloads.list()):
                try:
                    backup.keep(f.stem)
                except OSError as e:
                    print(f"storage: {f.name} stays: {e}", flush=True)
                    continue
                moved += bool(_drop([f]))
        if "sound" in keys:
            try:
                n, kept = _drop_sounds(sounds(downloads.list()), downloads, tg())
                freed += n
            except Exception as e:  # noqa: BLE001   nobody can say that the sound can come back: it stays
                print(f"storage: {type(e).__name__}: {e}", flush=True)
                error = "Telegram did not answer, so the lesson sound stays."
        return {"freed": freed, "kept": kept, "moved": moved, "error": error}


def auto(downloads, tg) -> int:
    if not config.load_settings().get("storage_auto", True):
        return 0
    if SINCE not in _used():
        played(SINCE)
    with _going:
        freed = _drop(leftovers()) + _drop(cached_sounds(CACHE_DAYS))
        old = [s for s in sounds(downloads.list()) if time.time() - s["used"] > SOUND_DAYS * DAY]
        if old:
            try:
                freed += _drop_sounds(old, downloads, tg)[0]
            except Exception as e:  # noqa: BLE001   no internet, or Telegram is logged out: the sound stays
                print(f"storage: {type(e).__name__}: {e}", flush=True)
        return freed


def start(downloads, tg, busy) -> None:
    def go():
        time.sleep(300)
        while True:
            try:
                if not busy():
                    n = auto(downloads, tg())
                    if n:
                        print(f"storage: {n / 1e6:.0f} MB freed", flush=True)
                    time.sleep(DAY)
                    continue
            except Exception as e:  # noqa: BLE001
                print(f"storage: {type(e).__name__}: {e}", flush=True)
            time.sleep(900)
    threading.Thread(target=go, daemon=True, name="storage").start()
