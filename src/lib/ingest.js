import { callClaudeWithSearch } from './api.js';
import { parseYouTubeUrl } from './format.js';
import { countUse } from './usage.js';
import { langKey } from './i18n.js';
import { engineState, engineIngest, startTranscription, transcribeJob } from './engine.js';
import { firstLink, isYouTubeLink, siteName } from './links.js';
import { grabMedia } from './grab.js';

// Repair JSON string-literal quoting when an LLM emits unescaped " inside a
// string value. Heuristic: walk the input tracking whether we're inside a
// string. When inside, escape any " that isn't immediately followed by a
// JSON-significant character (whitespace, : , } ] EOF). Conservative — leaves
// already-correct JSON unchanged. Handles the dominant Gemini failure mode:
// "transcript": "...he said "hello" and..." → "...he said \"hello\" and..."
function repairJsonStringQuotes(src) {
  const out = [];
  let i = 0, n = src.length;
  let inString = false;
  while (i < n) {
    const c = src[i];
    if (!inString) {
      if (c === '"') inString = true;
      out.push(c);
      i++;
      continue;
    }
    // Inside a string
    if (c === '\\' && i + 1 < n) {
      // Pass through escape sequences as-is
      out.push(c, src[i + 1]);
      i += 2;
      continue;
    }
    if (c === '"') {
      // Could be: end of string, OR a stray unescaped quote inside the value.
      // Look ahead past whitespace for the next non-space character.
      let j = i + 1;
      while (j < n && /\s/.test(src[j])) j++;
      const next = j < n ? src[j] : '';
      // End-of-string only if followed by JSON structure chars or EOF
      const isEnd = next === '' || next === ',' || next === ':' ||
                    next === '}' || next === ']';
      if (isEnd) {
        out.push('"');
        inString = false;
      } else {
        // Stray quote — escape it
        out.push('\\', '"');
      }
      i++;
      continue;
    }
    if (c === '\n') {
      // Unescaped newline inside string — convert to space
      out.push(' ');
      i++;
      continue;
    }
    if (c === '\r') { out.push(' '); i++; continue; }
    if (c === '\t') { out.push(' '); i++; continue; }
    out.push(c);
    i++;
  }
  return out.join('');
}

// Fetch metadata + transcript for a single YouTube video. Routes, best first:
//   1. Local engine (yt-dlp): real captions with timestamps, comments.
//   2. Free YouTube reader (/api/youtube): real captions with timestamps, no key.
//   3. Supadata (/api/transcript): fallback only, free tier (~100/month).
//   4. AI web search: last resort, can be incomplete.
export async function fetchSingleVideo(videoUrl, opts = {}) {
  videoUrl = firstLink(videoUrl) || videoUrl;
  if (engineState.online) {
    const res = await engineIngest(videoUrl, { maxVideos: 1, comments: 25, onProgress: opts.onProgress });
    if (res?.videos?.[0]) return opts.listen === false ? res.videos[0] : engineListen(res.videos[0], opts);
  }
  if (!isYouTubeLink(videoUrl)) return listenToLink(videoUrl, opts);
  const parsed = parseYouTubeUrl(videoUrl);
  if (!parsed || (parsed.type !== 'video' && parsed.type !== 'playlist_with_video')) {
    throw new Error('This YouTube link is not a video. Open the video, press Share, and copy that link.');
  }
  const videoId = parsed.id;

  // === 1. FREE: YouTube's own captions ===
  let details = null;
  try {
    const d = await fetchFree({ videoId, lang: captionLang() || undefined });
    if (d?.ok) {
      if ((d.transcript || '').length > 100) return shapeBundle(videoId, d);
      details = d; // real title/channel, but no captions
    }
  } catch (e) {
    console.info('[ingest] free route skipped:', e?.message?.slice(0, 100));
  }

  // === 2. FALLBACK: Supadata ===
  try {
    // We already have the title etc. from the free reader: ask Supadata for the transcript only (1 credit, not 2).
    const s = await fetchViaSupadata(videoId, { noMeta: !!details?.title, lang: captionLang() || undefined });
    if (s && (s.transcript || '').length > 100) {
      const keep = details ? Object.fromEntries(Object.entries(s).filter(([, v]) => v !== '' && v !== 0 && !(Array.isArray(v) && !v.length))) : s;
      return shapeBundle(videoId, { ...(details || {}), ...keep, transcript_source: s._source || 'supadata' });
    }
  } catch (e) {
    console.info('[ingest] Supadata skipped:', e?.message?.slice(0, 100));
  }

  // === 3. No captions anywhere: get the sound and listen to it. ===
  if (opts.listen !== false) {
    try {
      const v = await listenToLink(`https://www.youtube.com/watch?v=${videoId}`, { ...opts, known: { title: details?.title, channel: details?.uploader, duration: details?.duration_sec } });
      return shapeBundle(videoId, { ...(details || v), title: details?.title || v.title, transcript: v.transcript, segments: v.segments, transcript_lang: v.transcript_lang, transcript_source: v.transcript_source });
    } catch (e) {
      console.info('[ingest] listening skipped:', e?.message?.slice(0, 100));
    }
  }

  // === 4. LAST RESORT: AI web search. Keep the real details when we have them. ===
  try {
    const ai = await fetchViaSearch(videoId);
    if (!details) return ai;
    const real = shapeBundle(videoId, details);
    return { ...ai, ...Object.fromEntries(Object.entries(real).filter(([k, v]) =>
      ['title', 'uploader', 'channel_url', 'duration_hms', 'duration_sec', 'view_count', 'upload_date', 'description', 'description_links', 'tags'].includes(k) && v)) };
  } catch (e) {
    if (details) return shapeBundle(videoId, details);
    throw e;
  }
}

