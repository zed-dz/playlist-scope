"""Whisper transcription on the local GPU (faster-whisper).

Best accuracy for Arabic, English and French comes from Whisper large-v3.
One GPU worker runs jobs one at a time (VRAM is shared); the model stays
loaded between jobs and unloads after 10 idle minutes to give the GPU back.
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from pathlib import Path
from queue import Queue
from typing import Callable

import yt_dlp

from config import AUDIO_CACHE, TRANSCRIPT_CACHE, add_cuda_dll_dirs, load_settings
from media import base_opts, segments_text
import cloud_stt

MODELS = {
    "large-v3": "large-v3",            # best quality, ~3 GB
    "large-v3-turbo": "deepdml/faster-whisper-large-v3-turbo-ct2",  # ~2x faster, a little less accurate
    "medium": "medium",
    "small": "small",
}

# A short prompt in the target language nudges Whisper to write proper
# punctuation and the right script (e.g. Arabic letters, French accents).
STYLE_PROMPTS = {
    "ar": "مرحبًا بكم. هذا نص عربي مكتوب بعلامات ترقيم صحيحة، ونقاط، وفواصل.",
    "fr": "Bonjour à tous. Voici une transcription en français, avec la ponctuation et les accents.",
    "en": "Hello everyone. Here is an English transcript, with proper punctuation and capitalization.",
}

IDLE_UNLOAD_SEC = 600


def cache_path(video_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9_\-]", "_", video_id)
    return TRANSCRIPT_CACHE / f"{safe}.json"


def load_cached(video_id: str) -> dict | None:
    try:
        return json.loads(cache_path(video_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def detect_hallucination_loops(segments: list[dict]) -> list[dict]:
    """Drop runs where Whisper repeats the same line 3+ times (a known failure
    on music/silence) and common outro hallucinations on near-silent audio."""
    junk = re.compile(r"(اشتركوا في القناة|ترجمة نانسي قنقر|Sous-titres réalisés par|Merci d'avoir regardé|Thanks for watching)", re.I)
    out, run = [], 0
    for s in segments:
        if out and s["text"] == out[-1]["text"]:
            run += 1
            if run >= 2:
                continue
        else:
            run = 0
        if junk.search(s["text"]) and (s["end"] - s["start"]) < 4:
            continue
        out.append(s)
    return out


SENTENCE_END = re.compile(r"[.!?؟۔…]$")
SOFT_BREAK = re.compile(r"[,،;:؛]$")


def split_by_words(words: list[dict], max_words: int = 16, max_sec: float = 7.0, gap: float = 0.8) -> list[dict]:
    """Batched Whisper returns ~30 s chunks. Re-cut them into subtitle-sized
    lines using word timestamps: end a line at a full stop, at a pause, or
    when it gets too long (soft-breaking at a comma when possible)."""
    lines, cur = [], []

    def flush():
        if cur:
            text = "".join(w["word"] for w in cur).strip()
            text = re.sub(r"\s+", " ", text)
            if text:
                lines.append({"start": round(cur[0]["start"], 2), "end": round(cur[-1]["end"], 2), "text": text})
        cur.clear()

    for w in words:
        if cur and (w["start"] - cur[-1]["end"]) > gap:
            flush()
        cur.append(w)
        token = w["word"].strip()
        dur = cur[-1]["end"] - cur[0]["start"]
        if SENTENCE_END.search(token) and len(cur) >= 3:
            flush()
        elif len(cur) >= max_words or dur >= max_sec:
            # back off to the last comma inside the line if there is one
            cut = next((i for i in range(len(cur) - 1, 2, -1) if SOFT_BREAK.search(cur[i]["word"].strip())), None)
            if cut is not None and cut < len(cur) - 1:
                rest = cur[cut + 1:]
                del cur[cut + 1:]
                flush()
                cur.extend(rest)
            else:
                flush()
    flush()
    return lines


class Transcriber:
    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.queue: Queue = Queue()
        self.lock = threading.RLock()
        self.model = None
        self.model_name = None
        self.last_used = 0.0
        self.device = None
        self.on_done: Callable[[dict], None] | None = None
        threading.Thread(target=self._worker, daemon=True, name="whisper").start()
        threading.Thread(target=self._idle_unloader, daemon=True).start()

    # ------------------------------------------------------------ public
    def submit(self, video_id: str, url: str | None = None, file: str | None = None,
               language: str = "auto", model: str | None = None, title: str = "") -> dict:
        with self.lock:
            for j in self.jobs.values():  # don't queue the same video twice
                if j["video_id"] == video_id and j["status"] in ("queued", "running"):
                    return dict(j)
            jid = uuid.uuid4().hex[:12]
            job = {
                "id": jid, "video_id": video_id, "url": url, "file": file, "title": title,
                "language": language if language in ("ar", "en", "fr") else "auto",
                "model": model if model in MODELS else (load_settings().get("whisper_model") if load_settings().get("whisper_model") in MODELS else "large-v3"),
                "status": "queued", "stage": "waiting", "progress": 0.0, "error": None,
                "created": time.time(), "result": None,
            }
            self.jobs[jid] = job
        self.queue.put(jid)
        return dict(job)

    def get(self, jid: str) -> dict | None:
        with self.lock:
            j = self.jobs.get(jid)
            return dict(j) if j else None

    def list(self) -> list[dict]:
        with self.lock:
            return [{k: v for k, v in j.items() if k != "result"} for j in self.jobs.values()]

    def cancel(self, jid: str):
        with self.lock:
            j = self.jobs.get(jid)
            if j and j["status"] in ("queued", "running"):
                j["status"] = "canceled"

    def status(self) -> dict:
        return {"loaded_model": self.model_name, "device": self.device,
                "queue": sum(1 for j in self.jobs.values() if j["status"] in ("queued", "running"))}

    # ------------------------------------------------------------ internals
    def _update(self, jid: str, **f):
        with self.lock:
            if jid in self.jobs:
                self.jobs[jid].update(f)

    def _idle_unloader(self):
        while True:
            time.sleep(30)
            if self.model is not None and time.time() - self.last_used > IDLE_UNLOAD_SEC:
                with self.lock:
                    busy = any(j["status"] == "running" for j in self.jobs.values())
                if not busy:
                    self.model = None
                    self.model_name = None
                    try:
                        import gc
                        gc.collect()
                    except Exception:
                        pass

    def _load_model(self, name: str, force_cpu: bool = False):
        if name not in MODELS:
            name = load_settings().get("whisper_model", "large-v3")
            name = name if name in MODELS else "large-v3"
        if self.model is not None and self.model_name == name and not (force_cpu and self.device == "cuda"):
            return self.model
        add_cuda_dll_dirs()
        from faster_whisper import WhisperModel, BatchedInferencePipeline
        repo = MODELS.get(name, name)
        try:
            if force_cpu:
                raise RuntimeError("cpu requested")
            m = WhisperModel(repo, device="cuda", compute_type="float16")
            self.device = "cuda"
        except Exception:
            m = WhisperModel(repo, device="cpu", compute_type="int8")
            self.device = "cpu"
        self.model = {"base": m, "batched": BatchedInferencePipeline(model=m)}
        self.model_name = name
        return self.model

    def _fetch_audio(self, job: dict) -> str:
        if job.get("file") and Path(job["file"]).exists():
            return job["file"]
        safe = re.sub(r"[^A-Za-z0-9_-]", "_", job["video_id"])[:120] or "audio"
        out = AUDIO_CACHE / safe
        for ext in ("m4a", "webm", "opus", "mp3"):
            p = AUDIO_CACHE / f"{safe}.{ext}"
            if p.exists() and p.stat().st_size > 0:
                return str(p)
        jid = job["id"]

        def hook(d):
            if self.get(jid)["status"] == "canceled":
                raise RuntimeError("canceled")
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                if total:
                    self._update(jid, progress=round(0.1 * d.get("downloaded_bytes", 0) / total, 3))

        opts = base_opts(skip_download=False, format="bestaudio[ext=m4a]/bestaudio/best",
                         outtmpl=str(out) + ".%(ext)s", noplaylist=True, progress_hooks=[hook],
                         concurrent_fragment_downloads=8)
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(job["url"], download=True)
            reqs = info.get("requested_downloads") or []
            return reqs[0]["filepath"] if reqs else ydl.prepare_filename(info)

    def _worker(self):
        while True:
            jid = self.queue.get()
            job = self.get(jid)
            if not job or job["status"] == "canceled":
                continue
            self._update(jid, status="running", stage="audio", started=time.time())
            try:
                audio = self._fetch_audio(job)
                if self.get(jid)["status"] == "canceled":
                    continue
                self._update(jid, stage="loading model", progress=0.1)
                result = self._transcribe(jid, audio, job)
                if self.get(jid)["status"] == "canceled":
                    continue
                if not (result.get("text") or "").strip():
                    # Silence or music only: say so instead of saving an empty
                    # transcript with a random language guess.
                    raise ValueError("No speech was found in this file.")
                cache_path(job["video_id"]).write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
                self._update(jid, status="done", stage="done", progress=1.0, result=result, finished=time.time())
                if self.on_done:
                    try:
                        self.on_done(self.get(jid))
                    except Exception:
                        pass
            except Exception as e:
                if self.get(jid)["status"] != "canceled":
                    self._update(jid, status="error", error=str(e)[:400])

    def _backend(self) -> str:
        """local = faster-whisper on this machine; cloud = Groq/Gemini speech APIs."""
        choice = load_settings().get("whisper_backend", "auto")
        if choice in ("local", "cloud"):
            return choice
        try:
            import ctranslate2
            if ctranslate2.get_cuda_device_count() > 0:
                return "local"
        except Exception:
            pass
        return "cloud" if cloud_stt.available() else "local"

    def _transcribe_cloud(self, jid: str, audio: str, job: dict) -> dict:
        lang = None if job["language"] == "auto" else job["language"]
        title = (job.get("title") or "").strip()
        prompt = " ".join(x for x in (STYLE_PROMPTS.get(lang or ""), title[:200]) if x)
        self._update(jid, stage="transcribing (cloud)")
        res = cloud_stt.transcribe(audio, lang, prompt, split_by_words,
                                   on_progress=lambda f: self._update(jid, progress=round(f, 3)),
                                   is_canceled=lambda: self.get(jid)["status"] == "canceled")
        segs = detect_hallucination_loops(res["segments"])
        return {
            "video_id": job["video_id"], "source": "whisper", "model": res["engine"], "device": "cloud",
            "lang": res["lang"], "lang_probability": None, "duration": round(res["duration"] or 0, 1),
            "segments": segs, "text": segments_text(segs), "created": time.time(),
        }

    def _transcribe(self, jid: str, audio: str, job: dict) -> dict:
        if self._backend() == "cloud":
            return self._transcribe_cloud(jid, audio, job)
        # CUDA DLL problems often show up only at the first inference, not at load.
        try:
            return self._transcribe_once(jid, audio, job)
        except Exception as e:
            msg = str(e).lower()
            if self.device == "cuda" and any(k in msg for k in ("cuda", "cublas", "cudnn", ".dll", "out of memory")):
                self.model = None
                self._load_model(job["model"], force_cpu=True)
                self._update(jid, progress=0.1, note="GPU failed, using CPU")
                return self._transcribe_once(jid, audio, job)
            raise

    def _transcribe_once(self, jid: str, audio: str, job: dict) -> dict:
        m = self._load_model(job["model"])
        self.last_used = time.time()
        lang = None if job["language"] == "auto" else job["language"]
        title = (job.get("title") or "").strip()
        prompt_bits = []
        if lang and lang in STYLE_PROMPTS:
            prompt_bits.append(STYLE_PROMPTS[lang])
        if title:
            prompt_bits.append(title[:200])  # helps with names and product terms
        common = dict(language=lang, beam_size=5, vad_filter=True, word_timestamps=True,
                      initial_prompt=" ".join(prompt_bits) or None)
        self._update(jid, stage="transcribing")
        if load_settings().get("whisper_batched", True):
            segments, info = m["batched"].transcribe(audio, batch_size=8, **common)
        else:
            segments, info = m["base"].transcribe(
                audio, condition_on_previous_text=False,
                vad_parameters={"min_silence_duration_ms": 500}, **common)
        duration = info.duration or 1
        segs = []
        for s in segments:
            if self.get(jid)["status"] == "canceled":
                break
            if s.words:
                segs.extend(split_by_words([{"start": w.start, "end": w.end, "word": w.word} for w in s.words]))
            elif s.text.strip():
                segs.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()})
            self._update(jid, progress=round(0.1 + 0.9 * min(1.0, s.end / duration), 3))
            self.last_used = time.time()
        segs = detect_hallucination_loops(segs)
        return {
            "video_id": job["video_id"],
            "source": "whisper",
            "model": job["model"],
            "device": self.device,
            "lang": info.language,
            "lang_probability": round(info.language_probability or 0, 3),
            "duration": round(duration, 1),
            "segments": segs,
            "text": segments_text(segs),
            "created": time.time(),
        }
