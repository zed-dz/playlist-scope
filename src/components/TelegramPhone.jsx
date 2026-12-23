import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Icon from './Icon.jsx';
import * as tg from '../lib/tgPhone.js';
import { native } from '../lib/native.js';
import { dateLang } from '../lib/lang.js';

// Telegram on the phone, with no PC: log in with mtcute (lib/tgPhone.js), pick
// a channel, then "Make notes" downloads a lesson on the phone and hands it to
// window.psStudyFromMedia (Study tab decides cloud or on-device). A whole
// channel runs as a queue that survives closing the tab or the app.

const LS_DONE = 'ps_tgp_done';   // { "chatId:msgId": jobId }
const LS_QUEUE = 'ps_tgp_queue'; // { chatId, chatTitle, items: [post] }
const n = (x) => Number(x || 0).toLocaleString('en-US');
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } };
const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : b ? `${Math.max(1, Math.round(b / 1e3))} KB` : '');
const dur = (s) => { s = Math.round(s || 0); if (!s) return ''; const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`; };
const day = (t) => new Date(t * 1000).toLocaleDateString(dateLang() || 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const goStudy = () => window.dispatchEvent(new CustomEvent('ps-go-tab', { detail: 'study' }));
const KIND_LABEL = { audio: 'Audio', voice: 'Voice note', video: 'Video', pdf: 'PDF' };

// ------------------------------------------------------------------ the job runner
// Module-level so a running queue keeps going when the tab changes.
const runner = (() => {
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
const useRunner = () => useSyncExternalStore(runner.subscribe, runner.get);

// ------------------------------------------------------------------ main
export default function TelegramPhone() {
  const [step, setStep] = useState('boot'); // boot | setup | login | channels | posts
  const [user, setUser] = useState(null);
  const [chat, setChat] = useState(null);
  const [err, setErr] = useState('');

  const boot = useCallback(async () => {
    setErr('');
    if (!tg.getApp()) { setStep('setup'); return; }
    setStep('boot');
    try {
      const u = await tg.me();
      if (u) { setUser(u); setStep('channels'); } else setStep('login');
    } catch (e) { setErr(tg.friendlyTg(e)); setStep('login'); }
  }, []);
  useEffect(() => { boot(); }, [boot]);

  return <div className="tgp">
    {err && <div className="tgp-err" role="alert">{err}</div>}
    {step === 'boot' && <section className="tgp-card"><p className="tgp-muted">Connecting to Telegram…</p></section>}
    {(step === 'setup' || step === 'login') && native.hasPc() && <LinkPc onDone={(u) => { setUser(u); setStep('channels'); }} setErr={setErr} />}
    {step === 'setup' && (native.hasPc()
      ? <details className="tgp-more"><summary>Or set it up by hand</summary><Setup onDone={boot} setErr={setErr} /></details>
      : <Setup onDone={boot} setErr={setErr} />)}
    {step === 'login' && <Login onDone={(u) => { setUser(u); setStep('channels'); }} onReset={async () => { await tg.forgetApp(); setStep('setup'); }} setErr={setErr} />}
    {step === 'channels' && <ChannelList user={user} setErr={setErr}
      onOpen={(c) => { setChat(c); setStep('posts'); }}
      onLogout={async () => { await tg.logout(); setUser(null); setStep('login'); }} />}
    {step === 'posts' && chat && <Posts chat={chat} setErr={setErr} onBack={() => { setErr(''); setStep('channels'); }} />}
    {step === 'channels' && native.hasPc() && window.PSNative?.backToPc && (
      <button className="tgp-link" onClick={() => window.PSNative.backToPc()}>Back to the PC version</button>
    )}
  </div>;
}

// ------------------------------------------------------------------ the quick way: copy the PC's login
function LinkPc({ onDone, setErr }) {
  const [stage, setStage] = useState('');
  const [busy, setBusy] = useState(false);
  const [askPw, setAskPw] = useState(null); // resolver while the PC account has a cloud password
  const [pw, setPw] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const u = await tg.linkFromPc({
        onStage: setStage,
        askPassword: () => new Promise((res) => { setStage('Your Telegram has a cloud password.'); setAskPw(() => res); }),
      });
      onDone(u);
    } catch (e) { setErr(tg.friendlyTg(e)); setStage(''); }
    setBusy(false); setAskPw(null);
  };
  return <section className="tgp-card">
    <div className="tgp-eyebrow">Quick way</div>
    <h3 className="tgp-h">Use the Telegram login from your PC</h3>
    <p className="tgp-muted">Your PC approves this phone. No code. The phone gets its own login, so it keeps working when the PC is off. Your PC must be on and on the same Wi-Fi, just this once.</p>
    {askPw ? <>
      <label className="tgp-label" htmlFor="tgp-linkpw">Your Telegram has a two-step password. Type it to finish.</label>
      <input id="tgp-linkpw" className="input-base tgp-input" type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} />
      <button className="btn-primary tgp-btn" disabled={!pw} onClick={() => { askPw(pw); setPw(''); setAskPw(null); setStage('Checking the password…'); }}>Log in</button>
    </> : <button className="btn-primary tgp-btn" disabled={busy} onClick={go}><Icon name="check" size={14} /> {busy ? (stage || 'Working…') : 'Use my PC login'}</button>}
    {busy && stage && !askPw && <p className="tgp-fine" role="status">{stage}</p>}
  </section>;
}

// ------------------------------------------------------------------ step 1: api id
function Setup({ onDone, setErr }) {
  const [id, setId] = useState('');
  const [hash, setHash] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr('');
    try { tg.saveApp(id, hash); await tg.ping(); await onDone(); }
    catch (e) { setErr(tg.friendlyTg(e)); }
    setBusy(false);
  };
  return <section className="tgp-card">
    <div className="tgp-eyebrow">Telegram on this phone</div>
    <h3 className="tgp-h">Connect Telegram (one time)</h3>
    <p className="tgp-muted">Get the two values at <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">my.telegram.org/apps</a> (log in, then “API development tools”).</p>
    <label className="tgp-label" htmlFor="tgp-id">App api_id</label>
    <input id="tgp-id" className="input-base tgp-input" inputMode="numeric" autoComplete="off" placeholder="1234567" value={id} onChange={e => setId(e.target.value)} />
    <label className="tgp-label" htmlFor="tgp-hash">App api_hash</label>
    <input id="tgp-hash" className="input-base tgp-input" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="32 letters and numbers" value={hash} onChange={e => setHash(e.target.value)} />
    <button className="btn-primary tgp-btn" disabled={!id.trim() || !hash.trim() || busy} onClick={save}><Icon name="check" size={14} /> {busy ? 'Checking…' : 'Save'}</button>
    <p className="tgp-fine">Saved on this phone only. The PC is not needed.</p>
  </section>;
}

// ------------------------------------------------------------------ step 2: log in
function Login({ onDone, onReset, setErr }) {
  const [phase, setPhase] = useState(() => (tg.pendingLogin() ? 'code' : 'phone'));
  const [phone, setPhone] = useState(() => tg.pendingLogin()?.phone || '');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (fn) => {
    setBusy(true); setErr('');
    try { await fn(); } catch (e) { setErr(tg.friendlyTg(e)); }
    setBusy(false);
  };
  const finish = (r) => {
    if (r.done) onDone(r.user);
    else if (r.needPassword) { setHint(r.hint || ''); setPhase('password'); }
  };
  return <section className="tgp-card">
    <div className="tgp-eyebrow">Telegram on this phone</div>
    {phase === 'phone' && <>
      <h3 className="tgp-h">Log in to Telegram</h3>
      <label className="tgp-label" htmlFor="tgp-phone">Your phone number, with the country code</label>
      <input id="tgp-phone" className="input-base tgp-input" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" placeholder="+213 555 12 34 56" value={phone} onChange={e => setPhone(e.target.value)} />
      <button className="btn-primary tgp-btn" disabled={phone.replace(/\D/g, '').length < 7 || busy}
        onClick={() => act(async () => { const r = await tg.sendCode(phone); if (r.done) onDone(r.user); else setPhase('code'); })}>
        {busy ? 'Sending…' : 'Send me a code'}</button>
    </>}
    {phase === 'code' && <>
      <h3 className="tgp-h">Type the code</h3>
      <p className="tgp-muted">Telegram sent a code to your Telegram app (chat “Telegram”), to <bdi dir="ltr">{phone}</bdi>.</p>
      <input className="input-base tgp-input tgp-code" inputMode="numeric" autoComplete="one-time-code" dir="ltr" placeholder="12345" value={code} onChange={e => setCode(e.target.value)} />
      <button className="btn-primary tgp-btn" disabled={code.replace(/\D/g, '').length < 4 || busy} onClick={() => act(async () => finish(await tg.signIn(code)))}>{busy ? 'Checking…' : 'Log in'}</button>
      <button className="tgp-link" onClick={() => { tg.cancelLogin(); setCode(''); setPhase('phone'); }}>Use another number</button>
    </>}
    {phase === 'password' && <>
      <h3 className="tgp-h">Two-step password</h3>
      <p className="tgp-muted">Your Telegram has a cloud password.{hint ? <> Hint: <bdi>{hint}</bdi></> : null}</p>
      <input className="input-base tgp-input" type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} />
      <button className="btn-primary tgp-btn" disabled={!pw || busy} onClick={() => act(async () => finish(await tg.checkPassword(pw)))}>{busy ? 'Checking…' : 'Log in'}</button>
    </>}
    <button className="tgp-link" onClick={onReset}>Change api_id / api_hash</button>
  </section>;
}

// ------------------------------------------------------------------ step 3: channels
function ChannelList({ user, onOpen, onLogout, setErr }) {
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const { busy, done } = useRunner();
  const queue = read(LS_QUEUE, null);
  const left = queue?.items?.filter(i => !done[i.key]).length || 0;
  useEffect(() => {
    let alive = true;
    tg.listChannels().then(l => alive && setList(l)).catch(e => { if (alive) { setList([]); setErr(tg.friendlyTg(e)); } });
    return () => { alive = false; };
  }, [setErr]);
  const shown = useMemo(() => (list || []).filter(c => !q || c.title.toLowerCase().includes(q.toLowerCase())), [list, q]);
  return <section className="tgp-card">
    <div className="tgp-head">
      <div className="min-w-0"><div className="tgp-eyebrow">Telegram on this phone</div><h3 className="tgp-h">Your channels</h3></div>
      <button className="tgp-link tgp-me" onClick={onLogout} title="Log out of Telegram on this phone"><bdi>{user?.name || 'Log out'}</bdi> · Log out</button>
    </div>
    {left > 0 && <div className="tgp-banner">
      <span><b>{n(left)}</b> lesson{left === 1 ? '' : 's'} left in <bdi dir="auto">{queue.chatTitle}</bdi>{busy ? ' · working' : ''}</span>
      {!busy && <button className="btn-primary tgp-btn-sm" onClick={() => runner.resume()}>Continue</button>}
    </div>}
    {list && list.length > 10 && <input className="input-base tgp-input" placeholder="Find a channel" value={q} onChange={e => setQ(e.target.value)} aria-label="Find a channel" />}
    {!list && <p className="tgp-muted">Loading your channels…</p>}
    {list && !list.length && <p className="tgp-muted">No channels or groups found. Join the lesson channel in Telegram first.</p>}
    <ul className="tgp-list">
      {shown.map(c => <li key={c.id}><button className="tgp-row" onClick={() => onOpen(c)}>
        <span className="tgp-row-main"><bdi className="tgp-row-title" dir="auto">{c.title}</bdi>
          <span className="tgp-row-meta">{c.kind === 'channel' ? 'Channel' : 'Group'}{c.username ? <> · <bdi dir="ltr">@{c.username}</bdi></> : null}</span></span>
        <Icon name="skip" size={14} />
      </button></li>)}
    </ul>
  </section>;
}

// ------------------------------------------------------------------ step 4: a channel's lessons
function Posts({ chat, onBack, setErr }) {
  const [posts, setPosts] = useState([]);
  const [next, setNext] = useState(undefined); // undefined = not loaded yet, null = no more
  const [loading, setLoading] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const { jobs, done, busy } = useRunner();

  const more = useCallback(async (offset) => {
    setLoading(true);
    try {
      const r = await tg.listMedia(chat.id, { offset, chatTitle: chat.title });
      setPosts(p => { const have = new Set(p.map(x => x.key)); return [...p, ...r.posts.filter(x => !have.has(x.key))]; });
      setNext(r.next);
      return r;
    } catch (e) { setErr(tg.friendlyTg(e)); setNext(null); return { posts: [], next: null }; }
    finally { setLoading(false); }
  }, [chat.id, chat.title, setErr]);
  useEffect(() => { more(undefined); }, [more]);

  // Lesson numbers follow Telegram's order: the oldest loaded post is lesson 1.
  const lessonOf = useMemo(() => {
    const m = new Map();
    [...posts].sort((a, b) => a.date - b.date || a.id - b.id).forEach((p, i) => m.set(p.key, i + 1));
    return m;
  }, [posts]);

  const makeAll = async () => {
    setErr('');
    let all = posts;
    if (next) {
      setLoadingAll(true);
      let off = next;
      while (off && all.length < 2000) {
        const r = await tg.listMedia(chat.id, { offset: off, chatTitle: chat.title, want: 100, scan: 600 }).catch(e => { setErr(tg.friendlyTg(e)); return null; });
        if (!r) break;
        const have = new Set(all.map(x => x.key));
        all = [...all, ...r.posts.filter(x => !have.has(x.key))];
        off = r.next;
        setPosts(all); setNext(off);
      }
      setLoadingAll(false);
    }
    const ordered = [...all].sort((a, b) => a.date - b.date || a.id - b.id).map((p, i) => ({ ...p, lesson: i + 1 }));
    runner.queue(chat, ordered.filter(p => !done[p.key]));
  };

  const total = posts.length;
  const doneCount = posts.filter(p => done[p.key]).length;
  const running = posts.filter(p => ['wait', 'down', 'send'].includes(jobs[p.key]?.state)).length;
  const minutes = Math.round(posts.reduce((a, p) => a + (p.duration || 0), 0) / 60);
  const pct = total ? (doneCount / total) * 100 : 0;
  const left = total - doneCount;

  return <section className="tgp-card">
    <div className="tgp-head">
      <div className="min-w-0">
        <button className="tgp-eyebrow tgp-back" onClick={onBack}><Icon name="list" size={12} /> Channels</button>
        <h3 className="tgp-h"><bdi dir="auto">{chat.title}</bdi></h3>
        <div className="tgp-sub" dir="ltr">{n(total)}{next ? '+' : ''} lessons{minutes ? ` · ${dur(minutes * 60)}` : ''} · {n(doneCount)} sent to Study{running ? ` · ${n(running)} in progress` : ''}</div>
      </div>
    </div>
    {total > 0 && <span className="tgp-meter" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>}
    {total > 0 && left > 0 && <button className="btn-primary tgp-btn" disabled={loadingAll || (busy && running > 0)} onClick={makeAll}>
      <Icon name="sparkles" size={14} /> {loadingAll ? `Finding all lessons… ${n(posts.length)}` : running ? `Working · ${n(running)} left` : `Make notes for all${next ? '' : ` · ${n(left)}`}`}</button>}
    {doneCount > 0 && <button className="btn-ghost tgp-btn" onClick={goStudy}><Icon name="book" size={14} /> Open Study</button>}
    {running > 0 && <button className="tgp-link" onClick={() => runner.stop()}>Stop after this lesson</button>}

    <ol className="tgp-posts">
      {posts.map(p => {
        const j = jobs[p.key];
        const isDone = !!done[p.key] || j?.state === 'added';
        return <li key={p.key} className={`tgp-post ${isDone ? 'done' : ''}`}>
          <span className="tgp-n" dir="ltr">{n(lessonOf.get(p.key))}</span>
          <span className="tgp-post-main">
            <bdi className="tgp-post-title" dir="auto">{p.title}</bdi>
            <span className="tgp-post-meta" dir="ltr">{KIND_LABEL[p.kind]}{p.duration ? ` · ${dur(p.duration)}` : ''}{p.size ? ` · ${mb(p.size)}` : ''} · {day(p.date)}</span>
            {j?.state === 'down' && <span className="tgp-bar" role="progressbar" aria-valuenow={Math.round((j.p || 0) * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.round((j.p || 0) * 100)}%` }} /></span>}
            {j?.state === 'error' && <em className="tgp-post-err">{j.error}</em>}
          </span>
          <span className="tgp-post-act">
            {isDone ? <button className="tgp-pill done" onClick={goStudy}>In Study</button>
              : j?.state === 'down' ? <span className="tgp-pill run" dir="ltr">{Math.round((j.p || 0) * 100)}%</span>
              : j?.state === 'send' ? <span className="tgp-pill run">Adding…</span>
              : j?.state === 'wait' ? <span className="tgp-pill wait">Waiting</span>
              : <button className="tgp-pill make" onClick={() => runner.single(p, lessonOf.get(p.key))}>{j?.state === 'error' ? 'Try again' : 'Make notes'}</button>}
          </span>
        </li>;
      })}
    </ol>
    {loading && <p className="tgp-muted">Reading the channel…</p>}
    {!loading && next === null && !total && <p className="tgp-muted">No audio, video or PDF posts in this channel.</p>}
    {!loading && next && <button className="btn-ghost tgp-btn" onClick={() => more(next)}>Load older posts</button>}
  </section>;
}
