"""Playlist Scope engine — local HTTP server.

Run:  python engine/server.py      (then open http://127.0.0.1:8775)

Serves the built web app and the /api/* routes it uses for downloads,
captions, Whisper transcription, AI answers and video clips. Listens on
127.0.0.1 only, so nothing outside this PC can reach it.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import hmac
import re
import os
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import Body, FastAPI, HTTPException, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse, Response  # noqa: E402

import config  # noqa: E402
from clips import ClipMaker  # noqa: E402
from downloads import DownloadManager  # noqa: E402
import llm  # noqa: E402
import media  # noqa: E402
import transcribe  # noqa: E402
from transcribe import MODELS, Transcriber, cache_path, load_cached  # noqa: E402
import cloud_stt  # noqa: E402
import free_gpu  # noqa: E402
import idle_stop  # noqa: E402
import study  # noqa: E402

VERSION = "4.0.0"
ALLOWED_ORIGINS = [
    "http://localhost:5173", "http://127.0.0.1:5173",
    f"http://localhost:{config.PORT}", f"http://127.0.0.1:{config.PORT}",
    "https://playlist-scope.vercel.app",
    "https://playlist-scope.netlify.app",
    "https://appassets.androidplatform.net",  # the phone app's bundled shell, when it uses a cloud engine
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
        _phone_seen(request)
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
    with idle_stop.use(request.url.path):
        return await call_next(request)


def _zipped(request: Request, body: bytes, kind: str, headers: dict | None = None) -> Response:
    """Text goes over the Wi-Fi packed: 5 to 8 times smaller. Only for whole answers, never for sound or video."""
    h = {"Vary": "Accept-Encoding", **(headers or {})}
    if len(body) > 2000 and "gzip" in (request.headers.get("accept-encoding") or ""):
        body, h["Content-Encoding"] = gzip.compress(body, 5), "gzip"
    return Response(body, media_type=kind, headers=h)


# The phone app's visits: when it comes back after a gap (screen off, Wi-Fi lost, app in
# the background) one "return" is noted, so the PC can prove the phone found it again by itself.
PHONE_GAP = 90
_phone = {"last": 0.0, "ip": "", "returns": []}


def _phone_seen(request: Request) -> None:
    now = time.time()
    gap = now - _phone["last"] if _phone["last"] else None
    if gap is None or gap > PHONE_GAP:
        _phone["returns"] = (_phone["returns"] + [{"at": now, "away_s": int(gap) if gap else None,
                                                   "path": request.url.path[:60]}])[-30:]
    _phone["last"], _phone["ip"] = now, request.client.host if request.client else ""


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
_health_slow: dict = {"at": 0.0, "data": {}, "run": None}


def _health_static() -> dict:
    """The slow parts of the health check (GPU probe, model folder scan, local AI probe) take up to 5 s.
    They run in their own thread, once a minute: the app waits 1.5 s for this answer before it says "PC off"."""
    t = _health_slow["run"]
    if time.time() - _health_slow["at"] > 60 and not (t and t.is_alive()):
        t = _health_slow["run"] = threading.Thread(target=_health_look, daemon=True)
        t.start()
    if not _health_slow["data"] and t:
        t.join(0.6)
    return _health_slow["data"] or {"gpu": None, "whisper_models_cached": [], "local_ai": None, "llm_providers": []}


def _health_look():
    gpu = None
    try:
        import ctranslate2
        gpu = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        gpu = False
    hf = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub"
    cached = sorted(p.name.replace("models--", "").replace("--", "/") for p in hf.glob("models--*whisper*")) if hf.exists() else []
    data = {"gpu": gpu, "whisper_models_cached": cached, "local_ai": llm.find_local(start=False),
            "llm_providers": llm.providers_summary()}
    _health_slow.update(at=time.time(), data=data)


@app.get("/api/engine/health")
def health():
    return {
        "ok": True, "engine": "playlist-scope", "version": VERSION,
        **_health_static(),
        "ffmpeg": bool(config.FFMPEG), "node": bool(config.NODE), "aria2c": bool(config.ARIA2C),
        "whisper": transcriber.status(),
        "settings": config.load_settings(), "models": list(MODELS),
        "cloud_stt": cloud_stt.available(), "stt_backend": transcriber._backend(),
        "cloud_mode": bool(ACCESS_TOKEN), "is_local": config.HOST in LOCAL_HOSTS or config.LAN,
        "phone_mode": config.LAN,
        "cloud": os.environ.get("PS_CLOUD", ""),  # "" on the PC, "sandbox" on Vercel
        "free_gpu": free_gpu.status(),
    }


@app.get("/api/engine/phone-link")
def phone_link(request: Request):
    """The secret link for phones on the same Wi-Fi. Only shown on this PC."""
    if not config.LAN:
        return {"on": False}
    if not _from_this_pc(request):
        raise HTTPException(403, "only on the PC")
    return {"on": True, "links": [f"http://{ip}:{config.PORT}/?k={config.PHONE_TOKEN}" for ip in lan_ips()]}


@app.get("/api/engine/cloud-link")
def cloud_link():
    """The phone keeps this so it can wake the cloud engine when the PC is off. The guard above
    already demands the phone token (or this PC itself), so only the owner's phone gets it."""
    f = config.WORK_ROOT / "claude-secrets" / "fahm-cloud-token.txt"
    tok = config._parse_env_file(f).get("PS_ACCESS_TOKEN", "") if f.exists() else ""
    return {"on": bool(tok), "token": tok, "site": "https://playlist-scope.vercel.app"}


@app.get("/api/cloud/export")
def cloud_export(since: float = 0):
    """On a cloud engine: the files it made since a time, as a zip (the PC pulls them)."""
    import cloud_sync
    from fastapi.responses import Response
    return Response(cloud_sync.export_zip(since), media_type="application/zip")


def _busy() -> bool:
    """Is any job still going? (a cloud engine does not stop itself in the middle of work)"""
    def going(rows):   # waiting for words that nobody writes any more (the link failed) is not work
        return [r for r in rows if r.get("status") != "waiting" or (
            (v := r.get("video_id") or (r.get("src") or {}).get("video_id")) and cache_path(v).exists())]
    notes = [{"video_id": v, **i} for v, i in list(study.queue.items.items())] if study.queue else []
    return bool(study._recap_busy) or idle_stop.working(
        transcriber.list(), downloads.list(), list(clips.jobs.values()), list(ingest_jobs.values()), source_jobs.list(),
        going(packs.list()) if packs else [], going(notes),
        _tg().list_jobs() if "telegram_src" in sys.modules else [])