// The PC (or cloud engine) read the link but there are no captions: listen to a short video right away.
// A long one keeps going on the PC; its Transcript tab shows the progress.
const LISTEN_NOW = 15 * 60;
async function engineListen(v, { onProgress } = {}) {
  if ((v.transcript || '').trim() || !v.url) return v;
  let job;
  try { job = await startTranscription({ videoId: v.id, url: v.url, title: v.title }); } catch { return v; }
  if (v.duration_sec > LISTEN_NOW) return v;
  while (['queued', 'running', 'paused'].includes(job.status)) {
    onProgress?.({ done: 0, total: 1, current: `No captions. Listening… ${Math.round((job.progress || 0) * 100)}%` });
    await new Promise(r => setTimeout(r, 1500));
    try { job = await transcribeJob(job.id); } catch { return v; }
  }
  const r = job.result;
  if (!r?.text) return v;
  return { ...v, transcript: r.text, segments: r.segments || [], transcript_lang: r.lang || v.transcript_lang, content_lang: langKey(r.lang || v.content_lang), transcript_chars: r.text.length, transcript_source: 'whisper', duration_sec: v.duration_sec || Math.round(r.duration || 0) };
}

// No PC: the phone (or the cloud) gets the sound of any video link, then it is written out.
export async function listenToLink(url, { onProgress, known } = {}) {
  const say = (current) => onProgress?.({ done: 0, total: 1, current });
  const m = await grabMedia(url, say, known);
  const id = m.id;
  const text = m.text || '';
  if (!text.trim()) throw new Error(`No speech was found in this ${siteName(url)} video.`);
  return {
    ...shapeBundle(id, {
      title: m.title, uploader: m.uploader, channel_url: '', duration_sec: Math.round(m.duration || 0), duration_hms: '',
      description: m.description || '', transcript: text, segments: m.segments, transcript_lang: m.lang === 'auto' ? 'en' : m.lang, transcript_source: m.heardBy === 'google' ? 'gemini' : m.heardOn === 'phone' ? 'phone' : 'whisper',
    }),
    url: m.link || url,
  };
}

// The caption language the user picked as default ('' = the video's own).
export function captionLang() {
  try { return localStorage.getItem('ps:captionLang') || ''; } catch { return ''; }
}
export function setCaptionLang(lang) {
  try { if (lang) localStorage.setItem('ps:captionLang', lang); else localStorage.removeItem('ps:captionLang'); } catch { /* private mode */ }
}

