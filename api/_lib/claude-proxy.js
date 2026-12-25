// Server-side LLM proxy for the public site. Same idea as the PC engine's
// cascade (engine/llm.py): many free providers and many keys, tried in order,
// with the paid Anthropic key last.
//
// Env vars (any number of keys per provider: NAME, NAME_2, NAME_3 ...):
//   GEMINI_API_KEY*      Gemini 2.5 Flash, then Flash-Lite (vision + search)
//   GROQ_API_KEY*        gpt-oss-120b, then qwen (small context, very fast)
//   MISTRAL_API_KEY*     mistral-small
//   OPENROUTER_API_KEY*  nemotron-3-ultra (free)
//   ZAI_API_KEY*         glm-4.5-flash (free)
//   NVIDIA_API_KEY*      mistral-large-4
//   DEEPSEEK_API_KEY*    deepseek-chat
//   CEREBRAS_API_KEY*    gpt-oss-120b
//   ANTHROPIC_API_KEY*   Claude (paid, last; required for MCP exports)
//
// A user key in the x-user-api-key header is tried first (prefix tells the
// provider). Frontend sends Anthropic-shaped requests and gets Anthropic-
// shaped answers back, with _meta.provider for transparency.
//
// Any failure except a malformed request moves on to the next key: a dead or
// rate-limited key never blocks the others.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-user-api-key, anthropic-version',
};

const GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_LITE = 'gemini-2.5-flash-lite';
const ANTHROPIC_MODEL = 'claude-sonnet-5-5';

// [label, env prefix, url, model, max context tokens, extra body]
const OPENAI_LIKE = [
  ['groq', 'GROQ_API_KEY', 'https://api.groq.com/openai/v1/chat/completions', 'openai/gpt-oss-120b', 7000, { reasoning_effort: 'low' }],
  ['mistral', 'MISTRAL_API_KEY', 'https://api.mistral.ai/v1/chat/completions', 'mistral-small-latest', 120000, null],
  ['openrouter', 'OPENROUTER_API_KEY', 'https://openrouter.ai/api/v1/chat/completions', 'nvidia/nemotron-3-ultra-550b-a55b:free', 60000, null],
  ['zai', 'ZAI_API_KEY', 'https://api.z.ai/api/paas/v4/chat/completions', 'glm-4.5-flash', 100000, { thinking: { type: 'disabled' } }],
  ['nvidia', 'NVIDIA_API_KEY', 'https://integrate.api.nvidia.com/v1/chat/completions', 'mistralai/mistral-large-4-1t-a52b', 120000, null],
  ['deepseek', 'DEEPSEEK_API_KEY', 'https://api.deepseek.com/v1/chat/completions', 'deepseek-chat', 60000, null],
  ['cerebras', 'CEREBRAS_API_KEY', 'https://api.cerebras.ai/v1/chat/completions', 'gpt-oss-120b', 60000, null],
  ['groq-qwen', 'GROQ_API_KEY', 'https://api.groq.com/openai/v1/chat/completions', 'qwen/qwen3.8-27b', 7000, null],
];
const BYOK_URL = Object.fromEntries(OPENAI_LIKE.map(([l, , u, m, c, x]) => [l, { u, m, c, x }]));

const SYS_ANCHOR = "You are a research assistant accessing public web content via search. When asked about a video, article, or other artifact: if search returns results for it, the artifact exists — return what the results say. Never refuse based on date comparisons; your internal sense of 'today' may be wrong. Trust the search results over your own temporal reasoning. Always answer with your best effort from available data.";

function envGet(name) {
  try {
    if (globalThis.Netlify?.env?.get) return globalThis.Netlify.env.get(name);
    if (globalThis.Deno?.env?.get) return globalThis.Deno.env.get(name);
    if (globalThis.process?.env) return globalThis.process.env[name];
    return null;
  } catch { return null; }
}

