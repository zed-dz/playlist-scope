import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { useEngine, telegramApi } from '../../lib/engine.js';
import { buildPayloadFromVideos } from '../../lib/ingest.js';
import { fmtTime } from '../../lib/transcript.js';

// Telegram: read a channel (or one voice note link) as you, keep Telegram's
// order, group the lessons by the channel's pinned index, download + Whisper
// on the PC, then open each series as a library item for تفريغ / درس / summary.

const OTHER = 'Other audio';
const STATE = {
  new: { label: 'Not done', cls: 'chip-muted' },
  queued: { label: 'Waiting', cls: 'chip-info' },
  downloading: { label: 'Downloading', cls: 'chip-info' },
  transcribing: { label: 'Writing out', cls: 'chip-warn' },
  ready: { label: 'Ready', cls: 'chip-success' },
  error: { label: 'Failed', cls: 'chip-danger' },
};
const BUSY = new Set(['queued', 'downloading', 'transcribing']);

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export default function TelegramTab({ toast, onAdded }) {
  const engine = useEngine();
  const [st, setSt] = useState(null);       // login status
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const refreshStatus = useCallback(async () => {
    try { setSt(await telegramApi.status()); setErr(''); }
    catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { if (engine.online) refreshStatus(); }, [engine.online, refreshStatus]);

  if (!engine.online && !engine.checkedAt) return <section className="card p-4 tg"><p className="text-sm" style={{ color: 'var(--text-2)' }}>Looking for your PC…</p></section>;
  if (!engine.online) {
    return <section className="card p-4 tg">
      <h3 className="ws-h">Telegram lessons</h3>
      <p className="text-sm" style={{ color: 'var(--text-2)' }}>This needs your PC. Open the app from the "Playlist Scope" shortcut on the PC, or open the phone app while the phone is on the home Wi-Fi.</p>
    </section>;
  }
  if (!st) return <section className="card p-4 tg"><p className="text-sm" style={{ color: 'var(--text-2)' }}>{err || 'Checking Telegram…'}</p></section>;

  return <div className="tg">
    {err && <div className="tg-err">{err}</div>}
    {!st.app && <AppSetup onSaved={refreshStatus} setErr={setErr} busy={busy} setBusy={setBusy} />}
    {st.app && !st.authorized && <Login st={st} onDone={refreshStatus} setErr={setErr} busy={busy} setBusy={setBusy} />}
    {st.app && st.authorized && <Channels me={st.name} toast={toast} onAdded={onAdded} setErr={setErr}
      onLogout={async () => { await telegramApi.logout(); refreshStatus(); }} />}
  </div>;
}

// ------------------------------------------------------------ step 1: the app id (once)
function AppSetup({ onSaved, setErr, busy, setBusy }) {
  const [id, setId] = useState('');
  const [hashV, setHash] = useState('');
  const save = async () => {
    setBusy('app'); setErr('');
    try { await telegramApi.saveApp(id.trim(), hashV.trim()); await onSaved(); }
    catch (e) { setErr(e.message); }
    setBusy('');
  };
  return <section className="card p-4">
    <h3 className="ws-h">Connect Telegram (one time)</h3>
    <ol className="tg-steps">
      <li>Open <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">my.telegram.org/apps</a> and log in with your phone number.</li>
      <li>Fill the form. App title: <b>Playlist Scope</b>. Short name: <b>playlistscope</b>. Platform: <b>Desktop</b>.</li>
      <li>Copy <b>App api_id</b> and <b>App api_hash</b> into the boxes below.</li>
    </ol>
    <div className="tg-form">
      <input className="input-base" inputMode="numeric" placeholder="api_id (numbers)" value={id} onChange={e => setId(e.target.value)} />
      <input className="input-base" placeholder="api_hash (32 letters and numbers)" value={hashV} onChange={e => setHash(e.target.value)} />
      <button className="btn-primary" disabled={!id || !hashV || busy === 'app'} onClick={save}><Icon name="check" size={14} /> Save</button>
    </div>
    <p className="text-xs mt-2" style={{ color: 'var(--text-3)' }}>These stay on your PC. They only let this app talk to Telegram as an app.</p>
  </section>;
}

// ------------------------------------------------------------ step 2: log in
function Login({ st, onDone, setErr, busy, setBusy }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [qr, setQr] = useState(st.qr_svg ? { svg: st.qr_svg } : null);
  const onPc = typeof window !== 'undefined' && /^(127\.0\.0\.1|localhost)$/.test(window.location.hostname);
  const call = async (key, body) => {
    setBusy(key); setErr('');
    try { const r = await telegramApi.login(body); await onDone(); return r; }
    catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  };
  // QR: wait for the scan.
  useEffect(() => {
    if (!qr) return;
    let alive = true;
    (async () => {
      while (alive) {
        await sleep(2000);
        const s = await telegramApi.status().catch(() => null);
        if (!alive || !s) continue;
        if (s.authorized || s.qr === 'need_password') { setQr(null); onDone(); return; }
        if (s.qr_svg) setQr(q => (q && q.svg === s.qr_svg ? q : { ...q, svg: s.qr_svg }));
        if (s.qr === 'expired') { setQr(null); setErr('The code expired. Press "Show a code" again.'); return; }
      }
    })();
    return () => { alive = false; };
  }, [qr]); // eslint-disable-line react-hooks/exhaustive-deps

  if (st.need_password || st.qr === 'need_password') {
    return <section className="card p-4">
      <h3 className="ws-h">Two-step password</h3>
      <p className="text-sm mb-3" style={{ color: 'var(--text-2)' }}>Your Telegram has a cloud password. Type it here.</p>
      <div className="tg-form">
        <input className="input-base" type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} />
        <button className="btn-primary" disabled={!pw || busy === 'pw'} onClick={() => call('pw', { password: pw })}>Log in</button>
      </div>
    </section>;
  }
  return <section className="card p-4">
    <h3 className="ws-h">Log in to Telegram</h3>
    {onPc && <>
      <p className="text-sm mb-2" style={{ color: 'var(--text-2)' }}>Press Show a code. Then on your phone open Telegram → Settings → Devices → <b>Link Desktop Device</b>, and point the camera at the code. The code changes every 25 seconds; that is normal.</p>
      {qr ? <img className="tg-qr" alt="Telegram login code" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr.svg || '')}`} />
        : <button className="btn-primary mb-3" disabled={busy === 'qr'} onClick={async () => { const r = await call('qr', { qr: true }); if (r) setQr(r); }}><Icon name="grid" size={14} /> Show a code</button>}
      <div className="tg-or">or use your phone number</div>
    </>}
    {!st.code_sent ? <div className="tg-form">
      <input className="input-base" type="tel" inputMode="tel" placeholder="+213 555 12 34 56" value={phone} onChange={e => setPhone(e.target.value)} />
      <button className={onPc ? 'btn-ghost' : 'btn-primary'} disabled={!phone || busy === 'phone'} onClick={() => call('phone', { phone })}>Send me a code</button>
    </div> : <>
      <p className="text-sm mb-2" style={{ color: 'var(--text-2)' }}>Telegram sent a code to your Telegram app. Type it here.</p>
      <div className="tg-form">
        <input className="input-base" inputMode="numeric" autoComplete="one-time-code" placeholder="12345" value={code} onChange={e => setCode(e.target.value)} />
        <button className="btn-primary" disabled={!code || busy === 'code'} onClick={() => call('code', { code })}>Log in</button>
      </div>
    </>}
  </section>;
}

// ------------------------------------------------------------ step 3: channels
function Channels({ me, toast, onAdded, setErr, onLogout }) {
  const [link, setLink] = useState(() => { try { const l = localStorage.getItem('ps_tg_link') || ''; localStorage.removeItem('ps_tg_link'); return l; } catch { return ''; } });
  const [list, setList] = useState([]);
  const [data, setData] = useState(null);       // scan result with item states
  const [scanning, setScanning] = useState(null); // {scanned}
  const [sel, setSel] = useState(new Set());
  const [lang, setLang] = useState('ar');
  const [open, setOpen] = useState({});
  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);

  useEffect(() => {
    const onLink = (e) => { try { localStorage.removeItem('ps_tg_link'); } catch {} setLink(String(e.detail || '')); };
    window.addEventListener('ps-tg-link', onLink);
    return () => window.removeEventListener('ps-tg-link', onLink);
  }, []);
  useEffect(() => { telegramApi.channels().then(r => setList(r.channels || [])).catch(() => {}); }, [data?.channel?.id]);
  // Coming back to the tab: open the channel you had open.
  useEffect(() => {
    let last = null; try { last = localStorage.getItem('ps_tg_last'); } catch {}
    if (last && !link) telegramApi.channel(last).then(d => aliveRef.current && setData(cur => cur || d)).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data?.channel?.id && !(data.items.length === 1 && data.scan_id)) { try { localStorage.setItem('ps_tg_last', String(data.channel.id)); } catch {} } }, [data?.channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const scan = async (l = link) => {
    setErr(''); setData(null); setSel(new Set()); setScanning({ scanned: 0 });
    try {
      const { id } = await telegramApi.scan(l);
      for (;;) {
        await sleep(1200);
        if (!aliveRef.current) return;
        const j = await telegramApi.scanJob(id);
        if (j.status === 'error') throw new Error(j.error || 'Could not read the channel.');
        if (j.status === 'done') { setData({ ...j.data, scan_id: id }); break; }
        setScanning({ scanned: j.scanned || 0 });
      }
    } catch (e) { setErr(e.message); }
    setScanning(null);
  };
  const openSaved = async (c) => {
    setErr('');
    try { setData(await telegramApi.channel(c.id)); setSel(new Set()); }
    catch (e) { setErr(e.message); }
  };

  // Keep states fresh while something runs.
  const running = data?.items?.some(it => BUSY.has(it.state));
  useEffect(() => {
    if (!running || !data?.channel) return;
    const t = setInterval(async () => {
      try {
        const fresh = data.scan_id && data.items.length === 1
          ? (await telegramApi.scanJob(data.scan_id)).data
          : await telegramApi.channel(data.channel.id);
        if (fresh) setData(d => ({ ...fresh, scan_id: d?.scan_id }));
      } catch {}
    }, 4000);
    return () => clearInterval(t);
  }, [running, data?.channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Group by series, in the index order; items stay in Telegram order.
  const groups = useMemo(() => {
    if (!data) return [];
    const order = (data.series || []).map(s => s.name);
    const by = new Map(order.map(n => [n, []]));
    for (const it of data.items) {
      const k = it.series || OTHER;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(it);
    }
    return [...by.entries()].filter(([, items]) => items.length).map(([name, items]) => ({
      name, items,
      subject: (data.series || []).find(s => s.name === name)?.subject || '',
      ready: items.filter(i => i.state === 'ready').length,
      busy: items.filter(i => BUSY.has(i.state)).length,
    }));
  }, [data]);

  const process = async (items) => {
    const ids = items.filter(i => i.state === 'new' || i.state === 'error').map(i => i.msg_id);
    if (!ids.length) { toast?.push('These are already done or running.', { type: 'info' }); return; }
    setErr('');
    try {
      await telegramApi.process({ channel_id: data.channel.id, scan_id: data.scan_id, msg_ids: ids, language: lang });
      toast?.push(`Started ${ids.length} lesson${ids.length === 1 ? '' : 's'}. The PC downloads them, then writes them out.`, { type: 'success' });
      setSel(new Set());
      setData(d => ({ ...d, items: d.items.map(i => ids.includes(i.msg_id) ? { ...i, state: 'queued' } : i) }));
    } catch (e) { setErr(e.message); }
  };

  // A series becomes one library item, lessons in Telegram order.
  const toLibrary = async (g) => {
    const ready = g.items.filter(i => i.state === 'ready');
    if (!ready.length) { toast?.push('No lesson in this series is ready yet.', { type: 'info' }); return; }
    setErr('');
    try {
      const videos = [];
      for (const it of ready) {
        const r = await telegramApi.transcript(it.video_id);
        videos.push({
          id: it.video_id, title: it.title, uploader: data.channel.title, url: it.link, thumbnail: null,
          duration: r.duration || it.duration || 0, duration_hms: (r.duration || it.duration) ? fmtTime(r.duration || it.duration) : '',
          upload_date: (it.date || '').slice(0, 10).replace(/-/g, ''),
          content_lang: r.lang, transcript: r.text, transcript_lang: r.lang, transcript_source: 'whisper',
          segments: r.segments, bullets: [], tools_mentioned: [], description_links: [], source: 'telegram',
        });
      }
      const title = g.name === OTHER ? `${data.channel.title}` : g.name;
      const id = `tg-${Math.abs(data.channel.id)}-${hash(g.name)}`;
      const payload = buildPayloadFromVideos(videos, title, { id, url: data.channel.username ? `https://t.me/${data.channel.username}` : '' });
      payload.meta.playlist_uploader = data.channel.title;
      payload.synthesis_md = `# ${title}\n\n_${ready.length} of ${g.items.length} lessons from ${data.channel.title} on Telegram, in the channel's order._`;
      await onAdded?.({ id, title, source: 'telegram', videoCount: videos.length, language: videos[0]?.content_lang || 'ar' }, payload, null);
      toast?.push('Opened. Use تفريغ or Reports → درس on any lesson.', { type: 'success' });
    } catch (e) { setErr(e.message); }
  };

  const toggle = (id) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selItems = data ? data.items.filter(i => sel.has(i.msg_id)) : [];

  return <>
    <section className="card p-4">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="ws-h" style={{ margin: 0 }}>Telegram lessons</h3>
        <button className="btn-ghost text-xs" onClick={onLogout} title="Log out of Telegram on this PC">{me ? `${me} · ` : ''}Log out</button>
      </div>
      <p className="text-sm mb-3" style={{ color: 'var(--text-2)' }}>Paste a channel link, or the link of one voice note. The app keeps the channel's order and groups lessons by its pinned list.</p>
      <div className="tg-form">
        <input className="input-base" placeholder="https://t.me/channel" value={link} onChange={e => setLink(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && link.trim()) scan(); }} />
        <button className="btn-primary" disabled={!link.trim() || !!scanning} onClick={() => scan()}><Icon name="search" size={14} /> Read</button>
      </div>
      {scanning && <p className="text-sm mt-2" style={{ color: 'var(--text-2)' }}>Reading the channel… {scanning.scanned ? `${scanning.scanned} posts so far` : ''}</p>}
      {!data && !scanning && list.length > 0 && <div className="flex flex-wrap gap-2 mt-3">
        {list.map(c => <button key={c.id} className="chip chip-clickable" onClick={() => openSaved(c)}>{c.title} · {c.items}</button>)}
      </div>}
    </section>

    {data && <section className="card p-4 mt-3">
      <div className="tg-head">
        <div>
          <div className="ws-h" style={{ margin: 0 }}>{data.channel.title}</div>
          <div className="text-xs" style={{ color: 'var(--text-3)' }}>{data.items.length} audio · {data.items.filter(i => i.state === 'ready').length} ready{data.index ? ' · grouped by the pinned list' : ''}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className="input-base" value={lang} onChange={e => setLang(e.target.value)} style={{ width: 'auto' }}>
            <option value="ar">العربية</option><option value="auto">Auto</option><option value="en">English</option><option value="fr">Français</option>
          </select>
          {data.scan_id && <button className="btn-ghost" onClick={() => scan(data.channel.username ? `https://t.me/${data.channel.username}` : link)} title="Read the channel again for new posts"><Icon name="refresh" size={14} /></button>}
        </div>
      </div>
      {sel.size > 0 && <div className="tg-selbar">
        <span>{sel.size} chosen</span>
        <button className="btn-primary" onClick={() => process(selItems)}><Icon name="mic" size={14} /> Write out</button>
        <button className="btn-ghost" onClick={() => setSel(new Set())}>Clear</button>
      </div>}
      {groups.map(g => {
        const isOpen = open[g.name] ?? groups.length <= 2;
        return <div key={g.name} className="tg-group">
          <button className="tg-group-head" onClick={() => setOpen(o => ({ ...o, [g.name]: !isOpen }))} aria-expanded={isOpen}>
            <span className="tg-group-name" dir="auto">{g.name}</span>
            <span className="tg-count">{g.ready}/{g.items.length}{g.busy ? ` · ${g.busy} running` : ''}</span>
          </button>
          <div className="tg-group-actions">
            {g.ready < g.items.length && <button className="btn-ghost text-xs" onClick={() => process(g.items)}><Icon name="mic" size={12} /> Write out all</button>}
            {g.ready > 0 && <button className="btn-primary text-xs" onClick={() => toLibrary(g)}><Icon name="book" size={12} /> Open {g.ready} as reading</button>}
          </div>
          {isOpen && <ul className="tg-items">
            {g.items.map(it => {
              const s = STATE[it.state] || STATE.new;
              return <li key={it.msg_id} className="tg-item">
                <input type="checkbox" checked={sel.has(it.msg_id)} disabled={it.state === 'ready' || BUSY.has(it.state)}
                  onChange={() => toggle(it.msg_id)} aria-label={`Choose ${it.title}`} />
                <div className="tg-item-main">
                  <div className="tg-item-title" dir="auto">{it.lesson ? <span className="tg-n">{it.lesson}</span> : null}{it.title}</div>
                  <div className="tg-item-meta">
                    {it.duration ? fmtTime(it.duration) : ''}{it.date ? ` · ${it.date.slice(0, 10)}` : ''}
                    {it.error ? <span className="tg-item-err"> · {it.error}</span> : null}
                  </div>
                </div>
                <span className={`chip ${s.cls}`}>{s.label}{BUSY.has(it.state) && it.progress ? ` ${Math.round(it.progress * 100)}%` : ''}</span>
              </li>;
            })}
          </ul>}
        </div>;
      })}
      {!data.items.length && <p className="text-sm" style={{ color: 'var(--text-2)' }}>No voice notes or audio files found here.</p>}
    </section>}
  </>;
}
