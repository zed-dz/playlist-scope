import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { studyApi } from '../lib/engine.js';
import { linkTo, lessonRow } from './Viewer.jsx';
import { lessonNames, arNum, isAr } from '../lib/names.js';

// The list of lessons: one card for each series, one row for each lesson. The same on the PC,
// on the phone with the PC, and on the phone alone.
export const STATE = {
  queued: { label: 'Waiting', cls: 'wait' }, listening: { label: 'Listening', cls: 'run' }, notes: { label: 'Writing notes', cls: 'run' },
  done: { label: 'Read', cls: 'done' }, error: { label: 'Failed', cls: 'err' }, paused: { label: 'Paused', cls: 'wait' }, stopped: { label: 'Stopped', cls: 'err' },
};
export const IDLE = ['done', 'error', 'stopped'];
const SOURCES = [
  { id: 'all', label: 'All' }, { id: 'youtube', label: 'YouTube', icon: 'youtube' }, { id: 'telegram', label: 'Telegram', icon: 'send' },
  { id: 'web', label: 'Web pages', icon: 'globe' }, { id: 'book', label: 'Books & PDF', icon: 'book' }, { id: 'pictures', label: 'Pictures', icon: 'camera' },
  { id: 'file', label: 'Files', icon: 'file' }, { id: 'recording', label: 'Recordings', icon: 'mic' },
];
export const ICON = { youtube: 'youtube', telegram: 'send', web: 'globe', book: 'book', pictures: 'camera', file: 'file', recording: 'mic', link: 'link' };
function srcOf(it) {
  if (it.source) return it.source === 'captions' ? 'youtube' : it.source;
  if (String(it.video_id).startsWith('tg-')) return 'telegram';
  return /^[\w-]{11}$/.test(it.video_id) ? 'youtube' : 'file';
}
const flat = (s) => String(s || '').normalize('NFKD').replace(/[\u064B-\u065F\u0670\u0640\u0300-\u036f]/g, '').replace(/[أإآٱ]/g, 'ا').toLowerCase();

// What you picked and which series is open: still there when you come back to this place.
const was = { filter: 'all', q: '', openS: null };

