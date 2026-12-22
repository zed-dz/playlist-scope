"""Whisper transcription on the local GPU (faster-whisper).

Two passes (measured 2026-12-20 on the RTX 4070, a 5-min Arabic lesson):
  1. large-v3-turbo, batched: 3.5 s (~80x real time). The transcript and the
     notes start from this pass, so a 1-hour lesson is ready in about 1 minute.
  2. Arabic only, when the GPU is free: large-v3 listens again (about 45-85 s for
     the same 5 min, in the background) and every word the two models hear
     differently is marked as doubtful, with the other model's words as
     alternatives (see doubts.py). A new lesson always goes first.
     Words in a recited ayah are also checked against the mushaf.
Loading a model reads 1.6-3 GB from disk. On 2026-12-20, with RAM ~90% full
and the disk busy paging, that read ran at 4-8 MB/s (minutes). So models stay
loaded 30 minutes, and the fast pass uses the smaller turbo model.
One GPU worker runs jobs one at a time (VRAM is shared); models stay loaded
between jobs and unload after 30 idle minutes to give the GPU back.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from queue import Empty
from pathlib import Path
from queue import Queue
from typing import Callable

import yt_dlp

# On a machine without a GPU (a cloud CPU box) the same model runs in float32: an int8 copy
# made 13.7% errors on recited Quran against 4.7% (2026-12-20/22 eval), so int8 is never the default.
CPU_COMPUTE = os.environ.get("PS_CPU_COMPUTE", "float32")
from config import AUDIO_CACHE, TRANSCRIPT_CACHE, add_cuda_dll_dirs, load_settings
from media import base_opts, segments_text
import cloud_stt
import doubts
import free_gpu
import gaps
import media
import second_ear
from lines import split_by_words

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

IDLE_UNLOAD_SEC = 1800  # 30 min: reloading a model from a busy disk can take minutes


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


fix_lock = threading.Lock()  # everyone who changes a finished transcript holds this


def _seg_key(s: dict) -> str:
    return json.dumps([s.get("text"), s.get("doubt") or []], ensure_ascii=False, sort_keys=True)


def save_check(video_id: str, segs: list, before: list, checked: dict) -> int:
    """Write the marks of the double check. The check takes minutes: a line the student fixed
    meanwhile keeps the student's words. Returns how many marks there are now."""
    with fix_lock:
        now = load_cached(video_id)
        old = (now or {}).get("segments") or []
        if len(old) != len(segs):
            raise RuntimeError("the transcript changed during the check")
        now["segments"] = [new if _seg_key(o) == b else o for o, new, b in zip(old, segs, before)]
        now["checked"] = {**checked, "marked": sum(len(s.get("doubt") or []) for s in now["segments"])}
        cache_path(video_id).write_text(json.dumps(now, ensure_ascii=False), encoding="utf-8")
        return now["checked"]["marked"]


