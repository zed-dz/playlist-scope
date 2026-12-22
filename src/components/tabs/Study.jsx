import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { friendly } from '../Toast.jsx';
import { useEngine, studyApi, uploadForTranscription, fixStats } from '../../lib/engine.js';
import PhoneStudy, { Viewer } from '../PhoneStudy.jsx';
import { listNotes } from '../../lib/phoneJobs.js';
import LessonPacks from '../LessonPacks.jsx';
import Learn from '../Learn.jsx';
import Following from '../Following.jsx';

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
  paused: { label: 'Paused', cls: 'wait' },
  stopped: { label: 'Stopped', cls: 'err' },
};
const IDLE = ['done', 'error', 'stopped'];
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
  const [onPhone, setOnPhone] = useState(null);     // a lesson kept in this browser, opened from Learn
  const closePhone = useCallback(() => setOnPhone(null), []);
  const [jobs, setJobs] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [filter, setFilter] = useState('all');
  const [openS, setOpenS] = useState(null);
  const [packReq, setPackReq] = useState(null);   // a lesson to turn into a lesson pack
  const fileRef = useRef(null);
  const camRef = useRef(null);

  const refresh = useCallback(async () => {
    try { const r = await studyApi.list(); setItems(r.items || []); setJobs(r.jobs || []); }
    catch (e) { setErr(friendly(e.message)); }
  }, []);
  useEffect(() => { if (engine.online) refresh(); }, [engine.online, refresh]);
  // The user is here to study: load the speech model now (it can take minutes on a busy PC).
  useEffect(() => { if (engine.online) studyApi.warm(); }, [engine.online]);
  useEffect(() => {
    const onLink = (e) => {
      const d = e.detail; const url = typeof d === 'string' ? d : String(d?.url || '');
      try { localStorage.removeItem('ps_study_link'); localStorage.removeItem('ps_study_auto'); } catch {}
      setLink(url); if (d?.auto) setAutoGo(true);
    };
    window.addEventListener('ps-study-link', onLink);
    return () => window.removeEventListener('ps-study-link', onLink);
  }, []);

  const running = (items || []).some(it => !IDLE.includes(it.status) || it.check) || jobs.some(j => j.status === 'running');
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
  // pause / resume / stop / delete one lesson (its download, listening and notes together)
  const control = async (it, action, files = false) => {
    try {
      const r = await studyApi.control(it.video_id, action, files);
      const msg = { pause: 'Paused.', resume: 'Going on.', stop: 'Stopped. Tap “Try again” to start it again.',
                    delete: `Deleted${r?.removed?.length ? ` (${r.removed.length} file${r.removed.length > 1 ? 's' : ''})` : ''}.` }[action];
      toast?.push(msg, { type: action === 'delete' ? 'success' : 'info' });
      await refresh();
    } catch (e) { setErr(friendly(e.message)); }
  };
  const act = { onRemake: remake, onControl: control, onPack: (it) => setPackReq({ video_id: it.video_id, title: it.title }), toast };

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

    {items && items.length > 0 && <Learn toast={toast} sig={String(items.filter(i => i.status === 'done').length)}
      onOpen={async (id, line) => { const r = (await listNotes()).find(x => x.id === id); if (r) setOnPhone({ ...r, line }); }} />}
    {onPhone && <Viewer row={onPhone} onClose={closePhone} />}
    {items && items.length > 0 && <>
      <div className="stx-filter" role="tablist" aria-label="Filter by source">
        {SOURCES.filter(s => s.id === 'all' || counts[s.id]).map(s =>
          <button key={s.id} role="tab" aria-selected={filter === s.id} className={filter === s.id ? 'on' : ''} onClick={() => setFilter(s.id)}>
            {s.icon && <Icon name={s.icon} size={12} />}{s.label}{s.id !== 'all' && <span className="num">{counts[s.id]}</span>}
          </button>)}
      </div>
      <ul className="tgx-series">
        {view.map(v => v.kind === 'series'
          ? <Series key={`s:${v.name}`} g={v} open={openS === v.name} onToggle={() => setOpenS(o => o === v.name ? null : v.name)} act={act} />
          : <li key={v.it.video_id} className="tgx-s stx-one"><Row it={v.it} act={act} /></li>)}
      </ul>
      <TeachFinder toast={toast} sig={(items || []).filter(i => i.status === 'done').length} />
    </>}
    <Following toast={toast} />
    <LessonPacks toast={toast} request={packReq} onRequestDone={() => setPackReq(null)} />
    <WordChecks />
    <Folders toast={toast} />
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

