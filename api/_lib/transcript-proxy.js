// Paid transcript fallback, used only when YouTube blocks the free reader.
// Order: Supadata (server key) -> Supadata (key the user pasted in Settings)
// -> TranscriptAPI.com. Each one runs only if the one before it fails.
// Env: SUPADATA_API_KEY (100 free reads a month), TRANSCRIPTAPI_KEY (optional).

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-user-api-key',
};

function envGet(name) {
  try {
    if (globalThis.Netlify?.env?.get) return globalThis.Netlify.env.get(name);
    if (globalThis.Deno?.env?.get) return globalThis.Deno.env.get(name);
    if (globalThis.process?.env) return globalThis.process.env[name];
    return null;
  } catch { return null; }
}

export default async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  let body;
  try { body = await req.json(); }
  catch {
    return new Response(JSON.stringify({ error: { type: 'invalid_body', message: 'Body must be valid JSON' }}), {
      status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const videoId = body.videoId || body.id;
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return new Response(JSON.stringify({ error: { type: 'bad_request', message: 'videoId must be an 11-char YouTube ID' }}), {
      status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Key order: the server's Supadata key, then a key the user pasted in Settings,
  // then TranscriptAPI.com. Each one is tried only when the one before it fails
  // (no credits, rate limit, down). So one dead service never stops the app.
  const envKey = envGet('SUPADATA_API_KEY');
  const clientKey = req.headers.get('x-user-api-key');
  const tapiKey = envGet('TRANSCRIPTAPI_KEY');
  const sdKeys = [...new Set([envKey, clientKey].filter(Boolean))];
  if (!sdKeys.length && !tapiKey) {
    return new Response(JSON.stringify({
      error: {
        type: 'no_api_key',
        message: 'No transcript service is set up. Set SUPADATA_API_KEY or TRANSCRIPTAPI_KEY in Vercel, or paste your own Supadata key in Settings.',
      },
    }), { status: 401, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }});
  }

  // lang: a caption language picked in the app. noMeta: the app already has the
  // title etc. from the free reader, so skip the second paid call (1 credit each).
  const lang = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(body.lang || '') ? body.lang : '';
  const tried = [];
  for (const apiKey of sdKeys) {
    let r = await trySupadata(videoId, apiKey, lang, body.noMeta);
    // Supadata takes one call a second. A second video in the same second gets a 429: wait, then ask again.
    for (const ms of [1200, 2200, 3200, 4500, 6000]) {
      if (r.status !== 429) break;
      await new Promise(ok => setTimeout(ok, ms + Math.random() * 1500));
      r = await trySupadata(videoId, apiKey, lang, body.noMeta);
    }
    if (r.ok) return json200(normalizeSupadata(videoId, r.transcript, r.metadata, lang));
    tried.push(`supadata${apiKey === envKey ? '' : ' (your key)'} ${r.status}: ${r.message}`);
  }
  if (tapiKey) {
    const r = await tryTranscriptApi(videoId, tapiKey, lang);
    if (r.ok) return json200(r.out);
    tried.push(`transcriptapi ${r.status}: ${r.message}`);
  }
  return new Response(JSON.stringify({
    error: { type: 'transcript_services_failed', message: tried.join(' | ').slice(0, 400) },
  }), { status: 502, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }});
}

function json200(out) {
  return new Response(JSON.stringify(out), { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

async function trySupadata(videoId, apiKey, lang, noMeta) {
  // Transcript first, then metadata after a short gap: parallel calls hit
  // Supadata's per-second rate limit and one of them gets a 429.
  const opts = { headers: { 'x-api-key': apiKey } };
  let transcriptResp, transcriptText = '', transcript = null;
  try {
    transcriptResp = await fetch(`https://api.supadata.ai/v1/youtube/transcript?videoId=${videoId}${lang ? `&lang=${lang}` : ''}`, opts);
    transcriptText = await transcriptResp.text();
    try { transcript = JSON.parse(transcriptText); } catch {}
  } catch (e) { return { ok: false, status: 0, message: String(e.message || e).slice(0, 120) }; }
  if (!transcriptResp.ok) {
    return { ok: false, status: transcriptResp.status, message: String(transcript?.message || transcript?.error || transcriptText).slice(0, 160) };
  }
  let metadata = null;
  if (!noMeta) {
    await new Promise(r => setTimeout(r, 600));
    try {
      const m = await fetch(`https://api.supadata.ai/v1/youtube/video?id=${videoId}`, opts);
      if (m.ok) metadata = await m.json();
    } catch { /* details are optional */ }
  }
  return { ok: true, transcript, metadata };
}

// TranscriptAPI.com: second paid service. 1 credit per transcript; title and
// channel come in the same call (send_metadata). Times are in seconds.
async function tryTranscriptApi(videoId, key, lang) {
  const q = new URLSearchParams({ video_url: videoId, format: 'json', include_timestamp: 'true', send_metadata: 'true' });
  if (lang) q.set('language', lang);
  let r, j = null, text = '';
  try {
    r = await fetch(`https://transcriptapi.com/api/v2/youtube/transcript?${q}`, { headers: { Authorization: `Bearer ${key}` } });
    text = await r.text();
    try { j = JSON.parse(text); } catch {}
  } catch (e) { return { ok: false, status: 0, message: String(e.message || e).slice(0, 120) }; }
  if (!r.ok || !Array.isArray(j?.transcript)) {
    const d = j?.detail;
    const msg = typeof d === 'string' ? d : d?.message || j?.message || text;
    return { ok: false, status: r.status, message: String(msg).slice(0, 160) };
  }
  const segments = j.transcript.filter(c => (c.text || '').trim()).map(c => ({
    start: +(+c.start || 0).toFixed(2),
    end: +((+c.start || 0) + (+c.duration || 0)).toFixed(2),
    text: String(c.text).replace(/\s+/g, ' ').trim(),
  }));
  const transcriptStr = segments.map(s => s.text).join(' ');
  const dur = +j.length_seconds || lastEnd(segments);
  const md = j.metadata || {};
  return { ok: true, out: {
    videoId,
    segments,
    title: md.title || '',
    uploader: md.author_name || '',
    channel_url: md.author_url || '',
    duration_sec: dur,
    duration_hms: secondsToHms(dur),
    view_count: 0, like_count: 0, comment_count: 0,
    upload_date: '', description: '',
    transcript: transcriptStr,
    transcript_lang: j.language || lang || 'en',
    available_langs: [],
    transcript_chars: transcriptStr.length,
    description_links: [], tags: [], tools_mentioned: [], bullets: [],
    _source: 'transcriptapi',
    _partial: !transcriptStr,
  } };
}

function normalizeSupadata(videoId, transcript, metadata, lang) {
  // Normalize to the shape the frontend expects (matches Gemini path output)
  // Transcript shape: { content: string, lang: string } when text=true
  // Metadata shape:   { id, title, description, duration, channel, uploadDate, viewCount, likeCount, ... }
  const transcriptStr =
    typeof transcript?.content === 'string' ? transcript.content :
    Array.isArray(transcript?.content) ? transcript.content.map(c => c.text || '').join(' ') :
    '';

  // Timed lines (offset/duration in ms) so the app gets clickable times, notes and skips.
  const segments = Array.isArray(transcript?.content)
    ? transcript.content.filter(c => (c.text || '').trim()).map(c => ({
      start: +((c.offset || 0) / 1000).toFixed(2),
      end: +(((c.offset || 0) + (c.duration || 0)) / 1000).toFixed(2),
      text: String(c.text).replace(/\s+/g, ' ').trim(),
    }))
    : [];

  const out = {
    videoId,
    segments,
    title: metadata?.title || '',
    uploader: metadata?.channel?.name || metadata?.channel?.title || '',
    channel_url: metadata?.channel?.id ? `https://www.youtube.com/channel/${metadata.channel.id}` : '',
    duration_sec: metadata?.duration || lastEnd(segments),
    duration_hms: secondsToHms(metadata?.duration || lastEnd(segments)),
    view_count: metadata?.viewCount || 0,
    like_count: metadata?.likeCount || 0,
    comment_count: 0, // Supadata doesn't expose comment count
    upload_date: (metadata?.uploadDate || '').replace(/-/g, '').slice(0, 8),
    description: metadata?.description || '',
    transcript: transcriptStr,
    transcript_lang: transcript?.lang || lang || 'en',
    available_langs: Array.isArray(transcript?.availableLangs) ? transcript.availableLangs : [],
    transcript_chars: transcriptStr.length,
    description_links: extractLinks(metadata?.description || ''),
    tags: metadata?.tags || [],
    tools_mentioned: [], // requires LLM analysis; left empty for downstream enrichment
    bullets: [],         // ditto
    _source: 'supadata',
    _partial: !transcriptStr, // mark partial if no transcript could be fetched
  };

  return out;
}

function lastEnd(segments) {
  return Math.round(segments.length ? segments[segments.length - 1].end : 0);
}

function secondsToHms(sec) {
  sec = Math.floor(sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(s).padStart(2, '0')}`;
}

function extractLinks(text) {
  if (!text) return [];
  const re = /https?:\/\/[^\s)<>\]]+/g;
  return Array.from(new Set((text.match(re) || []).map(u => u.replace(/[.,;:!?]+$/, ''))));
}