// POST to the free YouTube reader (Vercel function, no key).
export async function fetchFree(body) {
  countUse('free');
  // One retry: the cloud reader sometimes answers 502 when YouTube is slow.
  for (let attempt = 0; ; attempt++) {
    let resp = null;
    try {
      resp = await fetch('/api/youtube', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch (e) { if (attempt) throw e; }
    const ct = resp?.headers.get('content-type') || '';
    if (resp && ct.includes('json') && resp.status < 500) return await resp.json();
    if (attempt) throw new Error(`free reader unavailable (${resp?.status || 'network'})`);
    await new Promise(r => setTimeout(r, 1500));
  }
}

export async function fetchViaSupadata(videoId, { noMeta = false, lang } = {}) {
  const supadataKey = (() => { try { return localStorage.getItem('supadata_api_key') || null; } catch { return null; } })();
  const headers = { 'Content-Type': 'application/json' };
  if (supadataKey) headers['x-user-api-key'] = supadataKey;

  const resp = await fetch('/api/transcript', {
    method: 'POST',
    headers,
    body: JSON.stringify({ videoId, noMeta, lang }),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    let msg = errText;
    try { msg = JSON.parse(errText)?.error?.message || errText; } catch { /* not JSON */ }
    throw new Error(`Transcript services ${resp.status}: ${String(msg).slice(0, 200)}`);
  }
  const out = await resp.json();
  // Count the service that really answered (Supadata, or TranscriptAPI when Supadata failed).
  if (out._source === 'transcriptapi') countUse('transcriptapi', 1);
  else countUse('supadata', noMeta ? 1 : 2);
  return out;
}

async function fetchViaSearch(videoId) {
  const prompt = `You have access to web_search. For YouTube video https://www.youtube.com/watch?v=${videoId}, find and return the FOLLOWING in strict JSON format (no other text, no markdown fences):

1. Get the video's title, channel name (uploader), duration (in HH:MM:SS), view count, like count, comment count, and upload date
2. The full transcript — search youtubetranscript.com, tactiq.io, or any transcript service. If transcript not available, use empty string.
3. Detect the language of the transcript (en, ar, fr, es, de, etc.)
4. Identify tools/products/services mentioned in the video (AI tools, software products, websites)
5. Extract URLs from the description (search for the description on youtube.com directly)
6. Generate 6 key takeaway bullets that summarize the video's content

CRITICAL JSON RULES — read these carefully:
- Use SINGLE quotes for any quoted phrases INSIDE string values (e.g. write she said 'hello' not she said "hello"). Double quotes inside strings break JSON.
- No newlines inside string values — replace them with spaces.
- No unescaped control characters.
- The output must be valid JSON that JSON.parse() accepts with no preprocessing.

Return EXACTLY this JSON structure:
{
  "title": "...",
  "uploader": "...",
  "channel_url": "https://www.youtube.com/...",
  "duration_hms": "HH:MM:SS",
  "duration_sec": number,
  "view_count": number,
  "like_count": number,
  "comment_count": number,
  "upload_date": "YYYYMMDD",
  "transcript": "full text using only single quotes for internal quotation...",
  "transcript_lang": "en",
  "tools_mentioned": ["tool1", "tool2"],
  "description_links": ["url1", "url2"],
  "tags": ["tag1", "tag2"],
  "description": "full description...",
  "bullets": ["bullet 1", "bullet 2", "bullet 3", "bullet 4", "bullet 5", "bullet 6"]
}

If you cannot find specific data, use null or empty arrays.`;

  const result = await callClaudeWithSearch({ prompt, maxTokens: 8000 });

  let jsonStr = result.trim();
  const fenceMatch = jsonStr.match(/```(?:json)?\n([\s\S]*?)\n```/);
  if (fenceMatch) jsonStr = fenceMatch[1];
  const bs = jsonStr.indexOf('{'), be = jsonStr.lastIndexOf('}');
  if (bs >= 0 && be > bs) jsonStr = jsonStr.slice(bs, be + 1);

  let parsed_data;
  try {
    parsed_data = JSON.parse(jsonStr);
  } catch (firstErr) {
    // Repair pass: Gemini sometimes emits unescaped double quotes inside string values.
    // Walk the JSON character by character, tracking string state, and escape stray quotes
    // that aren't followed by JSON-structure-significant characters.
    try {
      const repaired = repairJsonStringQuotes(jsonStr);
      parsed_data = JSON.parse(repaired);
    } catch (secondErr) {
      throw new Error(`Failed to parse API response. AI returned: ${result.slice(0, 300)}...`);
    }
  }

  const lang = langKey(parsed_data.transcript_lang || 'en');
  return shapeBundle(videoId, parsed_data, lang);
}

// Map any source's parsed data (Supadata or Gemini) to the canonical video
// bundle shape consumed by the rest of the app.
// When the reader gives no length, take it from the end of the last caption.
function lengthOf(d) {
  if (d.duration_sec > 0 && d.duration_hms) return { sec: d.duration_sec, hms: d.duration_hms };
  const last = d.segments?.[d.segments.length - 1];
  const sec = d.duration_sec || Math.round(Number(last?.end) || ((Number(last?.start) || 0) + (Number(last?.duration ?? last?.dur) || 0)));
  if (!sec) return { sec: 0, hms: d.duration_hms || '0:00' };
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  return { sec, hms: h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}` };
}

function shapeBundle(videoId, d, lang) {
  if (!lang) lang = langKey(d.transcript_lang || 'en');
  const len = lengthOf(d);
  return {
    index: 1,
    id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: d.title || 'Untitled',
    uploader: d.uploader || 'Unknown',
    channel_url: d.channel_url || '',
    duration_hms: len.hms || '0:00',
    duration_sec: len.sec || 0,
    view_count: d.view_count || 0,
    like_count: d.like_count || 0,
    comment_count: d.comment_count || 0,
    upload_date: d.upload_date || '',
    description: d.description || '',
    transcript: d.transcript || '',
    transcript_lang: d.transcript_lang || 'en',
    transcript_source: d.transcript_source || (d.transcript ? 'web' : 'none'),
    segments: d.segments?.length ? d.segments : undefined,
    available_langs: d.available_langs?.length ? d.available_langs : undefined,
    transcript_chars: (d.transcript || '').length,
    transcript_path: `transcripts/${videoId}.${lang}.txt`,
    content_lang: lang,
    description_links: d.description_links || [],
    transcript_links: [],
    transcript_links_clean: [],
    tools_mentioned: d.tools_mentioned || [],
    tags: d.tags || [],
    bullets: d.bullets || [],
    comment_analysis: { count: 0, highlights: [], links: [], themes: [] },
  };
}

export const isChannelUrl = (url) => /youtube\.com\/(@|channel\/|c\/|user\/)/.test(url || '') && !/[?&]list=/.test(url || '');

// Enumerate a playlist, then fetch each video. Calls onProgress between videos.
// opts: { maxVideos, ingestServerUrl }. When ingestServerUrl is set, prefer it
// over web_search — it returns the full bundle in one shot.
export async function fetchPlaylist(playlistUrl, onProgress, opts = {}) {
  const maxVideos = opts.maxVideos || 50;
  if (engineState.online) {
    const res = await engineIngest(playlistUrl, { maxVideos, comments: 25, onProgress });
    return { playlist_title: res.title, uploader: res.uploader, playlist_url: res.url, playlist_id: res.id, videos: res.videos };
  }
  // A channel link (@handle, /channel/UC…) reads the channel's newest uploads.
  if (isChannelUrl(playlistUrl)) {
    onProgress?.({ stage: 'enumerate', done: 0, total: 0, current: 'Reading the channel…' });
    const ch = await fetchFree({ channel: playlistUrl.trim(), max: Math.min(100, maxVideos) });
    if (!ch?.ok || !ch.videos?.length) throw new Error('Could not read this channel. Check the link.');
    return fetchPlaylist(`https://www.youtube.com/playlist?list=${ch.uploadsId}`, onProgress, opts);
  }
  const parsed = parseYouTubeUrl(playlistUrl);
  if (!parsed || (parsed.type !== 'playlist' && parsed.type !== 'playlist_with_video')) {
    throw new Error('Not a valid YouTube playlist URL');
  }
  const listId = parsed.list;

  // Server path: one POST → full bundle.
  // Supabase Edge Function URLs (/functions/v1/<name>) are used as-is.
  // Other servers get /api/ingest appended for backward compat with the Python pipeline.
  // Optional external ingest server. If it fails, carry on with the free route.
  if (opts.ingestServerUrl) {
    try {
      const endpoint = opts.ingestServerUrl.includes('/functions/v1/')
        ? opts.ingestServerUrl
        : opts.ingestServerUrl.replace(/\/$/, '') + '/api/ingest';
      onProgress?.({ stage: 'server', done: 0, total: 0, current: `Calling ingest server (${new URL(endpoint).hostname})…` });
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: playlistUrl, max_videos: maxVideos }),
      });
      if (resp.ok) {
        const bundle = await resp.json();
        if (bundle?.videos?.length) {
          onProgress?.({ stage: 'done', done: bundle.videos.length, total: bundle.videos.length, current: 'Done' });
          return { ...bundle, _isServerBundle: true };
        }
      }
      console.info('[ingest] ingest server failed, using the free route:', resp.status);
    } catch (e) {
      console.info('[ingest] ingest server failed, using the free route:', e?.message?.slice(0, 100));
    }
  }

  // Free listing first (YouTube's own playlist data, no key). AI search only if that fails.
  let list = null, plTitle = '', plUploader = '';
  onProgress?.({ stage: 'enumerate', done: 0, total: 0, current: 'Reading the playlist…' });
  try {
    const pl = await fetchFree({ listId, max: maxVideos });
    if (pl?.ok && pl.videos?.length) { list = pl.videos; plTitle = pl.title; plUploader = pl.uploader; }
  } catch (e) {
    console.info('[ingest] free playlist route skipped:', e?.message?.slice(0, 100));
  }

  if (!list) {
    onProgress?.({ stage: 'enumerate', done: 0, total: 0, current: 'Searching the web for the playlist…' });
    const enumPrompt = `Use web_search to find every video in YouTube playlist https://www.youtube.com/playlist?list=${listId}. Visit the playlist page (also try invidious mirrors and pipedapi.kavin.rocks if the main page is rate-limited). Return STRICT JSON, no markdown fences:

{
  "playlist_title": "...",
  "uploader": "...",
  "videos": [
    {"id": "VIDEO_ID_11_CHARS", "title": "...", "uploader": "channel name", "duration_hms": "MM:SS"},
    ...
  ]
}

Return up to ${maxVideos} videos. The "id" MUST be the 11-character YouTube video ID. Include all videos you can find in playlist order. If you can only find a few, return what you have.`;

    const enumResp = await callClaudeWithSearch({ prompt: enumPrompt, maxTokens: 8000 });
    let jsonStr = enumResp.trim();
    const fence = jsonStr.match(/```(?:json)?\n([\s\S]*?)\n```/);
    if (fence) jsonStr = fence[1];
    const bs = jsonStr.indexOf('{'), be = jsonStr.lastIndexOf('}');
    if (bs >= 0 && be > bs) jsonStr = jsonStr.slice(bs, be + 1);
    let enumData;
    try { enumData = JSON.parse(jsonStr); }
    catch (e) { throw new Error('Could not read this playlist. Check that it is public.'); }
    list = (enumData.videos || []).filter(v => v.id && v.id.length >= 10).slice(0, maxVideos);
    plTitle = enumData.playlist_title; plUploader = enumData.uploader;
  }
  if (!list.length) throw new Error('No videos found in this playlist. Check that it is public.');

  const total = list.length;
  // Progressive import: hand the list over first, so the app can open the
  // playlist right away and fill in transcripts as they arrive.
  if (opts.onList) {
    await opts.onList(list.map((stub, i) => stubVideo(stub, i)), {
      title: plTitle || 'Imported Playlist', uploader: plUploader || 'Unknown', url: playlistUrl, id: listId,
    });
  }
  const videos = new Array(total);
  let done = 0, next = 0;
  const worker = async () => {
    while (next < total) {
      const i = next++;
      const stub = list[i];
      try {
        const full = await fetchSingleVideo(`https://www.youtube.com/watch?v=${stub.id}`);
        videos[i] = { ...full, index: i + 1, _stub_title: stub.title };
      } catch (err) {
        videos[i] = stubVideo(stub, i, err.message);
      }
      opts.onVideo?.(i, videos[i]);
      done++;
      onProgress?.({ stage: 'fetch', done, total, current: `Video ${done}/${total}: ${(stub.title || stub.id).slice(0, 50)}` });
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, total) }, worker));
  onProgress?.({ stage: 'done', done: total, total, current: 'Building payload…' });

  return {
    playlist_title: plTitle || 'Imported Playlist',
    uploader: plUploader || 'Unknown',
    playlist_url: playlistUrl,
    playlist_id: listId,
    videos,
  };
}

