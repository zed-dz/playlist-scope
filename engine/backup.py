"""A second copy of everything you made: transcripts, notes, research, lesson packs, review progress.

Plain files, not a zip, so every copy is the exact file and can be opened by hand:
  <folder>/latest/...            the same files as in the app
  <folder>/older/<day>/...       a file that was changed or deleted later, as it was before
                                 (a second version on one day goes to <day> <time>/...)
It runs only when you press "Back up now": nothing makes a second copy by itself. A lesson pack is saved as its
words only (the slides and the guidebook are made from them again).
A deleted lesson waits 30 days in <data>/deleted, so it can come back without any backup.
Secrets never go in: no phone token, no Telegram login, no keys. The sound files stay out (they are big
and can be fetched again).
"""
from __future__ import annotations

import json
import os
import shutil
import threading
import time
from pathlib import Path

import config

FOLDERS = ("transcripts", "study", "research", "packs", "phone-notes", "masail")
FILES = ("review.json", "settings.json", "follow.json", "downloads.json", "checked_hadith.json", "hadith_grades.json")
SKIP = {"_mushaf.json", "_quran.json"}      # downloaded again by itself
STATE = "backup.json"
PACK_NEEDS = {"pack.json", "job.json", "result.json"}
_lock = threading.Lock()
_last: dict = {}


def folder() -> Path:
    if os.environ.get("PS_BACKUP_DIR"):
        return Path(os.environ["PS_BACKUP_DIR"])
    if os.environ.get("PS_DATA_DIR"):       # a test copy of the app never touches the real backup
        return config.DATA_DIR / "backup"
    drive = config.WORK_ROOT / "My Drive"
    return (drive if drive.is_dir() else config.HOME / "Documents") / "Fahm backup"


def _mine() -> dict[str, Path]:
    out = {}
    for name in FOLDERS:
        root = config.DATA_DIR / name
        if root.is_dir():
            for f in root.rglob("*"):
                if (f.is_file() and f.name not in SKIP and f.suffix != ".tmp" and "_cache" not in f.parts
                        and (name != "packs" or f.name in PACK_NEEDS)):
                    out[f.relative_to(config.DATA_DIR).as_posix()] = f
    for name in FILES:
        f = config.DATA_DIR / name
        if f.is_file():
            out[name] = f
    return out


def _saved(root: Path) -> dict[str, Path]:
    return {f.relative_to(root).as_posix(): f for f in root.rglob("*") if f.is_file() and f.suffix != ".tmp"} if root.is_dir() else {}


def _same(a: Path, b: Path) -> bool:
    x, y = a.stat(), b.stat()
    return x.st_size == y.st_size and abs(x.st_mtime - y.st_mtime) < 2


def _copy(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".tmp")
    shutil.copy2(src, tmp)
    tmp.replace(dst)


def _older(rel: str, src: Path) -> Path | None:
    """Where this version goes in older/. None: exactly this one is there already."""
    base = folder() / "older"
    first = base / time.strftime("%Y-%m-%d") / rel
    if not first.exists():
        return first
    if _same(src, first):
        return None
    if not _is_lesson(rel):                  # progress and settings change all day: one older version a day
        return None
    return base / time.strftime("%Y-%m-%d %H-%M-%S") / rel


def _bin() -> Path:
    return config.DATA_DIR / "deleted"


def _roots() -> list[Path]:
    """Every place a copy can be, the newest first."""
    old = folder() / "older"
    return [_bin(), folder() / "latest", *(sorted((d for d in old.iterdir() if d.is_dir()), reverse=True) if old.is_dir() else [])]


def _is_lesson(rel: str) -> bool:
    return rel.startswith(("study/", "transcripts/", "phone-notes/")) and rel.endswith(".json") and not rel.split("/")[1].startswith("_")