@app.get("/api/cloud/idle")
def cloud_idle():
    return idle_stop.state(_busy)


@app.post("/api/cloud/pull")
def cloud_pull(data: dict = Body(default={})):
    """On the PC: copy in the lessons the phone made on a cloud engine while the PC was off."""
    import cloud_sync
    link = cloud_link()
    if not link["on"]:
        raise HTTPException(400, "no cloud engine is set up on this PC")
    which = data.get("which") if data.get("which") in ("gpu", "sandbox") else "sandbox"
    try:
        res = cloud_sync.pull(which, link["site"], link["token"])
        if packs:
            packs.adopt()
        return res
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"cloud pull failed: {str(e)[:200]}")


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
    _health_slow["at"] = 0.0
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
        job.update(status="error", error=media.why(e))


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
    elif d.get("video_id"):
        f = downloads.find_file(d["video_id"])
        p = Path(f["filepath"]) if f else cache_path(d["video_id"])
    elif d.get("folder"):
        p = Path({x["key"]: x["path"] for x in _folders()}.get(d["folder"]) or config.load_settings()["download_dir"])
        p.mkdir(parents=True, exist_ok=True)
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
    __import__("storage").played(video_id)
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


def _has_audio(path: Path) -> bool:
    """True when ffprobe finds an audio stream. If ffprobe is missing, let it through."""
    if not config.FFPROBE:
        return True
    import subprocess
    try:
        out = subprocess.run([config.FFPROBE, "-v", "error", "-select_streams", "a", "-show_entries",
                              "stream=codec_type", "-of", "csv=p=0", str(path)],
                             capture_output=True, text=True, timeout=30,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return "audio" in out.stdout
    except (OSError, subprocess.SubprocessError):
        return True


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
    # Same file sent again: keep the first copy, do not register it twice.
    known = downloads.find_file(video_id)
    if known and known.get("filepath") and Path(known["filepath"]).exists() and Path(known["filepath"]) != dest:
        dest.unlink(missing_ok=True)
        dest = Path(known["filepath"])
    elif not _has_audio(dest):
        dest.unlink(missing_ok=True)
        raise HTTPException(400, "This file has no sound that can be read. Send an audio or video file.")
    title = Path(name).stem[:200]
    kind = "audio" if ext in {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac"} else "video"
    downloads.register_file(video_id, str(dest), title, kind)
    job = transcriber.submit(video_id, file=str(dest), language=request.query_params.get("language") or "auto",
                             title=title)
    return {"video_id": video_id, "title": title, "kind": kind, "size": size, "job": job}


def _folders() -> list[dict]:
    dl = Path(config.load_settings()["download_dir"])
    return [
        {"key": "downloads", "label": "Your files (videos, audio, Telegram, uploads)", "path": str(dl)},
        {"key": "telegram", "label": "Telegram audio", "path": str(dl / "Telegram")},
        {"key": "uploads", "label": "Uploads (PDF, pictures, recordings)", "path": str(dl / "Uploads")},
        {"key": "transcripts", "label": "Transcripts (word for word)", "path": str(config.TRANSCRIPT_CACHE)},
        {"key": "notes", "label": "Study notes", "path": str(study.STUDY_DIR)},
        {"key": "backup", "label": "Backup (only when you make one)", "path": str(__import__("backup").folder())},
        {"key": "audio", "label": "Sound from YouTube (to write the words)", "path": str(config.AUDIO_CACHE)},
    ]


def _size(p: Path) -> int:
    try:
        return sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) if p.is_dir() else (p.stat().st_size if p.exists() else 0)
    except OSError:
        return 0


@app.get("/api/storage")
def storage_report():
    import storage
    return storage.report(downloads.list())


@app.post("/api/storage/clean")
def storage_clean(data: dict = Body(default={})):
    """{keys: [sound, cache, left, words]}: only the groups you ticked."""
    import storage
    if _busy():
        raise HTTPException(409, "Fahm is working now. Try again when it is done.")
    r = storage.clean([str(k) for k in data.get("keys") or []], downloads, _tg)
    return {**r, **storage.report(downloads.list())}


@app.post("/api/storage/sound/{video_id}")
def storage_sound(video_id: str):
    """Get a cleaned Telegram sound again."""
    if not re.fullmatch(r"tg-\d+-\d+", video_id):
        raise HTTPException(400, "This lesson has no Telegram sound.")
    try:
        return _tg().sound_again(video_id, downloads)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/engine/warm")
def engine_warm():
    """The user opened the Add screen: start loading the speech model now, so a new
    audio does not wait minutes for it. Nothing loads while the app is not in use."""
    transcriber.warm()
    return {"loaded": transcriber.model_name, "loading": transcriber.load_lock.locked()}


@app.get("/api/engine/folders")
def engine_folders(request: Request):
    """Where the app keeps every file, with sizes. Opening a folder only works on the PC itself."""
    can_open = config.HOST in LOCAL_HOSTS or _from_this_pc(request)
    return {"can_open": can_open, "folders": [{**f, "bytes": _size(Path(f["path"])), "exists": Path(f["path"]).exists()}
                                              for f in _folders()]}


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


@app.post("/api/transcribe/{jid}/{action}")
def transcribe_action(jid: str, action: str):
    fn = {"pause": transcriber.pause, "resume": transcriber.resume, "stop": transcriber.cancel}.get(action)
    if not fn:
        raise HTTPException(400, "unknown action")
    fn(jid)
    return {"ok": True, "job": transcriber.get(jid)}


@app.get("/api/transcript/{video_id}")
def cached_transcript(video_id: str):
    c = load_cached(video_id)
    if not c:
        raise HTTPException(404, "no transcript")
    import doubts
    hist = doubts.history()
    if hist and c.get("segments"):  # your earlier picks, on older lessons too (the file is not changed)
        doubts.learn(c["segments"], hist)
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
    req = {"system": POLISH_SYSTEM, "messages": [{"role": "user", "content": prompt}], "max_tokens": 6000, "temperature": 0, "task": "polish"}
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
    req = {"system": system, "messages": [{"role": "user", "content": prompt}], "max_tokens": 8000, "temperature": 0.2, "task": "translate"}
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


def _phone_token_ok(request: Request) -> bool:
    sent = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    return bool(config.PHONE_TOKEN) and hmac.compare_digest(sent, config.PHONE_TOKEN)


@app.get("/api/telegram/phone-app")
def tg_phone_app(request: Request):
    # Only the paired phone app (it holds the phone token) may read the app id.
    if not _phone_token_ok(request):
        raise HTTPException(403, "Only the paired phone app can ask for this.")
    try:
        return _tg().phone_app()
    except Exception as e:  # noqa: BLE001
        _tg_err(e)


@app.post("/api/telegram/accept-login")
async def tg_accept_login(request: Request):
    import anyio
    if not _phone_token_ok(request):
        raise HTTPException(403, "Only the paired phone app can ask for this.")
    d = await request.json()
    token = str(d.get("token", ""))
    if not re.fullmatch(r"[A-Za-z0-9_\-+/=]{20,400}", token):
        raise HTTPException(400, "Bad login token.")
    try:
        return await anyio.to_thread.run_sync(lambda: _tg().accept_login(token))
    except Exception as e:  # noqa: BLE001
        _tg_err(e)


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
# ------------------------------------------------------------ study notes from any source
import sources  # noqa: E402

source_jobs = sources.Sources(transcriber, downloads,
                              lambda: Path(config.load_settings()["download_dir"]) / "Uploads")
_study_index: dict[str, tuple[float, dict]] = {}


def _study_row(p: Path) -> dict | None:
    mt = p.stat().st_mtime
    hit = _study_index.get(p.name)
    if hit and hit[0] == mt:
        return hit[1]
    try:
        d = __import__("json").loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    row = {"video_id": d.get("video_id"), "title": d.get("title") or d.get("ai_title") or "", "topic": d.get("ai_title") or "", "series": d.get("series") or "",
           "lesson": d.get("lesson"), "channel": d.get("channel") or "", "source": d.get("source") or "",
           "made": d.get("made"), "ui": d.get("ui") or "ar", "summary": (d.get("summary") or "")[:220],
           "sections": len(d.get("sections") or []), "evidence": len(d.get("evidence") or []),
           "duration": d.get("duration"), "link": d.get("link") or "", "status": "done"}
    _study_index[p.name] = (mt, row)
    return row


@app.get("/api/study")
def study_list_zipped(request: Request):
    return _zipped(request, json.dumps(study_list(), ensure_ascii=False).encode("utf-8"), "application/json")


def study_list():
    """Every study document, plus the ones still being made (newest first)."""
    rows = {}
    for p in study.STUDY_DIR.glob("*.json"):
        if p.name.startswith("_"):
            continue
        r = _study_row(p)
        if r and r["video_id"]:
            rows[r["video_id"]] = r
    pending = []
    if study.queue:
        with study.queue.lock:
            pending = [(v, dict(i)) for v, i in study.queue.items.items() if i["status"] != "done"]
    tjobs = {j["video_id"]: j for j in transcriber.list() if j["status"] in ("queued", "running", "error", "paused")}
    checks = {j["video_id"]: j for j in transcriber.list() if j.get("check") in ("waiting", "running")}
    for vid, it in pending:
        if vid in rows and it["status"] != "working":
            continue
        m = it.get("meta") or {}
        tj = tjobs.get(vid)
        if it["status"] == "error":
            status = "error"
        elif it["status"] in ("paused", "stopped"):
            status = it["status"]
        elif tj and tj["status"] == "paused":
            status = "paused"
        elif it["status"] == "working":
            status = "notes"
        elif tj and tj["status"] == "running":
            status = "listening"
        elif tj and tj["status"] == "error":
            status = "error"
        elif load_cached(vid):
            status = "notes"
        else:
            status = "queued"
        rows[vid] = {**rows.get(vid, {}), "video_id": vid, "title": m.get("title") or rows.get(vid, {}).get("title", ""),
                     "series": m.get("series") or "", "lesson": m.get("lesson"), "channel": m.get("channel") or "",
                     "source": m.get("source") or "", "made": it.get("since"), "status": status,
                     "error": it.get("error") if status == "error" else ((tj or {}).get("error") if status == "error" else None),
                     "progress": (tj or {}).get("progress"),
                     "stage": (tj or {}).get("stage") if status == "listening" else None,
                     "note": (tj or {}).get("note") if status == "listening" else None}
    for vid, cj in checks.items():  # notes are ready; the Arabic double check still runs
        if vid in rows:
            rows[vid]["check"] = cj["check"]
            rows[vid]["check_progress"] = cj.get("check_progress")
            rows[vid]["check_note"] = cj.get("check_note")
    here = {j["video_id"] for j in downloads.list() if j.get("status") == "done" and j.get("filepath") and Path(j["filepath"]).exists()}
    getting = {j["video_id"]: j for j in _tg().list_jobs() if j.get("sound_only") and j["status"] in ("running", "paused", "error")} if "telegram_src" in sys.modules else {}
    for vid, r in rows.items():         # a Telegram sound that was cleaned: the list offers to get it again
        if r.get("status") == "done" and vid.startswith("tg-") and vid not in here:
            rows[vid] = {**r, "no_sound": True, **({} if vid not in getting else {"sound_error": getting[vid]["error"] or "?"} if getting[vid]["status"] == "error" else {"getting": getting[vid]["progress"]})}
    out = sorted(rows.values(), key=lambda r: -(r.get("made") or 0))
    return {"items": out, "jobs": [j for j in source_jobs.list() if time.time() - j["created"] < 6 * 3600]}


@app.post("/api/study/source")
async def study_source(request: Request):
    """A link of any kind: YouTube video/playlist/channel, a web page, a PDF/EPUB link, a podcast page."""
    d = await request.json()
    body_or_400(d, "url")
    try:
        return source_jobs.from_link(d["url"], language=d.get("language") or "auto")
    except sources.SourceError as e:
        raise HTTPException(400, str(e))


@app.post("/api/study/files")
async def study_files(request: Request):
    """Files as JSON {files:[{name, data(base64)}], title}: pictures, PDF, EPUB, Word, text, audio/video."""
    import base64
    d = await request.json()
    files = []
    for f in d.get("files") or []:
        try:
            files.append((str(f.get("name") or "file"), base64.b64decode(f.get("data") or "")))
        except (ValueError, TypeError):
            raise HTTPException(400, "a file could not be read")
    if not files or not all(b for _, b in files):
        raise HTTPException(400, "missing files")
    try:
        return source_jobs.from_files(files, title=(d.get("title") or "").strip(), language=d.get("language") or "auto")
    except sources.SourceError as e:
        raise HTTPException(400, str(e))


@app.get("/api/study/jobs/{jid}")
def study_job(jid: str):
    j = source_jobs.get(jid)
    if not j:
        raise HTTPException(404, "unknown job")
    return j


@app.post("/api/study/add")
async def study_add(request: Request):
    """Make notes for something already here (an upload, a library video): waits for its transcript."""
    d = await request.json()
    body_or_400(d, "video_id")
    vid = d["video_id"]
    meta = {k: d.get(k) for k in ("title", "series", "lesson", "channel", "link", "date", "source")}
    if not load_cached(vid):
        local = downloads.find_file(vid)
        url = d.get("url") or (None if vid.startswith(("file-", "tg-")) else f"https://www.youtube.com/watch?v={vid}")
        if local or url:
            transcriber.submit(vid, url=url, file=local["filepath"] if local else None,
                               language=d.get("language") or "auto", title=meta.get("title") or "")
    study.queue.add(vid, meta, force=bool(d.get("remake")))
    return {"ok": True, "video_id": vid}


TEACH_KINDS = ("quran", "hadith", "ruling", "term", "benefit", "question", "point", "line")


def _teach_items(d: dict):
    """Everything in one note a student can teach, share or review, with where it is."""
    for e in d.get("evidence") or []:
        k = "quran" if e.get("type") == "quran" else "hadith" if e.get("type") in ("hadith", "athar") else "point"
        txt = (e.get("exact") if e.get("verified") else "") or e.get("said") or ""
        ref = f'{e.get("surah_name") or ""} {e.get("ayah_from") or ""}'.strip() if k == "quran" and e.get("verified") else (e.get("source") or "")
        yield k, txt, (e.get("point") or ""), ref, e.get("line_from")
    for r in d.get("rulings") or []:
        if isinstance(r, dict):
            yield "ruling", f'{r.get("issue", "")}: {r.get("ruling", "")}', r.get("evidence", ""), "", None
    for t in d.get("terms") or []:
        if isinstance(t, dict):
            yield "term", t.get("term", ""), t.get("meaning", ""), "", None
    for x in d.get("benefits") or []:
        yield "benefit", str(x), "", "", None
    for x in d.get("questions") or []:
        yield "question", str(x), "", "", None
    for x in d.get("key_points") or []:
        yield "point", str(x), "", "", None


@app.get("/api/study/find")
def study_find(q: str = "", kind: str = "", limit: int = 60):
    """Search every note: verses, hadith, rulings, terms, benefits, questions, key points
    and (with a query) the word-for-word lines. kind narrows to one of TEACH_KINDS."""
    from doubts import norm
    words = [norm(w) for w in q.split() if norm(w)]
    kinds = {kind} if kind in TEACH_KINDS else set(TEACH_KINDS)
    if not words and kinds == set(TEACH_KINDS):
        kinds.discard("line")
    hits, counts = [], {}
    for p in study.STUDY_DIR.glob("*.json"):
        if p.name.startswith("_"):
            continue
        try:
            d = __import__("json").loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        meta = {"video_id": d.get("video_id"), "title": d.get("title") or d.get("ai_title") or "", "series": d.get("series") or "",
                "lesson": d.get("lesson"), "made": d.get("made") or 0}
        items = list(_teach_items(d))
        if words:
            items += [("line", ln.get("text", ""), "", "", ln.get("n")) for ln in d.get("lines") or []]
        for k, txt, extra, ref, line in items:
            if not txt.strip():
                continue
            if words:
                hay = " ".join(norm(w) for w in f"{txt} {extra}".split())
                if not all(w in hay for w in words):
                    continue
            counts[k] = counts.get(k, 0) + 1
            if k in kinds:
                hits.append({**meta, "kind": k, "text": txt[:600], "extra": extra[:400], "ref": ref, "line": line})
    order = {k: i for i, k in enumerate(TEACH_KINDS)}
    hits.sort(key=lambda h: (order[h["kind"]], -h["made"], h.get("lesson") or 0))
    return {"hits": hits[:max(1, min(300, limit))], "total": len(hits), "counts": counts}


@app.post("/api/study/{video_id}/control")
async def study_control(video_id: str, request: Request):
    """One button set for any lesson: pause, resume, stop, or delete (notes, transcript,
    and with files=true also the audio/video file this app downloaded for it)."""
    d = await request.json()
    action = d.get("action")
    tjs = transcriber.for_video(video_id)
    tg = _tg()
    tgjs = [j for j in tg.list_jobs() if j.get("video_id") == video_id]
    if action == "pause":
        for j in tjs:
            transcriber.pause(j["id"])
        for j in tgjs:
            tg.pause(j["id"])
        study.queue.pause(video_id)
    elif action == "resume":
        for j in tjs:
            transcriber.resume(j["id"])
        for j in tgjs:
            tg.resume(j["id"])
        study.queue.resume(video_id)
    elif action == "stop":
        for j in tjs:
            transcriber.cancel(j["id"])
        for j in tgjs:
            tg.cancel(j["id"])
        study.queue.stop(video_id)
    elif action == "delete":
        removed = []
        try:
            __import__("backup").keep(study.path(video_id).stem)   # so it can be brought back
        except OSError as e:
            print(f"copy before delete: {e}", flush=True)
            raise HTTPException(507, "The lesson was not deleted: its 30-day copy could not be saved. Is the disk full?")
        for j in tgjs:
            tg.cancel(j["id"])
        transcriber.forget(video_id)
        study.queue.forget(video_id)
        for p in (study.path(video_id), cache_path(video_id)):
            if p.exists():
                p.unlink()
                removed.append(str(p))
        safe = re.sub(r"[^A-Za-z0-9_-]", "_", video_id)[:120]
        for p in config.AUDIO_CACHE.glob(f"{safe}.*"):
            p.unlink(missing_ok=True)
            removed.append(str(p))
        if d.get("files"):
            root = Path(config.load_settings()["download_dir"]).resolve()
            while True:
                f = downloads.find_file(video_id)
                if not f:
                    break
                fp = Path(f["filepath"]).resolve()
                if root in fp.parents:  # only files this app put in its own folder
                    fp.unlink(missing_ok=True)
                    removed.append(str(fp))
                downloads.remove(f["id"])
        _study_index.pop(study.path(video_id).name, None)
        return {"ok": True, "removed": removed}
    else:
        raise HTTPException(400, "unknown action")
    return {"ok": True}


@app.get("/api/study/series.html")
def study_series_page(series: str, request: Request):
    from fastapi.responses import HTMLResponse
    import study_page
    rows = [r for r in study_list()["items"] if (r.get("series") or "") == series]
    rows.sort(key=lambda r: (r.get("lesson") or 0, r.get("title") or ""))
    for r in rows:
        r["doc"] = study.load(r["video_id"]) if r.get("status") == "done" else None
    return HTMLResponse(study_page.render_series(series, rows[0].get("channel", "") if rows else "", rows,
                                                 token=request.query_params.get("token", "")))


@app.get("/api/fixes")
def fixes_stats():
    """Your word checks: how often a marked word was really wrong, per kind of mark, and what Fahm
    learned from you. The answer key for ordinary speech, where no mushaf can check the words."""
    import doubts
    f = config.TRANSCRIPT_CACHE / "_fixes.jsonl"
    rows = []
    try:
        for ln in f.read_text(encoding="utf-8").splitlines():
            try:
                rows.append(json.loads(ln))
            except ValueError:
                pass
    except OSError:
        pass
    kinds = {}
    for r in rows:
        for k in (r.get("why") or ["?"]):
            if k == "you":
                continue
            v = kinds.setdefault(k, {"checked": 0, "wrong": 0})
            v["checked"] += 1
            v["wrong"] += 0 if r.get("kept") else 1
    hist = doubts.history(f)
    learned_first = sum(1 for h in hist.values() if any(doubts.norm(p) for p, _ in h["picks"].items()))
    learned_clear = sum(1 for h in hist.values() if h["kept"] >= 2 and not h["picks"])
    wrong = sum(1 for r in rows if not r.get("kept"))
    return {"checked": len(rows), "wrong": wrong, "right": len(rows) - wrong, "kinds": kinds,
            "learned": {"first": learned_first, "clear": learned_clear},
            "recent": [{k: r.get(k) for k in ("video_id", "heard", "pick", "kept", "why", "at")} for r in rows[-12:][::-1]]}


@app.post("/api/pack/{pid}/rerender")
def pack_rerender(pid: str):
    """Look up the hadith gradings again and redraw a finished pack (no AI)."""
    if not re.fullmatch(r"[\w-]{1,60}", pid) or not (lesson_pack.PACK_DIR / pid / "pack.json").exists():
        raise HTTPException(404, "no pack")
    return lesson_pack.rerender(pid)


# ------------------------------------------------------------ learn: review, tests, ask, saved lines
@app.get("/api/learn/notes")
def learn_notes(request: Request, have: str = ""):
    """A small copy of every note (no word-for-word text): the app makes cards and tests from it."""
    import learn
    docs = learn.all_light()
    learn.warm()
    raw = json.dumps(docs, ensure_ascii=False, separators=(",", ":"))
    v = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]
    if have == v:                       # the phone has exactly these: 2 MB less to send, read and save
        return {"same": True, "v": v}
    return _zipped(request, f'{{"v":"{v}","docs":{raw}}}'.encode("utf-8"), "application/json")


