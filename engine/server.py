"""Playlist Scope engine — local HTTP server.

Run:  python engine/server.py      (then open http://127.0.0.1:8775)

Serves the built web app and the /api/* routes it uses for downloads,
captions, Whisper transcription, AI answers and video clips. Listens on
127.0.0.1 only, so nothing outside this PC can reach it.
"""
from __future__ import annotations

import hmac
import os
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI, HTTPException, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse  # noqa: E402

import config  # noqa: E402
from clips import ClipMaker  # noqa: E402
from downloads import DownloadManager  # noqa: E402
import llm  # noqa: E402
import media  # noqa: E402
from transcribe import MODELS, Transcriber, load_cached  # noqa: E402
import cloud_stt  # noqa: E402
import study  # noqa: E402

VERSION = "4.0.0"
ALLOWED_ORIGINS = [
    "http://localhost:5173", "http://127.0.0.1:5173",
    f"http://localhost:{config.PORT}", f"http://127.0.0.1:{config.PORT}",
    "https://playlist-scope.vercel.app",
    "https://playlist-scope.netlify.app",
    *config.EXTRA_ORIGINS,
]
ACCESS_TOKEN = config.load_secrets().get("PS_ACCESS_TOKEN", "")
LOCAL_HOSTS = ("127.0.0.1", "localhost")

app = FastAPI(title="Playlist Scope engine", version=VERSION, docs_url=None, redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS, allow_methods=["*"], allow_headers=["*"])

transcriber = Transcriber()


def _after_download(job: dict):
    wanted = job.get("transcribe") or config.load_settings().get("auto_transcribe_downloads")
    if wanted and job.get("filepath") and job.get("video_id"):
        transcriber.submit(job["video_id"], url=job.get("url"), file=job["filepath"], title=job.get("title") or "")


downloads = DownloadManager(on_done=_after_download)
clips = ClipMaker()
ingest_jobs: dict[str, dict] = {}


@app.middleware("http")
async def guard(request: Request, call_next):
    # 1) DNS-rebinding guard: only answer to our own host names.
    host = (request.headers.get("host") or "").split(":")[0].lower()
    lan_host = config.LAN and _private_ip(host)
    if host not in LOCAL_HOSTS and not lan_host and host not in config.PUBLIC_HOSTS and "*" not in config.PUBLIC_HOSTS:
        return JSONResponse({"error": {"type": "forbidden", "message": "bad host"}}, status_code=403)
    # Phone mode: a request from another device must carry the phone token.
    if config.LAN and not _from_this_pc(request) and request.url.path.startswith("/api/") and request.method != "OPTIONS":
        sent = request.headers.get("authorization", "").removeprefix("Bearer ").strip() or request.query_params.get("token", "")
        ok = sent and (hmac.compare_digest(sent, config.PHONE_TOKEN) or (ACCESS_TOKEN and hmac.compare_digest(sent, ACCESS_TOKEN)))
        if not ok:
            return JSONResponse({"error": {"type": "auth", "message": "open the phone link shown on the PC"}, "auth_required": True},
                                status_code=401)
    # Cloud mode: every API call needs the access token (header, or ?token= for
    # <video src> links that cannot send headers).
    if ACCESS_TOKEN and request.url.path.startswith("/api/") and request.method != "OPTIONS":
        sent = request.headers.get("authorization", "").removeprefix("Bearer ").strip() or request.query_params.get("token", "")
        if not hmac.compare_digest(sent, ACCESS_TOKEN):
            return JSONResponse({"error": {"type": "auth", "message": "access token required"}, "auth_required": True},
                                status_code=401)
    # 2) CSRF guard: a web page can't send a custom header to us without a CORS
    #    pre-flight, and the pre-flight only passes for ALLOWED_ORIGINS.
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path.startswith("/api/"):
        if request.headers.get("x-ps-client") != "1":
            return JSONResponse({"error": {"type": "forbidden", "message": "missing client header"}}, status_code=403)
    return await call_next(request)


def _private_ip(host: str) -> bool:
    import ipaddress
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip in ipaddress.ip_network("100.64.0.0/10")  # home Wi-Fi or Tailscale


def _from_this_pc(request: Request) -> bool:
    return (request.client.host if request.client else "") in ("127.0.0.1", "::1")


