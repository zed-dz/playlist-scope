"""Bring lessons made on a cloud engine (when the PC was off) back to the PC.

The cloud engine zips the files it made (transcripts, study notes, research, lesson packs)
since a time; the PC asks for that zip and copies in every file it does not have, or has an
older copy of. Nothing on the PC is deleted, nothing newer is overwritten.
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
            for f in root.rglob("*"):
                if f.name.startswith("_"):  # shared caches like study/_mushaf.json stay per machine
                    continue
                if f.is_file() and f.stat().st_mtime > since:
                    info = zipfile.ZipInfo(f.relative_to(DATA_DIR).as_posix(), time.gmtime(f.stat().st_mtime)[:6])  # UTC on both sides
                    info.compress_type = zipfile.ZIP_DEFLATED
                    z.writestr(info, f.read_bytes())
    return buf.getvalue()


def import_zip(data: bytes) -> dict:
    added = updated = kept = 0
    base = DATA_DIR.resolve()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            top = info.filename.split("/", 1)[0]
            dest = (DATA_DIR / info.filename).resolve()
            if top not in FOLDERS or base not in dest.parents or dest.name.startswith("_"):  # only lessons, no path tricks
                continue
            mtime = calendar.timegm(info.date_time + (0, 0, 0))
            if dest.exists() and dest.stat().st_mtime >= mtime - 2:
                kept += 1
                continue
            new = not dest.exists()
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(z.read(info))
            os.utime(dest, (mtime, mtime))
            added += new
            updated += not new
    return {"added": added, "updated": updated, "kept": kept}


def _state() -> dict:
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def pull(which: str, site: str, token: str) -> dict:
    """which: 'sandbox' or 'gpu'. Wakes that engine if needed, then copies its new files here."""
    H = {"Authorization": f"Bearer {token}", "x-ps-client": "1"}
    with httpx.Client(timeout=300) as c:
        if which == "gpu":
            url = (c.get(f"{site}/api/engine-cloud", headers=H).json() or {}).get("gpu")
        else:
            url = (c.post(f"{site}/api/engine-cloud", headers=H, json={"action": "start", "minutes": 15}).json() or {}).get("url")
        if not url:
            raise RuntimeError(f"no {which} cloud engine")
        st = _state()
        since = float(st.get(url, 0))
        started = time.time()
        r = c.get(f"{url}/api/cloud/export", params={"since": since}, headers=H, timeout=600)
        r.raise_for_status()
        res = import_zip(r.content)
    st[url] = started - 60
    STATE.write_text(json.dumps(st), encoding="utf-8")
    return {"from": which, **res}
