// MCP server (Streamable HTTP, JSON answers) so Claude and other AI tools can
// read YouTube transcripts through Playlist Scope.
// Auth: Authorization: Bearer <PS_MCP_TOKEN>.
import { getVideo, getPlaylist, getChannel } from './youtube-free.js';
import { getShared } from './share.js';
import { hasToken } from './guard.js';
import transcriptProxy from './transcript-proxy.js';

const SERVER = { name: 'playlist-scope', version: '1.0.0' };

const TOOLS = [
  {
    name: 'get_transcript',
    description: 'Get the transcript of a YouTube video (with timestamps when available), plus title, channel and length. Accepts a video URL or an 11-character video id.',
    inputSchema: {
      type: 'object',
      properties: {
        video: { type: 'string', description: 'YouTube URL or video id' },
        lang: { type: 'string', description: 'Caption language code, for example en or ar. Optional.' },
        timestamps: { type: 'boolean', description: 'Prefix lines with [m:ss]. Default true.' },
      },
      required: ['video'],
    },
  },
  {
    name: 'list_playlist_videos',
    description: 'List the videos in a YouTube playlist or a channel (newest uploads). Accepts a playlist URL or id, a channel URL, an @handle or a UC channel id.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Playlist URL/id, channel URL, @handle or channel id' },
        max: { type: 'number', description: 'Most videos to return (default 50, max 200)' },
      },
      required: ['source'],
    },
  },
  {
    name: 'get_shared',
    description: 'Read a transcript shared from Playlist Scope (the id at the end of a /v/<id> link).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
];

function fmt(sec) {
  sec = Math.max(0, Math.floor(+sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return `${h ? h + ':' : ''}${h ? String(m).padStart(2, '0') : m}:${String(s).padStart(2, '0')}`;
}

function videoId(input) {
  const s = String(input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

// Paid fallback when YouTube blocks this server (it does from data centres):
// the same chain the app uses (Supadata, then TranscriptAPI.com).
async function paidTranscript(id, lang) {
  const r = await transcriptProxy(new Request('http://local/api/transcript', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: id, noMeta: true, lang: lang || undefined }),
  }));
  if (!r.ok) return null;
  const j = await r.json();
  return j.segments?.length ? { segments: j.segments, lang: j.transcript_lang || '', source: j._source || 'supadata' } : null;
}

async function toolTranscript({ video, lang, timestamps = true }) {
  const id = videoId(video);
  if (!id) throw new Error('Give a YouTube video URL or an 11-character id.');
  const d = await getVideo(id, { lang });
  let segs = d.segments || [];
  let source = d.transcript_source || '';
  let tlang = d.transcript_lang || '';
  if (!segs.length) {
    const s = await paidTranscript(id, lang).catch(() => null);
    if (s) { segs = s.segments; source = s.source; tlang = s.lang; }
  }
  // oEmbed (used when YouTube blocks the server) has no length: take it from the last line.
  const lastLine = segs[segs.length - 1];
  const length = d.duration_sec ? d.duration_hms
    : lastLine ? fmt((lastLine.end || lastLine.start + (lastLine.dur || 0)) || lastLine.start) : '?';
  const head = [
    `Title: ${d.title || '?'}`,
    `Channel: ${d.uploader || '?'}`,
    `Length: ${length}`,
    `URL: https://www.youtube.com/watch?v=${id}`,
    `Transcript: ${segs.length ? `${source || 'captions'}${tlang ? ` (${tlang})` : ''}, ${segs.length} lines` : 'none found'}`,
  ].join('\n');
  if (!segs.length) return `${head}\n\nNo transcript could be read for this video.`;
  const body = timestamps ? segs.map(s => `[${fmt(s.start)}] ${s.text}`).join('\n') : segs.map(s => s.text).join(' ');
  return `${head}\n\n${body}`;
}

async function toolList({ source, max = 50 }) {
  const s = String(source || '').trim();
  const n = Math.max(1, Math.min(200, +max || 50));
  const list = s.match(/[?&]list=([A-Za-z0-9_-]{10,64})/)?.[1] || (/^(PL|UU|OL|FL|RD)[A-Za-z0-9_-]{8,}$/.test(s) ? s : null);
  const out = list ? await getPlaylist(list, { max: n }) : await getChannel(s, { max: n });
  if (!out.ok) throw new Error(out.error || 'Could not read this playlist or channel.');
  const lines = (out.videos || []).map((v, i) => `${i + 1}. ${v.title || v.id} (${v.duration_hms || '?'}) https://www.youtube.com/watch?v=${v.id}`);
  return `${out.title || 'Playlist'}${out.uploader ? ` by ${out.uploader}` : ''}: ${lines.length} videos\n\n${lines.join('\n')}`;
}

async function toolShared({ id }) {
  const doc = await getShared(String(id || '').replace(/^.*\/v\//, '').trim());
  if (!doc) throw new Error('No shared transcript with this id.');
  const t = doc.transcript || {};
  const body = t.segments?.length ? t.segments.map(s => `[${fmt(s.start)}] ${s.text}`).join('\n') : t.text;
  return `Title: ${doc.video?.title || '?'}\nChannel: ${doc.video?.uploader || '?'}\nURL: ${doc.video?.url || '?'}\n\n${body}`;
}

const HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (obj, status = 200) => new Response(obj == null ? null : JSON.stringify(obj), { status, headers: HEADERS });
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const err = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function one(msg) {
  const { id, method, params = {} } = msg || {};
  const isNote = id === undefined || id === null;
  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: params.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions: 'Read YouTube transcripts and playlists. Use get_transcript for one video, list_playlist_videos for a playlist or channel.',
      });
    case 'ping': return ok(id, {});
    case 'tools/list': return ok(id, { tools: TOOLS });
    case 'tools/call': {
      const args = params.arguments || {};
      try {
        let text;
        if (params.name === 'get_transcript') text = await toolTranscript(args);
        else if (params.name === 'list_playlist_videos') text = await toolList(args);
        else if (params.name === 'get_shared') text = await toolShared(args);
        else return err(id, -32602, `Unknown tool: ${params.name}`);
        return ok(id, { content: [{ type: 'text', text }] });
      } catch (e) {
        return ok(id, { content: [{ type: 'text', text: String(e.message || e) }], isError: true });
      }
    }
    default:
      if (isNote) return null; // notifications/initialized and friends
      return err(id, -32601, `Method not found: ${method}`);
  }
}

export default async function handle(req) {
  if (req.method === 'OPTIONS') return reply(null, 204);
  if (req.method !== 'POST') return reply(err(null, -32000, 'Use POST.'), 405);
  if (!hasToken(req)) return reply(err(null, -32001, 'Missing or wrong token.'), 401);
  let body;
  try { body = await req.json(); } catch { return reply(err(null, -32700, 'Parse error'), 400); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(one))).filter(Boolean);
    return out.length ? reply(out) : reply(null, 202);
  }
  const out = await one(body);
  return out ? reply(out) : reply(null, 202);
}
