import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { Storage } from '../lib/storage.js';
import { native } from '../lib/native.js';
import { htmlKey, jsonKey } from '../lib/phoneJobs.js';
import { canSound, getSound, putSound, soundPath, withPlayer } from '../lib/lessonSound.js';
import { copyHtml, copyDoc, copies, fixWord } from '../lib/keepNotes.js';
import { saveProgress, savePlace, loadProgress } from '../lib/learn.js';
import { backupApi, engineState } from '../lib/engine.js';
import { fileName } from '../lib/names.js';
import Ask from './Ask.jsx';
import { useToast } from './Toast.jsx';

const LOST = '<p style="font:16px sans-serif;padding:20px">These notes were not found on this phone.</p>';
async function htmlOf(row) {
  const h = await Storage.get(htmlKey(row.id)); if (h) return h;
  const c = copyHtml(row.id); if (c) return c;                    // a lesson of the PC, kept on the phone
  if (engineState.online) { try { return (await backupApi.phoneNote(row.id)).html || LOST; } catch { /* not there */ } }
  return LOST;
}

const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const fileOf = (html) => { const m = /<meta name="fahm-file" content="([^"]*)"/.exec(html || ''); return m ? unesc(m[1]) : ''; };

/** A lesson over the app, so the app itself stays loaded and Close is instant.
 *  row: {id, title, file?, line?, place?}: notes made on the phone, and copies of the PC's lessons.
 *  With src it is a page of the PC (its address says the place: #go or #l12). noPdf: a page that has its own PDF. */