@app.get("/api/learn/passages")
def learn_passages(q: str, ids: str = "", k: int = 14):
    import learn
    return {"hits": learn.passages(q, {x for x in ids.split(",") if x} or None, max(1, min(40, k)))}


@app.get("/api/learn/progress")
def learn_progress():
    import learn
    return learn.load_review()


@app.post("/api/learn/progress")
async def learn_progress_save(request: Request):
    import learn
    d = await request.json()
    if not isinstance(d, dict):
        raise HTTPException(400, "Bad progress.")
    return learn.save_review(d)


@app.post("/api/learn/say")
async def learn_say(request: Request):
    d = await request.json()
    text = str(d.get("text") or "").strip()
    if not text or len(text) > 4000:
        return JSONResponse({"error": "Send 1 to 4000 letters."}, status_code=400)
    try:
        import anyio
        import speak
        wav = await anyio.to_thread.run_sync(lambda: speak.say(text, float(d.get("rate") or 1)))
    except Exception as e:  # no piper in the cloud install, or no internet for the first fetch
        return JSONResponse({"error": f"The voice is not ready: {type(e).__name__}"}, status_code=503)
    return Response(wav, media_type="audio/wav")


@app.post("/api/learn/mark")
async def learn_mark(request: Request):
    import learn
    d = await request.json()
    try:
        return learn.mark(str(d["id"])[:120], int(d["line"]), str(d.get("text") or ""), str(d.get("title") or ""), bool(d.get("off")))
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "Bad line.")


