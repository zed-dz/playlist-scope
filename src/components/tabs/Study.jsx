import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { friendly } from '../Toast.jsx';
import { useEngine, studyApi, uploadForTranscription } from '../../lib/engine.js';
import PhoneStudy from '../PhoneStudy.jsx';

// Study: one place to learn from anything. Paste a link (YouTube, Telegram,
// a web page, a PDF) or add files (book, pictures of pages, audio, video).
// The PC reads or listens, writes the full text word for word, and makes a
// study document: summary, mind map, evidence, rulings, review questions.

const STATE = {
  queued: { label: 'Waiting', cls: 'wait' },
  listening: { label: 'Listening', cls: 'run' },
  notes: { label: 'Writing notes', cls: 'run' },
  done: { label: 'Read', cls: 'done' },
  error: { label: 'Failed', cls: 'err' },
};
const SOURCES = [
  { id: 'all', label: 'All' },
  { id: 'youtube', label: 'YouTube', icon: 'youtube' },
  { id: 'telegram', label: 'Telegram', icon: 'send' },
  { id: 'web', label: 'Web pages', icon: 'globe' },
  { id: 'book', label: 'Books & PDF', icon: 'book' },
  { id: 'pictures', label: 'Pictures', icon: 'camera' },
  { id: 'file', label: 'Files', icon: 'file' },
];
const ICON = { youtube: 'youtube', telegram: 'send', web: 'globe', book: 'book', pictures: 'camera', file: 'file', link: 'link' };
const MEDIA_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|mp4|mkv|mov|avi)$/i;
const DOC_EXT = /\.(pdf|epub|docx|txt|md|html?|jpe?g|png|webp|bmp|gif)$/i;
const MAX_JSON_MB = 150;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const arNum = (n) => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
const isAr = (s) => /[؀-ۿ]/.test(s || '');

function srcOf(it) {
  if (it.source) return it.source === 'captions' ? 'youtube' : it.source;
  if (String(it.video_id).startsWith('tg-')) return 'telegram';
  if (/^[\w-]{11}$/.test(it.video_id)) return 'youtube';
  return 'file';
}

function toB64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error(`Could not read ${file.name}`));
    r.readAsDataURL(file);
  });
}