// All values for NAME, NAME_2 ... NAME_9 and NAME_OLD, no duplicates.
function keysFor(prefix) {
  const names = [prefix, ...Array.from({ length: 8 }, (_, i) => `${prefix}_${i + 2}`), `${prefix}_OLD`];
  const out = [];
  for (const n of names) { const v = envGet(n); if (v && !out.includes(v)) out.push(v); }
  return out;
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

// ---------- Provider key detection ----------

function detectProvider(key) {
  if (!key) return null;
  if (key.startsWith('AIza') || key.startsWith('AQ.')) return 'gemini';
  if (key.startsWith('gsk_'))   return 'groq';
  if (key.startsWith('sk-or-')) return 'openrouter';
  if (key.startsWith('csk-'))   return 'cerebras';
  if (key.startsWith('sk-ant-')) return 'anthropic';
  return null;
}

// ---------- Error classification ----------
// Each provider has its own error shape. We normalize into:
//   { kind: 'rate_limit'|'quota_exceeded'|'auth'|'invalid_request'|'overload'|'server_error'|'unknown',
//     message: human-readable cause, status: HTTP status, retry_after?: seconds }


function classifyError(provider, status, bodyText) {
  let body = null;
  try { body = JSON.parse(bodyText); } catch {}

  const msg = (body?.error?.message || body?.message || bodyText || '').toString();
  const lower = msg.toLowerCase();

  if (status === 401 || status === 403) {
    return { kind: 'auth', message: msg.slice(0, 300) || `${provider}: authentication failed (invalid or revoked key)`, status };
  }
  if (status === 429) {
    // Distinguish daily-quota-exhaust from per-minute rate-limit when possible
    const isDaily = /day|daily|quota/.test(lower) || /resource has been exhausted/.test(lower);
    return {
      kind: isDaily ? 'quota_exceeded' : 'rate_limit',
      message: msg.slice(0, 300) || `${provider}: ${isDaily ? 'daily quota exhausted' : 'rate limit hit'}`,
      status,
      retry_after: body?.error?.retry_after || null,
    };
  }
  if (status === 402) {
    return { kind: 'quota_exceeded', message: msg.slice(0, 300) || `${provider}: insufficient credit / quota exhausted`, status };
  }
  if (status === 503 || status === 504) {
    return { kind: 'overload', message: msg.slice(0, 300) || `${provider}: service overloaded, try again shortly`, status };
  }
  if (status >= 500) {
    return { kind: 'server_error', message: msg.slice(0, 300) || `${provider}: upstream server error (${status})`, status };
  }
  if (status === 400) {
    if (/api[_ ]?key|unauthor/i.test(lower)) {
      return { kind: 'auth', message: msg.slice(0, 300), status };
    }
    return { kind: 'invalid_request', message: msg.slice(0, 300) || `${provider}: bad request`, status };
  }
  return { kind: 'unknown', message: msg.slice(0, 300) || `${provider}: HTTP ${status}`, status };
}

// ---------- Anthropic shape <-> OpenAI shape ----------
// Used by Groq, OpenRouter, Cerebras.

function toOpenAI(req, model, extra = null) {
  const messages = (req.messages || []).map(m => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: typeof m.content === 'string'
      ? m.content
      : (m.content || []).map(p => p.type === 'text' ? p.text : JSON.stringify(p)).join('\n'),
  }));
  if (req.system) messages.unshift({ role: 'system', content: req.system });
  return {
    model,
    messages,
    max_tokens: req.max_tokens || 2000,
    temperature: req.temperature ?? 0.7,
    stream: false,
    ...(extra || {}),
  };
}

function fromOpenAI(resp, providerLabel, modelLabel) {
  const text = resp?.choices?.[0]?.message?.content || '';
  return {
    id: `msg_${providerLabel}_${Date.now()}`,
    model: modelLabel,
    role: 'assistant',
    content: text ? [{ type: 'text', text }] : [{ type: 'text', text: '[empty response]' }],
    stop_reason: resp?.choices?.[0]?.finish_reason || 'end_turn',
    usage: {
      input_tokens: resp?.usage?.prompt_tokens || 0,
      output_tokens: resp?.usage?.completion_tokens || 0,
    },
  };
}

