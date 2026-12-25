"""AI router: picks the best AI and the best model for each job.

Every key in claude-secrets becomes one or more "slots" (a key + a model). Each job the app
does (study notes, lesson pack, proofreading, research, line polish, translation, pictures,
chat) says what matters for it: quality, speed, cost. The router scores every slot for the
job and tries them best first:

    score = quality * wq + speed * ws - cost * wc + what we measured (success rate, speed)

Starting scores are our own estimates (see MODELS); they are corrected by real use: every
call is counted (ok / failed / how long), and a slot that fails often or is slow drops down.
"auto" mode does all of this alone; "manual" mode uses the order the user set per job.
Keys never leave the PC: the router only shows which provider and which key number.
"""
from __future__ import annotations

import json
import threading
import time

from config import DATA_DIR, load_settings, load_secrets

STATS_FILE = DATA_DIR / "ai_stats.json"
ORDER_FILE = DATA_DIR / "ai_order.json"

# Our estimates, 1-10. q_ar = quality on Arabic and Islamic text; q = general quality;
# speed = how fast it answers; cost: 0 free, 1 cheap, 2 paid, 3 expensive.
MODELS = [
    # id,                 provider,    model,                                     q_ar q  speed cost ctx      vision long
    # Claude through the owner's claude.ai plan (Claude Code on this PC): already paid for,
    # so cheaper than the API; Opus counts heavier on the plan's limits, so it stays "paid".
    ("claude-sub-sonnet", "claude_sub", "sonnet",                                 9, 9, 5, 1, 190_000, False, True),
    ("claude-sub-opus",   "claude_sub", "opus",                                   10, 10, 4, 2, 190_000, False, True),
    ("claude-sonnet",     "anthropic", "claude-sonnet-5-5",                       9, 9, 6, 2, 190_000, True, True),
    ("claude-haiku",      "anthropic", "claude-haiku-5-5",                        7, 7, 9, 1, 190_000, True, True),
    ("claude-opus",       "anthropic", "claude-opus-5-5",                         10, 10, 4, 3, 190_000, True, True),
    ("gemini-flash",      "gemini",    "gemini-2.5-flash",                        7, 7, 8, 0, 900_000, True, True),
    ("gemini-lite",       "gemini",    "gemini-2.5-flash-lite",                   5, 5, 10, 0, 900_000, True, True),
    ("groq-oss",          "groq",      "openai/gpt-oss-120b",                     5, 7, 10, 0, 7_000, False, False),
    ("cerebras-oss",      "cerebras",  "gpt-oss-120b",                            5, 7, 10, 0, 60_000, False, True),
    ("deepseek",          "deepseek",  "deepseek-chat",                           6, 7, 6, 1, 60_000, False, True),
    ("mistral-small",     "mistral",   "mistral-small-latest",                    4, 6, 8, 0, 120_000, False, True),
    ("openrouter-free",   "openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free", 5, 7, 4, 0, 60_000, False, True),
    ("nvidia",            "nvidia",    "nvidia/nemotron-3-ultra-550b-a55b",       5, 7, 5, 0, 120_000, False, True),
    ("zai-glm",           "zai",       "glm-4.5-flash",                           5, 6, 6, 0, 100_000, False, True),
    ("groq-qwen",         "groq",      "qwen/qwen3.8-27b",                        5, 6, 10, 0, 7_000, False, False),
    ("local",             "local",     "this PC's model",                         3, 4, 3, 0, 30_000, True, True),
]
FIELDS = ("id", "provider", "model", "q_ar", "q", "speed", "cost", "ctx", "vision", "long")
CATALOG = {m[0]: dict(zip(FIELDS, m)) for m in MODELS}

PROVIDER_KEY = {"anthropic": "ANTHROPIC_API_KEY", "groq": "GROQ_API_KEY", "cerebras": "CEREBRAS_API_KEY",
                "deepseek": "DEEPSEEK_API_KEY", "mistral": "MISTRAL_API_KEY", "openrouter": "OPENROUTER_API_KEY",
                "nvidia": "NVIDIA_API_KEY", "zai": "ZAI_API_KEY"}
