// Telegram lessons on the phone: download one, hand it to the notes maker, go on with the next.
import * as tg from './tgPhone.js';

const LS_DONE = 'ps_tgp_done';   // { "chatId:msgId": jobId }
const LS_QUEUE = 'ps_tgp_queue'; // { chatId, chatTitle, items: [post] }
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } };

// ------------------------------------------------------------------ the job runner
// Module-level so a running queue keeps going when the tab changes.
export const waitingLessons = () => read(LS_QUEUE, null);
export const runner = (() => {
  let jobs = {};          // key -> { state: 'wait'|'down'|'send'|'added'|'error', p, error }
  let done = read(LS_DONE, {});
  let busy = false;
  let snap = { jobs, done, busy };
  const subs = new Set();
  const emit = () => { snap = { jobs, done, busy }; subs.forEach(f => f()); };
  const set = (key, v) => { jobs = { ...jobs, [key]: v && { ...(jobs[key] || {}), ...v } }; if (!v) delete jobs[key]; emit(); };

  async function one(post, lesson) {
    if (typeof window.psStudyFromMedia !== 'function') throw new Error('Update the app: this version cannot make notes from Telegram yet.');
    set(post.key, { state: 'down', p: 0, error: '' });
    const file = await tg.download(post, (p) => set(post.key, { state: 'down', p }));
    set(post.key, { state: 'send', p: 1 });
    const r = await window.psStudyFromMedia({
      ...(file.path ? { path: file.path } : { blob: file.blob }),
      name: file.name, mime: file.mime || post.mime, title: post.title, series: post.chatTitle,
      lesson, link: post.link || undefined, date: post.date ? new Date(post.date * 1000).toISOString() : undefined, source: 'telegram',
    });
    done = { ...done, [post.key]: r?.jobId || true };
    write(LS_DONE, done);
    set(post.key, { state: 'added', p: 1 });
    return r?.jobId;
  }

  async function drain() {
    if (busy) return;
    busy = true; emit();
    try {
      for (;;) {
        const q = read(LS_QUEUE, null);
        const next = q?.items?.find(it => !done[it.key] && jobs[it.key]?.state !== 'error');
        if (!next) { if (q && q.items.every(it => done[it.key])) write(LS_QUEUE, null); break; }
        try { await one(next, next.lesson); }
        catch (e) {
          set(next.key, { state: 'error', error: tg.friendlyTg(e) });
          if (/Update the app|logged out|internet/i.test(String(e?.message || tg.friendlyTg(e)))) break;
        }
      }
    } finally { busy = false; emit(); }
  }

  return {
    subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
    get: () => snap,
    one,                       // -> the job in phoneJobs.js, or an error
    async single(post, lesson) {
      try { await one(post, lesson); }
      catch (e) { set(post.key, { state: 'error', error: tg.friendlyTg(e) }); }
    },
    queue(chat, posts) {
      const q = read(LS_QUEUE, null);
      const keep = q && String(q.chatId) === String(chat.id) ? q.items : [];
      const have = new Set(keep.map(i => i.key));
      const items = [...keep, ...posts.filter(p => !have.has(p.key) && !done[p.key])];
      write(LS_QUEUE, { chatId: chat.id, chatTitle: chat.title, items });
      items.forEach(it => { if (!done[it.key] && !jobs[it.key]) set(it.key, { state: 'wait', p: 0 }); else if (jobs[it.key]?.state === 'error') set(it.key, { state: 'wait', p: 0, error: '' }); });
      drain();
    },
    resume() {
      const q = read(LS_QUEUE, null);
      q?.items?.forEach(it => { if (!done[it.key] && jobs[it.key]?.state !== 'down') set(it.key, { state: 'wait', p: 0, error: '' }); });
      drain();
    },
    stop() { write(LS_QUEUE, null); Object.entries(jobs).forEach(([k, v]) => { if (v?.state === 'wait') set(k, null); }); },
  };
})();