function Series({ g, open, onToggle, act }) {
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
    {open && <ol className="tgx-lessons">{g.rows.map(r => <li key={r.video_id}><Row it={r} act={act} inSeries /></li>)}</ol>}
  </li>;
}

function Row({ it, act, inSeries }) {
  const [ask, setAsk] = useState(false);   // the delete question is open
  const st = STATE[it.status] || STATE.queued;
  const src = srcOf(it);
  const ar = isAr(it.title);
  const live = !IDLE.includes(it.status);
  const meta = it.status === 'error' ? <em>{it.error || 'Something went wrong.'}</em>
    : it.status === 'done' ? <>{it.sections ? `${it.sections} sections` : ''}{it.evidence ? ` · ${it.evidence} quotes` : ''}{!inSeries && it.channel ? ` · ${it.channel}` : ''}
        {it.check && <span className="stx-check"> · {it.check_note || 'Checking unsure words'}{it.check_progress ? ` ${Math.round(it.check_progress * 100)}%` : '…'}</span>}</>
    : it.status === 'listening' && it.stage === 'loading model' ? (it.note || 'Loading the speech model…')
    : it.status === 'listening' && it.progress ? `Listening · ${Math.round(it.progress * 100)}%` : st.label;
  const body = <>
    <span className="tgx-l-n" aria-hidden>{inSeries && it.lesson ? (ar ? arNum(it.lesson) : it.lesson) : <Icon name={ICON[src] || 'file'} size={13} />}</span>
    <span className="tgx-l-main">
      <span className="tgx-l-title" dir="auto">{it.title || it.video_id}</span>
      <span className="tgx-l-meta">{meta}</span>
    </span>
  </>;
  const share = async () => {
    const url = studyApi.pageUrl(it.video_id);
    try {
      if (navigator.share) await navigator.share({ title: it.title || 'Study notes', url });
      else { await navigator.clipboard.writeText(url); act.toast?.push?.('Link copied.'); }
    } catch { /* closed the share sheet */ }
  };
  const tools = <span className="stx-ctl">
    {(it.status === 'listening' || it.status === 'queued' || it.status === 'notes') &&
      <button type="button" className="stx-ic" onClick={() => act.onControl(it, 'pause')} aria-label="Pause" title="Pause"><Icon name="pause" size={14} /></button>}
    {it.status === 'paused' &&
      <button type="button" className="stx-ic" onClick={() => act.onControl(it, 'resume')} aria-label="Resume" title="Resume"><Icon name="play" size={14} /></button>}
    {live && <button type="button" className="stx-ic" onClick={() => act.onControl(it, 'stop')} aria-label="Stop" title="Stop"><Icon name="x" size={14} /></button>}
    {it.status === 'done' && <button type="button" className="stx-ic" onClick={share} aria-label="Share" title="Share"><Icon name="share" size={14} /></button>}
    {it.status === 'done' && act.onPack && <button type="button" className="stx-ic" onClick={() => act.onPack(it)} aria-label="Make a lesson pack" title="Lesson pack: slides + guidebook"><Icon name="layers" size={14} /></button>}
    <button type="button" className="stx-ic del" onClick={() => setAsk(a => !a)} aria-expanded={ask} aria-label="Delete" title="Delete"><Icon name="trash" size={14} /></button>
  </span>;
  const confirm = ask && <div className="stx-ask" role="group" aria-label="Delete this lesson">
    <p>Delete <b dir="auto">{it.title || it.video_id}</b>? This cannot be undone.</p>
    <div>
      <button type="button" className="btn-ghost" onClick={() => { setAsk(false); act.onControl(it, 'delete'); }}>Notes and transcript</button>
      <button type="button" className="btn-ghost danger" onClick={() => { setAsk(false); act.onControl(it, 'delete', true); }}>Also the audio file</button>
      <button type="button" className="btn-ghost" onClick={() => setAsk(false)}>Keep it</button>
    </div>
  </div>;
  if (it.status === 'done') {
    return <div className="stx-wrap">
      <div className="tgx-l done stx-rowd">
        <a className="stx-open" href={studyApi.pageUrl(it.video_id)} target="_blank" rel="noopener">{body}<span className="tgx-pill done">Read</span></a>
        {tools}
      </div>
      {confirm}
    </div>;
  }
  return <div className="stx-wrap">
    <div className="tgx-l">
      {body}
      {it.status === 'error' || it.status === 'stopped'
        ? <button className="tgx-pill make" onClick={() => act.onRemake(it)}>Try again</button>
        : <span className={`tgx-pill ${st.cls}`}>{st.label}</span>}
      {tools}
    </div>
    {confirm}
  </div>;
}

