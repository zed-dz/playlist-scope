"""Speech-to-text without a local GPU.

Used when the engine runs on a server (no graphics card) or when the user
picks "cloud" in settings. Order per 20-minute piece:
  1. Gemini 2.5 Flash audio (every key) - complete, punctuated sentences
  2. Groq whisper-large-v3 (every key) - very fast, word timestamps
  3. Gemini 2.5 Flash-Lite

Audio is first squeezed to mono 16 kHz Opus (~4 MB per 20 min) and cut into
20-minute pieces, so every request stays far below the 25 MB upload limit.
"""
from __future__ import annotations

import base64
import json
import re
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Callable

import httpx

from config import FFMPEG, FFPROBE, load_secrets
from llm import gemini_keys, keys_for

CHUNK_SEC = 1200
GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions"


class STTError(Exception):
    pass


def available() -> list[str]:
    k = load_secrets()
    out = []
    if keys_for(k, "GROQ_API_KEY"):
        out.append("groq")
    if gemini_keys(k):
        out.append("gemini")
    return out


def _duration(path: str) -> float:
    if not FFPROBE:
        return 0.0
    r = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "json", path],
                       capture_output=True, text=True, timeout=60)
    try:
        return float(json.loads(r.stdout)["format"]["duration"])
    except (ValueError, KeyError):
        return 0.0


def _chunks(src: str, work: Path) -> list[tuple[Path, float]]:
    """Return [(file, offset_seconds)] of small Opus pieces."""
    if not FFMPEG:
        raise STTError("ffmpeg is missing")
    pattern = work / "part%03d.ogg"
    subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000",
                    "-c:a", "libopus", "-b:a", "24k", "-f", "segment", "-segment_time", str(CHUNK_SEC),
                    "-reset_timestamps", "1", str(pattern)], check=True, timeout=1800)
    parts = sorted(work.glob("part*.ogg"))
    if not parts:
        raise STTError("could not prepare the audio")
    return [(p, i * CHUNK_SEC) for i, p in enumerate(parts)]


def _groq_piece(path: Path, key: str, lang: str | None, prompt: str) -> dict:
    data = {"model": "whisper-large-v3", "response_format": "verbose_json", "temperature": "0"}
    if lang:
        data["language"] = lang
    # No prompt: tests showed a prompt makes Groq skip whole sentences.
    files = [("file", (path.name, path.read_bytes(), "audio/ogg")),
             ("timestamp_granularities[]", (None, "word")), ("timestamp_granularities[]", (None, "segment"))]
    r = httpx.post(GROQ_URL, data=data, files=files, headers={"Authorization": f"Bearer {key}"},
                   timeout=httpx.Timeout(300, connect=15))
    if r.status_code == 429:
        raise STTError("groq rate limit")
    if r.status_code != 200:
        raise STTError(f"groq {r.status_code}: {r.text[:200]}")
    return r.json()


def _gemini_piece(path: Path, key: str, lang: str | None, model: str = "gemini-2.5-flash") -> list[dict]:
    lang_txt = {"ar": "Arabic", "en": "English", "fr": "French"}.get(lang or "", "the spoken language")
    prompt = (f"Transcribe this audio word for word in {lang_txt}, with correct punctuation. "
              "Do not translate, summarise or skip anything. Return only JSON: "
              '[{"start": seconds, "end": seconds, "text": "..."}] with one item per sentence.')
    body = {"contents": [{"parts": [{"inline_data": {"mime_type": "audio/ogg", "data": base64.b64encode(path.read_bytes()).decode()}},
                                    {"text": prompt}]}],
            "generationConfig": {"temperature": 0, "responseMimeType": "application/json", "maxOutputTokens": 65000,
                                 "thinkingConfig": {"thinkingBudget": 0}}}
    r = httpx.post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                   json=body, headers={"x-goog-api-key": key}, timeout=httpx.Timeout(600, connect=15))
    if r.status_code != 200:
        raise STTError(f"gemini {r.status_code}: {r.text[:200]}")
    cands = r.json().get("candidates") or []
    text = "".join(p.get("text", "") for p in ((cands[0].get("content") or {}).get("parts") or [])) if cands else ""
    m = re.search(r"\[.*\]", text, re.S)
    if not m:
        raise STTError("gemini returned no transcript")
    return [s for s in json.loads(m.group(0)) if str(s.get("text", "")).strip()]