class Transcriber:
    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.queue: Queue = Queue()
        self.lock = threading.RLock()
        self.load_lock = threading.Lock()  # one model load at a time (warm-up + worker)
        self.model = None
        self.model_name = None
        self.check_model = None      # large-v3, for the Arabic double check
        self.checks: list[str] = []  # job ids whose transcript waits for the double check
        self.parked: set[str] = set()  # paused jobs taken off the queue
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
        self.warm(job["model"])  # load the model while the audio downloads
        return dict(job)

    def _load_note(self) -> str | None:
        """Say why the wait is long: a model read from disk on a PC with little free memory
        took 212 s on 2026-12-20 (5 s once loaded)."""
        if self.model is not None and not self.load_lock.locked():
            return None
        try:
            import psutil
            pct = psutil.virtual_memory().percent
        except Exception:  # noqa: BLE001
            return None
        if pct < 80:
            return None
        return (f"Your PC memory is {pct:.0f}% full, so loading the speech model can take a few minutes. "
                "Closing other big apps makes it faster. Once loaded, it stays ready for 30 minutes.")

    def warm(self, name: str | None = None):
        """Start loading the speech model in the background, so it is ready when
        the audio is. Loading reads 1.6 GB from disk and can take minutes on a busy PC."""
        if self.model is not None or self.load_lock.locked():
            return
        try:
            if self._backend() != "local" or self._use_free_gpu():
                return
        except Exception:
            return

        def go():
            try:
                self._load_model(name or "")
                self.last_used = time.time()
            except Exception:
                pass
        threading.Thread(target=go, daemon=True, name="whisper-warm").start()

    def get(self, jid: str) -> dict | None:
        with self.lock:
            j = self.jobs.get(jid)
            return {k: v for k, v in j.items() if not k.startswith("_")} if j else None

    def list(self) -> list[dict]:
        with self.lock:
            return [{k: v for k, v in j.items() if k != "result" and not k.startswith("_")} for j in self.jobs.values()]

    def cancel(self, jid: str):
        with self.lock:
            j = self.jobs.get(jid)
            if j and j["status"] in ("queued", "running", "paused"):
                j["status"] = "canceled"
            if j and j.get("check") in ("waiting", "running"):
                j["check"] = "stopped"
            self.parked.discard(jid)

    def pause(self, jid: str):
        """Hold a job. A running job stops at the next piece of audio and keeps its place."""
        with self.lock:
            j = self.jobs.get(jid)
            if j and j["status"] in ("queued", "running"):
                j["was"] = j["status"]
                j["status"] = "paused"

    def resume(self, jid: str):
        with self.lock:
            j = self.jobs.get(jid)
            if not j or j["status"] != "paused":
                return
            if jid in self.parked:  # it never started: put it back in the line
                self.parked.discard(jid)
                j["status"] = "queued"
                self.queue.put(jid)
            else:
                j["status"] = j.get("was") or "running"

    def for_video(self, video_id: str) -> list[dict]:
        with self.lock:
            return [dict(j) for j in self.jobs.values() if j["video_id"] == video_id]

    def forget(self, video_id: str):
        """Stop every job of this video and drop it from the list."""
        with self.lock:
            ids = [k for k, j in self.jobs.items() if j["video_id"] == video_id]
        for k in ids:
            self.cancel(k)
        with self.lock:
            for k in ids:
                self.jobs.pop(k, None)

    def _wait_if_paused(self, jid: str) -> bool:
        """Block while the job is paused. False when it was stopped meanwhile."""
        while True:
            j = self.get(jid)
            if not j or j["status"] == "canceled":
                return False
            if j["status"] != "paused":
                return True
            self.last_used = time.time()  # keep the model loaded while paused
            time.sleep(0.5)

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
                    self.check_model = None
                    try:
                        import gc
                        gc.collect()
                    except Exception:
                        pass

    def _load_model(self, name: str, force_cpu: bool = False):
        with self.load_lock:
            return self._load_model_locked(name, force_cpu)

    def _load_model_locked(self, name: str, force_cpu: bool = False):
        if name not in MODELS:
            name = load_settings().get("whisper_model", "large-v3")
            name = name if name in MODELS else "large-v3"
        if self.model is not None and self.model_name == name and not (force_cpu and self.device == "cuda"):
            return self.model
        if self.check_model is not None:  # a different fast model: free the GPU first
            self.check_model = None
            import gc
            gc.collect()
        add_cuda_dll_dirs()
        from faster_whisper import WhisperModel, BatchedInferencePipeline
        repo = MODELS.get(name, name)
        try:
            if force_cpu:
                raise RuntimeError("cpu requested")
            m = WhisperModel(repo, device="cuda", compute_type="float16")
            self.device = "cuda"
        except Exception:
            m = WhisperModel(repo, device="cpu", compute_type=CPU_COMPUTE, cpu_threads=os.cpu_count() or 4)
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
            if not self._wait_if_paused(jid):
                raise RuntimeError("canceled")
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                if total:
                    self._update(jid, progress=round(0.1 * d.get("downloaded_bytes", 0) / total, 3))

        opts = base_opts(skip_download=False, format=media.SOUND,
                         outtmpl=str(out) + ".%(ext)s", noplaylist=True, playlist_items="1", progress_hooks=[hook],
                         concurrent_fragment_downloads=8)
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(job["url"], download=True)
            if info and info.get("entries"):  # a post with several clips: the first one
                info = next((e for e in info["entries"] if e), info)
            if not info:
                raise ValueError("This video is for adults only. Fahm does not open it.")
            if media.no_sound(info):
                raise ValueError("This video has no sound, so there are no words to write.")
            reqs = info.get("requested_downloads") or []
            return reqs[0]["filepath"] if reqs else ydl.prepare_filename(info)

    def _worker(self):
        while True:
            try:
                jid = self.queue.get(timeout=2)
            except Empty:
                # nothing new to listen to: use the free GPU for the Arabic double check
                if self.checks:
                    self._run_check(self.checks.pop(0))
                continue
            job = self.get(jid)
            if not job or job["status"] == "canceled":
                continue
            if job["status"] == "paused":
                with self.lock:
                    self.parked.add(jid)
                continue
            self._update(jid, status="running", stage="audio", started=time.time())
            try:
                audio = self._fetch_audio(job)
                if not self._wait_if_paused(jid):
                    continue
                self._update(jid, audio=audio)
                self._update(jid, stage="loading model", progress=0.1, note=self._load_note())
                result = self._transcribe(jid, audio, job)
                if self.get(jid)["status"] == "canceled":
                    continue
                if not (result.get("text") or "").strip():
                    # Silence or music only: say so instead of saving an empty
                    # transcript with a random language guess.
                    raise ValueError("No speech was found in this file.")
                words2 = result.pop("_check_ready", None)
                cache_path(job["video_id"]).write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
                self._update(jid, status="done", stage="done", progress=1.0, result=result, finished=time.time())
                if words2 is not None:  # the Arabic double check runs when the GPU is free
                    self._update(jid, check="waiting")
                    self.checks.append(jid)
                if self.on_done:
                    try:
                        self.on_done(self.get(jid))
                    except Exception:
                        pass
            except Exception as e:
                if self.get(jid)["status"] != "canceled":
                    self._update(jid, status="error", error=str(e)[:400])

    def _run_check(self, jid: str):
        """Arabic double check: large-v3 listens again; disagreements become marked words."""
        job = self.get(jid)
        if not job or job.get("check") != "waiting" or job["status"] != "done":
            return
        audio = job.get("audio")
        cached = load_cached(job["video_id"])
        if not audio or not Path(audio).exists() or not cached:
            self._update(jid, check="skipped")
            return
        self._update(jid, check="running", check_progress=0.0)
        before = [_seg_key(s) for s in cached.get("segments") or []]
        if not second_ear.available() and second_ear.installable():
            # first Arabic lesson on this PC: fetch the second ear once (checked by sha256)
            self._update(jid, check_note="Getting the Arabic check model (one time, about 460 MB)…")
            second_ear.ensure_model(
                progress=lambda f: self._update(jid, check_progress=round(0.5 * f, 3)),
                stop=lambda: (self.get(jid) or {}).get("check") == "stopped")
            self._update(jid, check_note=None, check_progress=0.0)
        if second_ear.available():
            return self._run_check_second_ear(jid, job, audio, cached, before)
        if job["model"] == "large-v3":  # no second ear, and large-v3 cannot check itself
            self._update(jid, check="skipped")
            return
        try:
            add_cuda_dll_dirs()
            from faster_whisper import WhisperModel, BatchedInferencePipeline
            if self.check_model is None:
                # The fast model stays loaded, so a new lesson starts at once (reading a model
                # from a busy disk took minutes on 2026-12-20). The check is slower with both
                # models in 8 GB of VRAM, but it runs only when nothing else waits, and a new
                # job stops it (it starts again later).
                dev = self.device or "cuda"
                m = WhisperModel(MODELS["large-v3"], device=dev, compute_type="float16" if dev == "cuda" else CPU_COMPUTE)
                self.check_model = BatchedInferencePipeline(model=m)
            self.last_used = time.time()
            segments, info = self.check_model.transcribe(audio, batch_size=8, language="ar", beam_size=5,
                                                         vad_filter=True, word_timestamps=True)
            other, dur = [], info.duration or 1
            for sg in segments:
                if not self._wait_if_paused(jid) or self.get(jid).get("check") == "stopped":
                    self._update(jid, check="stopped")
                    return
                if not self.queue.empty():  # a new lesson waits: it goes first, the check later
                    self._update(jid, check="waiting", check_progress=0.0)
                    self.checks.insert(0, jid)
                    return
                other.extend(w.word for w in (sg.words or []))
                self._update(jid, check_progress=round(min(1.0, sg.end / dur), 3))
                self.last_used = time.time()
            with self.lock:
                seg_words = (self.jobs.get(jid) or {}).get("_seg_words") or []
            segs = cached.get("segments") or []
            if len(seg_words) != len(segs):
                self._update(jid, check="skipped")
                return
            for s, ws in zip(segs, seg_words):
                s["_w"] = ws
            n = doubts.from_second_model(segs, other)
            total = doubts.finish(segs, doubts.history())
            checked = {"model": "large-v3", "disagreements": n, "marked": total, "at": time.time()}
            total = save_check(job["video_id"], segs, before, checked)
            self._update(jid, check="done", check_progress=1.0, doubts=total, _seg_words=None)
            if not self.checks:  # give the 3 GB of VRAM back until the next Arabic lesson
                self.check_model = None
                import gc
                gc.collect()
        except Exception as e:  # noqa: BLE001
            self._update(jid, check="error", check_error=str(e)[:200])

    def _run_check_second_ear(self, jid: str, job: dict, audio: str, cached: dict, before: list):
        """Arabic double check with the second ear (CPU, no GPU model to load)."""
        try:
            with self.lock:
                seg_words = (self.jobs.get(jid) or {}).get("_seg_words") or []
            segs = cached.get("segments") or []
            if len(seg_words) != len(segs):
                self._update(jid, check="skipped")
                return
            state = {"why": None}

            def stop():
                if not self._wait_if_paused(jid) or (self.get(jid) or {}).get("check") == "stopped":
                    state["why"] = "stopped"
                elif not self.queue.empty():  # a new lesson waits: it goes first, the check later
                    state["why"] = "later"
                return state["why"] is not None

            t0 = time.time()
            other = second_ear.listen(audio, segs, stop=stop,
                                      progress=lambda f: self._update(jid, check_progress=round(f, 3)))
            if other is None:
                if state["why"] == "later":
                    self._update(jid, check="waiting", check_progress=0.0)
                    self.checks.insert(0, jid)
                else:
                    self._update(jid, check="stopped")
                return
            for sg, ws in zip(segs, seg_words):
                sg["_w"] = ws
            # Settings measured on 7 real lessons (2026-12-20): only real words as alternatives,
            # no marks for words the small model added or dropped (mostly its own mis-hearings).
            # With the pass-1 marks this caught 9 of 9 wrong Quran words, with 4% false marks.
            n = doubts.from_second_model(segs, other, fix=second_ear.spell, known=second_ear.known,
                                         inserts=False, deletes=False)
            total = doubts.finish(segs, doubts.history())
            checked = {"model": second_ear.NAME, "disagreements": n, "marked": total,
                                 "seconds": round(time.time() - t0, 1), "at": time.time()}
            total = save_check(job["video_id"], segs, before, checked)
            self._update(jid, check="done", check_progress=1.0, doubts=total, _seg_words=None)
            if not self.checks:
                second_ear.unload()  # give the memory back until the next Arabic lesson
        except Exception as e:  # noqa: BLE001
            self._update(jid, check="error", check_error=str(e)[:200])

    def _backend(self) -> str:
        """local = faster-whisper on this machine; cloud = Groq/Gemini speech APIs."""
        choice = os.environ.get("PS_WHISPER_BACKEND") or load_settings().get("whisper_backend", "auto")
        if choice in ("local", "cloud"):
            return choice
        try:
            import ctranslate2
            if ctranslate2.get_cuda_device_count() > 0:
                return "local"
        except Exception:
            pass
        return "cloud" if cloud_stt.available() else "local"

    @staticmethod
    def _use_free_gpu() -> bool:
        """The owner's free cloud GPU, only on a machine that has none."""
        if not load_settings().get("free_gpu", True) or not free_gpu.available():
            return False
        try:
            import ctranslate2
            return ctranslate2.get_cuda_device_count() == 0
        except Exception:  # noqa: BLE001
            return True

    def _transcribe_free_gpu(self, jid: str, audio: str, job: dict) -> dict:
        t0 = time.time()
        lang = None if job["language"] == "auto" else job["language"]
        self._update(jid, stage="transcribing", model_used=job["model"])

        def on_cpu(file, lng):
            self._load_model(job["model"], force_cpu=True)
            segments, info = self.model["batched"].transcribe(file, batch_size=8, beam_size=5, vad_filter=True, word_timestamps=True,
                                                              language=lng, initial_prompt=self._prompt(job, lng))
            segs = [{"start": s.start, "end": s.end, "text": s.text,
                     "words": [[w.start, w.end, w.word, w.probability] for w in s.words or []]} for s in segments]
            for ws in gaps.fill(self.model["base"], gaps.samples(file), gaps.flat(segs), info.language):
                segs.append(gaps.as_segment(ws))
            return {"segments": segs, "lang": info.language, "lang_probability": info.language_probability}

        try:
            res = free_gpu.listen(audio, lang, self._prompt(job, lang) or "", cpu=on_cpu,
                                  progress=lambda f: self._update(jid, progress=round(0.1 + 0.9 * f, 3)),
                                  note=lambda n: self._update(jid, note=n),
                                  stop=lambda: not self._wait_if_paused(jid))
        except InterruptedError:
            raise RuntimeError("canceled") from None
        segs = []
        for s in res["segments"]:
            if s["words"]:
                segs.extend(split_by_words(s["words"]))
            elif s["text"].strip():
                segs.append({"start": round(s["start"], 2), "end": round(s["end"], 2), "text": s["text"].strip()})
        segs.sort(key=lambda x: x["start"])
        return self._finish(jid, job, segs, res["lang"], res["lang_probability"], res["duration"], "free-gpu", t0)

    @staticmethod
    def _prompt(job: dict, lang: str | None) -> str | None:
        title = (job.get("title") or "").strip()  # helps with names and product terms
        return " ".join(x for x in (STYLE_PROMPTS.get(lang or ""), title[:200]) if x) or None

    def _transcribe_cloud(self, jid: str, audio: str, job: dict) -> dict:
        lang = None if job["language"] == "auto" else job["language"]
        title = (job.get("title") or "").strip()
        prompt = " ".join(x for x in (STYLE_PROMPTS.get(lang or ""), title[:200]) if x)
        self._update(jid, stage="transcribing (cloud)")
        res = cloud_stt.transcribe(audio, lang, prompt, split_by_words,
                                   on_progress=lambda f: self._update(jid, progress=round(f, 3)),
                                   is_canceled=lambda: self.get(jid)["status"] == "canceled")
        segs = detect_hallucination_loops(res["segments"])
        if res.get("lang") == "ar":
            doubts.from_mushaf(segs)
        doubts.finish(segs, doubts.history())
        return {
            "video_id": job["video_id"], "source": "whisper", "model": res["engine"], "device": "cloud",
            "lang": res["lang"], "lang_probability": None, "duration": round(res["duration"] or 0, 1),
            "segments": segs, "text": segments_text(segs), "created": time.time(),
        }

    def _transcribe(self, jid: str, audio: str, job: dict) -> dict:
        if self._backend() == "cloud":
            return self._transcribe_cloud(jid, audio, job)
        if self._use_free_gpu():
            try:
                return self._transcribe_free_gpu(jid, audio, job)
            except free_gpu.NoGpu as e:  # used up for today, or asleep: this machine does it
                self._update(jid, progress=0.1, note=f"{str(e)[:1].upper()}{str(e)[1:]}. This computer listens instead: slower, same quality.")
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
        t0 = time.time()
        m = self._load_model(job["model"])
        self.last_used = time.time()
        lang = None if job["language"] == "auto" else job["language"]
        common = dict(language=lang, beam_size=5, vad_filter=True, word_timestamps=True,
                      initial_prompt=self._prompt(job, lang))
        self._update(jid, stage="transcribing", model_used=job["model"])
        if str((self.get(jid) or {}).get("note") or "").startswith("Your PC memory"):
            self._update(jid, note=None)  # the model is loaded: the memory note no longer applies
        if load_settings().get("whisper_batched", True):
            segments, info = m["batched"].transcribe(audio, batch_size=8, **common)
        else:
            segments, info = m["base"].transcribe(
                audio, condition_on_previous_text=False,
                vad_parameters={"min_silence_duration_ms": 500}, **common)
        duration = info.duration or 1
        segs = []
        for s in segments:
            if not self._wait_if_paused(jid):
                break
            if s.words:
                segs.extend(split_by_words([{"start": float(w.start), "end": float(w.end), "word": w.word,
                                             "p": None if w.probability is None else round(float(w.probability), 3)}
                                            for w in s.words]))
            elif s.text.strip():
                segs.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()})
            self._update(jid, progress=round(0.1 + 0.8 * min(1.0, s.end / duration), 3))
            self.last_used = time.time()
        if (self.get(jid) or {}).get("status") != "canceled":
            # fast mode drops whole sentences: listen again wherever there is speech and no text
            self._update(jid, stage="looking for missed sentences")
            heard = [w for x in segs for w in (x.get("_w") or [{"start": x["start"], "end": x["end"]}])]
            for ws in gaps.fill(m["base"], gaps.samples(audio), heard, info.language or lang,
                                stop=lambda: not self._wait_if_paused(jid)):
                segs.extend(split_by_words(ws))
                self.last_used = time.time()
            segs.sort(key=lambda x: x["start"])
        return self._finish(jid, job, segs, info.language, info.language_probability, duration, self.device, t0)

    def _finish(self, jid: str, job: dict, segs: list[dict], lang: str | None, lang_p: float | None,
                duration: float, device: str | None, t0: float) -> dict:
        segs = detect_hallucination_loops(segs)
        arabic = lang == "ar"
        if arabic:
            doubts.from_low_probability(segs)
            doubts.from_mushaf(segs)
        check = arabic and load_settings().get("arabic_double_check", True) and (
            second_ear.available() or second_ear.installable() or job["model"] != "large-v3")
        if check:
            self._update(jid, _seg_words=[list(x.get("_w") or []) for x in segs])
        marked = doubts.finish(segs, doubts.history())
        out = {
            "video_id": job["video_id"],
            "source": "whisper",
            "model": job["model"],
            "device": device,
            "gaps_checked": gaps.VERSION,
            "lang": lang,
            "lang_probability": round(lang_p or 0, 3),
            "duration": round(duration, 1),
            "segments": segs,
            "text": segments_text(segs),
            "created": time.time(),
            "marked": marked,
            "elapsed": round(time.time() - t0, 1),
        }
        if check:
            out["_check_ready"] = True
        return out