def run() -> dict:
    """Bring latest/ up to date. The version from before goes to older/<today>/ first."""
    with _lock:
        base = folder()
        latest = base / "latest"
        mine, saved = _mine(), _saved(latest)
        new = changed = gone = 0
        failed = []
        for rel, f in mine.items():
            try:
                to = saved.get(rel)
                if to is not None and _same(f, to):
                    continue
                if to is not None:
                    keep = _older(rel, to) if rel != "downloads.json" else None
                    if keep:
                        _copy(to, keep)
                    changed += 1
                else:
                    new += 1
                _copy(f, latest / rel)
            except OSError as e:          # the file is being written, or Drive holds it: next time
                failed.append(f"{rel}: {type(e).__name__}")
        # Deleted in the app: the copy moves to older/. But when a big part is gone at once, that is
        # an accident (a wiped folder), so the backup stays as it is.
        missing = [r for r in saved if r not in mine]
        lessons = [r for r in saved if _is_lesson(r)]
        lost = [r for r in missing if _is_lesson(r)]
        wiped = len(lost) > max(10, len(lessons) // 4)
        if not wiped:
            for rel in missing:
                try:
                    keep = _older(rel, saved[rel])
                    if keep:
                        keep.parent.mkdir(parents=True, exist_ok=True)
                        saved[rel].replace(keep)
                    else:
                        saved[rel].unlink()
                    gone += 1
                except OSError as e:
                    failed.append(f"{rel}: {type(e).__name__}")
        r = {"at": time.time(), "files": len(mine), "new": new, "changed": changed, "removed": gone,
             "failed": failed[:5], "wiped": len(lost) if wiped else 0}
        _last.clear()
        _last.update(r)
        base.mkdir(parents=True, exist_ok=True)
        (base / STATE).write_text(json.dumps(r, ensure_ascii=False, indent=1), encoding="utf-8")
        return r


def keep(video_id: str) -> None:
    """Just before a lesson is deleted: its words and notes go to the deleted folder for 30 days, so it can come back."""
    with _lock:
        for name in ("study", "transcripts", "phone-notes"):
            f = config.DATA_DIR / name / f"{video_id}.json"
            if f.exists():
                _copy(f, _bin() / name / f.name)
                os.utime(_bin() / name / f.name)     # the 30 days start now


def _title(f: Path) -> str:
    try:
        d = json.loads(f.read_text(encoding="utf-8"))
        return str(d.get("ai_title") or d.get("title") or "")
    except (OSError, ValueError, AttributeError):
        return ""


def missing() -> list[dict]:
    """Lessons that are in the backup but not in the app now: the newest copy of each."""
    have, out = set(_mine()), {}
    for root in _roots():
        for f in (root / "study").glob("*.json"):
            rel = f"study/{f.name}"
            if f.name.startswith("_") or rel in have or f.stem in out:
                continue
            out[f.stem] = {"id": f.stem, "title": _title(f) or f.stem, "at": f.stat().st_mtime, "from": root}
    for f in (_bin() / "transcripts").glob("*.json"):      # words that never had notes
        if f.stem not in out and f"study/{f.name}" not in have and f"transcripts/{f.name}" not in have:
            out[f.stem] = {"id": f.stem, "title": _title(f) or f.stem, "at": f.stat().st_mtime, "from": _bin(), "words": True}
    return sorted(out.values(), key=lambda r: -r["at"])


def status() -> dict:
    base = folder()
    r = dict(_last)
    if not r:
        try:
            r = json.loads((base / STATE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            r = {}
    return {**r, "folder": str(base), "in_drive": "My Drive" in base.parts,
            "missing": [{k: m[k] for k in ("id", "title", "at")} for m in missing()]}


def restore(ids: list[str] | None = None) -> dict:
    """Bring lessons back; without ids, everything (a new PC). A file that is in the app now is never replaced,
    and the review progress is joined: for each card the newest answer wins."""
    want = {str(i) for i in ids} if ids else None
    import learn
    n = 0
    with _lock:
        roots = _roots()
        for m in missing():
            if want is not None and m["id"] not in want:
                continue
            for name in ("study", "transcripts", "research"):
                dst = config.DATA_DIR / name / f"{m['id']}.json"
                # the words can sit in another day's folder than the notes
                src = next((p for r in [m["from"], *roots] if (p := r / name / dst.name).exists()), None)
                if src and not dst.exists():
                    _copy(src, dst)
                    n += name == ("transcripts" if m.get("words") else "study")
        if want is None:                  # a new PC: progress and settings too
            for root in reversed(roots):
                f = root / "review.json"
                if f.exists():
                    try:
                        learn.save_review(json.loads(f.read_text(encoding="utf-8")))
                    except (OSError, ValueError, AttributeError, TypeError):
                        continue
            for rel, f in _saved(folder() / "latest").items():
                dst = config.DATA_DIR / rel
                if not dst.exists():
                    _copy(f, dst)
    if want is None:
        threading.Thread(target=_draw_packs, daemon=True).start()
    return {"restored": n}


def _draw_packs() -> None:
    """A lesson pack comes back as its words: draw its slides and its guidebook again."""
    for f in (config.DATA_DIR / "packs").glob("*/pack.json"):
        if (f.parent / "result.json").exists() and not (f.parent / "deck.pdf").exists():
            try:
                __import__("lesson_pack").rerender(f.parent.name)
            except Exception as e:  # noqa: BLE001   the words are safe; "make again" draws it later
                print(f"pack {f.parent.name}: {type(e).__name__}: {e}", flush=True)