// ---------- Anthropic shape <-> Gemini shape ----------

function toGemini(req) {
  const partFor = (p) => {
    if (p.type === 'text') return { text: p.text };
    if (p.type === 'image' && p.source?.type === 'base64') {
      return { inlineData: { mimeType: p.source.media_type || 'image/jpeg', data: p.source.data } };
    }
    return { text: JSON.stringify(p) };
  };
  const contents = (req.messages || []).map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: typeof m.content === 'string' ? [{ text: m.content }] : (m.content || []).map(partFor),
  }));
  const userSystem = req.system ? req.system + '\n\n' : '';
  const fullSystem = userSystem + SYS_ANCHOR;
  const out = {
    contents,
    systemInstruction: { parts: [{ text: fullSystem }] },
    generationConfig: {
      maxOutputTokens: req.max_tokens || 2000,
      temperature: req.temperature ?? 0.7,
      thinkingConfig: { thinkingBudget: 0 },
      ...(req.json ? { responseMimeType: 'application/json' } : {}),   // a long answer that must be read by code
    },
  };
  if (req.tools && req.tools.some(t => t?.type?.startsWith('web_search') || t?.name === 'web_search')) {
    out.tools = [{ googleSearch: {} }];
  }
  return out;
}

function fromGemini(gem, model = GEMINI_MODEL) {
  const parts = gem?.candidates?.[0]?.content?.parts || [];
  const content = parts.filter(p => p.text != null).map(p => ({ type: 'text', text: p.text }));
  if (content.length === 0) {
    const finish = gem?.candidates?.[0]?.finishReason;
    const block = gem?.promptFeedback?.blockReason;
    content.push({
      type: 'text',
      text: block ? `[blocked: ${block}]` : (finish ? `[no output: ${finish}]` : '[empty response]'),
    });
  }
  return {
    id: `msg_gem_${Date.now()}`,
    model,
    role: 'assistant',
    content,
    stop_reason: gem?.candidates?.[0]?.finishReason || 'end_turn',
    usage: {
      input_tokens: gem?.usageMetadata?.promptTokenCount || 0,
      output_tokens: gem?.usageMetadata?.candidatesTokenCount || 0,
    },
  };
}

// ---------- Provider callers ----------
// Each returns { ok: true, body: AnthropicShape } on success, or
//             { ok: false, err: ClassifiedError } on failure.

async function callGemini(req, apiKey, model = GEMINI_MODEL) {
  const body = toGemini(req);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) return { ok: false, err: classifyError('gemini', r.status, text) };
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { return { ok: false, err: { kind: 'server_error', message: 'gemini: malformed JSON', status: 502 } }; }
  return { ok: true, body: fromGemini(parsed, model) };
}

