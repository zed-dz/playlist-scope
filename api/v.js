// Vercel function: /v/<id> (rewritten to /api/v?id=<id>). A plain, fast page
// with the shared transcript, readable by people and search engines.
import { getShared, SHARE_ID } from './_lib/share.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt(sec) {
  sec = Math.max(0, Math.floor(+sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return `${h ? h + ':' : ''}${h ? String(m).padStart(2, '0') : m}:${String(s).padStart(2, '0')}`;
}
const RTL = /^(ar|fa|ur|he|ps|sd|ug|yi|dv|ku)/i;

function page({ title, body, desc = '', status = 200, dir = 'auto' }) {
  return new Response(`<!DOCTYPE html>
<html lang="en" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="article">
<style>
  :root { color-scheme: dark; --bg:#0e0f12; --card:#16181d; --line:#262a31; --t0:#f4f1ea; --t1:#cfcac0; --t2:#8d887f; --acc:#e8b04a; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--t1); font:16px/1.7 system-ui, -apple-system, "Segoe UI", "Noto Naskh Arabic", sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 20px 16px 64px; }
  .top { display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom:18px; font-size:14px; }
  .brand { color:var(--t0); text-decoration:none; font-weight:600; }
  .btn { display:inline-block; background:var(--acc); color:#1a1408; padding:8px 14px; border-radius:10px; text-decoration:none; font-weight:600; font-size:14px; }
  h1 { color:var(--t0); font-size: clamp(1.4rem, 5vw, 2rem); line-height:1.25; margin:0 0 6px; }
  .meta { color:var(--t2); font-size:14px; margin-bottom:18px; }
  .meta a { color:var(--t1); }
  .t { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:6px; }
  .l { display:flex; gap:10px; padding:6px 8px; border-radius:8px; }
  .l:hover { background:#1d2027; }
  .l a { flex-shrink:0; min-width:44px; color:var(--acc); font-size:12px; padding-top:4px; text-decoration:none; font-variant-numeric: tabular-nums; }
  .plain { white-space:pre-wrap; padding:14px; }
  footer { color:var(--t2); font-size:13px; margin-top:24px; }
</style>
</head>
<body><main>${body}</main></body>
</html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': status === 200 ? 'public, s-maxage=86400, stale-while-revalidate=604800' : 'no-store',
    },
  });
}

async function handle(req) {
  const id = new URL(req.url).searchParams.get('id') || '';
  const notFound = () => page({
    title: 'Transcript not found · Playlist Scope', status: 404,
    body: `<div class="top"><a class="brand" href="/">Playlist Scope</a></div><h1>This transcript is not here</h1><p>The link may be wrong. <a class="btn" href="/">Open Playlist Scope</a></p>`,
  });
  if (!SHARE_ID.test(id)) return notFound();
  const doc = await getShared(id);
  if (!doc) return notFound();
  const v = doc.video || {};
  const t = doc.transcript || {};
  const segs = t.segments || [];
  const jump = (sec) => v.url ? `${esc(v.url)}${v.url.includes('?') ? '&amp;' : '?'}t=${Math.floor(sec)}` : '#';
  const lines = segs.length
    ? segs.map(s => `<div class="l"><a href="${jump(s.start)}" rel="nofollow noopener" target="_blank">${fmt(s.start)}</a><span>${esc(s.text)}</span></div>`).join('')
    : `<div class="plain">${esc(t.text)}</div>`;
  const firstWords = (segs.length ? segs.map(s => s.text).join(' ') : t.text || '').slice(0, 160);
  const addLink = v.url ? `/#add=${encodeURIComponent(v.url)}` : '/';
  return page({
    title: `Transcript of ${v.title || 'a video'}`,
    desc: firstWords,
    dir: RTL.test(t.lang || '') ? 'rtl' : 'auto',
    body: `<div class="top" dir="ltr"><a class="brand" href="/">Playlist Scope</a><a class="btn" href="${addLink}">Open in Playlist Scope</a></div>
<h1 dir="auto">${esc(v.title || 'Transcript')}</h1>
<div class="meta" dir="auto">${v.uploader ? esc(v.uploader) + ' · ' : ''}${v.duration_hms ? esc(v.duration_hms) + ' · ' : ''}${v.url ? `<a href="${esc(v.url)}" rel="nofollow noopener" target="_blank">Watch the video</a>` : ''}</div>
<div class="t" dir="auto">${lines}</div>
<footer dir="ltr">Shared from Playlist Scope on ${esc((doc.created || '').slice(0, 10))}. Tap a time to open the video at that moment.</footer>`,
  });
}

export const GET = handle;
