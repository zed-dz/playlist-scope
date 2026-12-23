import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { friendly } from '../Toast.jsx';
import { useEngine, studyApi, storageApi, ENGINE_BASE, uploadForTranscription, fixStats, backupApi } from '../../lib/engine.js';
import PhoneStudy, { AddHead, Explore } from '../PhoneStudy.jsx';
import LessonList, { IDLE } from '../LessonList.jsx';
import { useViewer, linkTo, lessonRow } from '../Viewer.jsx';
import { useProgress } from '../../hooks/useProgress.js';
import { listNotes, onNotes, removeNote } from '../../lib/phoneJobs.js';
import Backup from '../Backup.jsx';
import Storage from '../Storage.jsx';
import { fmtSize } from '../../lib/size.js';
import More from '../More.jsx';
import LessonPacks from '../LessonPacks.jsx';
import Learn from '../Learn.jsx';
import Following from '../Following.jsx';

// Study: one place to learn from anything. Paste a link (YouTube, Telegram,
// a web page, a PDF) or add files (book, pictures of pages, audio, video).
// The PC reads or listens, writes the full text word for word, and makes a
// study document: summary, mind map, evidence, rulings, review questions.

const MEDIA_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|mp4|mkv|mov|avi)$/i;
const DOC_EXT = /\.(pdf|epub|docx|txt|md|html?|jpe?g|png|webp|bmp|gif)$/i;
const MAX_JSON_MB = 150;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function toB64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error(`Could not read ${file.name}`));
    r.readAsDataURL(file);
  });
}

/** A note made on the phone, as a row of the lesson list. */
export const phoneItem = (r) => ({ video_id: r.id, title: r.title, topic: '', series: r.series || '', lesson: r.lesson, source: r.source, status: 'done',
  made: (r.made || 0) / 1000, sections: r.sections || 0, evidence: r.evidence || 0, quality: r.quality, channel: '', local: true, row: r });

// One screen, four faces (view): today | lessons | add | more. It stays mounted, so an upload or a
// recording goes on when you look at another tab.
// The list from last time shows at once; the new one replaces it a moment later.
const ITEMS = 'ps_study_items';
const lastItems = () => { try { const l = JSON.parse(localStorage.getItem(ITEMS) || 'null'); return Array.isArray(l) ? l : null; } catch { return null; } };