export default function StudyTab({ toast, onGoTab }) {
  const engine = useEngine();
  const [link, setLink] = useState(() => { try { return localStorage.getItem('ps_study_link') || ''; } catch { return ''; } }); // the phone view reads it too, so it is cleared only when used
  const [items, setItems] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [filter, setFilter] = useState('all');
  const [openS, setOpenS] = useState(null);
  const fileRef = useRef(null);
  const camRef = useRef(null);

  const refresh = useCallback(async () => {
    try { const r = await studyApi.list(); setItems(r.items || []); setJobs(r.jobs || []); }
    catch (e) { setErr(friendly(e.message)); }
  }, []);
  useEffect(() => { if (engine.online) refresh(); }, [engine.online, refresh]);
  useEffect(() => {
    const onLink = (e) => {
      const d = e.detail; const url = typeof d === 'string' ? d : String(d?.url || '');
      try { localStorage.removeItem('ps_study_link'); localStorage.removeItem('ps_study_auto'); } catch {}
      setLink(url); if (d?.auto) setAutoGo(true);
    };
    window.addEventListener('ps-study-link', onLink);
    return () => window.removeEventListener('ps-study-link', onLink);
  }, []);

  const running = (items || []).some(it => it.status !== 'done' && it.status !== 'error') || jobs.some(j => j.status === 'running');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(refresh, 4000);
    return () => clearInterval(t);
  }, [running, refresh]);

  const [autoGo, setAutoGo] = useState(() => { try { return localStorage.getItem('ps_study_auto') === '1'; } catch { return false; } });
  useEffect(() => { if (autoGo && link.trim() && engine.online) { setAutoGo(false); try { localStorage.removeItem('ps_study_auto'); } catch {} go(); } }, [autoGo, link, engine.online]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    const url = link.trim();
    if (!url) return;
    try { localStorage.removeItem('ps_study_link'); } catch {}
    setErr(''); setBusy('link');
    try {
      const r = await studyApi.source(url);
      if (r.telegram) {
        try { localStorage.setItem('ps_tg_link', r.url); } catch {}
        onGoTab?.('telegram');
        window.dispatchEvent(new CustomEvent('ps-tg-link', { detail: r.url }));
        return;
      }
      setLink('');
      toast?.push('Started. You can close the app: the PC keeps working.', { type: 'success' });
      await refresh();
    } catch (e) { setErr(friendly(e.message)); }
    finally { setBusy(''); }
  };

  const addFiles = async (list) => {
    const files = [...(list || [])];
    if (!files.length) return;
    setErr('');
    const media = files.filter(f => MEDIA_EXT.test(f.name) || f.type.startsWith('audio/') || f.type.startsWith('video/'));
    const docs = files.filter(f => !media.includes(f) && (DOC_EXT.test(f.name) || f.type.startsWith('image/')));
    const skipped = files.length - media.length - docs.length;
    try {
      for (const f of media) {
        setBusy(`Sending ${f.name}…`);
        const up = await uploadForTranscription(f, { onProgress: p => setBusy(`Sending ${f.name} · ${Math.round(p * 100)}%`) });
        await studyApi.add({ video_id: up.video_id, title: up.title, source: 'file' });
      }
      if (docs.length) {
        const mb = docs.reduce((s, f) => s + f.size, 0) / 1024 / 1024;
        if (mb > MAX_JSON_MB) throw new Error(`These files are ${Math.round(mb)} MB. Add up to ${MAX_JSON_MB} MB at a time.`);
        const pics = docs.filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name));
        const others = docs.filter(f => !pics.includes(f));
        // all pictures together = one document (pages in the order picked); each other file = its own document
        const batches = [...(pics.length ? [pics] : []), ...others.map(f => [f])];
        for (const b of batches) {
          setBusy(`Sending ${b.length > 1 ? `${b.length} pictures` : b[0].name}…`);
          const payload = await Promise.all(b.map(async f => ({ name: f.name || 'picture.jpg', data: await toB64(f) })));
          await studyApi.files(payload, b === pics && pics.length ? '' : '');
        }
      }
      if (skipped) toast?.push(`${skipped} file${skipped > 1 ? 's were' : ' was'} skipped: that type is not supported.`, { type: 'info' });
      toast?.push('Started. You can close the app: the PC keeps working.', { type: 'success' });
      await refresh();
    } catch (e) { setErr(friendly(e.message)); }
    finally { setBusy(''); }
  };

  const remake = async (it) => {
    try { await studyApi.remake(it.video_id); toast?.push('Making the notes again…'); refresh(); }
    catch (e) { setErr(friendly(e.message)); }
  };

  // series (playlist, book parts, Telegram series) become one card; the rest are single rows
  const view = useMemo(() => {
    const list = (items || []).filter(it => filter === 'all' || srcOf(it) === filter);
    const series = new Map(), singles = [];
    for (const it of list) {
      if (it.series) {
        if (!series.has(it.series)) series.set(it.series, []);
        series.get(it.series).push(it);
      } else singles.push(it);
    }
    const groups = [...series.entries()].map(([name, rows]) => ({
      name, rows: rows.sort((a, b) => (a.lesson || 0) - (b.lesson || 0)),
      made: Math.max(...rows.map(r => r.made || 0)),
    }));
    const mixed = [...groups.map(g => ({ kind: 'series', ...g })), ...singles.map(s => ({ kind: 'one', made: s.made || 0, it: s }))];
    return mixed.sort((a, b) => b.made - a.made);
  }, [items, filter]);
  const counts = useMemo(() => {
    const c = {};
    for (const it of items || []) { const s = srcOf(it); c[s] = (c[s] || 0) + 1; }
    return c;
  }, [items]);

  if (!engine.online) {
    if (!engine.checkedAt) return <section className="tgx-panel stx"><Hero /><p className="stx-busy"><span className="stx-spin" /> Looking for your PC…</p></section>;
    return <PhoneStudy toast={toast} />;
  }

  const activeJobs = jobs.filter(j => j.status === 'running' || (j.status === 'error' && Date.now() / 1000 - j.created < 1800));
  return <section className="tgx-panel stx">
    <Hero />
    {err && <div className="tg-err" role="alert">{err}</div>}

    <form className="stx-add" onSubmit={e => { e.preventDefault(); go(); }}>
      <label className="sr-only" htmlFor="stx-link">Link</label>
      <input id="stx-link" className="input-base" type="url" inputMode="url" autoComplete="off" value={link}
             onChange={e => setLink(e.target.value)} placeholder="Paste a link: YouTube, Telegram, web page, PDF…" />
      <button className="btn-primary" type="submit" disabled={!link.trim() || !!busy}>
        <Icon name="sparkles" size={14} /> {busy === 'link' ? 'Opening…' : 'Make notes'}
      </button>
    </form>
    <div className="stx-pick">
      <input ref={fileRef} type="file" multiple hidden
             accept=".pdf,.epub,.docx,.txt,.md,.html,.htm,image/*,audio/*,video/*"
             onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
      <input ref={camRef} type="file" accept="image/*" capture="environment" multiple hidden
             onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
      <button className="stx-tile" type="button" onClick={() => fileRef.current?.click()} disabled={!!busy}>
        <Icon name="upload" size={18} /><span><b>Add files</b><small>Book, PDF, pictures, audio, video</small></span>
      </button>
      <button className="stx-tile" type="button" onClick={() => camRef.current?.click()} disabled={!!busy}>
        <Icon name="camera" size={18} /><span><b>Photograph pages</b><small>Book pages or class notes</small></span>
      </button>
    </div>
    {busy && busy !== 'link' && <p className="stx-busy" aria-live="polite"><span className="stx-spin" /> {busy}</p>}

    {activeJobs.length > 0 && <ul className="stx-jobs" aria-live="polite">
      {activeJobs.map(j => <li key={j.id} className={j.status === 'error' ? 'err' : ''}>
        {j.status === 'running' ? <span className="stx-spin" /> : <Icon name="x" size={14} />}
        <span className="stx-job-t" dir="auto">{j.title || j.label}</span>
        <small>{j.status === 'error' ? j.error : j.stage}</small>
      </li>)}
    </ul>}

    {items && items.length > 0 && <>
      <div className="stx-filter" role="tablist" aria-label="Filter by source">
        {SOURCES.filter(s => s.id === 'all' || counts[s.id]).map(s =>
          <button key={s.id} role="tab" aria-selected={filter === s.id} className={filter === s.id ? 'on' : ''} onClick={() => setFilter(s.id)}>
            {s.icon && <Icon name={s.icon} size={12} />}{s.label}{s.id !== 'all' && <span className="num">{counts[s.id]}</span>}
          </button>)}
      </div>
      <ul className="tgx-series">
        {view.map(v => v.kind === 'series'
          ? <Series key={`s:${v.name}`} g={v} open={openS === v.name} onToggle={() => setOpenS(o => o === v.name ? null : v.name)} onRemake={remake} />
          : <li key={v.it.video_id} className="tgx-s stx-one"><Row it={v.it} onRemake={remake} /></li>)}
      </ul>
    </>}
    {items && items.length === 0 && !activeJobs.length && <p className="tgx-hint">Nothing yet. Paste a link above, or add a book or pictures. Your notes will be listed here.</p>}
  </section>;
}