PROVIDER_NAME = {"claude_sub": "Claude (your plan)", "anthropic": "Anthropic (Claude API)", "gemini": "Google Gemini", "groq": "Groq", "cerebras": "Cerebras",
                 "deepseek": "DeepSeek", "mistral": "Mistral", "openrouter": "OpenRouter", "nvidia": "NVIDIA",
                 "zai": "Z.ai (GLM)", "local": "This PC (LM Studio / Ollama)"}

# What each job needs. arabic: use q_ar instead of q. min_q: never pick below this unless
# nothing else answers. long: needs long answers (thousands of words).
TASKS = {
    "notes_ar":  {"label": "Study notes (Arabic lessons)", "wq": 3.0, "ws": 0.6, "wc": 0.8, "arabic": True, "min_q": 7, "long": True},
    "notes":     {"label": "Study notes (other languages)", "wq": 2.0, "ws": 1.0, "wc": 1.2, "arabic": False, "min_q": 6, "long": True},
    "pack":      {"label": "Lesson pack (slides + guidebook)", "wq": 3.0, "ws": 0.4, "wc": 1.0, "arabic": True, "min_q": 8, "long": True},
    "proofread": {"label": "Proofreading (spelling, grammar, rules)", "wq": 3.5, "ws": 0.4, "wc": 0.6, "arabic": True, "min_q": 8, "long": False},
    "research":  {"label": "Research in the books (plan + pick quotes)", "wq": 2.0, "ws": 1.2, "wc": 1.5, "arabic": True, "min_q": 6, "long": False},
    "masala":    {"label": "A question laid out from the books (تصوير المسائل)", "wq": 3.5, "ws": 0.6, "wc": 0.6, "arabic": True, "min_q": 8, "long": True},
    "ocr":       {"label": "Reading pictures and scans", "wq": 2.5, "ws": 1.0, "wc": 1.0, "arabic": True, "min_q": 6, "long": True, "vision": True},
    "polish":    {"label": "Cleaning transcript lines", "wq": 1.5, "ws": 1.5, "wc": 2.0, "arabic": True, "min_q": 5, "long": True},
    "translate": {"label": "Translation", "wq": 2.0, "ws": 1.2, "wc": 1.5, "arabic": True, "min_q": 6, "long": True},
    "ask":       {"label": "Answers from your own notes", "wq": 3.0, "ws": 1.2, "wc": 0.8, "arabic": True, "min_q": 8, "long": False},
    "chat":      {"label": "Questions and quick answers", "wq": 1.2, "ws": 2.0, "wc": 2.0, "arabic": False, "min_q": 5, "long": False},
}
DEFAULT_TASK = "chat"
_lock = threading.Lock()


# ------------------------------------------------------------ measured use
def _load(f, default):
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


_stats: dict = _load(STATS_FILE, {})


def record(slot: str, task: str, ok: bool, ms: int, kind: str = "", tokens: int = 0, out_chars: int = 0):
    """Count one call. Kept per slot: calls, ok, fails, average time (recent calls weigh more)."""
    with _lock:
        s = _stats.setdefault(slot, {"calls": 0, "ok": 0, "fail": 0, "ms": 0, "tokens": 0, "last": 0, "last_error": "", "tasks": {}})
        s["calls"] += 1
        s["last"] = time.time()
        s["tasks"][task] = s["tasks"].get(task, 0) + 1
        if ok:
            s["ok"] += 1
            s["ms"] = int(ms if not s["ms"] else 0.7 * s["ms"] + 0.3 * ms)
            s["tokens"] += int(tokens)
            if out_chars and ms > 0:   # speed as text per second: fair for short and long jobs alike
                cps = out_chars * 1000 / ms
                s["cps"] = round(cps if not s.get("cps") else 0.7 * s["cps"] + 0.3 * cps, 1)
            s["last_error"] = ""
        else:
            s["fail"] += 1
            s["last_error"] = kind
        try:
            STATS_FILE.write_text(json.dumps(_stats), encoding="utf-8")
        except OSError:
            pass


def stats() -> dict:
    with _lock:
        return json.loads(json.dumps(_stats))