_fix_lock = transcribe.fix_lock  # the double check writes the same file


@app.post("/api/transcript/{video_id}/fix")
async def transcript_fix(video_id: str, request: Request):
    """A student picked the right word for a marked word on the study page. The transcript and the
    notes change, the mark goes, and the pick is logged in transcripts/_fixes.jsonl: a growing
    answer key for ordinary speech, where no mushaf can check the words."""
    import doubts
    d = await request.json()
    try:
        line, i = int(d["line"]), int(d["i"])
        heard, pick = str(d["heard"])[:80], str(d["pick"])[:120]
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "Bad fix.")
    with _fix_lock:
        tr = load_cached(video_id)
        if not tr:
            raise HTTPException(404, "No transcript.")
        segs = [x for x in (tr.get("segments") or []) if str(x.get("text", "")).strip()]
        if not 1 <= line <= len(segs):
            raise HTTPException(409, "The transcript changed. Reload the page.")
        seg = segs[line - 1]
        mark = doubts.apply_fix(seg, i, heard, pick)
        if mark is None:
            raise HTTPException(409, "The transcript changed. Reload the page.")
        cache_path(video_id).write_text(json.dumps(tr, ensure_ascii=False), encoding="utf-8")
        doc = study.load(video_id)
        if doc:
            for ln in doc.get("lines") or []:
                if ln.get("n") == line:
                    toks = str(ln.get("text", "")).split(" ")
                    if i < len(toks) and doubts.norm(toks[i]) == doubts.norm(heard):
                        toks[i:i + 1] = [] if pick.strip() in ("(—)", "—") else pick.split()
                        ln["text"] = " ".join(toks)
                        study.path(video_id).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
                    break
        rec = {"video_id": video_id, "line": line, "i": i, "heard": heard, "pick": pick,
               "kept": doubts.norm(pick) == doubts.norm(heard), "alts": mark.get("alts") or [],
               "why": mark.get("why") or [], "ref": mark.get("ref"), "at": time.time()}
        with open(config.TRANSCRIPT_CACHE / "_fixes.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return {"ok": True, "text": seg["text"], "left": sum(len(x.get("doubt") or []) for x in segs)}


def _place(video_id: str) -> dict | None:
    import learn
    return learn.load_review()["places"].get(video_id)


@app.post("/api/learn/place")
async def learn_place(request: Request):
    import learn
    try:
        return learn.place(await request.json())
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "Bad place.")