const KINDS = [
  { id: '', label: 'Everything' }, { id: 'quran', label: 'Verses' }, { id: 'hadith', label: 'Hadith' },
  { id: 'ruling', label: 'Rulings' }, { id: 'term', label: 'Terms' }, { id: 'benefit', label: 'Benefits' },
  { id: 'question', label: 'Questions' }, { id: 'point', label: 'Key points' }, { id: 'line', label: 'Exact words' },
];

// Find & teach: every verse, hadith, ruling, term, benefit and question across all notes,
// with search, so a student can find what to teach, share or revise.
function TeachFinder({ toast, sig }) {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [res, setRes] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let on = true;
    const t = setTimeout(() => studyApi.find(q.trim(), kind).then(r => on && setRes(r)).catch(() => on && setRes({ hits: [], counts: {}, total: 0 })), 250);
    return () => { on = false; clearTimeout(t); };
  }, [q, kind, open, sig]);
  const copy = async (h) => {
    const txt = `${h.text}${h.ref ? `\n— ${h.ref}` : ''}${h.extra ? `\n${h.extra}` : ''}\n(${h.title})`;
    try { if (navigator.share) await navigator.share({ text: txt }); else { await navigator.clipboard.writeText(txt); toast?.push('Copied.'); } } catch {}
  };
  return <details className="stx-find" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="search" size={15} /> <b>Find &amp; teach</b><small>Verses, hadith, rulings, terms and questions from all your notes</small></summary>
    <label className="sx-search"><Icon name="search" size={16} /><span className="sr-only">Search your notes</span>
      <input type="search" dir="auto" value={q} onChange={e => setQ(e.target.value)} placeholder="Search a word, a topic, a verse…" /></label>
    <div className="stx-filter" role="tablist" aria-label="What to find">
      {KINDS.filter(k => !k.id || k.id !== 'line' || q.trim()).map(k =>
        <button key={k.id || 'all'} role="tab" aria-selected={kind === k.id} className={kind === k.id ? 'on' : ''} onClick={() => setKind(k.id)}>
          {k.label}{k.id && res?.counts?.[k.id] ? <span className="num">{res.counts[k.id]}</span> : null}
        </button>)}
    </div>
    {!res ? <p className="tgx-hint">Looking…</p> : !res.hits.length ? <p className="tgx-hint">Nothing found{q ? ` for “${q}”` : ''}.</p> :
      <ul className="stx-hits">{res.hits.map((h, i) => <li key={i} className={`k-${h.kind}`}>
        <span className="stx-kind">{KINDS.find(k => k.id === h.kind)?.label}</span>
        <p dir="auto" className="stx-hit-t">{h.text}</p>
        {h.ref && <small dir="auto" className="stx-ref">{h.ref}</small>}
        {h.extra && <p dir="auto" className="stx-hit-x">{h.extra}</p>}
        <span className="stx-hit-a">
          <a href={studyApi.pageUrl(h.video_id) + (h.line ? `#l${h.line}` : '')} target="_blank" rel="noopener" dir="auto">{h.title || 'Open'}</a>
          <button type="button" className="stx-ic" onClick={() => copy(h)} aria-label="Share or copy" title="Share or copy"><Icon name="share" size={14} /></button>
        </span>
      </li>)}</ul>}
    {res && res.total > res.hits.length && <p className="tgx-hint">Showing {res.hits.length} of {res.total}. Search to narrow it down.</p>}
  </details>;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const KIND_LABEL = { models: 'Two speech models heard it differently', low: 'The speech model was unsure', mushaf: 'Recited Quran, checked against the mushaf' };

