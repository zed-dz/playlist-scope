// Following on the phone, with no PC: Fahm looks at your channels while it is open, and makes notes from
// each new upload. The PC has its own list. What is still to do is kept, so closing the app loses nothing.
import { native } from './native.js';
import { BUNDLED } from './apiBase.js';
import { engineState } from './engine.js';
import { fetchFree, isChannelUrl } from './ingest.js';
import { firstLink, isYouTubeLink } from './links.js';
import { addLink, subscribe, online } from './phoneJobs.js';

const KEY = 'ps:follow';
const load = () => { try { return JSON.parse(native.kvGet(KEY) || '[]'); } catch { return []; } };
const save = (l) => native.kvSet(KEY, JSON.stringify(l));
const patch = (id, p) => save(load().map(f => (f.id === id ? { ...f, ...(typeof p === 'function' ? p(f) : p) } : f)));
const now = () => Math.floor(Date.now() / 1000);
const checking = new Set();
const shown = ({ seen, todo, ...f }) => ({ ...f, known: seen.length, waiting: todo.length, checking: checking.has(f.id) });

const TG = /^https?:\/\/(?:t|telegram)\.me\/(?:s\/)?(c\/\d+|[A-Za-z]\w{3,})/i;
const listId = (u) => /[?&]list=([\w-]{10,})/.exec(u)?.[1];

/** What is there now, newest or oldest first as the site gives it: {title, items:[{key, url|post, title}]} */
async function read(f, deep = false) {
  if (f.kind === 'telegram') {
    const tg = await import('./tgPhone.js');
    if (!tg.getApp() || !await tg.me()) throw new Error('Log in to Telegram on this phone first: open the Telegram screen.');
    const seen = new Set(f.seen), items = []; let next;
    do {                                           // back in time, until a lesson we know
      const r = await tg.listMedia(f.chat, { offset: next, chatTitle: f.title, want: 100, scan: 600 });
      items.push(...r.posts.map(post => ({ key: post.key, post, title: post.title })));
      next = r.next;
      if (!deep && (!f.last_check || r.posts.some(p => seen.has(p.key)))) break;
    } while (next);
    return { title: f.title, items };
  }
  const list = listId(f.link);
  // A channel shows its newest first, so the short free list is enough. A playlist can grow at its end: read it all.
  const whole = async () => { const r = await native.fetchList(f.link); return { title: r.title, items: r.entries.map(e => ({ key: idOf(e.url), url: e.url, title: e.title })) }; };
  const quick = async () => {
    const r = await fetchFree(list ? { listId: list, max: 200 } : { channel: f.link, max: 100 });
    if (!r?.ok || !r.videos?.length) throw new Error('This channel or playlist could not be read. Check the link.');
    return { title: list ? r.title : r.uploader || r.title, cut: r.videos.length >= (list ? 200 : 100), items: r.videos.map(v => ({ key: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, title: v.title })) };
  };
  const ways = !native.canFetch ? [quick] : list || deep ? [whole, quick] : [quick, whole];
  let why;
  for (const w of ways) try { const r = await w(); if (r.items.length) return r; } catch (e) { why ||= e; }
  throw why || new Error('Nothing was found behind this link.');
}
const idOf = (u) => /(?:v=|shorts\/|youtu\.be\/|live\/)([\w-]{11})/.exec(u)?.[1] || u;

async function check(id) {
  if (checking.has(id)) return;
  const f = load().find(x => x.id === id); if (!f) return;
  checking.add(id);
  try {
    const r = await read(f, !f.last_check && f.backfill), seen = new Set(f.seen);
    const fresh = r.items.filter(i => !seen.has(i.key));
    // The first look only notes what is there. Later only what stands before a lesson we know is new: another
    // reader can also list the old ones. (A playlist can grow at its end; there a cut first list is noted again.)
    const known = r.items.findIndex(i => seen.has(i.key));
    const news = f.backfill || !f.last_check || f.kind === 'telegram' ? fresh : listId(f.link) ? (f.cut && !r.cut ? [] : fresh) : r.items.slice(0, Math.max(0, known));
    const add = f.last_check || f.backfill ? news : [];
    if (f.kind === 'telegram' || !listId(f.link)) add.reverse(); // the oldest lesson first
    patch(id, x => ({ title: f.kind === 'telegram' ? x.title : r.title || x.title, seen: [...x.seen, ...fresh.map(i => i.key)], todo: [...x.todo, ...add], cut: !!r.cut, last_check: now(), error: '',
      ...(add.length ? { new_total: (x.new_total || 0) + add.length, last_new: now() } : {}) }));
  } catch (e) { patch(id, { last_check: f.last_check || 0, tried: now(), error: String(e.message || e).slice(0, 200) }); }
  finally { checking.delete(id); }
}

