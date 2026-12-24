// Free YouTube reader: video details, captions with timestamps, and playlist
// lists. No API key, no paid service. Several free routes are tried in order;
// the first that answers wins:
//   video:    YouTube player API (Android, iOS, TV clients) -> watch page -> public Invidious mirrors
//   playlist: YouTube browse API -> playlist page -> public Invidious mirrors
// Supadata (paid after its free quota) is NOT called here; the app uses it
// only when every free route fails.

const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COOKIE = 'CONSENT=YES+cb; SOCS=CAI';

// Checked 2026-12-14: these 3 clients return caption files that open without
// a proof-of-origin token. Web, MWEB, TV and embedded clients do not.
const PLAYER_CLIENTS = [
  { name: 'ANDROID_VR', version: '1.62.27', id: 28,
    ua: 'com.google.android.apps.youtube.vr.oculus/1.62.27 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    extra: { androidSdkVersion: 32, osName: 'Android', osVersion: '12L', deviceMake: 'Oculus', deviceModel: 'Quest 3' } },
  { name: 'IOS', version: '20.10.4', id: 5,
    ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    extra: { deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82' } },
  { name: 'ANDROID', version: '20.10.38', id: 3,
    ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',
    extra: { androidSdkVersion: 30, osName: 'Android', osVersion: '11' } },
];

const INVIDIOUS = ['https://inv.nadeko.net', 'https://invidious.nerdvpn.de', 'https://yewtu.be'];

// Data-centre servers (Vercel, most VPS) get YouTube's "confirm you're not a
// bot" wall for captions. When we see it, skip the caption routes for 10
// minutes so each video answers in under a second instead of ~15.
let botWallUntil = 0;

async function fetchT(url, opts = {}, ms = 9000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

function hms(sec) {
  sec = Math.floor(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(s).padStart(2, '0')}`;
}

function links(text) {
  if (!text) return [];
  return Array.from(new Set((text.match(/https?:\/\/[^\s)<>\]]+/g) || []).map(u => u.replace(/[.,;:!?]+$/, ''))));
}

function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
}

// ---------- captions ----------

// Pick the best track: a human-made track in the video's own language, then
// the auto (asr) track, then anything. Never a machine translation.
function pickTrack(tracks, wantLang, wantKind, spokenLang) {
  if (!tracks?.length) return null;
  const lc = (t) => (t.languageCode || '').toLowerCase();
  // An exact ask (from the language list in the app) wins.
  if (wantLang && wantKind) {
    const exact = tracks.find(t => lc(t) === wantLang.toLowerCase() && (wantKind === 'auto') === (t.kind === 'asr'));
    if (exact) return exact;
  }
  const base = (t) => lc(t).split('-')[0];
  // Dubbed videos list an auto track per dubbed language: use the spoken one.
  const firstAsr = tracks.find(t => t.kind === 'asr');
  const spoken = (wantLang || spokenLang || (firstAsr && lc(firstAsr)) || '').split('-')[0].toLowerCase();
  const asr = (spoken && tracks.find(t => t.kind === 'asr' && base(t) === spoken)) || firstAsr;
  const manualSame = spoken && tracks.find(t => t.kind !== 'asr' && base(t) === spoken);
  return manualSame || asr || tracks.find(t => t.kind !== 'asr') || tracks[0];
}

async function readTrack(baseUrl, ua) {
  const url = baseUrl.replace(/&fmt=[^&]*/, '') + '&fmt=json3';
  const r = await fetchT(url, { headers: { 'User-Agent': ua || UA_WEB } });
  if (!r.ok) return null;
  const body = await r.text();
  if (!body) return null;
  let segments = [];
  try {
    const j = JSON.parse(body);
    for (const ev of j.events || []) {
      if (!ev.segs) continue;
      const text = ev.segs.map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
      if (text) segments.push({ start: (ev.tStartMs || 0) / 1000, dur: (ev.dDurationMs || 0) / 1000, text });
    }
  } catch {
    // XML fallback (srv1/srv3)
    const re = /<(?:text|p) [^>]*?(?:start|t)="([\d.]+)"[^>]*?(?:dur|d)="([\d.]+)"[^>]*>([\s\S]*?)<\/(?:text|p)>/g;
    let m;
    const ms = /<p /.test(body);
    while ((m = re.exec(body))) {
      const text = decodeEntities(m[3].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      if (text) segments.push({ start: ms ? +m[1] / 1000 : +m[1], dur: ms ? +m[2] / 1000 : +m[2], text });
    }
  }
  if (!segments.length) return null;
  return { segments, text: segments.map(s => s.text).join(' ') };
}

// ---------- video: routes ----------

function shapeFromPlayer(pr) {
  const d = pr?.videoDetails;
  if (!d?.videoId) return null;
  const mf = pr.microformat?.playerMicroformatRenderer || {};
  const desc = d.shortDescription || mf.description?.simpleText || '';
  return {
    title: d.title || '',
    uploader: d.author || mf.ownerChannelName || '',
    channel_url: d.channelId ? `https://www.youtube.com/channel/${d.channelId}` : '',
    duration_sec: +d.lengthSeconds || 0,
    duration_hms: hms(+d.lengthSeconds || 0),
    view_count: +d.viewCount || 0,
    like_count: 0,
    comment_count: 0,
    upload_date: (mf.uploadDate || mf.publishDate || '').replace(/-/g, '').slice(0, 8),
    description: desc,
    tags: d.keywords || [],
    _tracks: pr.captions?.playerCaptionsTracklistRenderer?.captionTracks || [],
    // The original audio track id ends in ".4" (dubs end in ".10"), e.g. "en-US.4".
    _spoken: ((pr.captions?.playerCaptionsTracklistRenderer?.audioTracks || [])
      .find(a => /\.4$/.test(a.audioTrackId || ''))?.audioTrackId || '').split('.')[0],
  };
}

// A visitor id from YouTube's home page. Servers without one are more often
// asked to "sign in to confirm you're not a bot".
let visitorCache = null;
async function visitorData() {
  if (visitorCache) return visitorCache;
  try {
    const r = await fetchT('https://www.youtube.com/?hl=en', { headers: { 'User-Agent': UA_WEB, Cookie: COOKIE } }, 6000);
    const html = await r.text();
    visitorCache = (html.match(/"VISITOR_DATA":"([^"]+)"/) || [])[1] || '';
  } catch { visitorCache = ''; }
  return visitorCache;
}

async function viaPlayer(videoId, client, why) {
  const vd = await visitorData();
  const body = {
    context: { client: { clientName: client.name, clientVersion: client.version, hl: 'en', gl: 'US', ...(vd ? { visitorData: vd } : {}), ...client.extra } },
    videoId, contentCheckOk: true, racyCheckOk: true,
  };
  const r = await fetchT('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'User-Agent': client.ua,
      'X-YouTube-Client-Name': String(client.id), 'X-YouTube-Client-Version': client.version,
      ...(vd ? { 'X-Goog-Visitor-Id': vd } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) { why && (why.reason = `http ${r.status}`); return null; }
  const pr = await r.json();
  const ps = pr.playabilityStatus || {};
  if (ps.status && ps.status !== 'OK' && why) why.reason = `${ps.status}: ${(ps.reason || '').slice(0, 50)}`;
  return shapeFromPlayer(pr);
}

async function viaWatchPage(videoId) {
  const r = await fetchT(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
    headers: { 'User-Agent': UA_WEB, Cookie: COOKIE, 'Accept-Language': 'en-US,en;q=0.9' },
  });
  if (!r.ok) return null;
  const html = await r.text();
  const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\})\s*;\s*(?:var\s|<\/script>)/s);
  if (!m) return null;
  try { return shapeFromPlayer(JSON.parse(m[1])); } catch { return null; }
}