@app.get("/api/backup")
def backup_status(request: Request):
    import backup
    return {**backup.status(), "can_open": config.HOST in LOCAL_HOSTS or _from_this_pc(request)}


@app.post("/api/backup/run")
def backup_run():
    import backup
    backup.run()
    return backup.status()


@app.post("/api/backup/restore")
def backup_restore(data: dict = Body(default={})):
    import backup
    return backup.restore(data.get("ids") or None)


PHONE_NOTES = config.DATA_DIR / "phone-notes"


@app.get("/api/backup/phone")
def phone_notes():
    """The notes the phone made alone and sent here for safety: id -> when they were made."""
    out = {}
    for f in PHONE_NOTES.glob("*.json"):
        try:
            out[f.stem] = json.loads(f.read_text(encoding="utf-8"))["row"]
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return {"notes": out, "gone": _phone_gone()}


def _phone_gone() -> dict:
    """id -> when you deleted it. The phone does not send it again."""
    try:
        return json.loads((PHONE_NOTES / "_gone.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


@app.post("/api/backup/phone/{note_id}/delete")
def phone_note_delete(note_id: str):
    if not re.fullmatch(r"[A-Za-z0-9][\w.-]{0,119}", note_id):
        raise HTTPException(400, "Bad note.")
    import backup
    backup.keep(note_id)              # 30 days in the deleted folder
    PHONE_NOTES.mkdir(exist_ok=True)
    (PHONE_NOTES / f"{note_id}.json").unlink(missing_ok=True)
    tmp = PHONE_NOTES / "_gone.tmp"
    tmp.write_text(json.dumps({**_phone_gone(), note_id: time.time() * 1000}), encoding="utf-8")
    tmp.replace(PHONE_NOTES / "_gone.json")
    return {"ok": True}


@app.get("/api/backup/phone/{note_id}")
def phone_note(note_id: str):
    f = PHONE_NOTES / f"{note_id}.json"
    if not re.fullmatch(r"[\w.-]{1,120}", note_id) or not f.is_file():
        raise HTTPException(404, "This note is not in the backup.")
    return FileResponse(f, media_type="application/json")


@app.post("/api/backup/phone/{note_id}")
async def phone_note_save(note_id: str, request: Request):
    raw = await request.body()
    if not re.fullmatch(r"[A-Za-z0-9][\w.-]{0,119}", note_id) or len(raw) > 40_000_000:
        raise HTTPException(400, "Bad note.")
    try:
        ok = isinstance(json.loads(raw)["row"], dict)
    except (ValueError, KeyError, TypeError):
        ok = False
    if not ok:
        raise HTTPException(400, "Bad note.")
    PHONE_NOTES.mkdir(exist_ok=True)
    tmp = PHONE_NOTES / f"{note_id}.tmp"
    tmp.write_bytes(raw)
    tmp.replace(PHONE_NOTES / f"{note_id}.json")
    return {"ok": True}


@app.get("/api/study/{video_id}.html")
def study_html(video_id: str, request: Request):
    import study_page
    doc = study.load(video_id)
    if not doc:
        raise HTTPException(404, "These notes are not made yet.")
    copy = "copy" in request.query_params   # a page the phone keeps: no key in it, and no sound (that stays here)
    if not copy and not doc.get("recap") and (doc.get("ui") or "ar") == "ar":
        study.recap_later(video_id)   # older notes: the recap is made in the background
    token = "" if copy else request.query_params.get("token", "")
    media = ""
    if not copy and downloads.find_file(video_id):
        media = f"/api/media/video/{video_id}" + (f"?token={token}" if token else "")
    tr = load_cached(video_id) or {}
    segs = [x for x in (tr.get("segments") or []) if str(x.get("text", "")).strip()]
    import doubts
    hist = doubts.history()
    if hist:  # your earlier picks, on older lessons too (the file is not changed)
        doubts.learn(segs, hist)
    if any(x.get("doubt") for x in segs):
        import learn
        doubts.rank(segs, learn.lesson_words())
    doubt = {i + 1: x["doubt"] for i, x in enumerate(segs) if x.get("doubt")}
    page = study_page.render(doc, token=token, media_url=media, doubts=doubt, checked=tr.get("checked"),
                             place=None if copy else _place(video_id))
    return _zipped(request, page.encode("utf-8"), "text/html; charset=utf-8")


@app.get("/api/study/{video_id}")
def study_json(video_id: str):
    doc = study.load(video_id)
    if not doc:
        st = study.queue.state(video_id)
        raise HTTPException(404, (st or {}).get("error") or "These notes are not made yet.")
    if not doc.get("recap") and (doc.get("ui") or "ar") == "ar":
        study.recap_later(video_id)
    return doc


@app.post("/api/study/{video_id}/remake")
def study_remake(video_id: str):
    old = study.load(video_id) or (study.queue.state(video_id) or {}).get("meta") or {}
    meta = {k: old.get(k) for k in ("title", "series", "lesson", "channel", "link", "date", "source")}
    if not load_cached(video_id):  # the listening failed: listen again first
        local = downloads.find_file(video_id)
        url = old.get("link") or (None if video_id.startswith(("file-", "tg-", "web-", "book-", "doc-", "pics-")) else f"https://www.youtube.com/watch?v={video_id}")
        if local or url:
            transcriber.submit(video_id, url=url, file=local["filepath"] if local else None, title=meta.get("title") or "")
    study.queue.add(video_id, meta, force=True)
    return {"ok": True}


# ------------------------------------------------------------ lesson pack (deck + guidebook PDF/Word + report)
import lesson_pack  # noqa: E402

packs = lesson_pack.start(source_jobs.get) if os.environ.get("PS_NO_QUEUE") != "1" else None
PACK_FILES = re.compile(r"[^/\\]{1,200}\.(html|pdf|docx|jpg|json)")


def _matn_text(d: dict) -> str:
    """The printed matn: pasted text, or a PDF / text file (base64)."""
    import base64
    if d.get("matn_text"):
        return str(d["matn_text"])[:60000]
    f = d.get("matn_file") or {}
    if not f.get("data"):
        return ""
    raw = base64.b64decode(f["data"])
    if str(f.get("name", "")).lower().endswith(".pdf"):
        import pymupdf
        with pymupdf.open(stream=raw, filetype="pdf") as doc:
            return "\n".join(p.get_text() for p in doc)[:60000]
    return raw.decode("utf-8", "ignore")[:60000]


@app.post("/api/pack/make")
async def pack_make(request: Request):
    """One lesson -> deck + guidebook. Give {video_id} (a lesson here), {url} (any link) or
    {files:[{name,data}]}; optional lesson, title, matn_text / matn_file (the printed matn)."""
    import base64
    d = await request.json()
    src = {"title": (d.get("title") or "").strip(), "lesson": d.get("lesson") or None}
    try:
        src["matn_text"] = _matn_text(d)
    except Exception:  # noqa: BLE001
        raise HTTPException(400, "The matn file could not be read.")
    if d.get("video_id"):
        src["video_id"] = str(d["video_id"])
        if not lesson_pack._transcript(src["video_id"]):
            study.queue.add(src["video_id"], {"title": src["title"]})
    elif d.get("url"):
        try:
            j = source_jobs.from_link(d["url"], language=d.get("language") or "auto")
        except sources.SourceError as e:
            raise HTTPException(400, str(e))
        if j.get("telegram"):
            raise HTTPException(400, "Open the Telegram lesson in the app, then press Lesson pack on it.")
        src["source_job"] = j["id"]
    elif d.get("files"):
        try:
            files = [(str(f.get("name") or "file"), base64.b64decode(f.get("data") or "")) for f in d["files"]]
            j = source_jobs.from_files(files, title=src["title"], language=d.get("language") or "auto")
        except (ValueError, TypeError, sources.SourceError) as e:
            raise HTTPException(400, f"The file could not be read: {e}")
        src["source_job"] = j["id"]
    else:
        raise HTTPException(400, "Paste a link or choose a lesson.")
    return packs.add(src)


@app.post("/api/hadith/checked")
async def hadith_checked(request: Request):
    """The teacher graded a hadith as fine: {text, source}. Later packs stop flagging it."""
    d = await request.json()
    try:
        return lesson_pack.mark_hadith_checked(str(d.get("text") or ""), str(d.get("source") or ""))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/packs")
def pack_list():
    return {"items": packs.list()}


@app.get("/api/pack/{pid}")
def pack_get(pid: str):
    j = packs.get(pid)
    if not j:
        raise HTTPException(404, "unknown pack")
    return j


@app.post("/api/pack/{pid}/stop")
def pack_stop(pid: str):
    packs.stop(pid)
    return {"ok": True}


@app.post("/api/pack/{pid}/teach")
def pack_teach(pid: str):
    """The teaching guide for a pack that was made before this feature."""
    j = packs.teach(pid)
    if not j:
        raise HTTPException(404, "This pack is not ready yet.")
    return j


@app.delete("/api/pack/{pid}")
def pack_delete(pid: str):
    if not re.fullmatch(r"[a-z0-9\-]{4,40}", pid):
        raise HTTPException(400, "bad id")
    packs.delete(pid)
    return {"ok": True}


@app.get("/api/pack/{pid}/file/{name}")
def pack_file(pid: str, name: str, download: int = 0):
    if not re.fullmatch(r"[a-z0-9\-]{4,40}", pid) or not PACK_FILES.fullmatch(name):
        raise HTTPException(400, "bad name")
    f = (lesson_pack.PACK_DIR / pid / name).resolve()
    if lesson_pack.PACK_DIR.resolve() not in f.parents or not f.exists():
        raise HTTPException(404, "no such file")
    kind = {"deck": "slides", "report": "report"}.get(f.stem) or ("teach" if f.stem.startswith("تدريس-") else "") or ("guide" if f.suffix in (".pdf", ".docx") else "")
    shown = _pack_name(pid, kind, f.suffix[1:]) if kind else name
    return FileResponse(f, filename=shown, content_disposition_type="attachment" if download else "inline")


def _pack_name(pid: str, kind: str, ext: str) -> str:
    """The name of the lesson the pack was made from, so two guidebooks never look the same."""
    import aitext
    j = (packs.get(pid) if packs else None) or {}
    r, src = j.get("result") or {}, j.get("src") or {}
    doc = (study.load(src["video_id"]) if src.get("video_id") else None) or {}
    return aitext.file_name({"series": doc.get("series") or (r.get("title") if r.get("lesson") else ""), "lesson": r.get("lesson") or doc.get("lesson"),
                             "topic": doc.get("ai_title"), "title": doc.get("title") or src.get("title") or r.get("title")}, kind, ext)


# ------------------------------------------------------------ تصوير المسائل (one question of the Sharia, from the books)
import masala  # noqa: E402

masail = masala.Jobs() if os.environ.get("PS_NO_QUEUE") != "1" or os.environ.get("PS_MASAIL") == "1" else None


@app.get("/api/masail")
def masala_list():
    return {"items": masala.listing(), "jobs": masail.list() if masail else []}


@app.post("/api/masail")
async def masala_make(request: Request):
    """{text}: a new مسألة. {text, id}: a question about a saved one."""
    d = await request.json()
    try:
        return masail.add(str(d.get("text") or ""), str(d.get("id") or ""))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/masail/take")
async def masala_take(request: Request):
    try:
        return masala.take(await request.json())
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        raise HTTPException(400, f"This مسألة could not be read: {e}")


@app.post("/api/masail/job/{jid}/stop")
def masala_stop(jid: str):
    if masail:
        masail.stop(jid)
    return {"ok": True}


@app.get("/api/masail/{mid}")
def masala_get(mid: str):
    m = masala.load(mid)
    if not m:
        raise HTTPException(404, "unknown مسألة")
    return m


@app.delete("/api/masail/{mid}")
def masala_delete(mid: str):
    try:
        masala.delete(mid)
    except KeyError:
        raise HTTPException(400, "bad id")
    return {"ok": True}


# ------------------------------------------------------------ follow (new uploads of a channel or playlist)
import follow  # noqa: E402


def _follow_new(kind: str, f: dict, items: list[dict], ctx):
    """New uploads found: send them on like lessons added by hand (download, listen, notes)."""
    if kind == "telegram":
        t = _tg()
        ch = ctx["channel"]
        for it in items:
            study.queue.add(t.video_id(ch["id"], it["msg_id"]), {
                "title": it.get("title"), "series": it.get("series"), "lesson": it.get("lesson"),
                "channel": ch.get("title"), "link": it.get("link"), "date": it.get("date"), "source": "telegram"})
        todo = [it for it in items if not load_cached(t.video_id(ch["id"], it["msg_id"]))]
        if todo:
            t.submit(ch, todo, "ar", transcriber, downloads)
    else:
        for it in items:
            try:
                source_jobs.from_link(it["url"])
            except sources.SourceError:
                continue


follows = follow.Follows(_follow_new, lambda: _tg()) if os.environ.get("PS_NO_QUEUE") != "1" else None


@app.get("/api/phone/seen")
def phone_seen(request: Request):
    """When the phone app last reached this PC, and each time it came back after a gap."""
    if not _from_this_pc(request):
        raise HTTPException(403, "only from this PC")
    return {"last": _phone["last"], "ip": _phone["ip"], "returns": _phone["returns"], "gap_s": PHONE_GAP}


@app.get("/api/follow")
def follow_list():
    return {"items": follows.list(), "every": list(follow.EVERY)}


@app.post("/api/follow")
async def follow_add(request: Request):
    """Follow a Telegram channel or a YouTube channel / playlist: {link, every_h, backfill}."""
    d = await request.json()
    try:
        return follows.add(str(d.get("link") or ""), int(d.get("every_h") or 6), bool(d.get("backfill")))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/follow/{fid}/check")
def follow_check(fid: str):
    r = follows.check(fid)
    if not r:
        raise HTTPException(404, "unknown source")
    return r


@app.post("/api/follow/{fid}")
async def follow_update(fid: str, request: Request):
    d = await request.json()
    try:
        return follows.update(fid, d.get("every_h"), d.get("paused"))
    except KeyError:
        raise HTTPException(404, "unknown source")


@app.delete("/api/follow/{fid}")
def follow_remove(fid: str):
    follows.remove(fid)
    return {"ok": True}


# ------------------------------------------------------------ AI router (which AI + model for each job)
import ai_router  # noqa: E402


@app.get("/api/ai/router")
def ai_router_view():
    """Every key slot with its numbers, and the order used for each job (keys are never sent)."""
    st = ai_router.stats()
    now = time.time()
    tasks = []
    for tid, t in ai_router.TASKS.items():
        order = ai_router.ranked(tid, llm.keys_for, llm.gemini_keys)
        tasks.append({"id": tid, "label": t["label"], "order": [
            {"slot": s["slot"], "model_id": s["id"], "provider": s["provider"], "model": s["model"],
             "score": s["score"], "why": s["why"]} for s in order]})
    slots = []
    for s in ai_router.slots(llm.keys_for, llm.gemini_keys):
        m = st.get(s["slot"]) or {}
        cool = llm.COOLDOWN.get(s["slot"], 0)
        slots.append({"slot": s["slot"], "provider": s["provider"], "provider_name": ai_router.PROVIDER_NAME.get(s["provider"], s["provider"]),
                      "model": s["model"], "key_no": s["key_no"], "keys": s["keys"], "q_ar": s["q_ar"], "q": s["q"],
                      "speed": s["speed"], "cost": s["cost"], "vision": s["vision"],
                      "calls": m.get("calls", 0), "ok": m.get("ok", 0), "fail": m.get("fail", 0), "ms": m.get("ms", 0),
                      "tokens": m.get("tokens", 0), "last": m.get("last", 0), "last_error": m.get("last_error", ""),
                      "cooling": int(cool - now) if cool > now else 0, "tasks": m.get("tasks", {})})
    return {"mode": ai_router.mode(), "tasks": tasks, "slots": slots,
            "backend": config.load_settings().get("ai_backend", "auto"),
            "claude_plan": llm.claude_sub_status()}


@app.post("/api/ai/claude-plan/check")
def ai_claude_plan_check():
    """Look again whether Claude Code is signed in with the owner's plan (after /login)."""
    return llm.claude_sub_status(refresh=True)


@app.post("/api/ai/router")
async def ai_router_save(request: Request):
    """{mode: auto|manual, order: {task: [slot, ...]}}"""
    d = await request.json()
    ai_router.save(d.get("mode"), d.get("order"))
    return ai_router_view()


@app.post("/api/ai/test/{slot}")
def ai_test(slot: str):
    """One tiny call to one slot: does this key + model answer?"""
    s = next((x for x in ai_router.slots(llm.keys_for, llm.gemini_keys) if x["slot"] == slot), None)
    if not s:
        raise HTTPException(404, "unknown slot")
    fn = llm._caller(s)
    t0 = time.time()
    try:
        txt = fn({"messages": [{"role": "user", "content": "Reply with the single word: ok"}], "max_tokens": 16, "temperature": 0})
        ms = int((time.time() - t0) * 1000)
        ai_router.record(slot, "test", bool((txt or "").strip()), ms, "" if (txt or "").strip() else "empty")
        return {"ok": bool((txt or "").strip()), "ms": ms}
    except llm.ProviderError as e:
        ai_router.record(slot, "test", False, int((time.time() - t0) * 1000), e.kind)
        if e.kind in llm._DEAD_FOR:
            llm.COOLDOWN[slot] = time.time() + llm._DEAD_FOR[e.kind]
        return {"ok": False, "error": e.kind, "status": e.status}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": type(e).__name__}


@app.post("/api/study/{video_id}/research")
def study_research(video_id: str):
    """Look up (again) ijma, the majority view and benefits in classical books for this lesson."""
    if not study.load(video_id):
        raise HTTPException(404, "These notes are not made yet.")
    res = study.add_research(video_id, force=True)
    if res is None:
        raise HTTPException(503, "The library could not be reached. Try again later.")
    return res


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
def spa(path: str, request: Request):
    if path.startswith("api/"):
        raise HTTPException(404, "unknown api route")
    if not DIST:
        return JSONResponse({"ok": True, "message": "Engine is running. Build the web app (npm run build) to see the UI here."})
    f = (DIST / path).resolve()
    if path and f.is_file() and DIST.resolve() in f.parents:
        if not path.startswith("assets/"):
            return FileResponse(f)
        # a built file has its version in its name: the phone never asks for it twice
        keep = {"Cache-Control": "public, max-age=31536000, immutable"}
        if f.suffix not in (".js", ".css"):
            return FileResponse(f, headers=keep)
        return _zipped(request, f.read_bytes(), "text/css" if f.suffix == ".css" else "text/javascript", keep)
    if path.startswith("assets/"):      # a file of an older version: say so, never send the page in its place
        raise HTTPException(404, "old file")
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
            print(f"  Phone (same Wi-Fi): http://{ip}:{config.PORT}/  (secret link: Settings > Phone)", flush=True)
    idle_stop.start(_busy, ACCESS_TOKEN)
    if not ACCESS_TOKEN and os.environ.get("PS_NO_BACKUP") != "1":   # not on a cloud engine or a test copy
        __import__("storage").start(downloads, _tg, _busy)
    uvicorn.run(app, host=config.HOST, port=config.PORT, log_level="warning")


if __name__ == "__main__":
    main()
