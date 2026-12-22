"""An Arabic voice for "Listen to your notes" on computers that have none.

Piper (open source, runs on the CPU, works offline). The voice file (63 MB) is fetched once,
the first time someone presses Listen. The app never sends it verses.
"""
from __future__ import annotations

import io
import threading
import wave

import config

DIR = config.DATA_DIR / "models" / "piper"
NAME = "ar_JO-kareem-medium.onnx"
URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/"
_lock = threading.Lock()
_voice = None


def _fetch() -> None:
    import httpx
    DIR.mkdir(parents=True, exist_ok=True)
    for f in (NAME + ".json", NAME):
        if (DIR / f).exists():
            continue
        tmp = DIR / (f + ".part")
        with httpx.stream("GET", URL + f, follow_redirects=True, timeout=60) as r:
            r.raise_for_status()
            with open(tmp, "wb") as out:
                for b in r.iter_bytes(1 << 20):
                    out.write(b)
        tmp.replace(DIR / f)


def say(text: str, rate: float = 1.0) -> bytes:
    """WAV bytes. One at a time: the voice keeps state while it speaks."""
    global _voice
    from piper import PiperVoice, SynthesisConfig
    with _lock:
        if _voice is None:
            _fetch()
            _voice = PiperVoice.load(str(DIR / NAME))
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            _voice.synthesize_wav(text, w, syn_config=SynthesisConfig(length_scale=1 / max(.5, min(2.0, rate))))
        return buf.getvalue()
