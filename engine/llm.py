"""LLM cascade: try free providers in order until one answers.

Input and output use the Anthropic Messages shape the browser app already
speaks: {system, messages, max_tokens} -> {content: [{type: "text", text}]}.
Keys come from config.load_secrets(); they never reach the browser.
"""
from __future__ import annotations

import json
import os
import time

import httpx

from config import load_secrets, load_settings

TIMEOUT = httpx.Timeout(120.0, connect=10.0)


class ProviderError(Exception):
    def __init__(self, provider: str, kind: str, status: int, message: str):
        super().__init__(message)
        self.provider, self.kind, self.status, self.message = provider, kind, status, message


def classify(status: int, body: str) -> str:
    b = body.lower()
    if status in (401, 403):
        return "auth"
    if status == 402 or "insufficient" in b or "balance" in b or "billing" in b:
        return "quota_exceeded"
    if status == 429:
        return "quota_exceeded" if ("quota" in b or "per day" in b or "daily" in b) else "rate_limit"
    if status == 413 or "context length" in b or "too long" in b or "maximum context" in b or "tokens per minute" in b:
        return "too_large"
    if status in (500, 502, 503, 504, 529) or "overloaded" in b:
        return "overload"
    if status == 400:
        return "invalid_request"
    return "server_error"


def est_tokens(req: dict) -> int:
    n = len(req.get("system") or "")
    for m in req.get("messages", []):
        c = m.get("content")
        if isinstance(c, str):
            n += len(c)
        else:
            for part in c or []:
                n += len(part.get("text", "")) if part.get("type") == "text" else 1500 * 4
    return n // 3 + (req.get("max_tokens") or 2000)


def has_image(req: dict) -> bool:
    return any(isinstance(m.get("content"), list) and any(p.get("type") == "image" for p in m["content"])
               for m in req.get("messages", []))


# ------------------------------------------------------------ shape adapters
def to_openai_messages(req: dict) -> list:
    msgs = []
    if req.get("system"):
        msgs.append({"role": "system", "content": req["system"]})
    for m in req.get("messages", []):
        c = m.get("content")
        if isinstance(c, list):
            parts = []
            for p in c:
                if p.get("type") == "text":
                    parts.append({"type": "text", "text": p["text"]})
                elif p.get("type") == "image":
                    src = p["source"]
                    parts.append({"type": "image_url", "image_url": {"url": f"data:{src['media_type']};base64,{src['data']}"}})
            c = parts
        msgs.append({"role": m.get("role", "user"), "content": c})
    return msgs


def call_openai_like(name: str, url: str, key: str, model: str, req: dict, extra: dict | None = None,
                     headers: dict | None = None, timeout=None) -> str:
    body = {"model": model, "messages": to_openai_messages(req),
            "max_tokens": int(req.get("max_tokens") or 2000), "temperature": req.get("temperature", 0.3)}
    if extra:
        body.update(extra)
    h = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    if headers:
        h.update(headers)
    r = httpx.post(url, json=body, headers=h, timeout=timeout or TIMEOUT)
    if r.status_code != 200:
        raise ProviderError(name, classify(r.status_code, r.text), r.status_code, r.text[:300])
    data = r.json()
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    text = msg.get("content") or ""
    if not text.strip():
        raise ProviderError(name, "server_error", 200, "empty answer")
    return text


