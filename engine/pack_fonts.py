"""The four brand fonts, downloaded once and embedded in the pack files.

Reem Kufi (titles), Alexandria (headings, labels), IBM Plex Sans Arabic (body),
Amiri (Quran, hadith, verses). Fetched from Google Fonts the first time (Arabic +
Latin subsets only), kept in DATA_DIR/fonts, and written into each HTML file as
data: URLs, so a deck or a guide opens the same way with no internet and the PDF
always has the right glyphs.
"""
from __future__ import annotations

import base64
import re
import threading

import httpx

from config import DATA_DIR

FONT_DIR = DATA_DIR / "fonts"
FONT_DIR.mkdir(parents=True, exist_ok=True)
CSS_FILE = FONT_DIR / "brand-fonts.css"
GOOGLE = ("https://fonts.googleapis.com/css2?family=Reem+Kufi:wght@500;700&family=Alexandria:wght@400;600;700"
          "&family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=Amiri:wght@400;700&display=swap")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
_lock = threading.Lock()


def css() -> str:
    """@font-face rules with the fonts inside (data: URLs). Empty string if the fonts
    cannot be fetched (then the page falls back to the Google Fonts link)."""
    with _lock:
        try:
            return CSS_FILE.read_text(encoding="utf-8")
        except OSError:
            pass
        try:
            src = httpx.get(GOOGLE, headers=UA, timeout=30).text
        except httpx.HTTPError:
            return ""
        out = []
        # keep only the arabic and latin blocks
        for m in re.finditer(r"/\*\s*([\w-]+)\s*\*/\s*(@font-face\s*\{.*?\})", src, re.S):
            subset, block = m.group(1), m.group(2)
            if subset not in ("arabic", "latin"):
                continue
            url = re.search(r"url\((https://[^)]+)\)", block)
            if not url:
                continue
            name = re.sub(r"[^A-Za-z0-9.]", "_", url.group(1).split("/s/")[-1])[-80:]
            f = FONT_DIR / name
            if not f.exists():
                try:
                    f.write_bytes(httpx.get(url.group(1), headers=UA, timeout=60).content)
                except httpx.HTTPError:
                    return ""
            data = base64.b64encode(f.read_bytes()).decode()
            out.append(block.replace(url.group(0), f"url(data:font/woff2;base64,{data})"))
        if len(out) < 8:
            return ""
        text = "\n".join(out)
        CSS_FILE.write_text(text, encoding="utf-8")
        return text


def head() -> str:
    """What goes in <head>: embedded fonts, or the Google link when offline."""
    c = css()
    if c:
        return f"<style>{c}</style>"
    return f'<link href="{GOOGLE}" rel="stylesheet">'