// A placeholder video: what we know from the playlist list alone.
function stubVideo(stub, i, error) {
  return {
    index: i + 1,
    id: stub.id,
    url: `https://www.youtube.com/watch?v=${stub.id}`,
    title: stub.title || stub.id,
    uploader: stub.uploader || 'Unknown',
    channel_url: '',
    duration_hms: stub.duration_hms || '?',
    duration_sec: stub.duration_sec || 0,
    view_count: 0, like_count: 0, comment_count: 0,
    description: '',
    transcript_lang: 'en',
    transcript_chars: 0,
    content_lang: 'en',
    description_links: [],
    transcript_links: [],
    transcript: '',
    tools_mentioned: [],
    tags: [],
    bullets: [],
    comment_analysis: { count: 0, highlights: [], links: [], themes: [] },
    ...(error ? { _fetch_error: error } : { _pending: true }),
  };
}

// Put one fetched video into a payload made from stubs (progressive import).
export function mergeVideoIntoPayload(payload, i, full) {
  if (!payload?.videos?.[i]) return payload;
  const v = { ...full, index: i + 1 };
  delete v._pending;
  const transcripts = { ...payload.transcripts };
  if (v.transcript) {
    transcripts[v.id] = { lang: v.transcript_lang || 'en', text: v.transcript, source: v.transcript_source || 'web' };
    if (v.segments?.length) transcripts[v.id].segments = v.segments;
    if (v.available_langs?.length) transcripts[v.id].langs = v.available_langs;
  }
  delete v.available_langs;
  const comments = { ...payload.comments, [v.id]: v.comments || payload.comments?.[v.id] || [] };
  delete v.transcript; delete v.segments; delete v.comments;
  v.transcript_chars = transcripts[v.id]?.text?.length || 0;
  const videos = payload.videos.map((x, k) => (k === i ? v : x));
  const total_transcript_chars = Object.values(transcripts).reduce((n, t) => n + (t.text?.length || 0), 0);
  return { ...payload, videos, transcripts, comments, meta: { ...payload.meta, total_transcript_chars } };
}