async function viaInvidious(videoId) {
  for (const base of INVIDIOUS) {
    try {
      const r = await fetchT(`${base}/api/v1/videos/${videoId}?fields=title,author,authorId,lengthSeconds,viewCount,likeCount,description,published,keywords,captions`, {}, 4000);
      if (!r.ok) continue;
      const v = await r.json();
      if (!v?.title) continue;
      const caps = v.captions || [];
      const tracks = caps.map(c => ({
        languageCode: c.language_code || c.languageCode, kind: /auto/i.test(c.label) ? 'asr' : '',
        _inv: base + c.url,
      }));
      return {
        title: v.title, uploader: v.author || '',
        channel_url: v.authorId ? `https://www.youtube.com/channel/${v.authorId}` : '',
        duration_sec: v.lengthSeconds || 0, duration_hms: hms(v.lengthSeconds || 0),
        view_count: v.viewCount || 0, like_count: v.likeCount || 0, comment_count: 0,
        upload_date: v.published ? new Date(v.published * 1000).toISOString().slice(0, 10).replace(/-/g, '') : '',
        description: v.description || '', tags: v.keywords || [],
        _tracks: tracks, _route: 'invidious',
      };
    } catch { /* next mirror */ }
  }
  return null;
}

async function readInvidiousTrack(url) {
  const r = await fetchT(url, {}, 8000);
  if (!r.ok) return null;
  const vtt = await r.text();
  const segments = [];
  const re = /(\d+):(\d+):([\d.]+) --> [^\n]+\n([\s\S]*?)(?:\n\n|$)/g;
  let m;
  while ((m = re.exec(vtt))) {
    const text = m[4].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (text && text !== segments.at(-1)?.text) segments.push({ start: +m[1] * 3600 + +m[2] * 60 + +m[3], dur: 0, text });
  }
  return segments.length ? { segments, text: segments.map(s => s.text).join(' ') } : null;
}