# ------------------------------------------------------------ slots
def slots(keys_for, gemini_keys) -> list[dict]:
    """Every (key, model) pair we can use. Label = what the cascade calls it, e.g. claude-sonnet#2."""
    k = load_secrets()
    out = []
    for mid, m in CATALOG.items():
        prov = m["provider"]
        if prov == "local":
            vals = ["local"]
        elif prov == "claude_sub":
            import llm
            vals = ["plan"] if llm.claude_sub_status()["ok"] else []
        elif prov == "gemini":
            vals = gemini_keys(k)
        else:
            vals = keys_for(k, PROVIDER_KEY[prov])
        for i, key in enumerate(vals):
            out.append({**m, "slot": mid if i == 0 else f"{mid}#{i + 1}", "key": key, "key_no": i + 1, "keys": len(vals)})
    return out


def _live(slot: str) -> float:
    """Correction from real use: -4 .. +1. Few calls = no correction."""
    s = _stats.get(slot)
    if not s or s["calls"] < 3:
        return 0.0
    rate = s["ok"] / s["calls"]
    adj = (rate - 0.9) * 10          # 100% ok = +1, 50% ok = -4
    if s.get("cps"):
        adj -= min(2.0, max(0.0, (40 - s["cps"]) / 15))  # under 40 characters a second costs up to 2
    return max(-4.0, min(1.0, adj))


def score(slot: dict, task: str) -> tuple[float, str]:
    t = TASKS.get(task) or TASKS[DEFAULT_TASK]
    q = slot["q_ar"] if t["arabic"] else slot["q"]
    s = q * t["wq"] + slot["speed"] * t["ws"] - slot["cost"] * 3 * t["wc"] + _live(slot["slot"])
    why = [f"quality {q}/10", f"speed {slot['speed']}/10", ("in your plan" + (", uses more of it" if slot["cost"] > 1 else "")) if slot.get("provider") == "claude_sub"
           else ["free", "cheap", "paid", "costly"][slot["cost"]]]
    if q < t["min_q"]:
        s -= 40
        why.append("below the quality this job needs")
    if t.get("long") and not slot["long"]:
        s -= 15
        why.append("short answers only")
    if t.get("vision") and not slot["vision"]:
        s -= 100
        why.append("cannot see pictures")
    lv = _live(slot["slot"])
    if lv:
        why.append(f"measured {'+' if lv > 0 else ''}{lv:.1f}")
    return round(s, 2), " · ".join(why)


def mode() -> str:
    return _load(ORDER_FILE, {}).get("mode", "auto")


def manual_order() -> dict:
    return _load(ORDER_FILE, {}).get("order", {})


def save(mode_: str | None = None, order: dict | None = None) -> dict:
    with _lock:
        cur = _load(ORDER_FILE, {})
        if mode_ in ("auto", "manual"):
            cur["mode"] = mode_
        if isinstance(order, dict):
            o = cur.setdefault("order", {})
            for task, ids in order.items():
                if task in TASKS and isinstance(ids, list):
                    o[task] = [str(x) for x in ids][:60]
        ORDER_FILE.write_text(json.dumps(cur), encoding="utf-8")
        return cur


def ranked(task: str, keys_for, gemini_keys) -> list[dict]:
    """All slots for a job, best first, with score and reason."""
    task = task if task in TASKS else DEFAULT_TASK
    all_slots = slots(keys_for, gemini_keys)
    for s in all_slots:
        s["score"], s["why"] = score(s, task)
    auto = sorted(all_slots, key=lambda s: -s["score"])
    if mode() == "manual" and manual_order().get(task):
        pos = {sid: i for i, sid in enumerate(manual_order()[task])}
        auto = sorted(auto, key=lambda s: (pos.get(s["slot"], 10_000), -s["score"]))
    # the PC's own model is always the very last way out, unless the user moved it
    if not (mode() == "manual" and "local" in manual_order().get(task, [])):
        auto = [s for s in auto if s["provider"] != "local"] + [s for s in auto if s["provider"] == "local"]
    return auto


def guess_task(req: dict) -> str:
    if req.get("task") in TASKS:
        return req["task"]
    if req.get("prefer") == "claude":
        return "notes_ar"
    return DEFAULT_TASK