def lan_ips() -> list[str]:
    """This PC's address on the home network: the one its internet traffic
    leaves from (virtual adapters such as WSL or Hyper-V are left out)."""
    import socket
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))  # no packet is sent; this only picks the route
            ip = s.getsockname()[0]
        if _private_ip(ip):
            return [ip]
    except OSError:
        pass
    try:
        return sorted(i for i in socket.gethostbyname_ex(socket.gethostname())[2]
                      if _private_ip(i) and not i.startswith(("169.254.", "127.")))
    except OSError:
        return []


def body_or_400(data: dict, *keys):
    for k in keys:
        if not data.get(k):
            raise HTTPException(400, f"missing '{k}'")


# ------------------------------------------------------------ health/settings
@app.get("/api/engine/health")
def health():
    gpu = None
    try:
        import ctranslate2
        gpu = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        gpu = False
    hf = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub"
    cached = sorted(p.name.replace("models--", "").replace("--", "/") for p in hf.glob("models--*whisper*")) if hf.exists() else []
    providers = llm.providers_summary()
    return {
        "ok": True, "engine": "playlist-scope", "version": VERSION,
        "gpu": gpu, "ffmpeg": bool(config.FFMPEG), "node": bool(config.NODE), "aria2c": bool(config.ARIA2C),
        "whisper_models_cached": cached, "whisper": transcriber.status(), "llm_providers": providers,
        "settings": config.load_settings(), "models": list(MODELS),
        "cloud_stt": cloud_stt.available(), "stt_backend": transcriber._backend(),
        "cloud_mode": bool(ACCESS_TOKEN), "is_local": config.HOST in LOCAL_HOSTS or config.LAN,
        "phone_mode": config.LAN, "local_ai": llm.find_local(start=False),
    }


@app.get("/api/engine/phone-link")
def phone_link(request: Request):
    """The secret link for phones on the same Wi-Fi. Only shown on this PC."""
    if not config.LAN:
        return {"on": False}
    if not _from_this_pc(request):
        raise HTTPException(403, "only on the PC")
    return {"on": True, "links": [f"http://{ip}:{config.PORT}/?k={config.PHONE_TOKEN}" for ip in lan_ips()]}


@app.get("/api/engine/phone-qr")
def phone_qr(request: Request, url: str):
    """QR code (SVG) for one phone link, so the phone camera can open it."""
    from fastapi.responses import Response
    if not config.LAN or not _from_this_pc(request) or config.PHONE_TOKEN not in url:
        raise HTTPException(403, "only on the PC")
    try:
        import io
        import qrcode
        import qrcode.image.svg
    except ImportError:
        raise HTTPException(501, "python -m pip install qrcode")
    buf = io.BytesIO()
    qrcode.make(url, image_factory=qrcode.image.svg.SvgPathFillImage, box_size=8, border=2).save(buf)
    return Response(buf.getvalue(), media_type="image/svg+xml")


@app.get("/api/engine/settings")
def get_settings():
    return config.load_settings()


@app.post("/api/engine/settings")
async def set_settings(request: Request):
    return config.save_settings(await request.json())


# ------------------------------------------------------------ ingest (metadata + captions)
def _apply_cached_whisper(video: dict):
    cached = load_cached(video["id"])
    if cached and cached.get("segments"):
        video.update(segments=cached["segments"], transcript=cached["text"], transcript_chars=len(cached["text"]),
                     transcript_lang=cached.get("lang") or video["transcript_lang"], transcript_source="whisper",
                     content_lang=(cached.get("lang") or video["content_lang"]).split("-")[0])


def _run_ingest(jid: str, url: str, max_videos: int, comments: int):
    job = ingest_jobs[jid]
    try:
        res = media.ingest(url, max_videos=max_videos, comments=comments,
                           on_progress=lambda p: job.update(progress=p), cancel=job["cancel"])
        for v in res["videos"]:
            _apply_cached_whisper(v)
        if not job["cancel"].is_set():
            job.update(status="done", result=res)
    except Exception as e:
        job.update(status="error", error=str(e).replace("ERROR: ", "")[:400])


