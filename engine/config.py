"""Paths, settings and secrets for the Playlist Scope engine.

The engine runs on the user's own PC. Everything it writes goes to
%LOCALAPPDATA%/PlaylistScope (state, cache) or the downloads folder the
user picks (default: ~/Videos/Playlist Scope). Nothing is written next to
the source code, because the source folder may be synced by Google Drive.
"""
from __future__ import annotations

import glob
import json
import os
import shutil
import threading
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = ENGINE_DIR.parent
HOME = Path.home()
WORK_ROOT = HOME / "Downloads" / "New PC"  # owner's work root; optional

DATA_DIR = Path(os.environ.get("PS_DATA_DIR") or (Path(os.environ.get("LOCALAPPDATA", HOME / ".local" / "share")) / "PlaylistScope"))
AUDIO_CACHE = DATA_DIR / "audio"
TRANSCRIPT_CACHE = DATA_DIR / "transcripts"
CLIPS_TMP = DATA_DIR / "clips-tmp"
SETTINGS_FILE = DATA_DIR / "settings.json"
for _d in (DATA_DIR, AUDIO_CACHE, TRANSCRIPT_CACHE, CLIPS_TMP):
    _d.mkdir(parents=True, exist_ok=True)

# Phone mode (PS_LAN=1): share the app on the home Wi-Fi. Other devices must
# open the secret link (it carries PHONE_TOKEN); this PC itself needs nothing.
LAN = os.environ.get("PS_LAN") == "1"
HOST = os.environ.get("PS_HOST") or ("0.0.0.0" if LAN else "127.0.0.1")
PORT = int(os.environ.get("PS_PORT") or os.environ.get("PORT") or "8775")
# Cloud mode: the engine answers to these host names (comma list, or "*"),
# and every API call must carry PS_ACCESS_TOKEN.
PUBLIC_HOSTS = [h.strip().lower() for h in os.environ.get("PS_PUBLIC_HOST", "").split(",") if h.strip()]
EXTRA_ORIGINS = [o.strip() for o in os.environ.get("PS_ALLOWED_ORIGINS", "").split(",") if o.strip()]

DEFAULT_SETTINGS = {
    "download_dir": os.environ.get("PS_DOWNLOAD_DIR") or str(HOME / "Videos" / "Playlist Scope"),
    "max_parallel_downloads": 3,
    "fragments_per_download": 8,
    "default_quality": "1080",
    "whisper_model": "large-v3-turbo",  # fast first pass (~80x real time on an RTX 4070)
    "whisper_batched": True,
    "arabic_double_check": True,  # Arabic: large-v3 listens again and marks every word the two models hear differently
    "auto_whisper": False,  # run Whisper automatically when YouTube only has auto-captions
    "auto_transcribe_downloads": False,  # transcribe every finished download
    "whisper_backend": "auto",  # auto | local (this PC's GPU/CPU) | cloud (Groq/Gemini speech APIs)
    "storage_auto": True,  # clean what is not needed by itself, once a day (storage.py)
    "free_gpu": True,  # no GPU here: listen on the owner's free Hugging Face GPU first (free_gpu.py)
    "ai_backend": "auto",  # auto (free cloud keys, local last) | local (this PC's model first) | local_only
}

_settings_lock = threading.Lock()


def phone_token() -> str:
    """Secret for phone mode, made once and kept in the data folder."""
    import secrets
    f = DATA_DIR / "phone-token.txt"
    try:
        t = f.read_text(encoding="utf-8").strip()
        if len(t) >= 24:
            return t
    except OSError:
        pass
    t = secrets.token_urlsafe(24)
    f.write_text(t, encoding="utf-8")
    return t


PHONE_TOKEN = phone_token() if LAN else ""


