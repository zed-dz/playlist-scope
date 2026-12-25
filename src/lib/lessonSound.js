// The sound of a lesson on the phone, with no PC: from Telegram or from its link, kept as a file of the app.
// A file that nobody plays for 3 days goes by itself (Files.cleanUnused), and one tap brings it back.
import { native } from './native.js';
import { mediaUrl } from './phoneFiles.js';
import { online } from './phoneJobs.js';

const KEY = 'ps:sound';                                            // { lesson id: path }
const all = () => { try { return JSON.parse(native.kvGet(KEY) || '{}') || {}; } catch { return {}; } };
const there = (path) => !!path && native.fileInfo(path).size > 0;

/** Remember the file of a lesson that was heard on this phone. */
export function rememberSound(id, path) {
  if (!native.canFetch || !path) return;
  const m = Object.fromEntries(Object.entries(all()).filter(([, p]) => there(p)));   // forget the files that are gone
  native.kvSet(KEY, JSON.stringify({ ...m, [id]: path }));
}
export function soundPath(id) { const p = native.canFetch ? all()[id] : ''; return there(p) ? p : ''; }

/** Where the sound can come from: a Telegram post, a link, or null. */
export function soundFrom(id, doc) {
  const link = String(doc?.link || ''), pc = /^tg-(\d+)-(\d+)$/.exec(id);
  if (pc) return { chat: Number(`-100${pc[1]}`), msg: Number(pc[2]) };
  const t = /^https?:\/\/t(?:elegram)?\.me\/(?:c\/(\d+)|([A-Za-z]\w{3,}))\/(?:\d+\/)?(\d+)(?:[?#]|$)/.exec(link);
  if (t) return { chat: t[1] ? Number(`-100${t[1]}`) : t[2], msg: Number(t[3]) };
  if (/^[\w-]{11}$/.test(id) && !link) return { url: `https://www.youtube.com/watch?v=${id}` };
  return /^https?:\/\//.test(link) && !/^(web|book|doc|pics)-/.test(id) && !/^(web|book|doc|picture|pdf)$/.test(doc?.source || '') ? { url: link } : null;
}
export const canSound = (id, doc) => native.canFetch && !!(soundPath(id) || soundFrom(id, doc));

const now = new Map();                                             // one download for each lesson, also when it is opened twice
export function getSound(id, doc, onStep) {
  const had = soundPath(id); if (had) return Promise.resolve(had);
  const run = now.get(id) || { steps: new Set() };
  if (onStep) run.steps.add(onStep);
  if (!run.p) {
    now.set(id, run);
    run.p = fetchSound(id, doc, (p) => run.steps.forEach(f => f(p))).finally(() => now.delete(id));
  }
  return run.p;
}
async function fetchSound(id, doc, step) {
  const from = soundFrom(id, doc);
  if (!from) throw new Error('This lesson has no link to its sound.');
  if (!online()) throw new Error('The sound is not on this phone yet. Connect to the internet once to get it.');
  const job = `hold:sound-${id}`;
  window.PSNative?.hold?.(job, doc?.ai_title || doc?.title || 'Fahm');   // Android keeps the app awake while it works
  try {
    let path;
    if (from.url) path = (await native.grab(from.url, (e) => step(e.progress ?? null))).path;
    else {
      const tg = await import('./tgPhone.js');
      if (!tg.getApp()) throw new Error('This sound is in Telegram. Log in once on this phone: Add, then Telegram.');
      try {
        if (!await tg.me()) throw new Error('This sound is in Telegram. Log in once on this phone: Add, then Telegram.');
        path = (await tg.download(await tg.postAt(from.chat, from.msg), (p) => step(p))).path;
      } catch (e) { throw new Error(tg.friendlyTg(e)); }
    }
    if (!there(path)) throw new Error('The sound did not arrive. Try again.');
    rememberSound(id, path);
    return path;
  } finally { window.PSNative?.release?.(job); }
}

/** The page with an empty player, hidden until the sound is here. The page looks for #au when it starts. */
export const withPlayer = (html) => (/id="au"/.test(html) || !html.includes('</main>') ? html
  : html.replace('</main>', () => '</main>\n<div class="player" hidden><audio id="au" preload="none" controls></audio></div>'));
export function putSound(doc, path) {
  const au = doc?.getElementById('au'); if (!au) return null;
  native.playing(path);                                            // used today: it stays
  au.src = mediaUrl(path); au.parentElement.hidden = false;
  return au;
}