@app.post("/api/ingest")
async def start_ingest(request: Request):
    data = await request.json()
    body_or_400(data, "url")
    jid = uuid.uuid4().hex[:12]
    ingest_jobs[jid] = {"id": jid, "status": "running", "progress": {"stage": "start", "done": 0, "total": 0, "current": ""},
                        "result": None, "error": None, "cancel": threading.Event(), "created": time.time()}
    max_videos = max(1, min(500, int(data.get("max_videos") or 50)))
    threading.Thread(target=_run_ingest, args=(jid, data["url"], max_videos, int(data.get("comments", 25))), daemon=True).start()
    return {"id": jid}


@app.get("/api/ingest/{jid}")
def get_ingest(jid: str):
    job = ingest_jobs.get(jid)
    if not job:
        raise HTTPException(404, "unknown job")
    return {k: v for k, v in job.items() if k != "cancel"}


@app.post("/api/ingest/{jid}/cancel")
def cancel_ingest(jid: str):
    job = ingest_jobs.get(jid)
    if job:
        job["cancel"].set()
        job["status"] = "canceled"
    return {"ok": True}


# ------------------------------------------------------------ AI
@app.post("/api/claude")
async def ai(request: Request):
    req = await request.json()
    if req.get("mcp_servers"):
        return JSONResponse({"error": {"type": "mcp_needs_anthropic", "message": "Notion/Drive/Gmail export needs the cloud version with an Anthropic key."}}, status_code=501)
    user_key = request.headers.get("x-user-api-key")
    req.pop("tools", None)  # web search is not needed: the engine has the real transcript
    try:
        import anyio
        return await anyio.to_thread.run_sync(lambda: llm.complete(req, user_key))
    except llm.ProviderError as e:
        tried = getattr(e, "tried", [])
        real = [t for t in tried if t.get("kind") not in ("offline", "skipped_too_large")]
        hint = ("All AI providers are busy or out of free quota. Wait a minute and try again." if real
                else "No AI key found. Add one to engine/.env (for example GEMINI_API_KEY) and restart the engine.")
        return JSONResponse({"error": {"type": e.kind, "provider": e.provider, "status": e.status,
                                       "message": e.message[:300], "hint": hint, "providers_tried": tried}}, status_code=502)


# ------------------------------------------------------------ downloads
@app.get("/api/downloads")
def list_downloads():
    return {"jobs": downloads.list(), "settings": config.load_settings()}


@app.post("/api/downloads")
async def add_downloads(request: Request):
    d = await request.json()
    urls = d.get("urls") or ([d["url"]] if d.get("url") else [])
    if not urls:
        raise HTTPException(400, "missing urls")
    kind = "audio" if d.get("kind") == "audio" else "video"
    return downloads.add(urls, kind=kind, quality=str(d.get("quality") or config.load_settings()["default_quality"]),
                         subs=bool(d.get("subs")), transcribe=bool(d.get("transcribe")), folder=d.get("folder"))


@app.post("/api/downloads/{jid}/{action}")
def download_action(jid: str, action: str):
    if jid == "all":
        if action == "pause":
            downloads.pause_all()
        elif action == "resume":
            downloads.resume_all()
        elif action == "clear":
            downloads.clear_finished()
        return {"ok": True}
    fn = {"pause": downloads.pause, "resume": downloads.resume, "retry": downloads.retry,
          "cancel": downloads.cancel, "remove": downloads.remove}.get(action)
    if not fn:
        raise HTTPException(400, "unknown action")
    fn(jid)
    return {"ok": True, "job": downloads.get(jid)}


def _reveal(path: Path):
    if sys.platform == "win32":
        if path.is_file():
            subprocess.Popen(["explorer", "/select,", str(path)])
        else:
            os.startfile(str(path))  # type: ignore[attr-defined]


@app.post("/api/open")
async def open_path(request: Request):
    """Open the downloads folder, or show one finished file in Explorer.
    Only paths the engine itself produced can be opened."""
    if config.HOST not in LOCAL_HOSTS and not (config.LAN and _from_this_pc(request)):
        raise HTTPException(400, "Show in folder only works on the PC itself.")
    d = await request.json()
    if d.get("job_id"):
        raw = (downloads.get(d["job_id"]) or {}).get("filepath")
        if not raw:
            raise HTTPException(404, "file not found")
        p = Path(raw)
    elif d.get("clip_id"):
        raw = (clips.get(d["clip_id"]) or {}).get("output")
        if not raw:
            raise HTTPException(404, "file not found")
        p = Path(raw)
    else:
        p = Path(config.load_settings()["download_dir"])
        p.mkdir(parents=True, exist_ok=True)
    if not p.exists():
        raise HTTPException(404, "file not found")
    _reveal(p)
    return {"ok": True}


