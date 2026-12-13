"""Video outputs made from a downloaded file with ffmpeg.

- highlight reel: cut several time ranges and join them into one MP4
- subtitled video: burn a transcript (any language, incl. Arabic) into the picture
- subtitle files: SRT / VTT from transcript segments
"""
from __future__ import annotations

import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

from config import CLIPS_TMP, FFMPEG, load_settings

NO_WINDOW = 0x08000000 if hasattr(subprocess, "STARTUPINFO") else 0


def fmt_ts(sec: float, sep: str = ",") -> str:
    sec = max(0.0, float(sec))
    ms = int(round((sec - int(sec)) * 1000))
    s = int(sec)
    if ms == 1000:
        s, ms = s + 1, 0
    h, rem = divmod(s, 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def to_srt(segments: list[dict], offset: float = 0.0) -> str:
    out = []
    for i, s in enumerate(segments, 1):
        out.append(f"{i}\n{fmt_ts(s['start'] - offset)} --> {fmt_ts(s['end'] - offset)}\n{s['text']}\n")
    return "\n".join(out)


def to_vtt(segments: list[dict]) -> str:
    body = "\n".join(f"{fmt_ts(s['start'], '.')} --> {fmt_ts(s['end'], '.')}\n{s['text']}\n" for s in segments)
    return "WEBVTT\n\n" + body


def _ffmpeg(args: list[str]):
    if not FFMPEG:
        raise RuntimeError("ffmpeg is not installed")
    p = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args],
                       capture_output=True, text=True, creationflags=NO_WINDOW)
    if p.returncode != 0:
        raise RuntimeError((p.stderr or "ffmpeg failed").strip()[-400:])


def _sub_filter(srt: Path) -> str:
    # ffmpeg filter paths need escaping: C\:/path/to/file.srt
    p = str(srt).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
    style = "FontName=Arial,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,BorderStyle=3,Outline=1,Shadow=0,MarginV=28"
    return f"subtitles='{p}':force_style='{style}'"


def safe_name(s: str) -> str:
    return (re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", s or "clip").strip(" .") or "clip")[:90]


class ClipMaker:
    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.lock = threading.Lock()

    def get(self, jid: str) -> dict | None:
        with self.lock:
            j = self.jobs.get(jid)
            return dict(j) if j else None

    def _update(self, jid, **f):
        with self.lock:
            self.jobs[jid].update(f)

    def start(self, source: str, ranges: list[dict], title: str, segments: list[dict] | None = None,
              burn: bool = False) -> dict:
        """ranges: [{start, end, label?}] in seconds. Whole video when empty."""
        jid = uuid.uuid4().hex[:12]
        job = {"id": jid, "status": "running", "progress": 0.0, "output": None, "error": None,
               "title": title, "created": time.time()}
        with self.lock:
            self.jobs[jid] = job
        threading.Thread(target=self._run, args=(jid, source, ranges, title, segments or [], burn), daemon=True).start()
        return dict(job)

    def _run(self, jid, source, ranges, title, segments, burn):
        work = CLIPS_TMP / jid
        work.mkdir(parents=True, exist_ok=True)
        try:
            out_dir = Path(load_settings()["download_dir"]) / "Clips"
            out_dir.mkdir(parents=True, exist_ok=True)
            out = out_dir / f"{safe_name(title)} - {time.strftime('%Y%m%d-%H%M%S')}.mp4"
            if not ranges:
                ranges = [{"start": 0, "end": None}]
            parts = []
            for i, r in enumerate(ranges):
                start = float(r.get("start") or 0)
                end = r.get("end")
                part = work / f"part{i:03d}.mp4"
                vf = []
                if burn and segments:
                    inside = [s for s in segments if s["end"] > start and (end is None or s["start"] < float(end))]
                    srt = work / f"part{i:03d}.srt"
                    srt.write_text(to_srt(inside, offset=start), encoding="utf-8")
                    vf = ["-vf", _sub_filter(srt)]
                # -ss before -i seeks fast; -t is the length of the piece.
                args = ["-ss", f"{start:.2f}"]
                if end is not None:
                    args += ["-t", f"{max(0.1, float(end) - start):.2f}"]
                args += ["-i", source, *vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                         "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(part)]
                _ffmpeg(args)
                parts.append(part)
                self._update(jid, progress=round((i + 1) / (len(ranges) + 1), 3))
            if len(parts) == 1:
                shutil.move(str(parts[0]), str(out))  # works across drives
            else:
                lst = work / "list.txt"
                lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
                _ffmpeg(["-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", "-movflags", "+faststart", str(out)])
            self._update(jid, status="done", progress=1.0, output=str(out))
        except Exception as e:
            self._update(jid, status="error", error=str(e)[:400])
        finally:
            for f in work.glob("*"):
                try:
                    f.unlink()
                except OSError:
                    pass
            try:
                work.rmdir()
            except OSError:
                pass