async function oembed(videoId) {
  try {
    const r = await fetchT(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${videoId}`, {}, 6000);
    if (!r.ok) return null;
    const j = await r.json();
    return { title: j.title || '', uploader: j.author_name || '', channel_url: j.author_url || '' };
  } catch { return null; }
}

// The video's row in YouTube's own search. It has the length also when the player says no to this server.
async function searchRow(videoId) {
  try {
    const r = await fetchT('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA_WEB, Cookie: COOKIE },
      body: JSON.stringify({ context: WEB_CTX, query: `"${videoId}"` }),
    }, 6000);
    if (!r.ok) return null;
    let v = null;
    walk(await r.json(), (n) => { if (!v && n.videoRenderer?.videoId === videoId) v = n.videoRenderer; });
    const t = v && txt(v.lengthText);
    if (!/^\d+(:\d\d)+$/.test(t || '')) return null;      // a live video has no length
    return { title: txt(v.title), uploader: txt(v.ownerText), duration_hms: t, duration_sec: t.split(':').reduce((a, b) => a * 60 + +b, 0),
      view_count: +txt(v.viewCountText).replace(/\D/g, '') || 0 };
  } catch { return null; }
}

// The caption languages a video has, for the language list in the app.
function trackList(tracks) {
  return (tracks || []).map(t => ({
    lang: (t.languageCode || '').toLowerCase(),
    name: typeof t.name === 'string' ? t.name : (txt(t.name) || t.languageCode || ''),
    kind: t.kind === 'asr' ? 'auto' : 'manual',
  })).filter(t => t.lang);
}

export async function getVideo(videoId, { lang, kind } = {}) {
  const tried = [];
  let meta = null;
  let cap = null;
  const walled = Date.now() < botWallUntil;
  if (walled) tried.push('captions skipped: YouTube bot wall seen in the last 10 minutes');
  let walls = 0;
  const attempts = walled ? [] : [
    ...PLAYER_CLIENTS.map(c => ({ name: `player:${c.name}`, run: (why) => viaPlayer(videoId, c, why), ua: c.ua })),
    { name: 'watch-page', run: () => viaWatchPage(videoId), ua: UA_WEB },
    { name: 'invidious', run: () => viaInvidious(videoId) },
  ];
  for (const a of attempts) {
    let got = null;
    const why = {};
    try { got = await a.run(why); } catch (e) { tried.push(`${a.name}: ${e.message || 'error'}`.slice(0, 80)); continue; }
    if (!got) {
      tried.push(`${a.name}: ${why.reason || 'no data'}`);
      if (/LOGIN_REQUIRED|not a bot/i.test(why.reason || '')) walls++;
      // Every app client hit the wall: this server is blocked, stop here.
      if (walls === PLAYER_CLIENTS.length) {
        botWallUntil = Date.now() + 10 * 60 * 1000;
        tried.push('stopped: every client got the bot wall');
        break;
      }
      continue;
    }
    if (!meta) meta = got;
    const track = pickTrack(got._tracks, lang, kind, got._spoken);
    if (!track) { tried.push(`${a.name}: no captions`); continue; }
    try {
      cap = track._inv ? await readInvidiousTrack(track._inv) : await readTrack(track.baseUrl, a.ua);
    } catch { cap = null; }
    if (cap) {
      cap.lang = (track.languageCode || 'en').toLowerCase();
      cap.kind = track.kind === 'asr' ? 'auto' : 'manual';
      cap.route = a.name;
      cap.tracks = trackList(got._tracks);
      meta = { ...meta, ...got };
      break;
    }
    tried.push(`${a.name}: caption file empty`);
  }
  if (!meta?.duration_sec) {
    const [o, row] = await Promise.all([meta || oembed(videoId), searchRow(videoId)]);
    if (o || row) meta = { ...row, ...o, ...(row ? { duration_sec: row.duration_sec, duration_hms: row.duration_hms, view_count: o?.view_count || row.view_count } : {}) };
  }
  if (!meta) return { ok: false, videoId, tried };
  // The app wants {start, end, text}; end = start + duration, or the next start.
  const segs = (cap?.segments || []).map((s, i, a) => ({
    start: +s.start.toFixed(2),
    end: +((s.dur ? s.start + s.dur : (a[i + 1]?.start ?? s.start + 3))).toFixed(2),
    text: s.text,
  }));
  const desc = meta.description || '';
  return {
    ok: true,
    videoId,
    title: meta.title || '', uploader: meta.uploader || '', channel_url: meta.channel_url || '',
    duration_sec: meta.duration_sec || 0, duration_hms: meta.duration_hms || '0:00',
    view_count: meta.view_count || 0, like_count: meta.like_count || 0, comment_count: 0,
    upload_date: meta.upload_date || '', description: desc,
    description_links: links(desc), tags: meta.tags || [],
    transcript: cap?.text || '', transcript_lang: cap?.lang || '',
    transcript_source: cap ? (cap.kind === 'auto' ? 'youtube_auto' : 'youtube_manual') : '',
    segments: segs,
    tracks: cap?.tracks || trackList(meta._tracks),
    tools_mentioned: [], bullets: [],
    _source: cap ? `youtube-free (${cap.route})` : 'youtube-free (details only)',
    _partial: !cap,
    blocked: !cap && (walled || Date.now() < botWallUntil),
    tried,
  };
}

// ---------- playlist ----------

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const k in node) walk(node[k], fn);
}

function txt(t) { return t?.simpleText || (t?.runs || []).map(r => r.text).join('') || ''; }

function collectPlaylist(data) {
  const items = [];
  let cont = null;
  walk(data, (n) => {
    const r = n.playlistVideoRenderer;
    if (r?.videoId) {
      items.push({
        id: r.videoId, title: txt(r.title), uploader: txt(r.shortBylineText),
        duration_hms: txt(r.lengthText) || '', duration_sec: +r.lengthSeconds || 0,
      });
    }
    // 2025+ web layout: each item is a lockupViewModel.
    const l = n.lockupViewModel;
    if (l?.contentId && (!l.contentType || /VIDEO/.test(l.contentType))) {
      const md = l.metadata?.lockupMetadataViewModel;
      const parts = md?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts || [];
      let dur = '';
      walk(l.contentImage, (x) => { if (!dur && /^\d+(:\d\d)+$/.test(x.thumbnailBadgeViewModel?.text || '')) dur = x.thumbnailBadgeViewModel.text; });
      const sec = dur ? dur.split(':').reduce((a, b) => a * 60 + +b, 0) : 0;
      items.push({ id: l.contentId, title: md?.title?.content || '', uploader: parts[0]?.text?.content || '', duration_hms: dur, duration_sec: sec });
    }
    const c = n.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token
      || n.continuationItemRenderer?.continuationEndpoint?.commandExecutorCommand?.commands?.find?.(x => x.continuationCommand)?.continuationCommand?.token
      || n.continuationItemViewModel?.continuationCommand?.innertubeCommand?.continuationCommand?.token;
    // The first token belongs to the video list; later ones are other shelves.
    if (c && !cont) cont = c;
  });
  return { items, cont };
}

function playlistHeader(data) {
  let title = '', uploader = '';
  walk(data, (n) => {
    if (!title && n.playlistMetadataRenderer?.title) title = n.playlistMetadataRenderer.title;
    if (!title && n.pageHeaderViewModel?.title?.dynamicTextViewModel?.text?.content) title = n.pageHeaderViewModel.title.dynamicTextViewModel.text.content;
    if (!uploader && n.playlistHeaderRenderer?.ownerText) uploader = txt(n.playlistHeaderRenderer.ownerText);
    if (!uploader && n.videoOwnerRenderer?.title) uploader = txt(n.videoOwnerRenderer.title);
  });
  if (!uploader) walk(data, (n) => {
    const rows = n.pageHeaderViewModel?.metadata?.contentMetadataViewModel?.metadataRows;
    if (!uploader && rows) walk(rows, (x) => { if (!uploader && x.avatarStackViewModel?.text?.content) uploader = x.avatarStackViewModel.text.content.replace(/^by\s+/i, ''); });
  });
  if (!title) walk(data, (n) => { if (!title && n.microformatDataRenderer?.title) title = n.microformatDataRenderer.title; });
  return { title, uploader };
}

const WEB_CTX = { client: { clientName: 'WEB', clientVersion: '2.20250312.04.00', hl: 'en', gl: 'US' } };

async function browse(body) {
  const r = await fetchT('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA_WEB, Cookie: COOKIE, 'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': WEB_CTX.client.clientVersion },
    body: JSON.stringify({ context: WEB_CTX, ...body }),
  });
  if (!r.ok) return null;
  return r.json();
}

// A channel (@handle, /channel/UC..., or a channel URL) -> its uploads list.
// The uploads playlist of channel UCxxxx is UUxxxx.
export async function resolveChannel(input) {
  const raw = String(input || '').trim();
  let m = raw.match(/(UC[A-Za-z0-9_-]{22})/);
  if (m) return m[1];
  const handle = raw.match(/@[\w.-]+/)?.[0];
  const url = handle ? `https://www.youtube.com/${handle}` : (/^https?:\/\//.test(raw) ? raw : '');
  if (!url) return null;
  try {
    const r = await fetchT('https://www.youtube.com/youtubei/v1/navigation/resolve_url?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA_WEB },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20250312.04.00', hl: 'en' } }, url }),
    });
    if (r.ok) {
      const j = await r.json();
      const id = j?.endpoint?.browseEndpoint?.browseId;
      if (/^UC[A-Za-z0-9_-]{22}$/.test(id || '')) return id;
    }
  } catch { /* try the page */ }
  try {
    const r = await fetchT(url, { headers: { 'User-Agent': UA_WEB, Cookie: COOKIE } });
    const html = await r.text();
    m = html.match(/"(?:channelId|externalId)":"(UC[A-Za-z0-9_-]{22})"/);
    if (m) return m[1];
  } catch { /* give up */ }
  return null;
}