@app.get("/api/media/video/{video_id}")
def media_for_video(video_id: str):
    j = downloads.find_file(video_id, "video") or downloads.find_file(video_id)
    if not j:
        raise HTTPException(404, "not downloaded")
    return FileResponse(j["filepath"])


@app.get("/api/media/has/{video_id}")
def has_media(video_id: str):
    j = downloads.find_file(video_id, "video")
    if not j and video_id.startswith("file-"):  # an uploaded audio file plays in the same player
        j = downloads.find_file(video_id)
    return {"video": bool(j), "job_id": j["id"] if j else None}


@app.get("/api/media/job/{job_id}")
def media_for_job(job_id: str):
    """Send a finished download to the browser (cloud mode: save to your device)."""
    j = downloads.get(job_id) or {}
    raw = j.get("filepath")
    if not raw or not Path(raw).exists():
        raise HTTPException(404, "file not found")
    return FileResponse(raw, filename=Path(raw).name)


@app.get("/api/media/clip/{clip_id}")
def media_clip(clip_id: str):
    c = clips.get(clip_id)
    if not c or not c.get("output") or not Path(c["output"]).exists():
        raise HTTPException(404, "no clip")
    return FileResponse(c["output"])


# ------------------------------------------------------------ transcription
@app.post("/api/transcribe")
async def start_transcribe(request: Request):
    d = await request.json()
    body_or_400(d, "video_id")
    local = downloads.find_file(d["video_id"])
    url = d.get("url") or f"https://www.youtube.com/watch?v={d['video_id']}"
    return transcriber.submit(d["video_id"], url=url, file=local["filepath"] if local else None,
                              language=d.get("language") or "auto", model=d.get("model"), title=d.get("title") or "")


UPLOAD_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".webm", ".mp4", ".mkv", ".mov", ".avi"}
UPLOAD_MAX = 4 * 1024 ** 3  # 4 GB


