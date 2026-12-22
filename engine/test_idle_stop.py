"""The cloud engine stops itself when idle, and the PC's pull stops only what it woke."""
import time

import cloud_sync
import idle_stop
import pytest


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setattr(idle_stop, "_s", {"started": time.time(), "last": 0.0, "open": 0})


def free():
    return False


def test_health_and_sync_do_not_count():
    for p in ("/api/engine/health", "/api/cloud/export", "/api/cloud/idle", "/index.html"):
        with idle_stop.use(p):
            assert not idle_stop.state(free)["busy"]
    assert idle_stop.state(free)["used"] is False
    with idle_stop.use("/api/study"):
        assert idle_stop.state(free)["busy"]
    assert idle_stop.state(free)["used"] and not idle_stop.state(free)["busy"]


def test_an_error_in_a_request_closes_it():
    with pytest.raises(ValueError), idle_stop.use("/api/study"):
        raise ValueError
    assert not idle_stop.state(free)["busy"]


def test_due_only_after_the_quiet_time():
    assert not idle_stop.due(free)
    idle_stop._s["started"] -= idle_stop.IDLE + 1
    assert idle_stop.due(free) and not idle_stop.due(lambda: True)
    with idle_stop.use("/api/study"):
        pass
    assert not idle_stop.due(free)


def test_working():
    assert idle_stop.working([], [{"status": "done"}, {"status": "working"}])
    assert idle_stop.working([{"status": "done", "check": "running"}])
    assert not idle_stop.working([{"status": "paused"}, {"status": "error"}, {"status": "done", "check": "done"}])


def test_watcher_stops_once_idle_and_never_on_the_pc(monkeypatch):
    asked = []
    monkeypatch.setattr(idle_stop, "ask_stop", lambda t: asked.append(t))
    monkeypatch.setattr(idle_stop, "IDLE", 0.2)
    monkeypatch.delenv("PS_CLOUD", raising=False)
    assert idle_stop.start(free, "k", every=0.05) is False
    monkeypatch.setenv("PS_CLOUD", "sandbox")
    assert idle_stop.start(free, "") is False
    work = {"on": True}
    assert idle_stop.start(lambda: work["on"], "k", every=0.05)
    time.sleep(0.5)
    assert not asked
    work["on"] = False
    time.sleep(0.1)
    assert not asked          # the quiet time starts when the work ends
    time.sleep(0.4)
    work["on"] = True
    assert asked and set(asked) == {"k"}


def test_server_route():
    import server
    from fastapi.testclient import TestClient
    r = TestClient(server.app, base_url="http://127.0.0.1").get("/api/cloud/idle", headers={"Authorization": f"Bearer {server.ACCESS_TOKEN}"})
    assert r.status_code == 200 and set(r.json()) == {"used", "busy", "idle_s"}


class R:
    def __init__(self, j, code=200):
        self.j, self.status_code, self.content = j, code, b""

    def json(self):
        return self.j


@pytest.mark.parametrize("already,idle,stops", [
    (False, {"used": False, "busy": False}, True),
    (True, {"used": False, "busy": False}, False),   # it was awake before: not ours to stop
    (False, {"used": True, "busy": False}, False),   # the phone began to use it
    (False, {"used": False, "busy": True}, False),
    (False, {"ok": True}, False)])                   # an older engine without this answer
def test_pull_stops_only_what_it_woke(monkeypatch, already, idle, stops):
    sent = []

    class C:
        def __init__(self, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): pass
        def get(self, url, **k): return R(idle)

        def post(self, url, json=None, **k):
            sent.append(json["action"])
            return R({"url": "https://e", "already": already})
    monkeypatch.setattr(cloud_sync.httpx, "Client", C)
    monkeypatch.setattr(cloud_sync, "_copy", lambda *a: {"added": 1})
    assert cloud_sync.pull("sandbox", "https://s", "t") == {"added": 1}
    assert sent == ["start"] + ["stop"] * stops