// Turn an array of video objects into the artifact's `data` payload shape.
export function buildPayloadFromVideos(videos, title, source) {
  const transcripts = {};
  const comments = {};
  const tool_index = {};
  const link_index = {};
  const comment_link_index = {};

  videos.forEach((v, i) => {
    v.index = i + 1;
    if (v.transcript) {
      transcripts[v.id] = { lang: v.transcript_lang || 'en', text: v.transcript, source: v.transcript_source || 'web' };
      if (v.segments?.length) transcripts[v.id].segments = v.segments;
      if (v.available_langs?.length) transcripts[v.id].langs = v.available_langs;
    }
    delete v.segments;
    delete v.available_langs;
    if (v.comments) comments[v.id] = v.comments;
    else comments[v.id] = [];

    (v.tools_mentioned || []).forEach(tool => {
      if (!tool_index[tool]) tool_index[tool] = [];
      tool_index[tool].push({ id: v.id, index: v.index, title: v.title, channel: v.uploader });
    });

    (v.description_links || []).forEach(link => {
      const clean = link.replace(/\/$/, '');
      if (!link_index[clean]) link_index[clean] = [];
      link_index[clean].push({ id: v.id, index: v.index, title: v.title });
    });

    delete v.transcript;
    delete v.comments;
  });

  return {
    meta: {
      playlist_id: source.id || '',
      playlist_title: title,
      playlist_uploader: 'You',
      playlist_url: source.url || '',
      video_count: videos.length,
      total_transcript_chars: Object.values(transcripts).reduce((s, t) => s + t.text.length, 0),
      total_comments: Object.values(comments).reduce((s, c) => s + c.length, 0),
      languages: videos.reduce((acc, v) => {
        const l = langKey(v.content_lang || 'en');
        acc[l] = (acc[l] || 0) + 1;
        return acc;
      }, {}),
    },
    videos,
    transcripts,
    comments,
    tool_index,
    link_index,
    comment_link_index,
    synthesis_md: '',
  };
}