/** items: rows of /api/study, or the phone's notes in the same shape with `local` (and `away`: only on the PC) */
export default function LessonList({ items, act, places = {} }) {
  const [filter, setFilter] = useState(was.filter);
  const [q, setQ] = useState(was.q);
  const [openS, setOpenS] = useState(was.openS);
  useEffect(() => { Object.assign(was, { filter, q, openS }); }, [filter, q, openS]);
  const names = useMemo(() => lessonNames(items), [items]);
  const view = useMemo(() => {
    const need = flat(q).split(/\s+/).filter(Boolean);
    const list = items.filter(it => (filter === 'all' || srcOf(it) === filter)
      && need.every(w => flat(`${it.topic} ${it.title} ${it.series} ${it.channel} ${it.lesson || ''}`).includes(w)));
    const series = new Map(), out = [];
    for (const it of list) {
      if (!it.series) { out.push({ made: it.made || 0, it }); continue; }
      if (!series.has(it.series)) series.set(it.series, []);
      series.get(it.series).push(it);
    }
    for (const [name, rows] of series) out.push({ name, rows: rows.sort((a, b) => (a.lesson || 1e6) - (b.lesson || 1e6)), made: Math.max(...rows.map(r => Math.max(r.made || 0, (places[r.video_id]?.at || 0) / 1000))) });
    return out.sort((a, b) => b.made - a.made);
  }, [items, filter, q, places]);
  const counts = useMemo(() => { const c = {}; for (const it of items) { const s = srcOf(it); c[s] = (c[s] || 0) + 1; } return c; }, [items]);
  const kinds = SOURCES.filter(s => counts[s.id]);
  const row = (it, inSeries) => <Row key={it.video_id} it={it} name={names.get(it.video_id)} act={act} inSeries={inSeries} place={places[it.video_id]} />;
  return <>
    {items.length > 6 && <label className="sx-search"><Icon name="search" size={16} /><span className="sr-only">Find a lesson</span>
      <input type="search" dir="auto" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a lesson" /></label>}
    {kinds.length > 1 && <div className="stx-filter" role="group" aria-label="Filter by source">
      {[SOURCES[0], ...kinds].map(s => <button key={s.id} aria-pressed={filter === s.id} className={filter === s.id ? 'on' : ''} onClick={() => setFilter(s.id)}>
        {s.icon && <Icon name={s.icon} size={12} />}{s.label}{s.id !== 'all' && <span className="num">{counts[s.id]}</span>}</button>)}
    </div>}
    <ul className="tgx-series ll">
      {view.map(v => (v.it ? <li key={v.it.video_id} className="tgx-s stx-one">{row(v.it, false)}</li>
        : <Series key={`s:${v.name}`} g={v} places={places} open={q.trim() ? true : openS === v.name} onToggle={() => setOpenS(o => (o === v.name ? null : v.name))} row={row} show={act.show} onBook={act.onBook} />))}
    </ul>
    {!view.length && <p className="tgx-hint">No lesson matches.</p>}
  </>;
}

function Series({ g, open, onToggle, row, places, show, onBook }) {
  const live = g.rows.filter(r => !IDLE.includes(r.status)).length;
  const seen = g.rows.filter(r => places[r.video_id]).length;
  const book = g.rows.some(r => r.status === 'done' && !r.local), own = !book && onBook && g.rows.filter(r => r.status === 'done' && !r.away);
  return <li className={`tgx-s ${open ? 'open' : ''}`}>
    <button className="tgx-s-top" onClick={onToggle} aria-expanded={open}>
      <span className="tgx-s-name" dir="auto">{g.name}</span>
      <span className="tgx-s-meta"><Icon name={ICON[srcOf(g.rows[0])] || 'file'} size={12} /> <span>{g.rows.length} lessons</span>{seen > 0 && <span> · {seen} opened</span>}{live > 0 && <span> · {live} in progress</span>}</span>
      <span className="tgx-meter" aria-hidden><i style={{ width: `${seen / g.rows.length * 100}%` }} /></span>
    </button>
    {open && <>
      <ol className="tgx-lessons">{g.rows.map(r => <li key={r.video_id}>{row(r, true)}</li>)}</ol>
      {own?.length > 1 && <div className="tgx-s-actions"><button type="button" className="btn-ghost" onClick={() => onBook(g.name, own)}><Icon name="book" size={14} /> Open the series as one book</button></div>}
      {book && <div className="tgx-s-actions"><a className="btn-ghost" {...linkTo({ id: `s:${g.name}`, title: g.name, src: studyApi.seriesUrl(g.name), noPdf: true }, show)}><Icon name="book" size={14} /> Open the series as one book</a></div>}
    </>}
  </li>;
}

function Row({ it, name, act, inSeries, place }) {
  const [open, setOpen] = useState('');            // '' | menu | delete
  const box = useRef(null);
  useEffect(() => {
    if (open !== 'menu') return;
    const out = (e) => { if (!box.current?.contains(e.target)) setOpen(''); };
    document.addEventListener('pointerdown', out); return () => document.removeEventListener('pointerdown', out);
  }, [open]);
  const st = STATE[it.status] || STATE.queued, src = srcOf(it), live = !IDLE.includes(it.status), done = it.status === 'done';
  const meta = it.status === 'error' ? <em>{it.error || 'Something went wrong.'}</em>
    : done ? <>
        {it.quality === 'quick' ? <em className="ph-q">Quick notes</em> : it.quality === 'short' ? <em className="ph-q">Phone AI</em> : null}
        {it.away ? <span>On your PC</span> : place ? <span className="ll-in">{place.pct > 0.02 ? `Read to ${Math.round(place.pct * 100)}%` : 'Opened'}</span> : <span>{it.sections} sections</span>}
        {!inSeries && it.channel ? <span dir="auto"> · {it.channel}</span> : null}
        {it.getting != null && <span className="stx-check"> · Getting the sound {Math.round(it.getting * 100)}%</span>}
        {it.sound_error && <em> · The sound did not come. Open ⋯ to try again.</em>}
        {it.check && <span className="stx-check"> · {it.check_note || 'Checking unsure words'}{it.check_progress ? ` ${Math.round(it.check_progress * 100)}%` : '…'}</span>}</>
    : it.status === 'listening' && it.stage === 'loading model' ? (it.note || 'Loading the speech model…')
    : it.status === 'listening' && it.progress ? `Listening · ${Math.round(it.progress * 100)}%` : st.label;
  const body = <>
    <span className="tgx-l-n" aria-hidden>{inSeries && it.lesson ? (isAr(name) ? arNum(it.lesson) : it.lesson) : <Icon name={ICON[src] || 'file'} size={13} />}</span>
    <span className="tgx-l-main"><span className="tgx-l-title" dir="auto">{name || it.title || it.video_id}</span><span className="tgx-l-meta">{meta}</span></span>
  </>;
  const share = async () => {
    setOpen('');
    const url = studyApi.pageUrl(it.video_id);
    try { if (navigator.share) await navigator.share({ title: name, url }); else { await navigator.clipboard.writeText(url); act.toast?.push?.('Link copied.'); } } catch { /* closed the share sheet */ }
  };
  const pick = (f) => () => { setOpen(''); f(it); };
  return <div className="stx-wrap" ref={box}>
    <div className={`tgx-l stx-rowd ${done ? 'done' : ''} ${it.away ? 'away' : ''}`}>
      {!done ? <span className="stx-open as-text">{body}</span>
        : it.local ? <button type="button" className="stx-open" onClick={() => act.onOpen(it, place)}>{body}</button>
        : <a className="stx-open" {...linkTo(lessonRow(it, { src: `${studyApi.pageUrl(it.video_id)}${place ? '#go' : ''}` }), act.show)}>{body}</a>}
      <span className="stx-ctl">
        {live && it.status !== 'paused' && <button type="button" className="stx-ic" onClick={() => act.onControl(it, 'pause')} aria-label="Pause" title="Pause"><Icon name="pause" size={15} /></button>}
        {it.status === 'paused' && <button type="button" className="stx-ic" onClick={() => act.onControl(it, 'resume')} aria-label="Resume" title="Resume"><Icon name="play" size={15} /></button>}
        {live && <button type="button" className="stx-ic" onClick={() => act.onControl(it, 'stop')} aria-label="Stop" title="Stop"><Icon name="x" size={15} /></button>}
        {(it.status === 'error' || it.status === 'stopped') && <button type="button" className="tgx-pill make" onClick={() => act.onRemake(it)}>Try again</button>}
        <button type="button" className="stx-ic" onClick={() => setOpen(o => (o ? '' : 'menu'))} aria-expanded={!!open} aria-label="More" title="More"><Icon name="more" size={17} /></button>
      </span>
    </div>
    {open === 'menu' && <div className="ll-menu">
      {done && !it.away && (!it.local || act.onShare) && <button type="button" onClick={it.local ? pick(act.onShare) : share}><Icon name="share" size={15} /> Share</button>}
      {done && it.no_sound && it.getting == null && act.onSound && <button type="button" onClick={pick(act.onSound)}><Icon name="headphones" size={15} /> Get the sound again</button>}
      {done && !it.away && act.onPack && <button type="button" onClick={pick(act.onPack)}><Icon name="layers" size={15} /> Make slides and a guidebook</button>}
      {done && !it.away && (it.local ? act.onFull : act.onRemake) && <button type="button" onClick={pick(it.local ? act.onFull : act.onRemake)}><Icon name="sparkles" size={15} /> {it.local && !it.copy && it.quality !== 'full' ? 'Make full notes' : 'Make the notes again'}</button>}
      <button type="button" className="danger" onClick={() => setOpen('delete')}><Icon name="trash" size={15} /> Delete…</button>
    </div>}
    {open === 'delete' && <div className="stx-ask" role="group" aria-label="Delete this lesson">
      <p>Delete <b dir="auto">{name}</b>?</p>
      <p className="tgx-hint">{it.copy ? 'It goes away from this phone now, and from your PC when the PC is on. The PC keeps it 30 more days: More, then Backup.' : it.local ? 'It goes away from this phone.' : 'You can bring the notes and the text back for 30 days: More, then Backup. A deleted sound file does not come back.'}</p>
      <div>
        <button type="button" className="btn-ghost danger" onClick={() => { setOpen(''); act.onControl(it, 'delete'); }}>{it.local ? 'Delete' : 'Notes and text'}</button>
        {!it.local && <button type="button" className="btn-ghost danger" onClick={() => { setOpen(''); act.onControl(it, 'delete', true); }}>Also the sound file</button>}
        <button type="button" className="btn-ghost" onClick={() => setOpen('')}>Keep it</button>
      </div>
    </div>}
  </div>;
}