// Your word checks: every marked word you tapped and fixed (or kept) on a study page. It shows how often
// a mark was a real mistake, per kind of mark, and what Fahm learned from you.
function WordChecks() {
  const [s, setS] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open) fixStats().then(setS).catch(() => setS({ checked: 0 })); }, [open]);
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
  return <details className="stx-find" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="check" size={15} /> <b>Your word checks</b><small>How often a marked word was really wrong, and what Fahm learned from you</small></summary>
    {!s ? <p className="tgx-hint">Looking…</p> : !s.checked
      ? <p className="tgx-hint">Nothing yet. On a study page, tap a word with a wavy line and pick the word you heard. Each pick is counted here, and Fahm uses it on the next lessons.</p>
      : <div className="wck">
          <p className="wck-big"><b className="num">{s.checked}</b> word{s.checked === 1 ? '' : 's'} checked · <b className="num">{s.wrong}</b> {s.wrong === 1 ? 'was' : 'were'} really wrong ({pct(s.wrong, s.checked)}%) · <b className="num">{s.right}</b> {s.right === 1 ? 'was' : 'were'} right</p>
          <ul className="wck-kinds">{Object.entries(s.kinds || {}).map(([k, v]) => <li key={k}>
            <span>{KIND_LABEL[k] || k}</span>
            <span className="wck-bar" aria-hidden="true"><i style={{ width: `${pct(v.wrong, v.checked)}%` }} /></span>
            <small className="num">{v.wrong} of {v.checked} really wrong ({pct(v.wrong, v.checked)}%)</small>
          </li>)}</ul>
          <p className="tgx-hint">Fahm learned: {plural(s.learned?.first || 0, 'word now shows', 'words now show')} your pick first · {plural(s.learned?.clear || 0, 'word you kept twice is', 'words you kept twice are')} no longer marked (recited Quran is always checked).</p>
          {!!s.recent?.length && <ul className="wck-recent">{s.recent.map((r, i) => <li key={i} dir="rtl">
            {r.kept ? <span>«{r.heard}» <small>kept</small></span> : <span><s>{r.heard}</s> ← «{r.pick}»</span>}
          </li>)}</ul>}
        </div>}
  </details>;
}

const fmtSize = (b) => b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${Math.round(b / 1e6)} MB` : b > 1e3 ? `${Math.round(b / 1e3)} KB` : `${b || 0} B`;

// Where every file lives on the PC, with an Open button (on the PC itself).
function Folders({ toast }) {
  const [f, setF] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open && !f) studyApi.folders().then(setF).catch(() => setF({ folders: [] })); }, [open, f]);
  const go = async (key) => {
    try { await studyApi.openFolder(key); } catch (e) { toast?.push(friendly(e.message), { type: 'error' }); }
  };
  return <details className="stx-find" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="folder" size={15} /> <b>Where your files are</b><small>Audio, transcripts and notes on your PC</small></summary>
    {!f ? <p className="tgx-hint">Looking…</p> : <ul className="stx-folders">{f.folders.map(x => <li key={x.key}>
      <span><b>{x.label}</b><code dir="ltr">{x.path}</code><small>{x.exists ? fmtSize(x.bytes) : 'Empty for now'}</small></span>
      {f.can_open
        ? <button type="button" className="btn-ghost" onClick={() => go(x.key)} disabled={!x.exists}><Icon name="folder" size={14} /> Open</button>
        : <button type="button" className="btn-ghost" onClick={() => navigator.clipboard?.writeText(x.path).then(() => toast?.push('Path copied.'))}><Icon name="copy" size={14} /> Copy</button>}
    </li>)}</ul>}
    {f && !f.can_open && <p className="tgx-hint">Folders open on the PC itself. From the phone you can copy the path.</p>}
  </details>;
}