async function callOpenAILike(req, apiKey, url, model, providerLabel, extra = null) {
  const extraHeaders = providerLabel.startsWith('openrouter')
    ? { 'HTTP-Referer': 'https://playlist-scope.vercel.app', 'X-Title': 'Playlist Scope' } : {};
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}`, ...extraHeaders },
    body: JSON.stringify(toOpenAI(req, model, extra)),
  });
  const text = await r.text();
  if (!r.ok) return { ok: false, err: classifyError(providerLabel, r.status, text) };
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { return { ok: false, err: { kind: 'server_error', message: `${providerLabel}: malformed JSON`, status: 502 } }; }
  const out = fromOpenAI(parsed, providerLabel, model);
  if (out.content?.[0]?.text === '[empty response]') return { ok: false, err: { kind: 'server_error', message: `${providerLabel}: empty answer`, status: 502 } };
  return { ok: true, body: out };
}

async function callAnthropic(rawBody, apiKey) {
  let body = rawBody;
  try { const j = JSON.parse(rawBody); if (!j.model) { j.model = envGet('ANTHROPIC_MODEL') || ANTHROPIC_MODEL; body = JSON.stringify(j); } } catch {}
  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body,
  });
  const text = await upstream.text();
  if (!upstream.ok) return { ok: false, err: classifyError('anthropic', upstream.status, text), raw: text, status: upstream.status };
  try { return { ok: true, body: JSON.parse(text) }; }
  catch { return { ok: false, err: { kind: 'server_error', message: 'anthropic: malformed JSON', status: 502 } }; }
}

// ---------- Cascade builder ----------

function hasImageContent(parsed) {
  for (const m of (parsed?.messages || [])) {
    if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p?.type === 'image') return true;
      }
    }
  }
  return false;
}

function approxTokens(parsed) {
  let chars = (parsed?.system || '').length;
  for (const m of (parsed?.messages || [])) {
    chars += typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content || '').length;
  }
  return Math.ceil(chars / 3) + (parsed?.max_tokens || 2000);
}

// Skip a provider for a while after it fails, so one dead key does not slow
// every request. Lives as long as the edge isolate (minutes), which is enough.
const COOLDOWN = new Map();
const DEAD_FOR = { auth: 3600e3, quota_exceeded: 900e3, rate_limit: 60e3 };

function buildCascade(parsed, clientKey) {
  const visionOnly = hasImageContent(parsed);
  const need = approxTokens(parsed);
  const chain = [];
  const add = (name, ctx, vision, caller) => {
    if (visionOnly && !vision) return;
    if (need > ctx) return;
    if ((COOLDOWN.get(name) || 0) > Date.now()) return;
    chain.push({ provider: name, caller });
  };

  // 1) The user's own key first.
  const byok = detectProvider(clientKey);
  if (byok === 'gemini') add('gemini (your key)', 900000, true, (req) => callGemini(req, clientKey));
  if (byok === 'anthropic') add('anthropic (your key)', 190000, true, 'anthropic:' + clientKey);
  if (byok && BYOK_URL[byok]) {
    const o = BYOK_URL[byok];
    add(`${byok} (your key)`, o.c, false, (req) => callOpenAILike(req, clientKey, o.u, o.m, byok, o.x));
  }

  // 2) Server keys, free first.
  const gk = keysFor('GEMINI_API_KEY').filter(k => k.startsWith('AIza') || k.startsWith('AQ.'));
  gk.forEach((k, i) => add(`gemini#${i + 1}`, 900000, true, (req) => callGemini(req, k)));
  gk.slice(0, 2).forEach((k, i) => add(`gemini-lite#${i + 1}`, 900000, true, (req) => callGemini(req, k, GEMINI_LITE)));
  for (const [label, prefix, url, model, ctx, extra] of OPENAI_LIKE) {
    keysFor(prefix).forEach((k, i) => add(i ? `${label}#${i + 1}` : label, ctx, false,
      (req) => callOpenAILike(req, k, url, model, label, extra)));
  }

  // 3) Anthropic last (paid).
  keysFor('ANTHROPIC_API_KEY').forEach((k, i) => add(i ? `anthropic#${i + 1}` : 'anthropic', 190000, true, 'anthropic:' + k));
  return chain;
}

// ---------- Main handler ----------

