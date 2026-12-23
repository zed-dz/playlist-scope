import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { friendly } from './Toast.jsx';
import { packApi } from '../lib/engine.js';
import { useViewer, linkTo } from './Viewer.jsx';

// Lesson pack: paste a link (or pick a lesson already here) and the PC makes the
// teaching pack: a slide deck, a guidebook as PDF and Word, and a proofreading report.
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

export default function LessonPacks({ toast, request, onRequestDone }) {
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
    try { const r = await packApi.list(); setItems(r.items || []); } catch (e) { setErr(friendly(e.message)); }
  }, []);
  useEffect(() => { if (open) refresh(); }, [open, refresh]);
  const live = (items || []).some(p => LIVE.includes(p.status));
  useEffect(() => {
    if (!open || !live) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [open, live, refresh]);

  const make = useCallback(async (body) => {
    setErr(''); setBusy(true);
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
  }, [matn, lesson, refresh, toast]);

  // a "Lesson pack" press on a lesson in the list
  useEffect(() => {
    if (!request) return;
    setOpen(true);
    if (ref.current) { ref.current.open = true; ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    make({ video_id: request.video_id, title: request.title || '' }).finally(() => onRequestDone?.());
  }, [request]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = async (p) => { try { await packApi.stop(p.id); refresh(); } catch (e) { setErr(friendly(e.message)); } };
  const remove = async (p) => { try { await packApi.remove(p.id); toast?.push('Deleted.'); refresh(); } catch (e) { setErr(friendly(e.message)); } };

  return <details className="stx-find lpk" ref={ref} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="layers" size={15} /> <b>Lesson pack</b><small>Slides + guidebook (PDF and Word) for teaching one lesson</small></summary>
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
    {items && items.length > 0 && <ul className="lpk-list">{items.map(p => <Pack key={p.id} p={p} onStop={stop} onDelete={remove} show={show} />)}</ul>}
    {viewer}
  </details>;
}

function Pack({ p, onStop, onDelete, show }) {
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
    {p.status === 'stopped' && <p className="lpk-err">Stopped.</p>}
    {r && <>
      <div className="lpk-files">
        <a className="btn-primary" {...linkTo({ id: `${p.id}:d`, title, src: packApi.fileUrl(p.id, r.files.deck), noPdf: true }, show)}><Icon name="play" size={14} /> Slides</a>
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
