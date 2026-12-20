"""The second ear for Arabic: a small model of a different kind listens again, and the words it
hears differently from Whisper become marked doubts.

Model: lemura-arabic-asr-lite (FastConformer-CTC, 115M parameters, CC-BY-4.0), run as ONNX on the
CPU, so it needs no GPU and no 3 GB model load. Export: tools/export_lemura.py.

Measured 2026-12-20 on 7 real lessons (Telegram tafsir and fiqh + one YouTube lesson), with the mushaf
as the answer key on every recited ayah:
- lemura flagged 78-82% of the words Whisper turbo got wrong, and 7-9% of the words it got right;
- the old check (Whisper large-v3) flagged 27% of the wrong words and 29% of the right ones;
- lemura read 10 minutes of audio in 8-14 s on the CPU; large-v3 needed 26-50 s on the GPU
  plus a 3 GB model load.
"""
from __future__ import annotations

import collections
import json
import os
import threading

from config import DATA_DIR, TRANSCRIPT_CACHE

MODEL_DIR = DATA_DIR / "models" / "lemura-ar"
NAME = "lemura-arabic-asr-lite"
PIECE_SEC = 20.0  # the model reads short pieces; cut at the pauses between lines

RELEASE = "https://github.com/zed-dz/playlist-scope/releases/download/models-lemura-ar-v1/"
FILES = {  # file in MODEL_DIR: (asset name, sha256)
    "model.onnx": ("model.onnx",
                   "2c4d1c21902d7e63b87966c9f478c45f41745d56b4e76539d8c7b56cb2145be2"),
    "vocab.txt": ("vocab.txt",
                  "b6d21b3555fb3fc7a89942d677e80ce4f6274896b72544671510a9c10f2d62a3"),
}

_model = None
_lock = threading.Lock()
_fetch_lock = threading.Lock()
_spell: dict[str, str] | None = None


def installable() -> bool:
    """The runtime is here, so the model can be fetched when it is missing."""
    try:
        import onnx_asr  # noqa: F401
        return True
    except ImportError:
        return False


def available() -> bool:
    if not ((MODEL_DIR / "model.onnx").exists() and (MODEL_DIR / "vocab.txt").exists()):
        return False
    try:
        import onnx_asr  # noqa: F401
        return True
    except ImportError:
        return False


def _sha256(path) -> str:
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def ensure_model(progress=None, stop=None) -> bool:
    """Download the model once (about 460 MB) from the app's own GitHub release, if it is missing.
    Each file is checked against its sha256 before it is used. True when the model is ready."""
    try:
        import onnx_asr  # noqa: F401
    except ImportError:
        return False
    with _fetch_lock:
        if available():
            return True
        import httpx
        MODEL_DIR.mkdir(parents=True, exist_ok=True)
        sizes: dict[str, int] = {}
        done = 0
        for name, (asset, sha) in FILES.items():
            dest = MODEL_DIR / name
            if dest.exists():
                continue
            part = dest.with_suffix(dest.suffix + ".part")
            try:
                with httpx.stream("GET", RELEASE + asset, follow_redirects=True,
                                  timeout=httpx.Timeout(30.0, read=120.0)) as r:
                    r.raise_for_status()
                    sizes[name] = int(r.headers.get("content-length") or 0)
                    with open(part, "wb") as f:
                        for block in r.iter_bytes(1 << 20):
                            if stop and stop():
                                raise RuntimeError("stopped")
                            f.write(block)
                            done += len(block)
                            if progress and sizes[name]:
                                progress(min(1.0, done / max(1, sum(sizes.values()))))
                if _sha256(part) != sha:
                    raise RuntimeError(f"{name}: the download does not match its checksum")
                part.replace(dest)
            except Exception:  # noqa: BLE001
                part.unlink(missing_ok=True)
                return False
        return available()


def _load():
    global _model
    with _lock:
        if _model is None:
            import onnx_asr
            import onnxruntime as ort
            so = ort.SessionOptions()
            # half the cores: the PC stays usable while the check runs
            so.intra_op_num_threads = max(2, (os.cpu_count() or 4) // 2)
            _model = onnx_asr.load_model("nemo-conformer-ctc", str(MODEL_DIR), sess_options=so)
        return _model


def unload():
    global _model
    with _lock:
        _model = None


def pieces(segs: list[dict], limit: float = PIECE_SEC) -> list[tuple[float, float]]:
    """Group the transcript lines into stretches of up to `limit` seconds, cut between lines."""
    out: list[list[float]] = []
    for s in segs:
        st, en = float(s["start"]), float(s["end"])
        if out and en - out[-1][0] <= limit:
            out[-1][1] = en
        else:
            out.append([st, en])
    return [(a, b) for a, b in out]


def listen(audio_path: str, segs: list[dict], stop=None, progress=None) -> list[str] | None:
    """The model's words for the whole lesson, in order. None if `stop()` turned true."""
    from faster_whisper.audio import decode_audio
    audio = decode_audio(audio_path, sampling_rate=16000)
    m = _load()
    words: list[str] = []
    parts = pieces(segs)
    for i, (a, b) in enumerate(parts):
        if stop and stop():
            return None
        chunk = audio[int(max(0.0, a - 0.15) * 16000):int((b + 0.15) * 16000)]
        if len(chunk) > 1600:  # at least 0.1 s
            words.extend(m.recognize(chunk, sample_rate=16000).split())
        if progress:
            progress((i + 1) / max(1, len(parts)))
    return join_clitics(words)


def join_clitics(words: list[str]) -> list[str]:
    """The model sometimes writes the joined و / ف as a word of its own ("و سلم").
    In Arabic they are written onto the next word, as Whisper does."""
    out: list[str] = []
    i = 0
    while i < len(words):
        if words[i] in ("و", "ف") and i + 1 < len(words):
            out.append(words[i] + words[i + 1])
            i += 2
            continue
        out.append(words[i])
        i += 1
    return out


def speller() -> dict[str, str]:
    """This model writes plain letters (no hamza, ة as ه). To show a student a word spelled
    the normal way, map each plain form to the spelling most often seen in your own transcripts."""
    global _spell
    if _spell is not None:
        return _spell
    import doubts
    seen: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for f in TRANSCRIPT_CACHE.glob("*.json"):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if d.get("lang") not in ("ar", None):
            continue
        for w in (d.get("text") or "").split():
            w = doubts.HARAKAT.sub("", doubts._clean(w))  # plain letters, like the transcript
            k = doubts.norm(w)
            if k:
                seen[k][w] += 1
    _spell = {k: c.most_common(1)[0][0] for k, c in seen.items()}
    return _spell


def spell(word: str) -> str:
    import doubts
    return speller().get(doubts.norm(word), word)


_vocab: set[str] | None = None


def known(word: str) -> bool:
    """A real word: seen in your own transcripts, or in the mushaf."""
    global _vocab
    import doubts
    if _vocab is None:
        v = set(speller())
        try:
            import study
            for k, t in study.mushaf().items():
                if ":" in k and not k.startswith("name:"):
                    v.update(doubts.norm(w) for w in t.split())
        except Exception:  # noqa: BLE001
            pass
        _vocab = v
    return doubts.norm(word) in _vocab