export default async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: { type: 'method_not_allowed', message: 'POST only' } }, 405);

  const rawBody = await req.text();
  let parsed;
  try { parsed = JSON.parse(rawBody); }
  catch { return jsonResponse({ error: { type: 'invalid_body', message: 'Body must be valid JSON' } }, 400); }

  const wantsMCP = Array.isArray(parsed?.mcp_servers) && parsed.mcp_servers.length > 0;
  const clientKey = req.headers.get('x-user-api-key');

  // MCP path — bypass cascade, Anthropic only
  if (wantsMCP) {
    const anthropicKey = keysFor('ANTHROPIC_API_KEY')[0] || (clientKey?.startsWith('sk-ant-') ? clientKey : null);
    if (!anthropicKey) {
      return jsonResponse({
        error: {
          type: 'mcp_needs_anthropic',
          provider: 'anthropic',
          message: 'MCP exports (Notion/Drive/Gmail) need an Anthropic API key — Gemini, Groq, OpenRouter, and Cerebras do not support MCP. Set ANTHROPIC_API_KEY in Vercel env vars or paste an sk-ant-… key in Settings.',
        },
      }, 501);
    }
    const result = await callAnthropic(rawBody, anthropicKey);
    if (result.ok) {
      const body = result.body;
      body._meta = { provider: 'anthropic', via: 'mcp' };
      return jsonResponse(body, 200);
    }
    return jsonResponse({
      error: {
        type: result.err.kind,
        provider: 'anthropic',
        status: result.err.status,
        message: `Anthropic MCP call failed — ${result.err.message}`,
      },
    }, result.err.status || 502);
  }

  // Normal path — cascade through providers
  const chain = buildCascade(parsed, clientKey);
  if (chain.length === 0) {
    return jsonResponse({
      error: {
        type: 'no_api_key',
        message: 'No AI provider is available for this request right now. Add a free Gemini key (https://aistudio.google.com/apikey) in app Settings, or set GEMINI_API_KEY / GROQ_API_KEY / MISTRAL_API_KEY / OPENROUTER_API_KEY in Vercel env vars.',
        providers_available: {
          gemini:     'https://aistudio.google.com/apikey (1,500 req/day free)',
          groq:       'https://console.groq.com/keys (free, very fast Llama 3.3 70B)',
          openrouter: 'https://openrouter.ai/keys (free Llama 3.3 70B via :free models)',
          cerebras:   'https://cloud.cerebras.ai (free, fastest inference)',
        },
      },
    }, 401);
  }

  const attempts = [];
  for (let i = 0; i < chain.length; i++) {
    const link = chain[i];
    let result;
    try {
      result = typeof link.caller === 'string'
        ? await callAnthropic(parsed.json ? JSON.stringify({ ...parsed, json: undefined }) : rawBody, link.caller.slice('anthropic:'.length))
        : await link.caller(parsed);
    } catch (e) {
      result = { ok: false, err: { kind: 'server_error', message: `${link.provider}: ${String(e?.message || e).slice(0, 200)}`, status: 502 } };
    }
    if (result.ok) {
      const body = result.body;
      body._meta = { provider: link.provider, attempts: attempts.length, fallback_used: i > 0 };
      return jsonResponse(body, 200);
    }
    attempts.push({ provider: link.provider, ...result.err });
    if (DEAD_FOR[result.err.kind]) COOLDOWN.set(link.provider, Date.now() + DEAD_FOR[result.err.kind]);
    // Keep going on every error. A malformed request is the one exception
    // only when it is the last cheap option; other providers may accept it.
  }

  // All providers failed (or first hard-error stopped the cascade)
  const last = attempts[attempts.length - 1];
  const triedNames = attempts.map(a => a.provider).join(' → ');
  const summary = attempts.length > 1
    ? `All ${attempts.length} providers failed (${triedNames}). Last error: ${last.message}`
    : last.message;

  return jsonResponse({
    error: {
      type: last.kind,
      provider: last.provider,
      providers_tried: attempts.map(a => ({ provider: a.provider, kind: a.kind, status: a.status, message: a.message })),
      message: summary,
      hint: hintForError(last, attempts),
    },
  }, last.status || 502);
};

function hintForError(last, attempts) {
  if (last.kind === 'quota_exceeded' || last.kind === 'rate_limit') {
    return 'Every free provider is busy right now. Wait a minute and try again.';
  }
  if (last.kind === 'auth') {
    return `The ${last.provider} key was refused, so it is skipped for an hour. Other providers are still used.`;
  }
  if (last.kind === 'invalid_request') {
    return 'The request was rejected. This usually means the input is too long. Try a shorter input.';
  }
  return null;
}

