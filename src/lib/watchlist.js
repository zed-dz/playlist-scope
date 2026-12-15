// Watchlist: playlists and channels the user follows. The app checks them when
// it opens and every 30 minutes, and shows the videos it has not seen yet.
// Stored on this device only.
import { Storage } from './storage.js';
import { fetchFree, isChannelUrl } from './ingest.js';

const KEY = 'watchlist';
export const CHECK_EVERY_MS = 30 * 60 * 1000;

export async function getWatchlist() {
  const list = await Storage.get(KEY);
  return Array.isArray(list) ? list : [];
}
async function save(list) { await Storage.set(KEY, list); return list; }

function sourceOf(input) {
  const s = String(input || '').trim();
  const list = s.match(/[?&]list=([A-Za-z0-9_-]{10,64})/)?.[1];
  if (list) return { kind: 'playlist', key: list };
  if (/^(PL|UU|OL|FL)[A-Za-z0-9_-]{10,}$/.test(s)) return { kind: 'playlist', key: s };
  if (isChannelUrl(s) || /^@[\w.-]+$/.test(s) || /^UC[A-Za-z0-9_-]{22}$/.test(s)) return { kind: 'channel', key: s };
  return null;
}

async function read(item, max = 30) {
  const res = item.kind === 'playlist'
    ? await fetchFree({ listId: item.key, max })
    : await fetchFree({ channel: item.key, max });
  if (!res?.ok) throw new Error(res?.error || 'Could not read it');
  return res;
}

export async function addWatch(input) {
  const src = sourceOf(input);
  if (!src) throw new Error('Paste a YouTube playlist link, a channel link or an @handle.');
  const list = await getWatchlist();
  if (list.some(w => w.key === src.key)) throw new Error('You already watch this one.');
  const res = await read(src);
  const item = {
    id: `${src.kind}-${Date.now().toString(36)}`,
    kind: src.kind,
    key: src.kind === 'channel' && res.uploadsId ? res.uploadsId : src.key,
    readKind: src.kind === 'channel' && res.uploadsId ? 'playlist' : src.kind,
    title: (src.kind === 'channel' ? res.uploader || String(res.title || '').replace(/^Uploads from /, '') : res.title) || src.key,
    url: src.kind === 'playlist' ? `https://www.youtube.com/playlist?list=${src.key}` : String(input).trim(),
    seen: (res.videos || []).map(v => v.id),
    fresh: [],
    lastCheck: Date.now(),
  };
  return save([item, ...list]);
}

export async function removeWatch(id) {
  return save((await getWatchlist()).filter(w => w.id !== id));
}

export async function markSeen(id, videoId) {
  const list = await getWatchlist();
  return save(list.map(w => {
    if (w.id !== id) return w;
    const ids = videoId ? [videoId] : w.fresh.map(v => v.id);
    return { ...w, seen: [...new Set([...ids, ...w.seen])].slice(0, 500), fresh: w.fresh.filter(v => !ids.includes(v.id)) };
  }));
}

// Check every item. Returns { list, added } where added = new videos found now.
export async function checkWatchlist() {
  const list = await getWatchlist();
  let added = 0;
  const next = [];
  for (const w of list) {
    try {
      const res = await read({ kind: w.readKind || w.kind, key: w.key });
      const known = new Set([...w.seen, ...w.fresh.map(v => v.id)]);
      const found = (res.videos || []).filter(v => !known.has(v.id))
        .map(v => ({ id: v.id, title: v.title || v.id, duration_hms: v.duration_hms || '' }));
      added += found.length;
      next.push({ ...w, fresh: [...found, ...w.fresh].slice(0, 50), lastCheck: Date.now(), error: '' });
    } catch (e) {
      next.push({ ...w, lastCheck: Date.now(), error: String(e.message || e).slice(0, 120) });
    }
  }
  await save(next);
  return { list: next, added };
}

export const freshCount = (list) => list.reduce((n, w) => n + (w.fresh?.length || 0), 0);
