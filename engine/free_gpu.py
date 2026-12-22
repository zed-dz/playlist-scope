"""Speech to text on a free cloud GPU: the owner's private Hugging Face ZeroGPU Space
(cloud/hf_space). Used only when this machine has no GPU of its own.

Free means free: the account has no card and cannot be billed. It gets 5 GPU minutes a day.
A lesson is cut into pieces at silences. When the day's minutes are used up, the pieces that
are done are kept and the caller listens to the rest on its own CPU, with the same model.
"""
from __future__ import annotations

import json
import re
import subprocess
import tempfile
import time
from pathlib import Path

import httpx

import config

PIECE = 20 * 60        # seconds of audio per call
WAKE = 240             # a sleeping Space needs a minute or two
_state = {"off_until": 0.0, "why": ""}


class _Crowded(Exception):
    """No free machine at Hugging Face for 60 s (it answers `error: null`). A second try mostly works."""


class NoGpu(RuntimeError):
    """The free GPU cannot do this piece now (used up, asleep too long, not set up)."""


def _conf() -> tuple[str, str, str]:
    k = config.load_secrets()
    return k.get("HF_TOKEN", ""), k.get("FAHM_HF_SPACE", ""), k.get("FAHM_EAR_KEY", "")


def available() -> bool:
    return time.time() >= _state["off_until"] and all(_conf())


def status() -> dict:
    left = max(0, _state["off_until"] - time.time())
    return {"set_up": all(_conf()), "ready": available(), "why": _state["why"] if left else "", "again_in": round(left)}


def _rest(why: str, seconds: float):
    _state.update(off_until=time.time() + seconds, why=why)


def quota_wait(msg: str) -> float:
    """Hugging Face says 'Try again in 5:12:33' when the day's minutes are used up."""
    m = re.search(r"in\s+(?:(\d+)\s+days?,\s*)?(\d+):(\d\d):(\d\d)", msg)
    if not m:
        return 3600.0
    d, h, mi, s = (int(x or 0) for x in m.groups())
    return float(max(60, d * 86400 + h * 3600 + mi * 60 + s))


def cuts(duration: float, silences: list[tuple[float, float]], piece: float = PIECE) -> list[tuple[float, float]]:
    """[start, end) pieces of about `piece` seconds, each cut in the middle of a silence."""
    out, a = [], 0.0
    while duration - a > piece * 1.25:
        want = a + piece
        near = [(s + e) / 2 for s, e in silences if want - 120 <= (s + e) / 2 <= want + 120]
        b = min(near, key=lambda t: abs(t - want)) if near else want
        out.append((a, b))
        a = b
    out.append((a, duration))
    return out


