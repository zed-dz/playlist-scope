import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { friendly } from '../Toast.jsx';
import { useEngine, telegramApi, withToken, ENGINE_BASE, probeEngine } from '../../lib/engine.js';
import { fmtTime } from '../../lib/transcript.js';
import TelegramPhone from '../TelegramPhone.jsx';
import { FollowButton } from '../Following.jsx';

// Telegram: read a channel (or one voice note link) as you, keep Telegram's
// order, group the lessons by the channel's pinned index, download + Whisper
// on the PC, then open each series as a library item for تفريغ / درس / summary.

const OTHER = 'Other audio';
const STATE = {
  new: { label: 'Not started', cls: '' },
  queued: { label: 'Waiting', cls: 'wait' },
  downloading: { label: 'Downloading', cls: 'run' },
  transcribing: { label: 'Listening', cls: 'run' },
  notes: { label: 'Writing notes', cls: 'run' },
  ready: { label: 'Text only', cls: '' },
  done: { label: 'Read', cls: 'done' },
  error: { label: 'Failed', cls: 'err' },
};
const BUSY = new Set(['queued', 'downloading', 'transcribing', 'notes']);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export default function TelegramTab({ toast }) {
  const engine = useEngine();
  const [st, setSt] = useState(null);       // login status
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const refreshStatus = useCallback(async () => {
    try { setSt(await telegramApi.status()); setErr(''); }
    catch (e) { setErr(friendly(e.message)); }
  }, []);
  useEffect(() => { if (engine.online) refreshStatus(); }, [engine.online, refreshStatus]);

  if (!engine.online && !engine.checkedAt) return <section className="card p-4 tg"><p className="text-sm" style={{ color: 'var(--text-2)' }}>Looking for your PC…</p></section>;
  // No PC: read Telegram on this device (mtcute in the page) and make notes here.
  if (!engine.online) {
    return <>
      <TelegramPhone toast={toast} />
      <p className="tgp-pc-note">PC on the same Wi-Fi? <button className="tgp-link" onClick={() => probeEngine(6000)}>Look for it again</button></p>
    </>;
  }
  if (!st) return <section className="card p-4 tg"><p className="text-sm" style={{ color: 'var(--text-2)' }}>{err || 'Checking Telegram…'}</p></section>;

  return <div className="tg">
    {err && <div className="tg-err">{err}</div>}
    {!st.app && <AppSetup onSaved={refreshStatus} setErr={setErr} busy={busy} setBusy={setBusy} />}
    {st.app && !st.authorized && <Login st={st} onDone={refreshStatus} setErr={setErr} busy={busy} setBusy={setBusy} />}
    {st.app && st.authorized && typeof window !== 'undefined' && window.PSNative?.openOffline && (
      <section className="card p-4 tg-phone-link">
        <p className="text-sm"><b>Telegram when the PC is off.</b> Give this phone its own Telegram login, approved by this PC. No code.</p>
        <button className="btn-ghost" onClick={() => window.PSNative.openOffline('/?open=telegram')}><Icon name="check" size={13} /> Set up this phone</button>
      </section>
    )}
    {st.app && st.authorized && <Channels me={st.name} toast={toast} setErr={setErr}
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
    catch (e) { setErr(friendly(e.message)); }
    setBusy('');
  };
  return <section className="card p-4">
    <h3 className="ws-h">Connect Telegram (one time)</h3>
    <ol className="tg-steps">
      <li>Go to <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">my.telegram.org/apps</a> and log in with your phone number.</li>
      <li>Fill the form. App title: <b>Playlist Scope</b>. Short name: <b>playlistscope</b>. Platform: <b>Desktop</b>.</li>
      <li>Take <b>App api_id</b> and <b>App api_hash</b> into the boxes below.</li>
    </ol>
    <div className="tg-form">
      <input className="input-base" inputMode="numeric" placeholder="api_id (numbers)" value={id} onChange={e => setId(e.target.value)} />
      <input className="input-base" placeholder="api_hash (32 characters)" value={hashV} onChange={e => setHash(e.target.value)} />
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
    catch (e) { setErr(friendly(e.message)); }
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

// ------------------------------------------------------------ step 3: channels → series → lessons
// One button per series does everything on the PC: download, write out
// (Whisper), then the study notes. Each finished lesson opens as a document.
function studyUrl(videoId) { return withToken(`${ENGINE_BASE}/api/study/${encodeURIComponent(videoId)}.html`); }
function seriesUrl(chId, name) { return withToken(`${ENGINE_BASE}/api/telegram/channels/${encodeURIComponent(chId)}/series.html?series=${encodeURIComponent(name)}`); }
const arNum = (n) => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);