function Hero({ cloud }) {
  return <header className="stx-hero">
    <span className="tgx-eyebrow">Study notes</span>
    <h2 className="stx-h">Learn from anything</h2>
    <p className="tgx-sub">{cloud
      ? 'A video, an article or a photo of your notes becomes a study document: the full text word for word, a summary, mind map, evidence and review questions.'
      : 'A lesson, a playlist, an article, a book or a photo of your notes. The PC writes the full text word for word, then a summary, mind map, evidence and review questions.'}</p>
  </header>;
}

function Series({ g, open, onToggle, onRemake }) {
  const done = g.rows.filter(r => r.status === 'done').length;
  const run = g.rows.filter(r => r.status !== 'done' && r.status !== 'error').length;
  const src = srcOf(g.rows[0]);
  return <li className={`tgx-s ${open ? 'open' : ''}`}>
    <button className="tgx-s-top" onClick={onToggle} aria-expanded={open}>
      <span className="tgx-s-name" dir="auto">{g.name}</span>
      <span className="tgx-s-meta" dir="ltr"><Icon name={ICON[src] || 'file'} size={11} /> {g.rows.length} parts · {done} read{run ? ` · ${run} in progress` : ''}</span>
      <span className="tgx-meter" aria-hidden><i style={{ width: `${done / g.rows.length * 100}%` }} /></span>
    </button>
    <div className="tgx-s-actions">
      {done > 0 && <a className="btn-ghost" href={studyApi.seriesUrl(g.name)} target="_blank" rel="noopener"><Icon name="book" size={14} /> Open the series</a>}
      <button className="btn-ghost" onClick={onToggle}>{open ? 'Hide parts' : 'Show parts'}</button>
    </div>
    {open && <ol className="tgx-lessons">{g.rows.map(r => <li key={r.video_id}><Row it={r} onRemake={onRemake} inSeries /></li>)}</ol>}
  </li>;
}

function Row({ it, onRemake, inSeries }) {
  const st = STATE[it.status] || STATE.queued;
  const src = srcOf(it);
  const ar = isAr(it.title);
  const body = <>
    <span className="tgx-l-n" aria-hidden>{inSeries && it.lesson ? (ar ? arNum(it.lesson) : it.lesson) : <Icon name={ICON[src] || 'file'} size={13} />}</span>
    <span className="tgx-l-main">
      <span className="tgx-l-title" dir="auto">{it.title || it.video_id}</span>
      <span className="tgx-l-meta">
        {it.status === 'error' ? <em>{it.error || 'Something went wrong.'}</em>
          : it.status === 'done' ? <>{it.sections ? `${it.sections} sections` : ''}{it.evidence ? ` · ${it.evidence} quotes` : ''}{!inSeries && it.channel ? ` · ${it.channel}` : ''}</>
          : it.status === 'listening' && it.progress ? `Listening · ${Math.round(it.progress * 100)}%` : st.label}
      </span>
    </span>
  </>;
  if (it.status === 'done') {
    return <a className="tgx-l done" href={studyApi.pageUrl(it.video_id)} target="_blank" rel="noopener">
      {body}<span className="tgx-pill done">Read</span>
    </a>;
  }
  return <div className="tgx-l">
    {body}
    {it.status === 'error'
      ? <button className="tgx-pill make" onClick={() => onRemake(it)}>Try again</button>
      : <span className={`tgx-pill ${st.cls}`}>{st.label}</span>}
  </div>;
}