def call_gemini(key: str, req: dict, model: str = "gemini-2.5-flash") -> str:
    contents = []
    for m in req.get("messages", []):
        c = m.get("content")
        parts = []
        if isinstance(c, str):
            parts.append({"text": c})
        else:
            for p in c or []:
                if p.get("type") == "text":
                    parts.append({"text": p["text"]})
                elif p.get("type") == "image":
                    parts.append({"inline_data": {"mime_type": p["source"]["media_type"], "data": p["source"]["data"]}})
        contents.append({"role": "model" if m.get("role") == "assistant" else "user", "parts": parts})
    body = {
        "contents": contents,
        "generationConfig": {
            "maxOutputTokens": int(req.get("max_tokens") or 2000),
            "temperature": req.get("temperature", 0.3),
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    if req.get("system"):
        body["systemInstruction"] = {"parts": [{"text": req["system"]}]}
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    r = httpx.post(url, json=body, headers={"x-goog-api-key": key}, timeout=TIMEOUT)
    if r.status_code != 200:
        raise ProviderError("gemini", classify(r.status_code, r.text), r.status_code, r.text[:300])
    data = r.json()
    cands = data.get("candidates") or []
    text = "".join(p.get("text", "") for p in ((cands[0].get("content") or {}).get("parts") or [])) if cands else ""
    if not text.strip():
        reason = (cands[0].get("finishReason") if cands else None) or data.get("promptFeedback", {}).get("blockReason")
        raise ProviderError("gemini", "server_error", 200, f"empty answer ({reason})")
    return text


def call_anthropic(key: str, req: dict, model: str | None = None) -> str:
    """Claude, streamed: long answers (a whole lesson pack) stay within the API's limits
    and never hit a read timeout while the text is still coming."""
    body = {"model": model or os.environ.get("PS_ANTHROPIC_MODEL", "claude-sonnet-5-5"),
            "max_tokens": int(req.get("max_tokens") or 2000), "messages": req["messages"], "stream": True}
    if req.get("system"):
        body["system"] = req["system"]
    # Thinking: our prompts already say exactly what to write, so thinking only burns the
    # budget (a 30000-token pack once came back as 30000 thinking tokens and no text).
    # Sonnet 5.5 turns it off with "between_tools" (accepted at effort high or below).
    # Opus 5.5 cannot turn it off: keep effort low and give room above the answer.
    m = body["model"]
    if "sonnet-5-5" in m:
        body["thinking"] = {"type": "between_tools"}
        body["output_config"] = {"effort": "medium"}
    elif "opus-5" in m or "fable" in m:
        body["output_config"] = {"effort": "low"}
        body["max_tokens"] = min(body["max_tokens"] + 16000, 128000)
    out, stop = [], None
    with httpx.stream("POST", "https://api.anthropic.com/v1/messages", json=body, timeout=TIMEOUT,
                      headers={"x-api-key": key, "anthropic-version": "2023-06-01"}) as r:
        if r.status_code != 200:
            txt = r.read().decode("utf-8", "ignore")
            raise ProviderError("anthropic", classify(r.status_code, txt), r.status_code, txt[:300])
        for line in r.iter_lines():
            if not line.startswith("data:"):
                continue
            try:
                ev = json.loads(line[5:])
            except ValueError:
                continue
            if ev.get("type") == "content_block_delta" and ev.get("delta", {}).get("type") == "text_delta":
                out.append(ev["delta"]["text"])
            elif ev.get("type") == "message_delta":
                stop = (ev.get("delta") or {}).get("stop_reason") or stop
            elif ev.get("type") == "error":
                msg = json.dumps(ev.get("error"))[:300]
                raise ProviderError("anthropic", classify(529, msg), 529, msg)
    text = "".join(out)
    if stop == "refusal":
        raise ProviderError("anthropic", "server_error", 200, "the model declined this request")
    if not text.strip():
        raise ProviderError("anthropic", "server_error", 200, f"no text came back (stop: {stop})")
    return text


def local_llm_up(url: str) -> bool:
    try:
        return httpx.get(url.rstrip("/") + "/models", timeout=1.5).status_code < 500
    except httpx.HTTPError:
        return False


# Local AI on this PC: LM Studio (1234, or 1235 when 1234 is taken), Ollama
# (11434) or llama.cpp-style servers (8080). The first one that answers wins.
LOCAL_CANDIDATES = ["http://127.0.0.1:1234/v1", "http://127.0.0.1:1235/v1", "http://127.0.0.1:11434/v1", "http://127.0.0.1:8080/v1"]
_local_cache = {"at": 0.0, "value": None}


def find_local(start: bool = True) -> dict | None:
    """{'url', 'model'} of a running local model server, or None. Cached 20 s.
    start=True also starts LM Studio's server when it is installed but off."""
    now = time.time()
    if now - _local_cache["at"] < 20:
        return _local_cache["value"]
    urls = [load_secrets().get("LOCAL_LLM_URL")] + LOCAL_CANDIDATES
    found = None
    for url in [u for u in urls if u]:
        try:
            r = httpx.get(url.rstrip("/") + "/models", timeout=1.5)
            if r.status_code >= 500:
                continue
            ids = [m.get("id", "") for m in (r.json().get("data") or [])]
            chat = [i for i in ids if i and "embed" not in i.lower()]
            if chat:
                found = {"url": url.rstrip("/"), "model": chat[0]}
                break
        except (httpx.HTTPError, ValueError):
            continue
    if not found and start:
        found = start_lmstudio()
    if found or start:
        _local_cache.update(at=now, value=found)
    return found


def start_lmstudio() -> dict | None:
    """LM Studio is installed but its server is off: start it (models load on first use)."""
    import shutil
    import subprocess
    from pathlib import Path
    lms = shutil.which("lms") or str(Path.home() / ".lmstudio" / "bin" / ("lms.exe" if os.name == "nt" else "lms"))
    if not Path(lms).exists():
        return None
    try:
        subprocess.run([lms, "server", "start"], capture_output=True, timeout=40)
        st = json.loads(subprocess.run([lms, "server", "status", "--json"], capture_output=True, timeout=20, text=True).stdout or "{}")
        out = subprocess.run([lms, "ls", "--json"], capture_output=True, timeout=20, text=True).stdout
        models = [m.get("modelKey") or m.get("path") for m in json.loads(out or "[]") if m.get("type") == "llm"]
        if models and st.get("running"):
            return {"url": f"http://127.0.0.1:{int(st.get('port') or 1234)}/v1", "model": models[0]}
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    return None


LOCAL_CONTEXT = 32768


def ensure_loaded(loc: dict) -> None:
    """LM Studio loads a model on first use with a small default context (often 4k), which cuts
    a lesson in half. Load it ourselves with a 32k context and all layers on the GPU."""
    import shutil
    import subprocess
    from pathlib import Path
    lms = shutil.which("lms") or str(Path.home() / ".lmstudio" / "bin" / ("lms.exe" if os.name == "nt" else "lms"))
    if not Path(lms).exists():
        return
    try:
        ps = json.loads(subprocess.run([lms, "ps", "--json"], capture_output=True, timeout=20, text=True).stdout or "[]")
        llms = [m for m in ps if isinstance(m, dict) and m.get("type", "llm") == "llm"]
        for m in llms:
            ctx = m.get("contextLength") or m.get("context_length") or m.get("ctx")
            if not ctx or ctx >= LOCAL_CONTEXT:
                return  # big enough, or we cannot tell: never load a second copy
        for m in llms:  # loaded with a small context: swap it for a 32k one
            ident = m.get("identifier") or m.get("modelKey")
            if ident:
                subprocess.run([lms, "unload", ident], capture_output=True, timeout=60)
        subprocess.run([lms, "load", loc["model"], "--context-length", str(LOCAL_CONTEXT), "--gpu", "max", "-y"],
                       capture_output=True, timeout=300)
    except (OSError, subprocess.SubprocessError, ValueError):
        pass


def call_local(req: dict) -> str:
    loc = find_local()
    if not loc:
        raise ProviderError("local", "server_error", 0, "no local model running")
    ensure_loaded(loc)
    # No "thinking" pass: it doubles the wait and adds nothing to formatting jobs.
    return call_openai_like("local", loc["url"] + "/chat/completions", "local", loc["model"], req,
                            {"chat_template_kwargs": {"enable_thinking": False}}, timeout=900)


# ------------------------------------------------------------ cascade
# Every free provider we have a key for, best first. A provider that answers
# "bad key" or "no credit" is skipped for a while, so one dead key never slows
# the chain down. Anthropic is in the list but not relied on.
OPENAI_LIKE = [
    # (label, key prefix in secrets, url, model, context tokens, extra body)
    ("groq", "GROQ_API_KEY", "https://api.groq.com/openai/v1/chat/completions", "openai/gpt-oss-120b", 7_000, {"reasoning_effort": "low"}),
    ("mistral", "MISTRAL_API_KEY", "https://api.mistral.ai/v1/chat/completions", "mistral-small-latest", 120_000, None),
    ("openrouter", "OPENROUTER_API_KEY", "https://openrouter.ai/api/v1/chat/completions", "nvidia/nemotron-3-ultra-550b-a55b:free", 60_000, None),
    ("zai", "ZAI_API_KEY", "https://api.z.ai/api/paas/v4/chat/completions", "glm-4.5-flash", 100_000, {"thinking": {"type": "disabled"}}),
    ("nvidia", "NVIDIA_API_KEY", "https://integrate.api.nvidia.com/v1/chat/completions", "nvidia/nemotron-3-ultra-550b-a55b", 120_000, None),
    ("deepseek", "DEEPSEEK_API_KEY", "https://api.deepseek.com/v1/chat/completions", "deepseek-chat", 60_000, None),
    ("cerebras", "CEREBRAS_API_KEY", "https://api.cerebras.ai/v1/chat/completions", "gpt-oss-120b", 60_000, None),
    ("groq-qwen", "GROQ_API_KEY", "https://api.groq.com/openai/v1/chat/completions", "qwen/qwen3.8-27b", 7_000, None),
]
COOLDOWN = {}  # label -> unix time until which the provider is skipped
_DEAD_FOR = {"auth": 3600, "quota_exceeded": 900, "rate_limit": 60}


def keys_for(k: dict, prefix: str) -> list[str]:
    """All values for PREFIX, PREFIX_2, PREFIX_OLD ... in a stable order."""
    names = sorted((n for n in k if n == prefix or n.startswith(prefix + "_")), key=lambda n: (n != prefix, n))
    seen, out = set(), []
    for n in names:
        v = k[n]
        if v and v not in seen:
            seen.add(v)
            out.append(v)
    return out


def gemini_keys(k: dict) -> list[str]:
    vals = keys_for(k, "GEMINI_API_KEY") + keys_for(k, "GOOGLE_AI_KEY_1")
    return [v for v in vals if v.startswith(("AIza", "AQ."))]


def _caller(slot: dict):
    """fn(req) -> text for one router slot (a key + a model)."""
    prov, key, model = slot["provider"], slot["key"], slot["model"]
    if prov == "anthropic":
        return lambda r: call_anthropic(key, r, model)
    if prov == "gemini":
        return lambda r: call_gemini(key, r, model)
    if prov == "local":
        return call_local
    for label, prefix, url, m, ctx, extra in OPENAI_LIKE:
        if m == model and label.split("-")[0] == prov:
            hdr = {"X-Title": "Playlist Scope", "HTTP-Referer": "https://playlist-scope.vercel.app"} if prov == "openrouter" else None
            return lambda r, url=url, extra=extra, hdr=hdr: call_openai_like(prov, url, key, model, r, extra, hdr)
    return None


def build_chain(req: dict, user_key: str | None = None) -> list[tuple[str, int, callable]]:
    """[(label, max_context_tokens, fn(req)->text)] in the order to try. The order comes from
    the AI router: the best AI and model for this job first (ai_router.py)."""
    import ai_router
    chain = []
    if user_key:
        if user_key.startswith(("AIza", "AQ.")):
            chain.append(("gemini (your key)", 900_000, lambda r: call_gemini(user_key, r)))
        elif user_key.startswith("gsk_"):
            chain.append(("groq (your key)", 7_000, lambda r: call_openai_like("groq", OPENAI_LIKE[0][2], user_key, OPENAI_LIKE[0][3], r, OPENAI_LIKE[0][5])))
        elif user_key.startswith("sk-or-"):
            chain.append(("openrouter (your key)", 60_000, lambda r: call_openai_like("openrouter", OPENAI_LIKE[2][2], user_key, OPENAI_LIKE[2][3], r)))
        elif user_key.startswith("sk-ant-"):
            chain.append(("anthropic (your key)", 190_000, lambda r: call_anthropic(user_key, r)))
    task = ai_router.guess_task(req)
    if has_image(req) and task not in ("ocr",):
        task = "ocr" if task in (ai_router.DEFAULT_TASK, "notes", "notes_ar") else task
    for slot in ai_router.ranked(task, keys_for, gemini_keys):
        fn = _caller(slot)
        if fn:
            chain.append((slot["slot"], slot["ctx"], fn))
    local = next((c for c in chain if c[0] == "local"), ("local", 30_000, call_local))
    # Setting "ai_backend": local = this PC's model first (no keys, no limits);
    # local_only = never send text to a cloud provider.
    mode = load_settings().get("ai_backend", "auto")
    if mode == "local_only" or (mode == "auto" and not internet_up()):
        chain = [local]   # no internet: straight to this PC's model
    elif mode == "local":
        chain = [local] + [c for c in chain if c[0] != "local"]
    if has_image(req):
        vis = {s for s, m in ((sl["slot"], sl) for sl in ai_router.slots(keys_for, gemini_keys)) if m["vision"]}
        chain = [c for c in chain if c[0] in vis or c[0].endswith("(your key)")]
    return chain


_net = {"at": 0.0, "up": True}


def internet_up() -> bool:
    """Is the internet reachable? Cached 30 s. A 204 page answers in ~50 ms when online."""
    if time.time() - _net["at"] < 30:
        return _net["up"]
    up = False
    for url in ("https://www.gstatic.com/generate_204", "https://1.1.1.1/cdn-cgi/trace"):
        try:
            if httpx.get(url, timeout=2.5).status_code < 500:
                up = True
                break
        except httpx.HTTPError:
            continue
    _net.update(at=time.time(), up=up)
    return up


def providers_summary() -> list[str]:
    seen = []
    for label, _, _ in build_chain({"messages": []}):
        base = label.split("#")[0]
        if base not in seen and base != "local":
            seen.append(base)
    return seen


def complete(req: dict, user_key: str | None = None) -> dict:
    """Run the cascade. Returns an Anthropic-shaped answer or raises ProviderError
    whose .tried lists every attempt."""
    need = est_tokens(req)
    tried = []
    last: ProviderError | None = None
    now = time.time()
    import ai_router
    task = ai_router.guess_task(req)
    for label, ctx, fn in build_chain(req, user_key):
        if need > ctx:
            tried.append({"provider": label, "kind": "skipped_too_large"})
            continue
        if COOLDOWN.get(label, 0) > now:
            tried.append({"provider": label, "kind": "cooling_down"})
            continue
        if label == "local" and not find_local():
            tried.append({"provider": label, "kind": "offline"})
            continue
        t0 = time.time()
        try:
            text = fn(req)
            if not (text or "").strip():
                raise ProviderError(label, "server_error", 200, "empty answer")
            ms = int((time.time() - t0) * 1000)
            tried.append({"provider": label, "kind": "ok", "ms": ms})
            ai_router.record(label, task, True, ms, tokens=need + len(text) // 3, out_chars=len(text))
            return {"content": [{"type": "text", "text": text}], "provider": label, "providers_tried": tried, "task": task}
        except ProviderError as e:
            ai_router.record(label, task, False, int((time.time() - t0) * 1000), e.kind)
            tried.append({"provider": label, "kind": e.kind, "status": e.status})
            if e.kind in _DEAD_FOR:
                COOLDOWN[label] = time.time() + _DEAD_FOR[e.kind]
            last = e
        except httpx.HTTPError as e:
            ai_router.record(label, task, False, int((time.time() - t0) * 1000), "network")
            tried.append({"provider": label, "kind": "network"})
            last = ProviderError(label, "network", 0, str(e)[:200])
    err = last or ProviderError("none", "no_api_key", 0, "No AI provider answered.")
    err.tried = tried  # type: ignore[attr-defined]
    raise err
