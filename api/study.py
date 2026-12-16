"""Cloud study notes (Vercel Python function) — used when the PC is off.

POST /api/study  JSON, one of:
  {"lines": [{"start": 12.3, "text": "..."}], "title": "...", "meta": {...}}   a transcript (YouTube, pictures)
  {"text": "...", "title": "..."}                                             plain text
  {"url": "https://..."}                                                      a web page
Answer: {"doc": {...}, "html": "<!doctype html>..."}

It runs the SAME code as the PC engine (engine/study.py + study_page.py +
llm.py): one AI pass over numbered lines, Quran checked against the mushaf,
the full text kept word for word. Only the free AI keys set in Vercel's
environment are used. Nothing is stored here: the phone keeps the result.
"""
from __future__ import annotations

import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

os.environ.setdefault("PS_DATA_DIR", "/tmp/playlist-scope")
os.environ["PS_NO_QUEUE"] = "1"
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))

ALLOWED = re.compile(r"^https://playlist-scope[a-z0-9-]*\.vercel\.app$|^http://(localhost|127\.0\.0\.1)(:\d+)?$|^https://appassets\.androidplatform\.net$")
MAX_BODY = 4_000_000


def _make(body: dict) -> dict:
    import study
    import study_page
    title = (body.get("title") or "").strip()[:300]
    meta = dict(body.get("meta") or {})
    if body.get("url"):
        import httpx
        import sources
        url = body["url"].strip()
        r = httpx.get(url, headers=sources.UA, follow_redirects=True, timeout=25)
        if r.status_code >= 400:
            raise ValueError(f"The site answered {r.status_code}.")
        if "html" not in r.headers.get("content-type", "html"):
            raise ValueError("Only web pages work without the PC. Open this one with the PC on.")
        t, text = sources.html_text(r.text, str(r.url))
        if len(text) < 300:
            raise ValueError("Almost no text was found on this page.")
        paras = sources.paragraphs(text)[:400]
        tr = {"segments": [{"start": None, "text": p} for p in paras], "lang": "ar" if sources.is_arabic(text) else "en"}
        title = title or t or url
        meta.update(link=url, source="web", channel=httpx.URL(str(r.url)).host)
    elif body.get("lines"):
        segs = [{"start": l.get("start"), "text": str(l.get("text") or "")} for l in body["lines"] if str(l.get("text") or "").strip()]
        if not segs:
            raise ValueError("The text is empty.")
        tr = {"segments": segs[:3000]}
    elif body.get("text"):
        import sources
        paras = sources.paragraphs(str(body["text"]))[:400]
        tr = {"segments": [{"start": None, "text": p} for p in paras]}
    else:
        raise ValueError("Send lines, text or a url.")
    if body.get("duration"):
        tr["duration"] = body["duration"]
    meta.setdefault("title", title)
    vid = str(body.get("id") or meta.get("link") or title or "cloud")[:120]
    doc = study.build(vid, meta, tr=tr, save=False)
    return {"doc": doc, "html": study_page.render(doc, media_url="")}


class handler(BaseHTTPRequestHandler):  # noqa: N801  (Vercel looks for this name)
    def _send(self, code: int, data: dict):
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        origin = self.headers.get("origin") or ""
        if ALLOWED.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        origin = self.headers.get("origin") or ""
        if ALLOWED.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_POST(self):  # noqa: N802
        origin = self.headers.get("origin") or ""
        if not ALLOWED.match(origin):  # same bot guard as api/_lib/guard.js
            return self._send(403, {"error": {"message": "This endpoint is for the Playlist Scope app."}})
        n = int(self.headers.get("content-length") or 0)
        if n <= 0 or n > MAX_BODY:
            return self._send(413, {"error": {"message": "The text is too large for the cloud. Use the PC."}})
        try:
            body = json.loads(self.rfile.read(n).decode("utf-8"))
            return self._send(200, _make(body))
        except ValueError as e:
            return self._send(400, {"error": {"message": str(e)}})
        except Exception as e:  # noqa: BLE001
            kind = type(e).__name__
            msg = "All free AI keys are busy. Try again in a minute." if "Provider" in kind else f"{kind}: {e}"
            return self._send(502, {"error": {"message": msg[:300]}})
