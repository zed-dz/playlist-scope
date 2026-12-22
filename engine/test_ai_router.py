"""Tests for the AI router: scoring, manual order, local model last, live correction.
No keys and no network: secrets and files are replaced with test values."""
import ai_router as r
import llm


def fake_keys(k, prefix):
    return [k[n] for n in sorted(k) if n == prefix or n.startswith(prefix + "_")]


def fake_gemini(k):
    return [k["GEMINI_API_KEY"]]


SECRETS = {"ANTHROPIC_API_KEY": "a1", "ANTHROPIC_API_KEY_2": "a2", "GEMINI_API_KEY": "g1",
           "GROQ_API_KEY": "q1", "CEREBRAS_API_KEY": "c1"}


def setup(monkeypatch, tmp_path, stats=None, plan=False):
    monkeypatch.setattr(llm, "claude_sub_status", lambda refresh=False: {"ok": plan, "why": "test"})
    monkeypatch.setattr(r, "load_secrets", lambda: dict(SECRETS))
    monkeypatch.setattr(r, "ORDER_FILE", tmp_path / "order.json")
    monkeypatch.setattr(r, "STATS_FILE", tmp_path / "stats.json")
    monkeypatch.setattr(r, "_stats", stats or {})


def rank(task):
    return r.ranked(task, fake_keys, fake_gemini)


def test_second_key_gets_its_own_slot(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path)
    ids = [s["slot"] for s in rank("chat")]
    assert "claude-sonnet" in ids and "claude-sonnet#2" in ids


def test_arabic_notes_pick_claude_and_chat_picks_a_free_fast_one(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path)
    assert rank("notes_ar")[0]["provider"] == "anthropic"
    assert rank("chat")[0]["cost"] == 0


def test_ocr_never_starts_with_a_blind_model(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path)
    assert rank("ocr")[0]["vision"]


def test_local_model_is_last_in_auto(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path)
    for task in r.TASKS:
        order = rank(task)
        assert order[-1]["provider"] == "local"


def test_manual_order_wins(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path)
    r.save("manual", {"chat": ["claude-opus", "local"]})
    order = [s["slot"] for s in rank("chat")]
    assert order[:2] == ["claude-opus", "local"]
    r.save("auto")
    assert rank("chat")[0]["slot"] != "claude-opus"


def test_failing_slot_moves_down(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path)
    first = rank("notes_ar")[0]["slot"]
    bad = {first: {"calls": 10, "ok": 2, "fail": 8, "ms": 60_000, "tasks": {}}}
    setup(monkeypatch, tmp_path, bad)
    assert rank("notes_ar")[0]["slot"] != first


def test_guess_task():
    assert r.guess_task({"task": "pack"}) == "pack"
    assert r.guess_task({"task": "nope"}) == r.DEFAULT_TASK
    assert r.guess_task({"prefer": "claude"}) == "notes_ar"


def test_claude_plan_goes_before_paid_api_when_connected(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path, plan=True)
    order = rank("notes_ar")
    assert order[0]["provider"] == "claude_sub"
    assert [s["slot"] for s in order].index("claude-sonnet") > 0
    assert rank("chat")[0]["provider"] != "claude_sub"   # quick jobs stay on free keys


def test_no_plan_slots_when_not_signed_in(monkeypatch, tmp_path):
    setup(monkeypatch, tmp_path, plan=False)
    assert not any(s["provider"] == "claude_sub" for s in rank("notes_ar"))


def test_plain_prompt_keeps_roles_only_for_many_messages():
    assert llm._plain_prompt({"messages": [{"role": "user", "content": "hi"}]}) == "hi"
    two = llm._plain_prompt({"messages": [{"role": "user", "content": "a"}, {"role": "assistant", "content": [{"type": "text", "text": "b"}]}]})
    assert "[user]" in two and "[assistant]\nb" in two


def test_sub_stream_text_joins_every_message():
    import json as _j
    import llm
    lines = [
        _j.dumps({"type": "system", "subtype": "init"}),
        _j.dumps({"type": "assistant", "message": {"content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": '{"a": [1,'}]}}),
        _j.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": ' 2]}'}]}}),
        _j.dumps({"type": "result", "is_error": False, "result": " 2]}"}),
    ]
    text, res = llm.sub_stream_text("\n".join(lines))
    assert text == '{"a": [1, 2]}' and res["is_error"] is False
    assert llm.sub_stream_text("not json") == ("", None)


def test_cascade_retries_a_refused_big_output_size(monkeypatch):
    import llm
    seen = []

    def fake(req):
        seen.append(req["max_tokens"])
        if req["max_tokens"] > 8192:
            raise llm.ProviderError("x", "bad_request", 400, "max_tokens is too large: 16000")
        return "ok"
    monkeypatch.setattr(llm, "build_chain", lambda req, user_key=None: [("x", 100_000, fake)])
    monkeypatch.setattr(llm, "COOLDOWN", {})
    r = llm.complete({"messages": [{"role": "user", "content": "hi"}], "max_tokens": 16000, "task": "chat"})
    assert seen == [16000, 8192] and r["content"][0]["text"] == "ok"