def load_settings() -> dict:
    with _settings_lock:
        data = dict(DEFAULT_SETTINGS)
        try:
            data.update(json.loads(SETTINGS_FILE.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            pass
        return data


def save_settings(patch: dict) -> dict:
    allowed = set(DEFAULT_SETTINGS)
    current = load_settings()
    for k, v in patch.items():
        if k in allowed:
            current[k] = v
    current["max_parallel_downloads"] = max(1, min(8, int(current["max_parallel_downloads"])))
    current["fragments_per_download"] = max(1, min(32, int(current["fragments_per_download"])))
    if current.get("ai_backend") not in ("auto", "local", "local_only"):
        current["ai_backend"] = "auto"
    if current.get("whisper_backend") not in ("auto", "local", "cloud"):
        current["whisper_backend"] = "auto"
    # Only plain Whisper size names: a repo path here would make the engine download
    # any model from the internet.
    import re as _re
    if not _re.fullmatch(r"(tiny|base|small|medium|large(-v[123])?(-turbo)?|turbo|distil-[a-z0-9.-]+)(\.en)?",
                         str(current.get("whisper_model", ""))):
        current["whisper_model"] = DEFAULT_SETTINGS["whisper_model"]
    with _settings_lock:
        SETTINGS_FILE.write_text(json.dumps(current, indent=2), encoding="utf-8")
    return current


def find_binary(name: str) -> str | None:
    """Find an executable on PATH, then in the owner's claude-tools/bin."""
    found = shutil.which(name)
    if found:
        return found
    for cand in (WORK_ROOT / "claude-tools" / "bin" / f"{name}.exe", PROJECT_DIR / "bin" / f"{name}.exe"):
        if cand.exists():
            return str(cand)
    return None


FFMPEG = find_binary("ffmpeg")
FFPROBE = find_binary("ffprobe")
NODE = find_binary("node")
ARIA2C = find_binary("aria2c")

# Whisper models: reuse the owner's shared Hugging Face cache when it exists.
_hf = WORK_ROOT / "claude-tools" / "hf-cache"
if "HF_HOME" not in os.environ and _hf.exists():
    os.environ["HF_HOME"] = str(_hf)


def add_cuda_dll_dirs() -> None:
    """faster-whisper on Windows needs cuBLAS/cuDNN DLLs from the nvidia-* wheels."""
    try:
        import nvidia  # type: ignore
    except ImportError:
        return
    for base in list(getattr(nvidia, "__path__", [])):
        for d in glob.glob(os.path.join(base, "*", "bin")):
            try:
                os.add_dll_directory(d)
            except (OSError, AttributeError):
                pass
            os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")


# ---------------------------------------------------------------- secrets
import re as _re

# Any KEY_NAME that looks like a provider key or engine setting is accepted.
SECRET_RE = _re.compile(r"^(?:[A-Z0-9]+_API_KEY(?:_[A-Z0-9]+)?|GOOGLE_AI_KEY_\d+|LOCAL_LLM_URL|PS_ACCESS_TOKEN|YTDLP_PROXY|YTDLP_COOKIES_FILE|TELEGRAM_API_ID|TELEGRAM_API_HASH|HF_TOKEN|FAHM_HF_SPACE|FAHM_EAR_KEY|CLAUDE_CODE_OAUTH_TOKEN)$")


def _parse_env_file(path: Path) -> dict:
    out = {}
    try:
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if SECRET_RE.match(k) and v:
                out[k] = v
    except OSError:
        pass
    return out


def load_secrets() -> dict:
    """Merge keys from (lowest to highest priority): the owner's secrets file,
    engine/.env, then real environment variables. Values never leave this PC
    except in the Authorization header of the provider they belong to."""
    keys: dict = {}
    files = [
        Path(os.environ["PS_SECRETS_FILE"]) if os.environ.get("PS_SECRETS_FILE") else None,
        WORK_ROOT / "claude-secrets" / "llm-provider-keys.txt",
        WORK_ROOT / "claude-secrets" / "llm-keys-extra.txt",
        WORK_ROOT / "claude-secrets" / "fahm-hf-token.txt",  # the free cloud GPU (free_gpu.py)
        ENGINE_DIR / ".env",
    ]
    for f in files:
        if f and f.exists():
            keys.update(_parse_env_file(f))
    for name, value in os.environ.items():
        if value and SECRET_RE.match(name):
            keys[name] = value
    return keys
