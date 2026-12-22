"""Any video link -> its words, in the cloud (Vercel Python function).

Used when there is no PC and no phone app with its own video reader (a plain browser).
POST /api/grab {"url": "https://www.tiktok.com/..."}
-> {id, site, title, uploader, duration, description, link, segments, text, lang}

yt-dlp gets the smallest file that keeps the sound (24 MB at most, so reels, shorts and clips).
The owner's free GPU listens first (only with the owner's token), then Groq Whisper.
Only known video sites are opened, so this cannot be used to reach other servers.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import sys
import tempfile
from http.server import BaseHTTPRequestHandler
from pathlib import Path

os.environ.setdefault("PS_DATA_DIR", "/tmp/playlist-scope")
os.environ["PS_NO_QUEUE"] = "1"
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))

ALLOWED = re.compile(r"^https://playlist-scope[a-z0-9-]*\.vercel\.app$|^http://(localhost|127\.0\.0\.1)(:\d+)?$|^https://appassets\.androidplatform\.net$")
MAX_MB = 24
MIME = {"m4a": "audio/mp4", "mp4": "video/mp4", "webm": "audio/webm", "mp3": "audio/mpeg", "ogg": "audio/ogg", "opus": "audio/ogg", "wav": "audio/wav"}


def grab(url: str, owner: bool) -> dict:
    import httpx
    import yt_dlp
    import free_gpu
    import media
    from config import load_secrets
    from llm import keys_for
    if not media.is_video_site(url):
        raise ValueError("This is not a link of a known video site.")
    with tempfile.TemporaryDirectory(prefix="grab-", dir="/tmp" if os.path.isdir("/tmp") else None) as tmp:
        cap = f"[filesize<{MAX_MB}M]"
        opts = media.base_opts(skip_download=False, noplaylist=True, playlist_items="1", max_filesize=MAX_MB * 1024 * 1024,
                               format=f"ba[ext=m4a][format_id!=audio]{cap}/{media.SOUND}",
                               outtmpl=str(Path(tmp) / "a.%(ext)s"), cachedir=False)
        try:
            with yt_dlp.YoutubeDL(opts) as y:
                info = y.extract_info(url, download=True)
        except yt_dlp.utils.DownloadError as e:
            raise ValueError(re.sub(r"^ERROR:\s*", "", str(e))[:300])
        if info and info.get("entries"):
            info = next((e for e in info["entries"] if e), None)
        if not info:
            raise ValueError("age limit")
        if media.no_sound(info):
            raise ValueError("no sound")
        files = [p for p in Path(tmp).iterdir() if p.stem == "a" and not p.name.endswith(".part")]
        if not files:
            raise ValueError(f"The video is too long for the cloud (more than {MAX_MB} MB). Use the phone app or the PC.")
        f, dur = files[0], float(info.get("duration") or 0)
        res = None
        if owner and free_gpu.available():
            try:
                res = free_gpu.listen_file(str(f), dur)
            except Exception:  # noqa: BLE001  used up or asleep: Groq does it
                res = None
        last = "no speech key"
        for key in ([] if res else keys_for(load_secrets(), "GROQ_API_KEY")):
            r = httpx.post("https://api.groq.com/openai/v1/audio/transcriptions",
                           data={"model": "whisper-large-v3", "response_format": "verbose_json", "temperature": "0"},
                           files={"file": (f.name, f.read_bytes(), MIME.get(f.suffix[1:], "video/mp4"))},
                           headers={"Authorization": f"Bearer {key}"}, timeout=httpx.Timeout(200, connect=15))
            if r.status_code == 200:
                j = r.json()
                res = {"segments": [{"start": s["start"], "end": s["end"], "text": s["text"].strip()} for s in j.get("segments") or []],
                       "lang": {"arabic": "ar", "english": "en", "french": "fr"}.get((j.get("language") or "").lower(), "auto"),
                       "duration": j.get("duration") or dur}
                break
            last = f"Groq {r.status_code}"
        if res is None:
            raise RuntimeError(f"Listening failed ({last}).")
    segs = [s for s in res["segments"] if s["text"].strip()]
    return {"id": media.video_id(info), "site": str(info.get("extractor_key") or "").lower(), "title": media.nice_title(info),
            "uploader": info.get("uploader") or info.get("channel") or "", "duration": dur or res["duration"],
            "description": (info.get("description") or "")[:4000], "link": info.get("webpage_url") or url,
            "segments": segs, "text": " ".join(s["text"] for s in segs), "lang": res["lang"]}


class handler(BaseHTTPRequestHandler):  # noqa: N801  (Vercel looks for this name)
    def _cors(self):
        origin = self.headers.get("origin") or ""
        if ALLOWED.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def _send(self, code: int, data: dict):
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self._cors()
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):  # noqa: N802
        if not ALLOWED.match(self.headers.get("origin") or ""):
            return self._send(403, {"error": {"message": "This endpoint is for the Fahm app."}})
        n = int(self.headers.get("content-length") or 0)
        if not 0 < n < 10_000:
            return self._send(400, {"error": {"message": "Send a link."}})
        want, got = os.environ.get("PS_ACCESS_TOKEN") or "", (self.headers.get("authorization") or "").removeprefix("Bearer ")
        try:
            url = str(json.loads(self.rfile.read(n).decode("utf-8")).get("url") or "")
            return self._send(200, grab(url, bool(want) and hmac.compare_digest(want.encode(), got.encode())))
        except ValueError as e:
            return self._send(422, {"error": {"message": str(e)[:300]}})
        except Exception as e:  # noqa: BLE001
            return self._send(502, {"error": {"message": f"{type(e).__name__}: {e}"[:300]}})