/** Until this job is over. true = the notes are made. */
const over = (job) => new Promise((done) => {
  const off = subscribe(jobs => {
    const j = jobs.find(x => x.id === job);
    if (j && !['done', 'error', 'stopped'].includes(j.status)) return;
    queueMicrotask(() => off()); done(j?.status === 'done' ? 'ok' : j?.status === 'stopped' ? 'stopped' : j ? 'error' : 'ok');
  });
});
let working = false;
async function work() {
  if (working) return; working = true;
  try {
    while (online()) {
      const f = load().find(x => !x.paused && x.todo.length); if (!f) return;
      const it = f.todo[0]; let end;
      try {
        const job = it.post ? await (await import('./tgRunner.js')).runner.one(it.post) : addLink(it.url);
        end = await over(job);
      } catch { end = 'error'; }
      if (end === 'error' && !online()) return;                   // the internet went: the same one again later
      // Two tries, then the next one: a private or deleted video must not block the rest.
      const again = end === 'error' && !it.tries;
      patch(f.id, x => ({ todo: [...x.todo.filter(t => t.key !== it.key), ...(again ? [{ ...it, tries: 1 }] : [])], ...(end === 'error' && !again ? { error: `No notes for: ${String(it.title || it.url).slice(0, 80)}` } : {}) }));
    }
  } finally { working = false; }
}

/** At open, and every 30 minutes while Fahm is open. */
export async function checkDue() {
  if (!online() || (!BUNDLED && engineState.online)) return;      // the PC is on: it does the work
  for (const f of load()) if (!f.paused && now() - Math.max(f.last_check || 0, f.tried || 0) >= f.every_h * 3600 - 60) await check(f.id);
  await work();
}
let clock = 0;
export function startFollowing() {
  if (clock) return;
  clock = setInterval(checkDue, 30 * 60 * 1000);
  setTimeout(checkDue, 12000);
  window.addEventListener('online', () => setTimeout(checkDue, 5000));
}

const same = (a, b) => a.replace(/\/$/, '').toLowerCase() === b.replace(/\/$/, '').toLowerCase();
export const followPhone = {
  list: async () => ({ items: load().map(shown) }),
  async add(raw, every_h = 6, backfill = false, chat = null) {
    let link = firstLink(raw) || String(raw).trim();
    if (/^@[\w.-]+$/.test(link)) link = `https://www.youtube.com/${link}`;
    if (load().some(f => same(f.link, link))) throw new Error('You already follow this one.');
    const t = TG.exec(link)?.[1];
    const f = { id: `f${Date.now().toString(36)}`, link, every_h, backfill, title: link, seen: [], todo: [], last_check: 0, new_total: 0 };
    if (t || chat) {
      f.kind = 'telegram';
      if (!chat) {
        const tg = await import('./tgPhone.js');
        if (!tg.getApp() || !await tg.me()) throw new Error('Log in to Telegram on this phone first: open the Telegram screen.');
        const id = t.startsWith('c/') ? Number(`-100${t.slice(2)}`) : null;
        chat = (await tg.listChannels()).find(c => (id ? c.id === id : c.username?.toLowerCase() === t.toLowerCase())) || { id: id || t, title: t };
      }
      f.chat = chat.id; f.title = chat.title;
    } else if (isYouTubeLink(link) && (listId(link) || isChannelUrl(link))) f.kind = 'youtube';
    else throw new Error('Paste a Telegram channel, a YouTube channel or a playlist link.');
    save([f, ...load()]);
    await check(f.id);
    const kept = load().find(x => x.id === f.id);
    if (kept?.error) { save(load().filter(x => x.id !== f.id)); throw new Error(kept.error); }
    work();
    return shown(kept);
  },
  check: async (id) => { check(id).then(work); },
  update: async (id, body) => { patch(id, body); if (body.paused === false) work(); },
  remove: async (id) => { save(load().filter(f => f.id !== id)); },
};