def transcribe(audio: str, lang: str | None, prompt: str, split_by_words: Callable,
               on_progress: Callable[[float], None] | None = None,
               is_canceled: Callable[[], bool] | None = None) -> dict:
    k = load_secrets()
    groq = keys_for(k, "GROQ_API_KEY")
    gem = gemini_keys(k)
    if not groq and not gem:
        raise STTError("No cloud speech key (GROQ_API_KEY or GEMINI_API_KEY) is set.")
    duration = _duration(audio)
    with tempfile.TemporaryDirectory(prefix="ps-stt-") as tmp:
        parts = _chunks(audio, Path(tmp))
        segs: list[dict] = []
        detected = None
        used = set()
        for idx, (piece, offset) in enumerate(parts):
            if is_canceled and is_canceled():
                break
            done = False
            # 1) Gemini: complete and well punctuated (tests: Groq skipped intro sentences).
            for key in gem:
                try:
                    for s in _gemini_piece(piece, key, lang):
                        segs.append({"start": round(float(s.get("start", 0)) + offset, 2),
                                     "end": round(float(s.get("end", 0)) + offset, 2), "text": str(s["text"]).strip()})
                    used.add("gemini-2.5-flash")
                    done = True
                    break
                except (STTError, httpx.HTTPError, ValueError):
                    continue
            # 2) Groq whisper-large-v3: very fast, word timestamps.
            if not done:
                for key in groq:
                    try:
                        res = _groq_piece(piece, key, lang, prompt)
                    except (STTError, httpx.HTTPError):
                        continue
                    detected = detected or res.get("language")
                    words = [{"start": w["start"] + offset, "end": w["end"] + offset, "word": " " + w["word"].strip()}
                             for w in res.get("words") or []]
                    seg_chars = sum(len(s.get("text", "")) for s in res.get("segments") or [])
                    lines = split_by_words(words) if words else []
                    # Use word timing only when it kept (almost) all the text.
                    if lines and sum(len(x["text"]) for x in lines) >= 0.9 * seg_chars:
                        segs.extend(lines)
                    else:
                        segs.extend({"start": round(s["start"] + offset, 2), "end": round(s["end"] + offset, 2),
                                     "text": s["text"].strip()} for s in res.get("segments") or [] if s.get("text", "").strip())
                    used.add("groq whisper-large-v3")
                    done = True
                    break
            # 3) Gemini Flash-Lite as the last resort.
            if not done:
                for key in gem:
                    try:
                        for s in _gemini_piece(piece, key, lang, "gemini-2.5-flash-lite"):
                            segs.append({"start": round(float(s.get("start", 0)) + offset, 2),
                                         "end": round(float(s.get("end", 0)) + offset, 2), "text": str(s["text"]).strip()})
                        used.add("gemini-2.5-flash-lite")
                        done = True
                        break
                    except (STTError, httpx.HTTPError, ValueError):
                        continue
            if not done:
                raise STTError("All cloud speech services failed for part %d." % (idx + 1))
            if on_progress:
                on_progress(0.1 + 0.9 * (idx + 1) / len(parts))
    return {"segments": segs, "lang": detected if (detected and len(detected) <= 3) else (lang or _lang_name(detected)),
            "duration": duration, "engine": " + ".join(sorted(used)) or "cloud"}


def _lang_name(name: str | None) -> str | None:
    return {"arabic": "ar", "english": "en", "french": "fr"}.get((name or "").lower(), name)
