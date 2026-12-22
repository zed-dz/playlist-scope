"""The cloud engine stops itself when nobody uses it (it costs money while it runs).

Only on a cloud engine (PS_CLOUD). Idle = no request for IDLE seconds and no work going on.
The health check and the PC's own sync do not count as use: an app left open on a phone asks for
health every 10 seconds and must not keep the engine awake.
The engine cannot stop its own sandbox, so it asks the website to (/api/engine-cloud).
"""
from __future__ import annotations

import os
import threading
import time

IDLE = float(os.environ.get("PS_IDLE_MINUTES") or 20) * 60
SITE = os.environ.get("PS_SITE") or "https://playlist-scope.vercel.app"
QUIET = ("/api/engine/health", "/api/cloud/")
WORKING = {"queued", "waiting", "starting", "downloading", "processing", "running", "working"}

_lock = threading.Lock()
_s = {"started": time.time(), "last": 0.0, "open": 0}


def counts(path: str) -> bool:
    return path.startswith("/api/") and not path.startswith(QUIET)


class use:
    """`with idle_stop.use(path):` around a request. One that is still open counts as work."""

    def __init__(self, path: str):
        self.on = counts(path)

    def _mark(self, d: int):
        if self.on:
            with _lock:
                _s["open"] += d
                _s["last"] = time.time()

    def __enter__(self):
        self._mark(1)

    def __exit__(self, *a):
        self._mark(-1)


def working(*job_lists) -> bool:
    """True when a job in any of the lists still has something to do. The Arabic double check
    runs after a transcript is done, so it counts too."""
    return any(j.get("status") in WORKING or j.get("check") in ("waiting", "running") for jobs in job_lists for j in jobs)


def state(busy) -> dict:
    """What the PC asks before it stops an engine it woke: used = somebody else used it."""
    with _lock:
        last, open_ = _s["last"], _s["open"]
    return {"used": bool(last), "busy": bool(open_ or busy()), "idle_s": round(time.time() - (last or _s["started"]))}


def due(busy) -> bool:
    s = state(busy)
    return not s["busy"] and s["idle_s"] >= IDLE


def ask_stop(token: str) -> bool:
    import httpx
    try:
        r = httpx.post(f"{SITE}/api/engine-cloud", json={"action": "stop"},
                       headers={"Authorization": f"Bearer {token}"}, timeout=120)
        return r.status_code == 200
    except httpx.HTTPError:  # also when the stop cuts this very connection
        return False


def start(busy, token: str, every: float = 60) -> bool:
    if not os.environ.get("PS_CLOUD") or not token:
        return False

    def run():
        seen = 0.0   # when the last work was seen: 20 quiet minutes count from the end of the work
        while True:
            time.sleep(every)
            try:
                if busy():
                    seen = time.time()
                elif time.time() - seen >= IDLE and due(busy):
                    print("idle: stopping the cloud engine", flush=True)
                    ask_stop(token)
            except Exception as e:  # noqa: BLE001  the watcher must not die
                print(f"idle watcher: {type(e).__name__}: {e}"[:200], flush=True)
    threading.Thread(target=run, daemon=True, name="idle-stop").start()
    return True