function Channels({ me, toast, setErr, onLogout }) {
  const [link, setLink] = useState(() => { try { const l = localStorage.getItem('ps_tg_link') || ''; localStorage.removeItem('ps_tg_link'); return l; } catch { return ''; } });
  const [list, setList] = useState([]);
  const [data, setData] = useState(null);
  const [scanning, setScanning] = useState(null);
  const [openS, setOpenS] = useState(null);
  const [adding, setAdding] = useState(false);
  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);

  useEffect(() => {
    const onLink = (e) => { try { localStorage.removeItem('ps_tg_link'); } catch {} setLink(String(e.detail || '')); setAdding(true); };
    window.addEventListener('ps-tg-link', onLink);
    return () => window.removeEventListener('ps-tg-link', onLink);
  }, []);
  useEffect(() => { telegramApi.channels().then(r => setList(r.channels || [])).catch(() => {}); }, [data?.channel?.id]);
  useEffect(() => {
    let last = null; try { last = localStorage.getItem('ps_tg_last'); } catch {}
    if (link) { setAdding(true); return; }
    if (last) telegramApi.channel(last).then(d => aliveRef.current && setData(cur => cur || d)).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data?.channel?.id && !(data.items.length === 1 && data.scan_id)) { try { localStorage.setItem('ps_tg_last', String(data.channel.id)); } catch {} } }, [data?.channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const scan = async (l = link) => {
    setErr(''); setScanning({ scanned: 0 });
    try {
      const { id } = await telegramApi.scan(l);
      for (;;) {
        await sleep(1200);
        if (!aliveRef.current) return;
        const j = await telegramApi.scanJob(id);
        if (j.status === 'error') throw new Error(j.error || 'Could not read the channel.');
        if (j.status === 'done') { setData({ ...j.data, scan_id: id }); setAdding(false); setLink(''); break; }
        setScanning({ scanned: j.scanned || 0 });
      }
    } catch (e) { setErr(friendly(e.message)); }
    setScanning(null);
  };

  const busyCount = data?.items?.filter(it => BUSY.has(it.state)).length || 0;
  useEffect(() => {
    if (!busyCount || !data?.channel) return;
    const t = setInterval(async () => {
      try {
        const fresh = data.scan_id && data.items.length === 1 ? (await telegramApi.scanJob(data.scan_id)).data : await telegramApi.channel(data.channel.id);
        if (fresh && aliveRef.current) setData(d => ({ ...fresh, scan_id: d?.scan_id }));
      } catch {}
    }, 4000);
    return () => clearInterval(t);
  }, [busyCount > 0, data?.channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    if (!data) return [];
    const order = (data.series || []).map(s => s.name);
    const by = new Map(order.map(n => [n, []]));
    for (const it of data.items) {
      const k = it.series || OTHER;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(it);
    }
    const out = [...by.entries()].filter(([, items]) => items.length).map(([name, items]) => ({
      name, items, other: name === OTHER,
      subject: (data.series || []).find(s => s.name === name)?.subject || '',
      done: items.filter(i => i.state === 'done').length,
      busy: items.filter(i => BUSY.has(i.state)).length,
      failed: items.filter(i => i.state === 'error').length,
      minutes: Math.round(items.reduce((a, i) => a + (i.duration || 0), 0) / 60),
    }));
    return [...out.filter(g => !g.other), ...out.filter(g => g.other)];
  }, [data]);

  const make = async (items, label) => {
    const ids = items.filter(i => i.state !== 'done' && !BUSY.has(i.state)).map(i => i.msg_id);
    if (!ids.length) return;
    setErr('');
    try {
      await telegramApi.process({ channel_id: data.channel.id, scan_id: data.scan_id, msg_ids: ids, language: 'ar' });
      toast?.push(`${label}: started ${ids.length} lesson${ids.length === 1 ? '' : 's'}. You can close the app; the PC keeps going.`, { type: 'success' });
      setData(d => ({ ...d, items: d.items.map(i => ids.includes(i.msg_id) ? { ...i, state: i.state === 'ready' ? 'notes' : 'queued', progress: 0, error: null } : i) }));
    } catch (e) { setErr(friendly(e.message)); }
  };

  // ---- no channel open: the channel list
  if (!data || adding) {
    return <section className="tgx-panel">
      <div className="tgx-head">
        <div><div className="tgx-eyebrow">Telegram</div><h2 className="tgx-h">Your lesson channels</h2></div>
        <button className="tgx-link" onClick={onLogout} title="Log out of Telegram on this PC">{me || 'Log out'}</button>
      </div>
      {list.length > 0 && !adding && <ul className="tgx-channels">
        {list.map(c => <li key={c.id}><button onClick={async () => { try { setData(await telegramApi.channel(c.id)); } catch (e) { setErr(friendly(e.message)); } }}>
          <span className="tgx-ch-title" dir="auto">{c.title}</span><span className="tgx-ch-meta">{c.items} recordings</span><Icon name="skip" size={14} />
        </button></li>)}
      </ul>}
      <label className="tgx-label" htmlFor="tg-link">Add a channel or one voice note</label>
      <div className="tgx-add">
        <input id="tg-link" className="input-base" inputMode="url" placeholder="t.me/channel" value={link} onChange={e => setLink(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && link.trim()) scan(); }} />
        <button className="btn-primary" disabled={!link.trim() || !!scanning} onClick={() => scan()}>{scanning ? 'Reading…' : 'Read'}</button>
      </div>
      {scanning && <p className="tgx-hint">Reading the channel{scanning.scanned ? ` · ${scanning.scanned} posts` : ''}…</p>}
      {data && adding && <button className="tgx-link mt-3" onClick={() => setAdding(false)}>Back to {data.channel.title}</button>}
    </section>;
  }

  const total = data.items.length;
  const doneAll = data.items.filter(i => i.state === 'done').length;

  return <section className="tgx-panel">
    <div className="tgx-head">
      <div className="min-w-0">
        <button className="tgx-eyebrow tgx-back" onClick={() => setAdding(true)}><Icon name="list" size={12} /> Channels</button>
        <h2 className="tgx-h" dir="auto">{data.channel.title}</h2>
        <div className="tgx-sub">{total} recordings · {groups.filter(g => !g.other).length} series · {doneAll} with notes{busyCount ? ` · ${busyCount} in progress` : ''}</div>
      </div>
      <div className="tgx-head-act">
        {!(data.items.length === 1 && data.scan_id) && <FollowButton toast={toast}
          link={data.channel.username ? `https://t.me/${data.channel.username}` : `https://t.me/c/${String(data.channel.id).replace(/^-100/, '')}`} />}
        {data.channel.username && <button className="btn-icon" onClick={() => scan(`https://t.me/${data.channel.username}`)} disabled={!!scanning} title="Look for new posts"><Icon name="refresh" size={15} /></button>}
      </div>
    </div>
    {scanning && <p className="tgx-hint">Looking for new posts…</p>}

    <ul className="tgx-series">
      {groups.map(g => {
        const open = openS === g.name;
        const left = g.items.length - g.done;
        const pct = g.items.length ? (g.done / g.items.length) * 100 : 0;
        const run = g.items.length ? (g.busy / g.items.length) * 100 : 0;
        return <li key={g.name} className={`tgx-s ${open ? 'open' : ''} ${g.other ? 'other' : ''}`}>
          <button className="tgx-s-top" onClick={() => setOpenS(open ? null : g.name)} aria-expanded={open}>
            <span className="tgx-s-name" dir="auto" data-ui={g.other || undefined}>{g.other ? 'Other recordings' : g.name}</span>
            <span className="tgx-s-meta" dir="ltr">{g.items.length} lessons · {g.minutes >= 60 ? `${Math.floor(g.minutes / 60)} h ${g.minutes % 60} min` : `${g.minutes} min`}{g.subject ? <> · <bdi dir="rtl">{g.subject}</bdi></> : null}</span>
            <span className="tgx-meter" aria-hidden="true"><i style={{ width: `${pct}%` }} /><b style={{ width: `${run}%` }} /></span>
            <span className="tgx-s-state">{g.done === g.items.length ? 'All notes ready' : g.busy ? `Working · ${g.done} of ${g.items.length} ready` : g.done ? `${g.done} of ${g.items.length} ready` : 'Not started'}</span>
          </button>
          <div className="tgx-s-actions">
            {left > g.busy && <button className="btn-primary" onClick={() => make(g.items, g.other ? 'Other recordings' : g.name)}>
              <Icon name="sparkles" size={14} /> {g.done || g.busy ? `Make the other ${left - g.busy}` : `Make study notes · ${g.items.length}`}</button>}
            {g.done > 0 && !g.other && <a className="btn-ghost" href={seriesUrl(data.channel.id, g.name)} target="_blank" rel="noreferrer"><Icon name="book" size={14} /> Open the series</a>}
          </div>
          {open && <ol className="tgx-lessons">
            {g.items.map((it, i) => {
              const s = STATE[it.state] || STATE.new;
              const isDone = it.state === 'done';
              const Row = isDone ? 'a' : 'div';
              return <li key={it.msg_id}>
                <Row className={`tgx-l ${isDone ? 'done' : ''}`} {...(isDone ? { href: studyUrl(it.video_id), target: '_blank', rel: 'noreferrer' } : {})}>
                  <span className="tgx-l-n">{arNum(it.lesson || i + 1)}</span>
                  <span className="tgx-l-main">
                    <span className="tgx-l-title" dir="auto">{it.title}</span>
                    <span className="tgx-l-meta">{it.duration ? fmtTime(it.duration) : ''}{it.error ? <em> · {it.error}</em> : null}</span>
                  </span>
                  {isDone ? <span className="tgx-pill done">Read <Icon name="skip" size={11} /></span>
                    : BUSY.has(it.state) ? <span className={`tgx-pill ${s.cls}`}>{s.label}{it.progress && it.state !== 'notes' ? ` ${Math.round(it.progress * 100)}%` : ''}</span>
                    : <button className="tgx-pill make" onClick={() => make([it], it.title)}>{it.state === 'error' ? 'Try again' : 'Make'}</button>}
                </Row>
              </li>;
            })}
          </ol>}
        </li>;
      })}
    </ul>
    {!total && <p className="tgx-hint">This channel has no voice notes or audio files.</p>}
  </section>;
}