@app.post("/api/upload")
async def upload_file(request: Request):
    """Raw-body upload (no multipart dependency). ?name=<file name>&language=auto.
    Saves into <download dir>/Uploads, registers it like a download and starts
    a transcription. Returns the new video id and the transcription job."""
    from clips import safe_name
    import hashlib
    name = request.query_params.get("name") or "upload"
    ext = Path(name).suffix.lower()
    if ext not in UPLOAD_EXT:
        raise HTTPException(400, f"unsupported file type '{ext}'")
    folder = Path(config.load_settings()["download_dir"]) / "Uploads"
    folder.mkdir(parents=True, exist_ok=True)
    stem = safe_name(Path(name).stem)[:120] or "upload"
    dest = folder / f"{stem}{ext}"
    n = 1
    while dest.exists():
        n += 1
        dest = folder / f"{stem} ({n}){ext}"
    part = dest.with_suffix(dest.suffix + ".part")
    h, size = hashlib.sha1(), 0
    try:
        with open(part, "wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > UPLOAD_MAX:
                    raise HTTPException(413, "file is larger than 4 GB")
                h.update(chunk)
                f.write(chunk)
        if size == 0:
            raise HTTPException(400, "empty file")
        part.replace(dest)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    video_id = "file-" + h.hexdigest()[:12]
    title = Path(name).stem[:200]
    kind = "audio" if ext in {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac"} else "video"
    downloads.register_file(video_id, str(dest), title, kind)
    job = transcriber.submit(video_id, file=str(dest), language=request.query_params.get("language") or "auto",
                             title=title)
    return {"video_id": video_id, "title": title, "kind": kind, "size": size, "job": job}


@app.get("/api/transcribe")
def list_transcribe():
    return {"jobs": transcriber.list(), "status": transcriber.status()}


@app.get("/api/transcribe/{jid}")
def get_transcribe(jid: str):
    j = transcriber.get(jid)
    if not j:
        raise HTTPException(404, "unknown job")
    return j


@app.post("/api/transcribe/{jid}/cancel")
def cancel_transcribe(jid: str):
    transcriber.cancel(jid)
    return {"ok": True}


@app.get("/api/transcript/{video_id}")
def cached_transcript(video_id: str):
    c = load_cached(video_id)
    if not c:
        raise HTTPException(404, "no transcript")
    return c


POLISH_SYSTEM = (
    "You fix speech-to-text transcripts. You get numbered lines. Fix ONLY clear recognition mistakes, "
    "spelling, punctuation, casing and wrongly split words. Never translate, never summarize, never add or "
    "drop content, never merge or split lines. Keep the language and script of each line exactly as spoken "
    "(Arabic stays Arabic, French stays French, mixed lines stay mixed). Return ONLY a JSON array of strings, "
    "one per input line, same order and same count."
)


@app.post("/api/polish")
async def polish(request: Request):
    """Clean one batch of transcript lines with the LLM. Returns the original
    line wherever the model's answer can't be trusted."""
    import json as _json
    import anyio
    d = await request.json()
    lines = [str(x) for x in (d.get("lines") or [])][:120]
    if not lines:
        return {"lines": []}
    ctx = f"Video title: {d.get('title', '')}\n" if d.get("title") else ""
    prompt = ctx + "Lines:\n" + "\n".join(f"{i + 1}. {t}" for i, t in enumerate(lines))
    req = {"system": POLISH_SYSTEM, "messages": [{"role": "user", "content": prompt}], "max_tokens": 6000, "temperature": 0}
    try:
        res = await anyio.to_thread.run_sync(lambda: llm.complete(req))
    except llm.ProviderError as e:
        return JSONResponse({"error": {"type": e.kind, "message": e.message[:200]}}, status_code=502)
    raw = res["content"][0]["text"].strip()
    s, e = raw.find("["), raw.rfind("]")
    try:
        out = _json.loads(raw[s:e + 1])
    except ValueError:
        return {"lines": lines, "changed": 0, "provider": res.get("provider"), "note": "model answer not usable"}
    if not isinstance(out, list) or len(out) != len(lines):
        return {"lines": lines, "changed": 0, "provider": res.get("provider"), "note": "line count mismatch"}
    final = []
    for orig, new in zip(lines, out):
        new = str(new).strip()
        # Guard: reject edits that change the length a lot (likely rewrites).
        ok = new and 0.6 <= len(new) / max(1, len(orig)) <= 1.5
        final.append(new if ok else orig)
    return {"lines": final, "changed": sum(a != b for a, b in zip(lines, final)), "provider": res.get("provider")}


LANG_NAMES = {"ar": "Arabic (Modern Standard Arabic)", "en": "English", "fr": "French", "es": "Spanish", "de": "German", "pt": "Portuguese"}


@app.post("/api/translate-lines")
async def translate_lines(request: Request):
    """Translate subtitle lines one-to-one, so timestamps stay valid."""
    import json as _json
    import anyio
    d = await request.json()
    lines = [str(x) for x in (d.get("lines") or [])][:120]
    target = LANG_NAMES.get(d.get("target") or "en", d.get("target") or "English")
    if not lines:
        return {"lines": []}
    system = (f"You translate subtitle lines into {target}. Translate each numbered line on its own, faithfully and "
              "naturally, keeping names, numbers and technical terms. Never merge, split, skip or add lines. "
              "Return ONLY a JSON array of strings: one translation per input line, same order, same count.")
    prompt = (f"Video title: {d.get('title', '')}\n" if d.get("title") else "") + "Lines:\n" + "\n".join(f"{i + 1}. {t}" for i, t in enumerate(lines))
    req = {"system": system, "messages": [{"role": "user", "content": prompt}], "max_tokens": 8000, "temperature": 0.2}
    try:
        res = await anyio.to_thread.run_sync(lambda: llm.complete(req))
    except llm.ProviderError as e:
        return JSONResponse({"error": {"type": e.kind, "message": e.message[:200]}}, status_code=502)
    raw = res["content"][0]["text"].strip()
    s, e = raw.find("["), raw.rfind("]")
    try:
        out = _json.loads(raw[s:e + 1])
    except ValueError:
        return JSONResponse({"error": {"type": "bad_answer", "message": "The AI answer was not usable. Try again."}}, status_code=502)
    if not isinstance(out, list) or len(out) != len(lines):
        return JSONResponse({"error": {"type": "bad_answer", "message": "The AI returned a different number of lines. Try again."}}, status_code=502)
    return {"lines": [str(x).strip() for x in out], "provider": res.get("provider")}


# ------------------------------------------------------------ clips
@app.post("/api/clips")
async def make_clip(request: Request):
    d = await request.json()
    body_or_400(d, "video_id")
    src = downloads.find_file(d["video_id"], "video")
    if not src:
        raise HTTPException(409, "Download the video first (Video, not Audio).")
    ranges = [{"start": float(r["start"]), "end": float(r["end"]) if r.get("end") is not None else None}
              for r in (d.get("ranges") or [])][:40]
    return clips.start(src["filepath"], ranges, d.get("title") or src.get("title") or "clip",
                       segments=d.get("segments") or [], burn=bool(d.get("burn")))


@app.get("/api/clips/{jid}")
def clip_status(jid: str):
    c = clips.get(jid)
    if not c:
        raise HTTPException(404, "unknown job")
    return c


# ------------------------------------------------------------ web app
# ------------------------------------------------------------ Telegram channels and voice notes
_tg_mod = None
_tg_scans: dict[str, dict] = {}


def _tg():
    """Load Telethon only when the Telegram tab is used (it is a big import)."""
    global _tg_mod
    if _tg_mod is None:
        try:
            import telegram_src
        except ImportError as e:
            raise HTTPException(503, "Telegram support is not installed on this PC (pip install telethon cryptg).") from e
        _tg_mod = telegram_src
    return _tg_mod.tg


def _tg_err(e: Exception):
    msg = str(e)
    if msg == "no_app":
        raise HTTPException(400, "Add the Telegram app id first.")
    if msg == "not_logged_in":
        raise HTTPException(401, "Log in to Telegram first.")
    name = type(e).__name__
    friendly = {
        "PhoneNumberInvalidError": "That phone number is not valid. Use the full number with the country code, like +213...",
        "PhoneCodeInvalidError": "That code is wrong. Check the code Telegram sent you.",
        "PhoneCodeExpiredError": "That code expired. Ask for a new code.",
        "PasswordHashInvalidError": "That two-step password is wrong.",
        "UsernameNotOccupiedError": "No channel has that name.",
        "UsernameInvalidError": "That channel link is not valid.",
        "ChannelPrivateError": "That channel is private and you are not a member.",
        "FloodWaitError": "Telegram asks us to wait a bit. Try again in a few minutes.",
        "ApiIdInvalidError": "The app id or app hash is wrong. Copy them again from my.telegram.org.",
    }.get(name)
    raise HTTPException(400, friendly or f"{name}: {msg[:200]}")


def _qr_svg(url: str) -> str | None:
    try:
        import io
        import qrcode
        import qrcode.image.svg
    except ImportError:
        return None
    buf = io.BytesIO()
    qrcode.make(url, image_factory=qrcode.image.svg.SvgPathFillImage, box_size=8, border=2).save(buf)
    return buf.getvalue().decode("utf-8")


@app.get("/api/telegram/status")
def tg_status():
    st = _tg().status()
    if st.get("qr_url"):
        st["qr_svg"] = _qr_svg(st.pop("qr_url"))
    return st


@app.post("/api/telegram/app")
async def tg_app(request: Request):
    d = await request.json()
    try:
        _tg().save_app(d.get("api_id", ""), d.get("api_hash", ""))
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return _tg().status()


@app.post("/api/telegram/login")
async def tg_login(request: Request):
    import anyio
    d = await request.json()
    t = _tg()
    try:
        if d.get("qr"):
            r = await anyio.to_thread.run_sync(t.qr_start)
            r["svg"] = _qr_svg(r.pop("url"))
            return r
        if d.get("phone"):
            return await anyio.to_thread.run_sync(t.send_code, str(d["phone"]).strip())
        if d.get("code") or d.get("password"):
            return await anyio.to_thread.run_sync(lambda: t.sign_in(code=d.get("code"), password=d.get("password")))
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        _tg_err(e)
    raise HTTPException(400, "Send a phone number, a code, a password or qr.")


@app.post("/api/telegram/logout")
def tg_logout():
    _tg().logout()
    return {"ok": True}


def _tg_run_scan(jid: str, link: str):
    job = _tg_scans[jid]
    try:
        job["data"] = _tg().scan(link, on_progress=lambda n: job.update(scanned=n))
        job["status"] = "done"
    except HTTPException as e:
        job.update(status="error", error=e.detail)
    except Exception as e:  # noqa: BLE001
        try:
            _tg_err(e)
        except HTTPException as he:
            job.update(status="error", error=he.detail)


@app.post("/api/telegram/scan")
async def tg_scan(request: Request):
    """Read a channel (or one message link) in the background. Big channels
    take a while, so the app polls GET /api/telegram/scan/{jid}."""
    d = await request.json()
    link = str(d.get("link") or "").strip()
    if not link:
        raise HTTPException(400, "Paste a channel link, like https://t.me/name")
    try:
        _tg().parse_link(link)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, "That is not a Telegram link.") from e
    jid = uuid.uuid4().hex[:12]
    _tg_scans[jid] = {"id": jid, "status": "running", "scanned": 0, "error": None, "data": None}
    threading.Thread(target=_tg_run_scan, args=(jid, link), daemon=True).start()
    return {"id": jid}


def _tg_item_state(t, ch_id, items: list[dict]) -> list[dict]:
    """Add what the PC has done for each item: ready / transcribing / downloading / error."""
    tx = {j["video_id"]: j for j in transcriber.list()}
    tgj = {}
    for j in t.list_jobs():
        tgj[j["video_id"]] = j
    out = []
    for it in items:
        vid = t.video_id(ch_id, it["msg_id"])
        st, prog, err = "new", 0.0, None
        sq = study.queue.state(vid)
        if study.load(vid):
            st, prog = "done", 1.0
        elif load_cached(vid) and sq and sq["status"] in ("waiting", "working"):
            st, prog = "notes", 0.5
        elif load_cached(vid) and sq and sq["status"] == "error":
            st, err = "error", sq.get("error")
        elif load_cached(vid):
            st, prog = "ready", 1.0
        elif vid in tx and tx[vid]["status"] in ("queued", "running"):
            st, prog = "transcribing", tx[vid].get("progress") or 0.0
        elif vid in tx and tx[vid]["status"] == "error":
            st, err = "error", tx[vid].get("error")
        elif vid in tgj and tgj[vid]["status"] in ("queued", "running"):
            st, prog = ("downloading" if tgj[vid]["stage"] == "downloading" else "queued"), tgj[vid].get("progress") or 0.0
        elif vid in tgj and tgj[vid]["status"] == "error":
            st, err = "error", tgj[vid].get("error")
        out.append({**it, "video_id": vid, "state": st, "progress": prog, "error": err})
    return out


@app.get("/api/telegram/scan/{jid}")
def tg_scan_get(jid: str):
    job = _tg_scans.get(jid)
    if not job:
        raise HTTPException(404, "unknown scan")
    if job["status"] != "done":
        return {k: v for k, v in job.items() if k != "data"}
    data = dict(job["data"])
    data["items"] = _tg_item_state(_tg(), data["channel"]["id"], data["items"])
    return {"id": jid, "status": "done", "data": data}


@app.get("/api/telegram/channels")
def tg_channels():
    return {"channels": _tg().channels()}


@app.get("/api/telegram/channels/{channel_id}")
def tg_channel(channel_id: str):
    t = _tg()
    data = t.cached(channel_id)
    if not data:
        raise HTTPException(404, "Read this channel first.")
    data["items"] = _tg_item_state(t, data["channel"]["id"], data["items"])
    return data


@app.post("/api/telegram/process")
async def tg_process(request: Request):
    """Download the chosen voice notes (in Telegram order) and send each to Whisper."""
    d = await request.json()
    t = _tg()
    data = t.cached(d.get("channel_id")) if d.get("channel_id") is not None else None
    if not data and d.get("scan_id") in _tg_scans and _tg_scans[d["scan_id"]].get("data"):
        data = _tg_scans[d["scan_id"]]["data"]
    if not data:
        raise HTTPException(400, "Read the channel first.")
    want = {int(x) for x in (d.get("msg_ids") or [])}
    chosen = [it for it in data["items"] if it["msg_id"] in want]
    ch = data["channel"]
    for it in chosen:  # study notes are made as soon as each transcript is ready
        study.queue.add(t.video_id(ch["id"], it["msg_id"]), {
            "title": it.get("title"), "series": it.get("series"), "lesson": it.get("lesson"),
            "channel": ch.get("title"), "link": it.get("link"), "date": it.get("date")}, force=bool(d.get("remake")))
    items = [it for it in chosen if not load_cached(t.video_id(ch["id"], it["msg_id"]))]
    jobs = t.submit(ch, items, d.get("language") or "ar", transcriber, downloads) if items else []
    return {"jobs": jobs, "queued_notes": len(chosen)}


@app.get("/api/telegram/jobs")
def tg_jobs():
    return {"jobs": _tg().list_jobs()}


@app.post("/api/telegram/jobs/{jid}/cancel")
def tg_cancel(jid: str):
    _tg().cancel(jid)
    return {"ok": True}


# ------------------------------------------------------------ study notes (one lesson -> a reading document)
@app.get("/api/study/{video_id}.html")
def study_html(video_id: str, request: Request):
    from fastapi.responses import HTMLResponse
    import study_page
    doc = study.load(video_id)
    if not doc:
        raise HTTPException(404, "These notes are not made yet.")
    token = request.query_params.get("token", "")
    media = ""
    if downloads.find_file(video_id):
        media = f"/api/media/video/{video_id}" + (f"?token={token}" if token else "")
    return HTMLResponse(study_page.render(doc, token=token, media_url=media))


@app.get("/api/study/{video_id}")
def study_json(video_id: str):
    doc = study.load(video_id)
    if not doc:
        st = study.queue.state(video_id)
        raise HTTPException(404, (st or {}).get("error") or "These notes are not made yet.")
    return doc


@app.post("/api/study/{video_id}/remake")
def study_remake(video_id: str):
    old = study.load(video_id) or {}
    study.queue.add(video_id, {k: old.get(k) for k in ("title", "series", "lesson", "channel", "link", "date")}, force=True)
    return {"ok": True}


@app.get("/api/telegram/channels/{channel_id}/series.html")
def tg_series_page(channel_id: str, series: str, request: Request):
    from fastapi.responses import HTMLResponse
    import study_page
    t = _tg()
    data = t.cached(channel_id)
    if not data:
        raise HTTPException(404, "Read this channel first.")
    rows = []
    for it in data["items"]:
        if (it.get("series") or "") != series:
            continue
        vid = t.video_id(data["channel"]["id"], it["msg_id"])
        rows.append({"video_id": vid, "title": it.get("title"), "lesson": it.get("lesson"), "doc": study.load(vid)})
    return HTMLResponse(study_page.render_series(series or data["channel"]["title"], data["channel"]["title"], rows,
                                                 token=request.query_params.get("token", "")))


def find_dist() -> Path | None:
    for cand in (os.environ.get("PS_DIST_DIR"), config.DATA_DIR / "app", config.PROJECT_DIR / "dist"):
        if cand and (Path(cand) / "index.html").exists():
            return Path(cand)
    return None


DIST = find_dist()


@app.get("/{path:path}")
def spa(path: str):
    if path.startswith("api/"):
        raise HTTPException(404, "unknown api route")
    if not DIST:
        return JSONResponse({"ok": True, "message": "Engine is running. Build the web app (npm run build) to see the UI here."})
    f = (DIST / path).resolve()
    if path and f.is_file() and DIST.resolve() in f.parents:
        return FileResponse(f)
    return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})


def main():
    import uvicorn
    # Windows lets two programs share a port when one binds 0.0.0.0 and the other
    # 127.0.0.1, so a clash would fail silently. Refuse to start instead.
    import socket
    if config.HOST not in LOCAL_HOSTS and not ACCESS_TOKEN and not config.LAN:
        raise SystemExit("Refusing to listen on a public address without PS_ACCESS_TOKEN.")
    with socket.socket() as s:
        s.settimeout(0.5)
        if s.connect_ex(("127.0.0.1", config.PORT)) == 0:
            raise SystemExit(f"Port {config.PORT} is already in use by another program. "
                             f"Close it or set PS_PORT to a free port.")
    print(f"Playlist Scope engine {VERSION} on http://{config.HOST}:{config.PORT}  (app: {DIST or 'not built'})", flush=True)
    if config.LAN:
        for ip in lan_ips():
            print(f"  Phone (same Wi-Fi): http://{ip}:{config.PORT}/?k={config.PHONE_TOKEN}", flush=True)
    uvicorn.run(app, host=config.HOST, port=config.PORT, log_level="warning")


if __name__ == "__main__":
    main()