export function Viewer({ row, onClose, html: given = row.html, foot = null, onMessage }) {
  const [html, setHtml] = useState(given || null);
  const [ready, setReady] = useState(false);
  const plain = !!row.html;                             // slides or a report: no place to keep
  const toast = useToast();
  const src = row.src || '', first = useRef('');
  const [asking, setAsking] = useState(null);          // {id, title} of the lesson on the screen
  const now = useRef({ id: row.id, title: row.title }), askOn = useRef(false); askOn.current = !!asking;
  const frame = useRef(null), close = useRef(onClose);
  close.current = onClose;
  const heard = useRef(onMessage); heard.current = onMessage;
  const [sound, setSound] = useState('');              // '' = none, 'can' = one tap gets it, 0..1 or null = on its way, 'here'
  const doc = useRef(null);
  useEffect(() => { if (!given && !src) (async () => {
    const h = await htmlOf(row);
    doc.current = (await Storage.get(jsonKey(row.id))) || copyDoc(row.id);
    if (h === LOST || !canSound(row.id, doc.current)) { setHtml(h); return; }
    setSound('can'); setHtml(withPlayer(h));
  })(); }, [row.id, given]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e) => {
      if (e.key !== 'Escape' || askOn.current) return;      // the question window closes itself
      e.stopPropagation();                         // only this window closes, not the one under it
      try { const w = frame.current?.contentWindow; if (first.current && w.location.pathname !== first.current) { w.history.back(); return; } } catch { /* another site's page */ }
      close.current();
    };
    const was = document.body.style.overflow;
    document.addEventListener('keydown', k); document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', k); document.body.style.overflow = was; };
  }, []);
  // "Save" on a line and your place in the lesson arrive here from the page (engine/study_page.py).
  useEffect(() => {
    const f = (e) => {
      if (e.source !== frame.current?.contentWindow) return;
      heard.current?.(e.data || {});
      const m = e.data?.fahmMark, p = e.data?.fahmPlace;
      if (m && Number.isInteger(m.line)) saveProgress({ marks: { [`${row.id}:${m.line}`]: { at: Date.now(), id: row.id, line: m.line, text: String(m.text).slice(0, 1500), title: row.title, off: false } } });
      const x = e.data?.fahmFix;
      if (x && Number.isInteger(x.line) && Number.isInteger(x.i)) { const w = e.source; fixWord(row.id, { line: x.line, i: x.i, heard: String(x.heard), pick: String(x.pick).slice(0, 120) }).catch(() => false).then(ok => w.postMessage({ fahmFixed: ok }, '*')); return; }
      if (p?.id) now.current = { id: String(p.id), title: String(p.title || row.title) };
      if (p && typeof p === 'object') savePlace(p.id ? { id: String(p.id), title: String(p.title || '') } : row, p);
    };
    window.addEventListener('message', f); return () => window.removeEventListener('message', f);
  }, [row.id, row.title]); // eslint-disable-line react-hooks/exhaustive-deps
  // Show the lesson when its text is there. The load event also waits for the fonts and the sound, and that can take many seconds.
  const seen = useRef(null);
  useEffect(() => {
    const mid = row.line || row.place || src.includes('#');      // it jumps to a place first, then it is shown
    const t = setInterval(() => {
      let d = null; try { d = frame.current?.contentDocument; } catch { /* another site's page: its load event tells */ }
      if (!d || d.URL === 'about:blank' || !d.body) return;
      if (d.readyState !== 'loading') { clearInterval(t); loaded(); } else if (!mid && d.querySelector('.part')) setReady(true);
    }, 25);
    return () => clearInterval(t);
  }, [html, src]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = async () => {
    setReady(true);
    const w = frame.current?.contentWindow, d = frame.current?.contentDocument; if (!w || !d || seen.current === d) return;
    seen.current = d;
    if (native.inApp) w.print = print;                                 // the page's own print button
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !d.querySelector('.fx:not([hidden])')) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    if (plain) { if (row.jump) d.getElementById(row.jump)?.scrollIntoView(); return; }
    if (!src && d.querySelector('.player[hidden] #au')) {
      if (soundPath(row.id)) listen();
      d.addEventListener('click', (e) => { const t = e.target.closest?.('.ts'); if (t && d.querySelector('.player[hidden]')) listen(+t.dataset.t || 0); });
    }
    if (src) { if (!first.current) first.current = w.location.pathname; return; }
    const place = row.line ? null : (row.place || (await loadProgress()).places[row.id]);
    if (w.fahm) { if (row.line) w.fahm.open(`l${row.line}`); else if (place) w.fahm.go(place); return; }
    // notes made before the page knew about places: one long page
    if (row.line) d.getElementById(`l${row.line}`)?.scrollIntoView({ block: 'center' });
    const root = d.scrollingElement || d.documentElement, tall = () => Math.max(1, root.scrollHeight - w.innerHeight);
    if (place?.pct) w.scrollTo(0, place.pct * tall());
    let t = 0; w.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => savePlace(row, { part: 'page', pct: Math.min(1, root.scrollTop / tall()) }), 900); }, { passive: true });
  };
  // The sound of a lesson with no PC: a file of this phone, or one tap gets it from Telegram or its link.
  const listen = async (at) => {
    const had = soundPath(row.id);
    if (!had) setSound(null);
    try {
      const path = had || await getSound(row.id, doc.current, setSound);
      const au = putSound(frame.current?.contentDocument, path); if (!au) return;      // the lesson was closed: the sound is kept for later
      setSound('here');
      au.addEventListener('error', () => { au.parentElement.hidden = true; setSound('can'); toast.push('The sound file is not on this phone any more. Get it again.', { type: 'error' }); }, { once: true });
      if (at != null) au.currentTime = at;
      if (at !== undefined) au.play().catch(() => {});
    } catch (e) { if (frame.current) { setSound('can'); toast.push(e.message, { type: 'error' }); } }
  };
  const print = async () => {
    if (!native.inApp) { frame.current?.contentWindow?.print(); return; }
    let page = row.print || html, at = src;
    if (src) { try { at = frame.current.contentWindow.location.href; } catch { /* another address: the first page */ } page = await fetch(at).then(r => r.text()).catch(() => ''); }
    if (page) native.printToPdf(page, fileOf(page) || row.file || row.title, row.id || at || row.title);
  };
  const goLine = (id, line) => {
    setAsking(null); if (!line) return;
    const w = frame.current?.contentWindow;
    try { if (w.fahm) w.fahm.open(`l${line}`); else w.document.getElementById(`l${line}`)?.scrollIntoView({ block: 'center' }); } catch { /* another site's page */ }
  };
  return <div className="stx-viewer" role="dialog" aria-modal="true" aria-label={row.title}>
    <div className="stx-viewer-bar">
      <button className="btn-ghost" onClick={onClose}><Icon name="x" size={14} /> Close</button>
      <span className="stx-viewer-t" dir="auto">{row.title}</span>
      {row.noPdf ? <span /> : <>
        {sound !== '' && sound !== 'here' && <button className="btn-ghost" onClick={() => listen(null)} disabled={!ready || sound !== 'can'} aria-label="Listen" title="Listen">
          {sound === 'can' ? <Icon name="headphones" size={14} /> : <><span className="stx-spin" /> {sound ? `${Math.round(sound * 100)}%` : ''}</>}</button>}
        {!given && row.id && <button className="btn-ghost" onClick={() => setAsking(now.current)} disabled={!ready}><Icon name="message" size={14} /> Ask</button>}
        <button className="btn-ghost" onClick={print} disabled={!ready} aria-label="PDF" title="PDF"><Icon name="download" size={14} /></button></>}
    </div>
    {asking && <Ask one={asking} open={goLine} toast={toast} onClose={() => setAsking(null)} />}
    {!ready && <p className="stx-busy stx-viewer-w"><span className="stx-spin" /> Opening…</p>}
    {(src || html) && <iframe ref={frame} title={row.title} onLoad={loaded} {...(src ? { src } : { srcDoc: html })} className={ready ? '' : 'wait'}
      sandbox="allow-scripts allow-modals allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads" />}
    {foot}
  </div>;
}

/** [open(row), node]: show a lesson over the page. */
export function useViewer(onClosed) {
  const [row, setRow] = useState(null);
  const done = useRef(onClosed); done.current = onClosed;
  const close = useCallback(() => { setRow(null); done.current?.(); }, []);
  return [setRow, row && <Viewer key={row.src || row.id} row={row} onClose={close} />];
}
export const canOpenHere = (id) => copies().has(id);
/** On a phone a page opens over the app. On a big screen it opens in its own tab. */
export const here = () => native.inApp || window.matchMedia('(max-width: 820px)').matches;
export const linkTo = (row, show) => ({ href: row.src, target: '_blank', rel: 'noopener',
  onClick: (e) => { if (show && here() && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); show(row); } } });
/** What the viewer needs from a row of the lesson list. */
export const lessonRow = (it, more) => ({ id: it.video_id || it.id, title: it.title, file: fileName(it, 'notes'), ...more });
