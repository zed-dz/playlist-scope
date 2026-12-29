import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { friendly } from './Toast.jsx';
import { packApi } from '../lib/engine.js';
import { listPacks, onPacks, makePack, makePackFromLink, makeTeach, removePack, pageOf, packFile } from '../lib/phonePacks.js';
import { subscribe } from '../lib/phoneJobs.js';
import { useViewer, linkTo } from './Viewer.jsx';

// Lesson pack: paste a link (or pick a lesson already here) and the PC, or this phone alone, makes the
// teaching pack: a slide deck, a teaching guide (short, for fast reading), a guidebook as PDF and Word, and a proofreading report.
// Quran comes from the mushaf file, the matn is checked against a printed copy,
// and extra research from classical books is added with its sources.

const LIVE = ['waiting', 'working'];

function toB64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error(`Could not read ${file.name}`));
    r.readAsDataURL(file);
  });
}

/** phone: no PC now. The phone makes the packs, and shows the copies of the PC's packs too. */
export default function LessonPacks({ toast, request, onRequestDone, phone = false }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  const [link, setLink] = useState('');
  const [lesson, setLesson] = useState('');
  const [matn, setMatn] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef(null);
  const [show, viewer] = useViewer();
  const fileRef = useRef(null);

  const refresh = useCallback(async () => {
    const mine = (await listPacks()).filter(p => phone || p.from !== 'pc').map(p => ({ id: p.id, status: 'done', own: p }));
    if (phone) { setItems(mine); return; }
    try { const r = await packApi.list(); setItems([...(r.items || []), ...mine]); } catch (e) { setItems(mine); setErr(friendly(e.message)); }
  }, [phone]);
  useEffect(() => (open ? onPacks(refresh) : undefined), [open, refresh]);
  const [working, setWorking] = useState([]);         // the phone's own jobs
  useEffect(() => (phone ? subscribe(js => setWorking(js.filter(j => j.source === 'pack' && ['waiting', 'running'].includes(j.status)))) : undefined), [phone]);
  useEffect(() => { if (open) refresh(); }, [open, refresh]);
  const live = (items || []).some(p => LIVE.includes(p.status));
  useEffect(() => {
    if (!open || !live) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [open, live, refresh]);

  const make = useCallback(async (body) => {
    setErr('');
    if (phone) {
      const opts = { lesson, matn };
      if (body.url) makePackFromLink(body.url, opts); else makePack(body.it, opts);
      setLink(''); setMatn(null); setLesson('');
      toast?.push('Started. First a quick pack, then the full one when there is internet. Keep the app open.', { type: 'success' });
      return;
    }
    setBusy(true);
    try {
      const extra = {};
      if (matn) extra.matn_file = { name: matn.name, data: await toB64(matn) };
      if (lesson) extra.lesson = Number(lesson) || lesson;
      await packApi.make({ ...body, ...extra });
      setLink(''); setMatn(null); setLesson('');
      toast?.push('The pack is being made. It takes a few minutes. You can close the app.', { type: 'success' });
      await refresh();
    } catch (e) { setErr(friendly(e.message)); }
    finally { setBusy(false); }
  }, [matn, lesson, refresh, toast, phone]);

  // a "Lesson pack" press on a lesson in the list
  useEffect(() => {
    if (!request) return;
    setOpen(true);
    if (ref.current) { ref.current.open = true; ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    make({ video_id: request.video_id, title: request.title || '', it: request }).finally(() => onRequestDone?.());
  }, [request]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = async (p) => { try { await packApi.stop(p.id); refresh(); } catch (e) { setErr(friendly(e.message)); } };
  const remove = async (p) => { try { await (p.own ? removePack(p.id) : packApi.remove(p.id)); toast?.push('Deleted.'); refresh(); } catch (e) { setErr(friendly(e.message)); } };

  // a pack made before there was a teaching guide
  const teach = async (p) => {
    try {
      if (p.own) makeTeach(p.own); else { await packApi.teach(p.id); refresh(); }
      toast?.push('The teaching guide is being made. It takes a few minutes.', { type: 'success' });
    } catch (e) { setErr(friendly(e.message)); }
  };

  return <details className="stx-find lpk" ref={ref} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="layers" size={15} /> <b>Lesson pack</b><small>Slides, a teaching guide and a guidebook (PDF and Word) for one lesson</small></summary>
    {err && <div className="tg-err" role="alert">{err}</div>}
    <form className="lpk-form" onSubmit={e => { e.preventDefault(); if (link.trim()) make({ url: link.trim() }); }}>
      <label className="sr-only" htmlFor="lpk-link">Lesson link</label>
      <input id="lpk-link" className="input-base" type="url" inputMode="url" autoComplete="off" value={link}
             onChange={e => setLink(e.target.value)} placeholder="Paste the lesson link (YouTube, web, PDF)" />
      <div className="lpk-opts">
        <label className="lpk-n"><span>Lesson no.</span>
          <input className="input-base" inputMode="numeric" value={lesson} onChange={e => setLesson(e.target.value.replace(/\D/g, '').slice(0, 3))} placeholder="1" /></label>
        <input ref={fileRef} type="file" hidden accept=".pdf,.txt" onChange={e => { setMatn(e.target.files?.[0] || null); e.target.value = ''; }} />
        <button type="button" className="btn-ghost lpk-matn" onClick={() => fileRef.current?.click()}>
          <Icon name="book" size={14} /> <span dir="auto" data-ui>{matn ? matn.name : 'Printed matn (optional)'}</span>
        </button>
      </div>
      <button className="btn-primary" type="submit" disabled={!link.trim() || busy}>
        <Icon name="sparkles" size={14} /> {busy ? 'Starting…' : 'Make the pack'}
      </button>
      <p className="tgx-hint">Or press <span style={{ display: 'inline-flex', verticalAlign: '-2px' }}><Icon name="layers" size={13} /></span> on a lesson in your list. Without a printed matn, the verses are checked in the Shamela books.</p>
    </form>
    {working.map(j => <p key={j.id} className="stx-busy" aria-live="polite"><span className="stx-spin" /> <span><bdi>{j.title}</bdi> · <span dir="auto" data-ui>{j.stage}</span></span></p>)}
    {items && items.length > 0 && <ul className="lpk-list">{items.map(p => (p.own ? <PhonePack key={p.id} p={p.own} onDelete={() => remove(p)} onTeach={() => teach(p)} making={working.length > 0} show={show} onError={setErr} />
      : <Pack key={p.id} p={p} onStop={stop} onDelete={remove} onTeach={teach} show={show} />))}</ul>}
    {viewer}
  </details>;
}

// A pack that is on this phone. Its PDF and Word files are made when you press them, and stay in Downloads/Fahm.
function PhonePack({ p, onDelete, onTeach, making, show, onError }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(null);           // {kind, at}
  const title = `${p.name || p.title}${p.lesson ? ` · الدرس ${p.lesson}` : ''}`;
  const run = async (kind, f) => { onError(''); setBusy({ kind, at: null }); try { await f(); } catch (e) { onError(friendly(e.message)); } finally { setBusy(null); } };
  const open = (which) => run(which, async () => show({ id: `${p.id}:${which}`, title, noPdf: true, html: await pageOf(p, which) }));
  const file = (kind) => run(kind, () => packFile(p, kind, 'open', at => setBusy({ kind, at })));
  const B = ({ k, icon, main, onClick, children }) => <button type="button" className={main ? 'btn-primary' : 'btn-ghost'} disabled={!!busy} onClick={onClick}>
    {busy?.kind === k ? <span className="stx-spin" /> : <Icon name={icon} size={14} />} {children}</button>;
  return <li className="lpk-item">
    <div className="lpk-top"><span className="lpk-t" dir="auto">{title}</span>
      <span className="stx-ctl"><button type="button" className="stx-ic del" onClick={() => setAsk(a => !a)} aria-expanded={ask} aria-label="Delete" title="Delete"><Icon name="trash" size={14} /></button></span></div>
    {p.title && p.title !== p.name && <p className="lpk-check" dir="auto">{p.title}</p>}
    <div className="lpk-files">
      {B({ k: 'deck', icon: 'play', main: true, onClick: () => open('deck'), children: 'Slides' })}
      {p.teach ? <>
        {B({ k: 'teachPage', icon: 'list', onClick: () => run('teachPage', async () => show({ id: `${p.id}:teach`, title, noPdf: true, html: await pageOf(p, 'teach') })), children: 'Teaching guide' })}
        {B({ k: 'teach', icon: 'download', onClick: () => file('teach'), children: 'Teaching guide PDF' })}
      </> : <button type="button" className="btn-ghost" disabled={!!busy || making} onClick={onTeach}><Icon name="sparkles" size={14} /> Make the teaching guide</button>}
      {B({ k: 'pdf', icon: 'book', onClick: () => file('pdf'), children: 'Guidebook PDF' })}
      {B({ k: 'docx', icon: 'file', onClick: () => file('docx'), children: 'Word' })}
      {B({ k: 'slides', icon: 'download', onClick: () => file('slides'), children: 'Slides PDF' })}
      {B({ k: 'report', icon: 'check', onClick: () => open('report'), children: 'Report' })}
    </div>
    {busy && ['pdf', 'docx', 'slides', 'teach'].includes(busy.kind) && <p className="stx-busy" aria-live="polite"><span>Making the file…{busy.at ? ` ${Math.round(busy.at * 100)}%` : ''}</span></p>}
    <p className="lpk-check">{p.slides || 0} slides{p.pages ? ` · ${p.pages} pages` : ''}{p.verses ? ` · ${p.verses} verses from the mushaf` : ''}</p>
    {p.quick && <p className="tgx-hint">Quick pack, made from the notes. The full pack replaces it when there is internet.</p>}
    {ask && <div className="stx-ask" role="group" aria-label="Delete this pack">
      <p>{p.from === 'pc' ? 'Delete this pack here and on the PC? This cannot be undone.' : 'Delete this pack? This cannot be undone. Files you saved in Downloads/Fahm stay.'}</p>
      <div><button type="button" className="btn-ghost danger" onClick={() => { setAsk(false); onDelete(); }}>Delete</button>
        <button type="button" className="btn-ghost" onClick={() => setAsk(false)}>Keep it</button></div>
    </div>}
  </li>;
}

function Pack({ p, onStop, onDelete, onTeach, show }) {
  const [ask, setAsk] = useState(false);
  const r = p.result;
  const title = r ? `${r.title || ''}${r.lesson ? ` · الدرس ${r.lesson}` : ''}` : (p.src?.title || 'Lesson pack');
  const c = r?.checks;
  return <li className={`lpk-item ${p.status}`}>
    <div className="lpk-top">
      <span className="lpk-t" dir="auto">{title}</span>
      <span className="stx-ctl">
        {LIVE.includes(p.status) && <button type="button" className="stx-ic" onClick={() => onStop(p)} aria-label="Stop" title="Stop"><Icon name="x" size={14} /></button>}
        <button type="button" className="stx-ic del" onClick={() => setAsk(a => !a)} aria-expanded={ask} aria-label="Delete" title="Delete"><Icon name="trash" size={14} /></button>
      </span>
    </div>
    {LIVE.includes(p.status) && <p className="stx-busy" aria-live="polite"><span className="stx-spin" /> <span dir="auto" data-ui>{p.stage}</span></p>}
    {p.status === 'error' && <p className="lpk-err">{p.error}</p>}
    {p.status === 'done' && p.error && <p className="lpk-err">{p.error}</p>}
    {p.status === 'stopped' && <p className="lpk-err">Stopped.</p>}
    {r && <>
      <div className="lpk-files">
        <a className="btn-primary" {...linkTo({ id: `${p.id}:d`, title, src: packApi.fileUrl(p.id, r.files.deck), noPdf: true }, show)}><Icon name="play" size={14} /> Slides</a>
        {r.files.teach ? <>
          <a className="btn-ghost" {...linkTo({ id: `${p.id}:t`, title, src: packApi.fileUrl(p.id, r.files.teach), noPdf: true }, show)}><Icon name="list" size={14} /> Teaching guide</a>
          <a className="btn-ghost" href={packApi.fileUrl(p.id, r.files.teach_pdf)} target="_blank" rel="noopener"><Icon name="download" size={14} /> Teaching guide PDF</a>
        </> : !LIVE.includes(p.status) && <button type="button" className="btn-ghost" onClick={() => onTeach(p)}><Icon name="sparkles" size={14} /> Make the teaching guide</button>}
        <a className="btn-ghost" href={packApi.fileUrl(p.id, r.files.pdf)} target="_blank" rel="noopener"><Icon name="book" size={14} /> Guidebook PDF</a>
        <a className="btn-ghost" href={packApi.fileUrl(p.id, r.files.docx, true)}><Icon name="file" size={14} /> Word</a>
        <a className="btn-ghost" href={packApi.fileUrl(p.id, r.files.deck_pdf, true)}><Icon name="download" size={14} /> Slides PDF</a>
        <a className="btn-ghost" {...linkTo({ id: `${p.id}:r`, title, src: packApi.fileUrl(p.id, r.files.report), noPdf: true }, show)}><Icon name="check" size={14} /> Report</a>
      </div>
      {c && <p className={`lpk-check ${c.pages_match ? 'ok' : 'bad'}`}>
        {c.slides} slides · {c.pdf_pages} pages · Word {c.pages_match ? 'has the same pages' : `has ${c.docx_pages} pages (check it)`}
        {r.report?.quran_ok ? ` · ${r.report.quran_ok} verses from the mushaf` : ''}
        {c.flags?.length ? ` · ${c.flags.length} layout note${c.flags.length > 1 ? 's' : ''} in the report` : ''}
      </p>}
    </>}
    {ask && <div className="stx-ask" role="group" aria-label="Delete this pack">
      <p>Delete this pack and its files? This cannot be undone.</p>
      <div>
        <button type="button" className="btn-ghost danger" onClick={() => { setAsk(false); onDelete(p); }}>Delete</button>
        <button type="button" className="btn-ghost" onClick={() => setAsk(false)}>Keep it</button>
      </div>
    </div>}
  </li>;
}
