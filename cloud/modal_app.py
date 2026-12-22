"""The full Fahm engine on a cloud GPU (Modal), for when the PC is off.

Same code as the PC: engine/server.py with faster-whisper large-v3-turbo in float16 on an
NVIDIA L4, the lemura check, the mushaf checks, lesson packs (Chromium) and Claude through
the owner's plan (CLAUDE_CODE_OAUTH_TOKEN). Lessons and models live on a Modal Volume.

The GPU runs only while the app uses it: the container stops 10 minutes after the last call.
One container at most, so there is one engine with one job queue.

Deploy (cloud/modal_deploy.py does all of it):
    modal secret create fahm-engine --from-dotenv <secrets.env> --force
    modal deploy cloud/modal_app.py
"""
import os
import sys
from pathlib import Path

import modal

ENGINE = Path(__file__).resolve().parent.parent / "engine"
NV = "/usr/local/lib/python3.13/site-packages/nvidia"

image = (
    modal.Image.debian_slim(python_version="3.13")
    .apt_install("ffmpeg", "git", "curl", "ca-certificates", "nodejs", "npm", "fonts-noto-core")
    .pip_install_from_requirements(str(ENGINE / "requirements.txt"))
    .pip_install("nvidia-cublas-cu12", "nvidia-cudnn-cu12==9.*")
    .run_commands("python -m playwright install --with-deps chromium",
                  "npm install -g -s @anthropic-ai/claude-code")
    .env({
        "LD_LIBRARY_PATH": f"{NV}/cublas/lib:{NV}/cudnn/lib",
        "PS_DATA_DIR": "/data",
        "PS_DOWNLOAD_DIR": "/data/downloads",
        "PS_PUBLIC_HOST": "*",
        "PS_WHISPER_BACKEND": "local",
        "PS_CLOUD": "gpu",
        "HF_HOME": "/data/cache/hf",
        "PYTHONUNBUFFERED": "1",
    })
    .add_local_dir(str(ENGINE), "/srv/engine", ignore=["__pycache__", "*.pyc", ".env", "test_*.py"])
)

app = modal.App("fahm-engine")
data = modal.Volume.from_name("fahm-data", create_if_missing=True)


@app.function(
    image=image,
    gpu="L4",
    volumes={"/data": data},
    secrets=[modal.Secret.from_name("fahm-engine")],
    scaledown_window=600,   # 10 min idle, then the GPU stops (no cost while stopped)
    timeout=24 * 3600,
    max_containers=1,
)
@modal.concurrent(max_inputs=64)
@modal.asgi_app()
def engine():
    sys.path.insert(0, "/srv/engine")
    import server  # noqa: E402  (reads PS_ACCESS_TOKEN from the secret: every API call must carry it)
    if not server.ACCESS_TOKEN:
        raise RuntimeError("PS_ACCESS_TOKEN is missing from the fahm-engine secret")
    return server.app
