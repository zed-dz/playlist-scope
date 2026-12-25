"""The books of the scholars, from open libraries. Read only; every answer is kept on disk.

Through our own door (/api/library on the app's site, code in api/_lib/books.js):
  search   passages by meaning, by scholar (Qaf; Turath when Qaf does not answer)
  words    pages that hold the exact words, inside named books (Turath)
  page     one page of a book (Turath)       passage  one Qaf passage with its neighbours
  hadith   where a hadith is in the six books, with the gradings of named scholars
  tafsir   one verse in at-Tabari, al-Baghawi, Ibn Kathir and as-Sa'di
Straight from the source: the fatwas of Sheikh Muhammad Ali Ferkous (his own site). All rights
there are his: we keep the titles, read one fatwa when a question needs it, and quote a short part.
"""
from __future__ import annotations

import hashlib
import html
import json
import os
import re
import time
from pathlib import Path

import httpx

from config import DATA_DIR

SITE = "https://playlist-scope.vercel.app"
URL = os.environ.get("PS_LIBRARY") or f"{SITE}/api/library"
CACHE = DATA_DIR / "research" / "_cache"
CACHE.mkdir(parents=True, exist_ok=True)
CACHE_DAYS = 60
FERKOUS = "https://ferkous.app/home/index.php?q="
AGENT = {"User-Agent": "Fahm-study-app/1.0"}


def _kept(key: list) -> Path:
    return CACHE / f"{key[0]}-{hashlib.sha1(json.dumps(key, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:20]}.json"


def _read(f: Path) -> dict | None:
    try:
        if time.time() - f.stat().st_mtime < CACHE_DAYS * 86400:
            return json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    return None


def _write(f: Path, d: dict) -> None:
    try:
        tmp = f.with_suffix(f".{os.getpid()}-{time.time_ns()}")
        tmp.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        tmp.replace(f)
    except OSError:
        pass


def ask(tool: str, timeout: float = 60, **args) -> dict | None:
    """One question to the library. None when it does not answer (nothing is guessed then)."""
    f = _kept([tool, args])
    d = _read(f)
    if d is not None:
        return d
    for wait in (0, 2, 8):
        if wait:
            time.sleep(wait)
        try:
            r = httpx.post(URL, json={"tool": tool, **args}, headers={"Origin": SITE}, timeout=timeout)
            if r.status_code == 200:
                d = r.json()
                _write(f, d)
                return d
            if r.status_code < 429:
                return None
        except (httpx.HTTPError, ValueError):
            continue
    return None


def many(asks: list[tuple[str, dict]], step=lambda n: None) -> list[dict | None]:
    """Several questions at the same time (6 at once on the PC)."""
    from concurrent.futures import ThreadPoolExecutor
    out: list[dict | None] = [None] * len(asks)
    done = 0
    try:
        with ThreadPoolExecutor(6) as ex:
            for i, d in enumerate(ex.map(lambda a: ask(a[0], **a[1]), asks)):
                out[i] = d
                done += 1
                step(done)
    except RuntimeError:            # no threads here (the phone): one after the other
        for i, a in enumerate(asks[done:], done):
            out[i] = ask(a[0], **a[1])
            step(i + 1)
    return out


# ------------------------------------------------------------ Sheikh Ferkous
def _get(url: str) -> str:
    r = httpx.get(url, headers=AGENT, timeout=30, follow_redirects=True)
    return r.text if r.status_code == 200 else ""


web = _get          # the phone puts its own reader here


def titles() -> list[dict]:
    """[{id, title}] of his fatwas (the list comes with the app: engine/ferkous.json)."""
    try:
        return [{"id": k, "title": t} for k, t in json.loads((Path(__file__).parent / "ferkous.json").read_text(encoding="utf-8")).items()]
    except (OSError, ValueError):
        return []


def plain(h: str) -> str:
    h = re.sub(r"(?is)<(script|style).*?</\1>", " ", h)
    h = re.sub(r"(?i)<(br|/p|/div|/h\d|/li)[^>]*>", "\n", h)
    h = html.unescape(re.sub(r"<[^>]+>", "", h))
    h = re.sub(r"[\u200b-\u200f\ufeff]", "", h)
    return re.sub(r" ?\n[\n ]*", "\n", re.sub(r"[ \t\u00a0]+", " ", h)).strip()


def fatwa_text(page: str) -> str:
    """From «الفتوى رقم» to its date, without the menus. Empty when the site did not give the fatwa."""
    t = plain(page)
    a = t.find("الفتوى رقم")
    if a < 0:
        return ""
    end = re.search(r"نسخة للطباعة|جميع الحقوق محفوظة", t[a:])
    return t[a:a + end.start()].strip() if end else t[a:a + 40000].strip()


def fatwa(fid: str) -> dict | None:
    if not re.fullmatch(r"fatwa-[A-Za-z0-9_-]{1,40}", fid):
        return None
    f = _kept(["fatwa", fid])
    d = _read(f)
    if d:
        return d
    try:
        text = fatwa_text(web(FERKOUS + fid) or "")
    except Exception:  # noqa: BLE001  no internet, or a phone that cannot read it now
        text = ""
    if not text:
        return None
    d = {"id": fid, "text": text, "url": FERKOUS + fid}
    _write(f, d)
    return d
