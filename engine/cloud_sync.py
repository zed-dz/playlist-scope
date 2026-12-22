"""Bring lessons made on a cloud engine (when the PC was off) back to the PC.

The cloud engine zips the files it made (transcripts, study notes, research, lesson packs)
since a time; the PC asks for that zip and copies in every file it does not have. A file it
got from the cloud before is replaced by a newer one only when nobody changed it on the PC.
Nothing on the PC is deleted.
"""
from __future__ import annotations

import calendar
import io
import json
import os
import time
import zipfile
from pathlib import Path

import httpx

from config import DATA_DIR

FOLDERS = ("transcripts", "study", "research", "packs")
STATE = DATA_DIR / "cloud_sync.json"


def export_zip(since: float = 0) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name in FOLDERS:
            root = DATA_DIR / name
            if not root.is_dir():
                continue
            packs = _done_packs(root) if name == "packs" else None
            for f in root.rglob("*"):
                if packs is not None:   # a pack travels whole, and only when it is ready
                    if not f.is_file() or packs.get(f.relative_to(root).parts[0], 0) <= since:
                        continue
                elif f.is_file() and f.stat().st_mtime <= since:
                    continue
                if f.name.startswith("_"):  # shared caches like study/_mushaf.json stay per machine
                    continue
                if f.is_file():
                    info = zipfile.ZipInfo(f.relative_to(DATA_DIR).as_posix(), time.gmtime(f.stat().st_mtime)[:6])  # UTC on both sides
                    info.compress_type = zipfile.ZIP_DEFLATED
                    z.writestr(info, f.read_bytes())
    return buf.getvalue()


def _done_packs(root: Path) -> dict:
    out = {}
    for j in root.glob("*/job.json"):
        try:
            if json.loads(j.read_text(encoding="utf-8")).get("status") not in ("waiting", "working"):
                out[j.parent.name] = max(f.stat().st_mtime for f in j.parent.rglob("*") if f.is_file())
        except (OSError, ValueError):
            continue
    return out


def import_zip(data: bytes) -> dict:
    added = updated = kept = 0
    base = DATA_DIR.resolve()
    st = _state()
    mine = st.setdefault("files", {})   # the time each copied file had when it came
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            dest = (DATA_DIR / info.filename).resolve()
            if base not in dest.parents or dest.relative_to(base).parts[0] not in FOLDERS or dest.name.startswith("_"):  # only lessons, no path tricks
                continue
            mtime = calendar.timegm(info.date_time + (0, 0, 0))
            rel = dest.relative_to(base).as_posix()
            if dest.exists() and (dest.stat().st_mtime >= mtime - 2 or abs(dest.stat().st_mtime - mine.get(rel, -9)) > 2):
                kept += 1
                continue
            new = not dest.exists()
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(z.read(info))
            os.utime(dest, (mtime, mtime))
            mine[rel] = mtime
            added += new
            updated += not new
    STATE.write_text(json.dumps(st), encoding="utf-8")
    return {"added": added, "updated": updated, "kept": kept}


def _state() -> dict:
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def pull(which: str, site: str, token: str) -> dict:
    """Wakes the cloud engine if needed and copies its new files here. An engine that only this
    pull woke is stopped again. `which` stays for old phone apps: there is one engine now."""
    H = {"Authorization": f"Bearer {token}", "x-ps-client": "1"}
    with httpx.Client(timeout=300) as c:
        woke = c.post(f"{site}/api/engine-cloud", headers=H, json={"action": "start", "minutes": 15, "gpu": True}).json() or {}
        url = woke.get("url")
        if not url:
            raise RuntimeError(woke.get("error") or "no cloud engine")
        try:
            return _copy(c, url, H, which)
        finally:
            if woke.get("already") is False:
                _sleep_again(c, site, url, H)


def _sleep_again(c: httpx.Client, site: str, url: str, H: dict) -> bool:
    """Stop the engine this pull woke, unless the phone began to use it meanwhile.
    When in doubt leave it: it stops itself after 20 quiet minutes."""
    try:
        s = c.get(f"{url}/api/cloud/idle", headers=H, timeout=20).json()
        if s.get("used") is not False or s.get("busy") is not False:
            return False
        return c.post(f"{site}/api/engine-cloud", headers=H, json={"action": "stop"}, timeout=120).status_code == 200
    except (httpx.HTTPError, ValueError, AttributeError):
        return False


def _copy(c: httpx.Client, url: str, H: dict, which: str) -> dict:
    since = float(_state().get(url, 0))
    started = time.time()
    r = c.get(f"{url}/api/cloud/export", params={"since": since}, headers=H, timeout=600)
    r.raise_for_status()
    res = import_zip(r.content)
    st = _state()
    st[url] = started - 60
    STATE.write_text(json.dumps(st), encoding="utf-8")
    return {"from": which, **res}