export async function getChannel(input, { max = 30 } = {}) {
  const channelId = await resolveChannel(input);
  if (!channelId) return { ok: false, error: 'Could not find this channel' };
  const out = await getPlaylist('UU' + channelId.slice(2), { max });
  return { ...out, channelId, uploadsId: 'UU' + channelId.slice(2) };
}

export async function getPlaylist(listId, { max = 200 } = {}) {
  const tried = [];
  // Route 1: browse API (with continuations)
  try {
    const first = await browse({ browseId: 'VL' + listId });
    if (first) {
      const head = playlistHeader(first);
      let { items, cont } = collectPlaylist(first);
      let guard = 0;
      while (cont && items.length < max && guard++ < 40) {
        const next = await browse({ continuation: cont });
        if (!next) break;
        const got = collectPlaylist(next);
        items = items.concat(got.items);
        cont = got.cont;
      }
      if (items.length) return { ok: true, listId, ...head, videos: dedupe(items).slice(0, max), _source: 'youtube-free (browse)' };
      tried.push('browse: empty');
    } else tried.push('browse: http error');
  } catch (e) { tried.push('browse: ' + (e.message || 'error')); }

  // Route 2: playlist page HTML
  try {
    const r = await fetchT(`https://www.youtube.com/playlist?list=${listId}&hl=en`, { headers: { 'User-Agent': UA_WEB, Cookie: COOKIE } });
    if (r.ok) {
      const html = await r.text();
      const m = html.match(/ytInitialData\s*=\s*(\{.+?\})\s*;\s*<\/script>/s);
      if (m) {
        const data = JSON.parse(m[1]);
        const head = playlistHeader(data);
        const { items } = collectPlaylist(data);
        if (items.length) return { ok: true, listId, ...head, videos: dedupe(items).slice(0, max), _source: 'youtube-free (page)' };
      }
      tried.push('page: no list');
    } else tried.push('page: ' + r.status);
  } catch (e) { tried.push('page: ' + (e.message || 'error')); }

  // Route 3: Invidious mirrors
  for (const base of INVIDIOUS) {
    try {
      let page = 1, items = [], title = '', uploader = '';
      while (items.length < max && page <= 10) {
        const r = await fetchT(`${base}/api/v1/playlists/${listId}?page=${page}`, {}, 7000);
        if (!r.ok) break;
        const j = await r.json();
        title = title || j.title || ''; uploader = uploader || j.author || '';
        const vids = (j.videos || []).map(v => ({ id: v.videoId, title: v.title, uploader: v.author, duration_sec: v.lengthSeconds || 0, duration_hms: hms(v.lengthSeconds || 0) }));
        if (!vids.length) break;
        const before = items.length;
        items = dedupe(items.concat(vids));
        if (items.length === before) break;
        page++;
      }
      if (items.length) return { ok: true, listId, title, uploader, videos: items.slice(0, max), _source: 'youtube-free (invidious)' };
    } catch { /* next mirror */ }
  }
  tried.push('invidious: all mirrors failed');
  return { ok: false, listId, tried };
}

function dedupe(items) {
  const seen = new Set();
  return items.filter(v => v.id && !seen.has(v.id) && seen.add(v.id));
}

// ---------- HTTP handler: POST /api/youtube ----------

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

export default async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'Body must be JSON' }, 400); }
  if (body.videoId) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(body.videoId)) return json({ error: 'videoId must be 11 characters' }, 400);
    const out = await getVideo(body.videoId, { lang: body.lang, kind: body.kind });
    return json(out, out.ok ? 200 : 502);
  }
  if (body.listId) {
    if (!/^[A-Za-z0-9_-]{10,64}$/.test(body.listId)) return json({ error: 'bad listId' }, 400);
    const out = await getPlaylist(body.listId, { max: Math.min(500, +body.max || 200) });
    return json(out, out.ok ? 200 : 502);
  }
  if (body.channel) {
    if (String(body.channel).length > 200) return json({ error: 'bad channel' }, 400);
    const out = await getChannel(body.channel, { max: Math.min(100, +body.max || 30) });
    return json(out, out.ok ? 200 : 502);
  }
  return json({ error: 'Send videoId, listId or channel' }, 400);
}
