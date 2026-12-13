"""Download manager: a queue of yt-dlp jobs with live progress.

Like IDM / JDownloader, but for video sites:
- several videos download at the same time (max_parallel_downloads)
- each video downloads in many parallel pieces (fragments_per_download)
- pause keeps the partial file, resume continues from where it stopped
- a playlist link becomes one job per video, in its own folder
- the queue survives an engine restart (unfinished jobs come back paused)
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable

import yt_dlp

from config import ARIA2C, DATA_DIR, load_settings
from media import base_opts, extract

JOBS_FILE = DATA_DIR / "downloads.json"

QUALITIES = {"best", "2160", "1440", "1080", "720", "480", "360"}
AUDIO_FORMATS = {"mp3", "m4a", "opus", "wav"}


class Cancelled(Exception):
    pass


def safe_folder(name: str) -> str:
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name or "").strip(" .")
    return name[:80] or "Downloads"


def build_format(kind: str, quality: str) -> dict:
    """yt-dlp options for the wanted output."""
    if kind == "audio":
        codec = quality if quality in AUDIO_FORMATS else "mp3"
        pp = {"key": "FFmpegExtractAudio", "preferredcodec": codec}
        if codec == "mp3":
            pp["preferredquality"] = "0"  # best VBR
        return {
            "format": "bestaudio/best",
            "postprocessors": [pp, {"key": "FFmpegMetadata"}, {"key": "EmbedThumbnail"}],
            "writethumbnail": True,
        }
    q = quality if quality in QUALITIES else "1080"
    height = "" if q == "best" else f"[height<={q}]"
    return {
        # Best video + best audio up to the chosen height. Prefer H.264/AAC so
        # the file plays everywhere; fall back to VP9/AV1 when that is all
        # there is (4K usually is).
        "format": f"bv*{height}+ba/b{height}/bv*+ba/b",
        "format_sort": ([f"res:{q}"] if q != "best" else []) + ["vcodec:avc1", "acodec:m4a"],
        "merge_output_format": "mp4",
        "postprocessors": [{"key": "FFmpegMetadata"}],
    }


class DownloadManager:
    def __init__(self, on_done: Callable[[dict], None] | None = None):
        self.jobs: dict[str, dict] = {}
        self.order: list[str] = []
        self.lock = threading.RLock()
        self.cancel_flags: dict[str, str] = {}  # id -> "pause" | "cancel"
        self.running: set[str] = set()         # ids with a live yt-dlp thread
        self.resume_pending: set[str] = set()  # resumed while the old thread was still stopping
        self.on_done = on_done
        self.pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="dl")
        self.slots = threading.Semaphore(load_settings()["max_parallel_downloads"])
        self._slot_count = load_settings()["max_parallel_downloads"]
        self._dirty = False
        self._load()
        threading.Thread(target=self._saver, daemon=True).start()

    # ------------------------------------------------------------ persistence
    def _load(self):
        try:
            saved = json.loads(JOBS_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for j in saved:
            if j.get("status") in ("queued", "downloading", "processing", "starting"):
                j["status"] = "paused"
                j["speed"] = None
                j["eta"] = None
            self.jobs[j["id"]] = j
            self.order.append(j["id"])

    def _saver(self):
        while True:
            time.sleep(2)
            if self._dirty:
                self._dirty = False
                with self.lock:
                    data = [dict(self.jobs[i]) for i in self.order if i in self.jobs]
                try:
                    tmp = JOBS_FILE.with_suffix(".tmp")
                    tmp.write_text(json.dumps(data), encoding="utf-8")
                    tmp.replace(JOBS_FILE)
                except Exception:
                    self._dirty = True

    def _update(self, jid: str, **fields):
        with self.lock:
            if jid in self.jobs:
                self.jobs[jid].update(fields)
                self._dirty = True

    # ------------------------------------------------------------ public API
    def register_file(self, video_id: str, filepath: str, title: str, kind: str = "video") -> dict:
        """Record a file the user uploaded as a finished job, so the player,
        clips and 'Save to this device' find it like any download."""
        jid = uuid.uuid4().hex[:12]
        p = Path(filepath)
        job = {
            "id": jid, "batch": "upload", "url": "", "video_id": video_id, "title": title,
            "thumbnail": None, "kind": kind, "quality": "", "subs": False, "transcribe": False,
            "folder": None, "status": "done", "progress": 1.0, "downloaded": p.stat().st_size,
            "total": p.stat().st_size, "speed": None, "eta": None, "filepath": str(p),
            "filename": p.name, "error": None, "created": time.time(), "source": "upload",
        }
        with self.lock:
            self.jobs[jid] = job
            self.order.append(jid)
            self._dirty = True
        return dict(job)

    def list(self) -> list[dict]:
        with self.lock:
            return [dict(self.jobs[i]) for i in self.order if i in self.jobs]

    def get(self, jid: str) -> dict | None:
        with self.lock:
            j = self.jobs.get(jid)
            return dict(j) if j else None

    def find_file(self, video_id: str, kind: str | None = None) -> dict | None:
        """Latest finished job for a video whose file still exists."""
        with self.lock:
            for jid in reversed(self.order):
                j = self.jobs.get(jid)
                if (j and j.get("video_id") == video_id and j.get("status") == "done"
                        and (kind is None or j.get("kind") == kind)
                        and j.get("filepath") and Path(j["filepath"]).exists()):
                    return dict(j)
        return None

    def add(self, urls: list[str], kind: str = "video", quality: str = "1080",
            subs: bool = False, transcribe: bool = False, folder: str | None = None) -> dict:
        """Queue links. Playlist links are expanded in the background."""
        batch = uuid.uuid4().hex[:8]
        created = []
        for url in urls:
            url = url.strip()
            if not url:
                continue
            jid = uuid.uuid4().hex[:12]
            job = {
                "id": jid, "batch": batch, "url": url, "video_id": None, "title": url,
                "thumbnail": None, "kind": kind, "quality": quality, "subs": subs,
                "transcribe": transcribe, "folder": folder, "status": "starting",
                "progress": 0.0, "downloaded": 0, "total": None, "speed": None, "eta": None,
                "filepath": None, "error": None, "created": time.time(), "playlist": None,
            }
            with self.lock:
                self.jobs[jid] = job
                self.order.append(jid)
                self._dirty = True
            created.append(jid)
            # Own thread: the pool's threads may all be waiting for a download slot.
            threading.Thread(target=self._expand_and_queue, args=(jid,), daemon=True).start()
        return {"batch": batch, "jobs": created}

    def pause(self, jid: str):
        j = self.get(jid)
        if not j:
            return
        if j["status"] in ("downloading", "processing", "starting"):
            self.cancel_flags[jid] = "pause"
        if j["status"] in ("queued", "downloading", "starting"):
            self._update(jid, status="paused", speed=None, eta=None)

    def resume(self, jid: str):
        j = self.get(jid)
        if j and j["status"] in ("paused", "error", "canceled"):
            self.cancel_flags.pop(jid, None)
            if not j.get("video_id"):  # never got past reading the link
                self._update(jid, status="starting", error=None)
                threading.Thread(target=self._expand_and_queue, args=(jid,), daemon=True).start()
                return
            self._update(jid, status="queued", error=None)
            with self.lock:
                if jid in self.running:  # old thread still winding down: restart when it ends
                    self.resume_pending.add(jid)
                    return
            self.pool.submit(self._run, jid)

    retry = resume

    def cancel(self, jid: str):
        j = self.get(jid)
        if not j:
            return
        self.cancel_flags[jid] = "cancel"
        if j["status"] not in ("done",):
            self._update(jid, status="canceled", speed=None, eta=None)

    def remove(self, jid: str):
        self.cancel(jid)
        with self.lock:
            self.jobs.pop(jid, None)
            if jid in self.order:
                self.order.remove(jid)
            self._dirty = True

    def clear_finished(self):
        with self.lock:
            for jid in list(self.order):
                if self.jobs.get(jid, {}).get("status") in ("done", "canceled"):
                    self.jobs.pop(jid, None)
                    self.order.remove(jid)
            self._dirty = True

    def pause_all(self):
        for j in self.list():
            if j["status"] in ("queued", "downloading", "starting"):
                self.pause(j["id"])

    def resume_all(self):
        for j in self.list():
            if j["status"] == "paused":
                self.resume(j["id"])

    # ------------------------------------------------------------ workers
    def _expand_and_queue(self, jid: str):
        """Turn a playlist job into one job per video."""
        job = self.get(jid)
        if not job:
            return
        try:
            info = extract(job["url"], flat=True)
        except Exception as e:
            self._update(jid, status="error", error=_short_error(e))
            return
        entries = info.get("entries")
        if entries is None:
            if self.get(jid) and self.get(jid)["status"] == "starting":
                self._update(jid, video_id=info.get("id"), title=info.get("title") or job["url"],
                             thumbnail=info.get("thumbnail"), total=info.get("filesize_approx"), status="queued")
                self.pool.submit(self._run, jid)
            return
        folder = job.get("folder") or safe_folder(info.get("title") or "Playlist")
        children = []
        for n, e in enumerate([e for e in entries if e and e.get("id")], start=1):
            cid = uuid.uuid4().hex[:12]
            url = e.get("url") if str(e.get("url", "")).startswith("http") else f"https://www.youtube.com/watch?v={e['id']}"
            thumbs = e.get("thumbnails") or []
            children.append({
                **job, "id": cid, "url": url, "video_id": e["id"], "title": e.get("title") or e["id"],
                "thumbnail": thumbs[-1]["url"] if thumbs else None, "folder": folder,
                "playlist": info.get("title"), "playlist_index": n, "status": "queued",
                "created": time.time(),
            })
        with self.lock:
            pos = self.order.index(jid) if jid in self.order else len(self.order)
            self.jobs.pop(jid, None)
            self.order[pos:pos + 1] = [c["id"] for c in children]
            for c in children:
                self.jobs[c["id"]] = c
            self._dirty = True
        for c in children:
            self.pool.submit(self._run, c["id"])

    def _resize_slots(self):
        want = load_settings()["max_parallel_downloads"]
        if want > self._slot_count:
            for _ in range(want - self._slot_count):
                self.slots.release()
            self._slot_count = want

    def _run(self, jid: str):
        self._resize_slots()
        with self.slots:
            with self.lock:
                j = self.jobs.get(jid)
                if not j or j["status"] != "queued" or jid in self.running:
                    return
                self.running.add(jid)
                j["status"] = "downloading"
                j["error"] = None
                self._dirty = True
                job = dict(j)
            self.cancel_flags.pop(jid, None)
            try:
                path = self._download(job)
                self._update(jid, status="done", progress=1.0, filepath=path, speed=None, eta=None,
                             finished=time.time())
                if self.on_done:
                    try:
                        self.on_done(self.get(jid))
                    except Exception:
                        pass
            except Cancelled as c:
                self._update(jid, status="paused" if str(c) == "pause" else "canceled", speed=None, eta=None)
            except Exception as e:
                flag = self.cancel_flags.get(jid)
                if flag:
                    self._update(jid, status="paused" if flag == "pause" else "canceled", speed=None, eta=None)
                else:
                    self._update(jid, status="error", error=_short_error(e), speed=None, eta=None)
            finally:
                with self.lock:
                    self.running.discard(jid)
                    again = jid in self.resume_pending
                    self.resume_pending.discard(jid)
                    if again and jid in self.jobs:
                        self.jobs[jid]["status"] = "queued"
                        self._dirty = True
                if again:
                    self.pool.submit(self._run, jid)

    def _download(self, job: dict) -> str:
        jid = job["id"]
        s = load_settings()
        out_dir = Path(s["download_dir"])
        if job.get("folder"):
            out_dir = out_dir / safe_folder(job["folder"])
        out_dir.mkdir(parents=True, exist_ok=True)
        prefix = f"{job['playlist_index']:03d} - " if job.get("playlist_index") else ""
        final = {"path": None}

        def hook(d):
            flag = self.cancel_flags.get(jid)
            if flag:
                raise Cancelled(flag)
            st = d.get("status")
            if st == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate")
                got = d.get("downloaded_bytes") or 0
                frac = (got / total) if total else (d.get("fragment_index", 0) / max(1, d.get("fragment_count") or 1))
                info = d.get("info_dict") or {}
                self._update(jid, progress=round(min(frac, 0.999), 4), downloaded=got, total=total,
                             speed=d.get("speed"), eta=d.get("eta"),
                             title=info.get("title") or job["title"],
                             video_id=info.get("id") or job.get("video_id"),
                             thumbnail=info.get("thumbnail") or job.get("thumbnail"))
            elif st == "finished":
                self._update(jid, status="processing", speed=None, eta=None)

        def pp_hook(d):
            if d.get("status") == "finished":
                fp = (d.get("info_dict") or {}).get("filepath")
                if fp:
                    final["path"] = fp

        opts = base_opts(
            skip_download=False,
            outtmpl=str(out_dir / f"{prefix}%(title).150B [%(id)s].%(ext)s"),
            concurrent_fragment_downloads=int(s["fragments_per_download"]),
            http_chunk_size=10 * 1024 * 1024,  # beats per-connection throttling
            continuedl=True,
            noplaylist=True,
            progress_hooks=[hook],
            postprocessor_hooks=[pp_hook],
            overwrites=False,
        )
        opts.update(build_format(job["kind"], job["quality"]))
        if ARIA2C and job["kind"] == "video":
            opts["external_downloader"] = {"http": ARIA2C}
            opts["external_downloader_args"] = {"aria2c": ["-x16", "-s16", "-k1M"]}
        if job.get("subs"):
            opts.update(writesubtitles=True, subtitleslangs=["ar", "en", "fr", "ar-orig", "en-orig", "fr-orig"],
                        writeautomaticsub=False)
            if job["kind"] == "video":
                opts["postprocessors"] = opts["postprocessors"] + [{"key": "FFmpegEmbedSubtitle", "already_have_subtitle": True}]
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(job["url"], download=True)
            path = final["path"]
            if not path:
                reqs = info.get("requested_downloads") or []
                path = (reqs[0].get("filepath") if reqs else None) or ydl.prepare_filename(info)
        self._update(jid, title=info.get("title") or job["title"], video_id=info.get("id"),
                     duration=info.get("duration"))
        return str(path)


def _short_error(e: Exception) -> str:
    msg = str(e)
    msg = re.sub(r"\x1b\[[0-9;]*m", "", msg)
    msg = msg.replace("ERROR: ", "")
    if "Sign in to confirm" in msg:
        return "YouTube asks to sign in for this video (age or bot check). Try again later."
    if "Private video" in msg:
        return "This video is private."
    if "Video unavailable" in msg:
        return "This video is not available."
    return msg[:300]