def _ffmpeg(*args) -> str:
    r = subprocess.run([config.FFMPEG or "ffmpeg", "-hide_banner", "-nostdin", "-y", *args], capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise NoGpu("could not prepare the audio")
    return r.stderr


def prepare(audio: str, folder: Path) -> list[dict]:
    """16 kHz mono FLAC pieces (lossless: Whisper listens at 16 kHz anyway)."""
    whole = folder / "all.flac"
    err = _ffmpeg("-i", audio, "-vn", "-ac", "1", "-ar", "16000", "-af", "silencedetect=n=-32dB:d=0.4", str(whole))
    times = re.findall(r"time=(\d+):(\d\d):([\d.]+)", err)
    duration = (int(times[-1][0]) * 3600 + int(times[-1][1]) * 60 + float(times[-1][2])) if times else 0.0
    starts = [float(x) for x in re.findall(r"silence_start: (-?[\d.]+)", err)]
    ends = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", err)]
    parts = cuts(duration, list(zip(starts, ends)))
    if len(parts) == 1:
        return [{"start": 0.0, "end": duration, "file": str(whole)}]
    out = []
    for i, (a, b) in enumerate(parts):
        f = folder / f"p{i}.flac"
        _ffmpeg("-ss", f"{a:.3f}", "-to", f"{b:.3f}", "-i", str(whole), "-c:a", "flac", str(f))
        out.append({"start": a, "end": b, "file": str(f)})
    return out


def _wake(c: httpx.Client, space: str, note) -> str:
    """The Space's address, once it runs (it sleeps after two quiet days)."""
    until, asked = time.time() + WAKE, False
    while True:
        r = c.get(f"https://huggingface.co/api/spaces/{space}")
        if r.status_code != 200:
            raise NoGpu(f"Hugging Face answered {r.status_code}")
        j = r.json()
        stage, host = (j.get("runtime") or {}).get("stage"), (j.get("host") or "").rstrip("/")
        if stage in ("RUNNING", "RUNNING_BUILDING") and host:
            return host
        if stage and "ERROR" in stage:
            raise NoGpu(f"the free GPU has a problem ({stage})")
        if time.time() > until:
            raise NoGpu("the free GPU did not wake up")
        note("Waking the free cloud GPU…")
        if host and not asked:
            asked = True
            try:
                c.get(host, timeout=20)  # a visit wakes it
            except httpx.HTTPError:
                pass
        time.sleep(4)


def _call(c: httpx.Client, host: str, part: dict, lang: str, prompt: str, key: str, stop) -> dict:
    try:
        return _call_once(c, host, part, lang, prompt, key, stop)
    except _Crowded:
        try:
            return _call_once(c, host, part, lang, prompt, key, stop)
        except _Crowded:
            raise NoGpu("no free GPU now (all are taken, or today's minutes are used up)") from None


def _call_once(c: httpx.Client, host: str, part: dict, lang: str, prompt: str, key: str, stop) -> dict:
    with open(part["file"], "rb") as f:
        r = c.post(f"{host}/gradio_api/upload", files={"files": (Path(part["file"]).name, f, "audio/flac")}, timeout=600)
    r.raise_for_status()
    data = [{"path": r.json()[0], "meta": {"_type": "gradio.FileData"}}, lang, prompt, part["end"] - part["start"], key]
    r = c.post(f"{host}/gradio_api/call/transcribe", json={"data": data})
    r.raise_for_status()
    event = ""
    with c.stream("GET", f"{host}/gradio_api/call/transcribe/{r.json()['event_id']}", timeout=httpx.Timeout(30, read=600)) as s:
        for line in s.iter_lines():
            if stop():
                raise InterruptedError("canceled")
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:") and event == "complete":
                return json.loads(json.loads(line[5:])[0])
            elif line.startswith("data:") and event == "error":
                msg = line[5:].strip()
                if re.search(r"quota", msg, re.I):
                    _rest("today's free GPU minutes are used up", quota_wait(msg))
                    raise NoGpu("today's free GPU minutes are used up")
                if msg in ("null", "") or "No GPU" in msg:
                    raise _Crowded()
                raise NoGpu(f"the free GPU stopped: {msg[:160]}")
    raise NoGpu("the free GPU closed the connection")


def listen_file(path: str, seconds: float, lang: str = "") -> dict:
    """One short file as it is (no ffmpeg here): {segments, lang, duration}. For the Vercel function."""
    token, space, key = _conf()
    with httpx.Client(headers={"Authorization": f"Bearer {token}"}, timeout=60, follow_redirects=True) as c:
        host = _wake(c, space, lambda s: None)
        res = _call(c, host, {"file": path, "start": 0.0, "end": float(seconds or 600)}, lang, "", key, lambda: False)
    return {"segments": [{"start": s["start"], "end": s["end"], "text": s["text"]} for s in res.get("lines") or res["segments"]],
            "lang": res.get("lang") or lang or "auto", "duration": res.get("duration") or seconds}


def listen(audio: str, lang: str | None, prompt: str, progress=lambda f: None, note=lambda s: None,
           stop=lambda: False, cpu=None) -> dict:
    """Words of the whole lesson: {segments:[{start,end,text,words}], lang, lang_probability, duration,
    gpu_s, cpu_pieces}. `cpu(file, lang)` does a piece the free GPU cannot do; without it, NoGpu is raised."""
    token, space, key = _conf()
    out = {"segments": [], "lang": lang, "lang_probability": None, "duration": 0.0, "gpu_s": 0.0, "cpu_pieces": 0}
    with tempfile.TemporaryDirectory(prefix="fahm-gpu-", ignore_cleanup_errors=True) as tmp, \
            httpx.Client(headers={"Authorization": f"Bearer {token}"}, timeout=60, follow_redirects=True) as c:
        note("Preparing the audio…")
        parts = prepare(audio, Path(tmp))
        out["duration"] = parts[-1]["end"]
        host, gpu = None, True
        for i, part in enumerate(parts):
            if stop():
                raise InterruptedError("canceled")
            res = None
            if gpu:
                try:
                    host = host or _wake(c, space, note)
                    note(None)
                    res = _call(c, host, part, out["lang"] or "", prompt, key, stop)
                except (NoGpu, httpx.HTTPError, ValueError, KeyError) as e:
                    gpu = False
                    why = str(e) if isinstance(e, NoGpu) else "the free GPU did not answer"
                    if cpu is None or i == 0:
                        if available():
                            _rest(why, 300)
                        raise NoGpu(why) from e
                    note(f"{why[0].upper()}{why[1:]}. This computer listens to the rest (slower, same quality).")
            if res is None:
                res = cpu(part["file"], out["lang"])
                out["cpu_pieces"] += 1
            out["lang"] = out["lang"] or res.get("lang")
            if out["lang_probability"] is None:
                out["lang_probability"] = res.get("lang_probability")
            out["gpu_s"] = round(out["gpu_s"] + (res.get("gpu_s") or 0), 1)
            off = part["start"]
            for s in res["segments"]:
                out["segments"].append({"start": s["start"] + off, "end": s["end"] + off, "text": s["text"],
                                        "words": [{"start": w[0] + off, "end": w[1] + off, "word": w[2], "p": w[3]}
                                                  for w in s.get("words") or []]})
            progress((i + 1) / len(parts))
    return out