export default function StudyTab(props) {
  const { toast, onGoTab, view = 'today' } = props;
  const engine = useEngine();
  // The phone's own screen stays while it records or works, also when the PC comes back: a recording must never be cut.
  const phoneUp = useRef(false);
  const onPhone = !engine.online ? !(ENGINE_BASE === '' && (!engine.checkedAt || engine.looking)) : phoneUp.current && !!window.psBusy?.();
  phoneUp.current = onPhone;
  const [link, setLink] = useState('');
  const [items, setItems] = useState(lastItems);
  const [mine, setMine] = useState([]);            // notes the phone made alone
  const [prog, again] = useProgress();
  const [openHere, viewer] = useViewer(again);
  const [jobs, setJobs] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [packReq, setPackReq] = useState(null);   // a lesson to turn into a lesson pack
  const fileRef = useRef(null);
  const camRef = useRef(null);

  const refresh = useCallback(async () => {
    try { const r = await studyApi.list(); setItems(r.items || []); setJobs(r.jobs || []);
      try { localStorage.setItem(ITEMS, JSON.stringify((r.items || []).filter(i => i.status === 'done').map(({ summary, ...i }) => i))); } catch { /* full */ } }
    catch (e) { setErr(friendly(e.message)); }
  }, []);
  useEffect(() => { if (engine.online) refresh(); }, [engine.online, refresh]);
  useEffect(() => {
    if (!engine.online) return;
    const get = async () => {
      const here = await listNotes(); let there = {};
      try { there = (await backupApi.phone()).notes || {}; } catch { /* an older engine */ }
      const all = new Map(Object.values(there).map(r => [r.id, phoneItem(r)]));
      for (const r of here) all.set(r.id, phoneItem(r));
      setMine([...all.values()]);
    };
    get(); return onNotes(get);
  }, [engine.online]);
  // You are about to add something: load the speech model now (it can take minutes on a busy PC).
  useEffect(() => { if (engine.online && view === 'add') studyApi.warm(); }, [engine.online, view]);
  useEffect(() => { if (engine.online && props.shown) refresh(); }, [view, props.shown]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (onPhone || !engine.online) return;            // the phone's screen takes the link then: never both
    const take = (url, auto) => {
      try { localStorage.removeItem('ps_study_link'); localStorage.removeItem('ps_study_auto'); } catch {}
      if (url) setLink(url); if (url && auto) setAutoGo(true);
    };
    try { take(localStorage.getItem('ps_study_link'), localStorage.getItem('ps_study_auto') === '1'); } catch { /* private window */ }
    const onLink = (e) => { const d = e.detail; take(typeof d === 'string' ? d : String(d?.url || ''), d?.auto); };
    window.addEventListener('ps-study-link', onLink);
    return () => window.removeEventListener('ps-study-link', onLink);
  }, [onPhone, engine.online]);

  const running = (items || []).some(it => !IDLE.includes(it.status) || it.check || it.getting != null) || jobs.some(j => j.status === 'running');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(refresh, 4000);
    return () => clearInterval(t);
  }, [running, refresh]);

  const [autoGo, setAutoGo] = useState(false);
  useEffect(() => { if (autoGo && link.trim() && engine.online) { setAutoGo(false); go(); } }, [autoGo, link, engine.online]); // eslint-disable-line react-hooks/exhaustive-deps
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
    if (it.local) { try { await backupApi.dropPhoneNote(it.video_id); } catch { /* an older engine: the next sync tells it */ } await removeNote(it.row); toast?.push('Deleted.', { type: 'success' }); return; }
    try {
      const r = await studyApi.control(it.video_id, action, files);
      const msg = { pause: 'Paused.', resume: 'Going on.', stop: 'Stopped. Tap “Try again” to start it again.',
                    delete: `Deleted${r?.removed?.length ? ` (${r.removed.length} file${r.removed.length > 1 ? 's' : ''})` : ''}.` }[action];
      toast?.push(msg, { type: action === 'delete' ? 'success' : 'info' });
      await refresh();
    } catch (e) { setErr(friendly(e.message)); }
  };
  const sound = async (it) => { try { await storageApi.sound(it.video_id); refresh(); } catch (e) { setErr(friendly(e.message)); } };
  const act = { onSound: sound, onRemake: remake, onControl: control, onPack: (it) => setPackReq({ video_id: it.video_id, title: it.title }), onOpen: (it, place) => openHere(lessonRow(it, { place })), show: openHere, toast };

  const all = useMemo(() => { const ids = new Set((items || []).map(i => i.video_id)); return [...(items || []), ...mine.filter(m => !ids.has(m.video_id))]; }, [items, mine]);

  if (onPhone) return <PhoneStudy {...props} />;
  if (!engine.online) {
    return <section className="tgx-panel stx"><p className="stx-busy"><span className="stx-spin" /> Looking for your PC…</p></section>;
  }

  const activeJobs = jobs.filter(j => j.status === 'running' || (j.status === 'error' && Date.now() / 1000 - j.created < 1800));
  const done = (items || []).filter(i => i.status === 'done').length;
  const live = (items || []).filter(i => !IDLE.includes(i.status));
  return <section className="tgx-panel stx">
    {err && <div className="tg-err" role="alert">{err}</div>}

    {view === 'add' && <>
    <AddHead />
    <form className="stx-add" onSubmit={e => { e.preventDefault(); go(); }}>
      <label className="sr-only" htmlFor="stx-link">Link</label>
      <input id="stx-link" className="input-base" type="url" inputMode="url" autoComplete="off" value={link}
             onChange={e => setLink(e.target.value)} placeholder="Paste any link" />
      <button className="btn-primary" type="submit" disabled={!link.trim() || !!busy}>
        <Icon name="sparkles" size={14} /> {busy === 'link' ? 'Opening…' : 'Make notes'}
      </button>
    </form>
    <Explore link={link} onExplore={props.onExplore} onDownload={props.onDownload} />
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
    </>}
    {busy && busy !== 'link' && <p className="stx-busy" aria-live="polite"><span className="stx-spin" /> {busy}</p>}

    {activeJobs.length > 0 && <ul className="stx-jobs" aria-live="polite">
      {activeJobs.map(j => <li key={j.id} className={j.status === 'error' ? 'err' : ''}>
        {j.status === 'running' ? <span className="stx-spin" /> : <Icon name="x" size={14} />}
        <span className="stx-job-t" dir="auto">{j.title || j.label}</span>
        <small>{j.status === 'error' ? j.error : j.stage}</small>
      </li>)}
    </ul>}

    {view === 'today' && <>
      {live.length > 0 && !activeJobs.length && <button type="button" className="now-l" onClick={() => onGoTab('lessons')}><span className="stx-spin" /> <span>{live.length === 1 ? '1 lesson is being made' : `${live.length} lessons are being made`}</span></button>}
      <Learn part="today" toast={toast} onGoTab={onGoTab} sig={`${done}:${mine.length}`} />
    </>}
    {view === 'add' && <Following toast={toast} />}
    {view === 'lessons' && <>
      <h2 className="stx-h">Lessons</h2>
      {items && all.length > 0 && <LessonList items={all} act={act} places={prog?.places} />}
      {items && !all.length && !activeJobs.length && <Empty onGoTab={onGoTab} />}
      {done > 0 && <TeachFinder toast={toast} sig={done} show={openHere} />}
      {items && <Learn part="tools" toast={toast} sig={`${done}:${mine.length}`} />}
      <LessonPacks toast={toast} request={packReq} onRequestDone={() => setPackReq(null)} />
    </>}
    {view === 'more' && <More {...props.more} onGoTab={onGoTab} toast={toast}>
      <Storage toast={toast} />
      <Backup toast={toast} />
      <Folders toast={toast} />
      <WordChecks />
    </More>}
    {viewer}
  </section>;
}

export const Empty = ({ onGoTab }) => (useEngine().looking ? <p className="stx-busy"><span className="stx-spin" /> Looking for your PC…</p> : <div className="empty-l"><b>No lessons yet</b><p>Add a link, a book, a recording or pictures. Fahm writes the notes.</p>
  <button className="btn-primary" type="button" onClick={() => onGoTab('add')}><Icon name="plus" size={14} /> Add your first lesson</button></div>);

const KINDS = [
  { id: '', label: 'Everything' }, { id: 'quran', label: 'Verses' }, { id: 'hadith', label: 'Hadith' },
  { id: 'ruling', label: 'Rulings' }, { id: 'term', label: 'Terms' }, { id: 'benefit', label: 'Benefits' },
  { id: 'question', label: 'Questions' }, { id: 'point', label: 'Key points' }, { id: 'line', label: 'Exact words' },
];

// Find & teach: every verse, hadith, ruling, term, benefit and question across all notes,
// with search, so a student can find what to teach, share or revise.
function TeachFinder({ toast, sig, show }) {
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
          <a {...linkTo({ id: h.video_id, title: h.title, src: studyApi.pageUrl(h.video_id) + (h.line ? `#l${h.line}` : '') }, show)} dir="auto">{h.title || 'Open'}</a>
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
