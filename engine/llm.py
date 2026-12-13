"""LLM cascade: try free providers in order until one answers.

Input and output use the Anthropic Messages shape the browser app already
speaks: {system, messages, max_tokens} -> {content: [{type: "text", text}]}.
Keys come from config.load_secrets(); they never reach the browser.
"""
from __future__ import annotations

import os
import time

import httpx

from config import load_secrets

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
                     headers: dict | None = None) -> str:
    body = {"model": model, "messages": to_openai_messages(req),
            "max_tokens": int(req.get("max_tokens") or 2000), "temperature": req.get("temperature", 0.3)}
    if extra:
        body.update(extra)
    h = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    if headers:
        h.update(headers)
    r = httpx.post(url, json=body, headers=h, timeout=TIMEOUT)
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


def call_anthropic(key: str, req: dict) -> str:
    body = {"model": os.environ.get("PS_ANTHROPIC_MODEL", "claude-sonnet-5-5"),
            "max_tokens": int(req.get("max_tokens") or 2000), "messages": req["messages"]}
    if req.get("system"):
        body["system"] = req["system"]
    r = httpx.post("https://api.anthropic.com/v1/messages", json=body, timeout=TIMEOUT,
                   headers={"x-api-key": key, "anthropic-version": "2023-06-01"})
    if r.status_code != 200:
        raise ProviderError("anthropic", classify(r.status_code, r.text), r.status_code, r.text[:300])
    return "".join(b.get("text", "") for b in r.json().get("content", []) if b.get("type") == "text")


def local_llm_up(url: str) -> bool:
    try:
        return httpx.get(url.rstrip("/") + "/models", timeout=1.5).status_code < 500
    except httpx.HTTPError:
        return False


# ------------------------------------------------------------ cascade
def build_chain(req: dict, user_key: str | None = None) -> list[tuple[str, int, callable]]:
    """[(label, max_context_tokens, fn(req)->text)] in the order to try."""
    k = load_secrets()
    chain = []
    if user_key:
        if user_key.startswith("AIza"):
            chain.append(("gemini (your key)", 900_000, lambda r: call_gemini(user_key, r)))
        elif user_key.startswith("gsk_"):
            chain.append(("groq (your key)", 7_000, lambda r: call_openai_like("groq", "https://api.groq.com/openai/v1/chat/completions", user_key, "openai/gpt-oss-120b", r, {"reasoning_effort": "low"})))
        elif user_key.startswith("sk-or-"):
            chain.append(("openrouter (your key)", 60_000, lambda r: call_openai_like("openrouter", "https://openrouter.ai/api/v1/chat/completions", user_key, "meta-llama/llama-3.3-70b-instruct:free", r)))
        elif user_key.startswith("sk-ant-"):
            chain.append(("anthropic (your key)", 190_000, lambda r: call_anthropic(user_key, r)))
    for name in ("GEMINI_API_KEY", "GEMINI_API_KEY_2"):
        if k.get(name, "").startswith("AIza"):
            key = k[name]
            chain.append(("gemini", 900_000, lambda r, key=key: call_gemini(key, r)))
            chain.append(("gemini-lite", 900_000, lambda r, key=key: call_gemini(key, r, "gemini-2.5-flash-lite")))
    if k.get("ANTHROPIC_API_KEY"):
        chain.append(("anthropic", 190_000, lambda r: call_anthropic(k["ANTHROPIC_API_KEY"], r)))
    if k.get("MISTRAL_API_KEY"):
        chain.append(("mistral", 120_000, lambda r: call_openai_like("mistral", "https://api.mistral.ai/v1/chat/completions", k["MISTRAL_API_KEY"], "mistral-small-latest", r)))
    if k.get("GROQ_API_KEY"):
        chain.append(("groq", 7_000, lambda r: call_openai_like("groq", "https://api.groq.com/openai/v1/chat/completions", k["GROQ_API_KEY"], "openai/gpt-oss-120b", r, {"reasoning_effort": "low"})))
    if k.get("OPENROUTER_API_KEY"):
        chain.append(("openrouter", 60_000, lambda r: call_openai_like("openrouter", "https://openrouter.ai/api/v1/chat/completions", k["OPENROUTER_API_KEY"], "meta-llama/llama-3.3-70b-instruct:free", r, headers={"X-Title": "Playlist Scope"})))
        chain.append(("openrouter-free", 30_000, lambda r: call_openai_like("openrouter", "https://openrouter.ai/api/v1/chat/completions", k["OPENROUTER_API_KEY"], "openrouter/free", r, headers={"X-Title": "Playlist Scope"})))
    local = k.get("LOCAL_LLM_URL") or "http://127.0.0.1:8080/v1"
    chain.append(("local", 30_000, lambda r: call_openai_like("local", local.rstrip("/") + "/chat/completions", "local", "local", r)))
    if has_image(req):
        chain = [c for c in chain if c[0].startswith(("gemini", "anthropic"))]
    return chain


def complete(req: dict, user_key: str | None = None) -> dict:
    """Run the cascade. Returns an Anthropic-shaped answer or raises ProviderError
    whose .tried lists every attempt."""
    need = est_tokens(req)
    tried = []
    last: ProviderError | None = None
    for label, ctx, fn in build_chain(req, user_key):
        if need > ctx:
            tried.append({"provider": label, "kind": "skipped_too_large"})
            continue
        if label == "local" and not local_llm_up((load_secrets().get("LOCAL_LLM_URL") or "http://127.0.0.1:8080/v1")):
            tried.append({"provider": label, "kind": "offline"})
            continue
        t0 = time.time()
        try:
            text = fn(req)
            tried.append({"provider": label, "kind": "ok", "ms": int((time.time() - t0) * 1000)})
            return {"content": [{"type": "text", "text": text}], "provider": label, "providers_tried": tried}
        except ProviderError as e:
            tried.append({"provider": label, "kind": e.kind, "status": e.status})
            last = e
        except httpx.HTTPError as e:
            tried.append({"provider": label, "kind": "network"})
            last = ProviderError(label, "network", 0, str(e)[:200])
    err = last or ProviderError("none", "no_api_key", 0, "No AI provider answered.")
    err.tried = tried  # type: ignore[attr-defined]
    raise err

