import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { Storage } from '../lib/storage.js';
import { native } from '../lib/native.js';
import { htmlKey } from '../lib/phoneJobs.js';
import { copyHtml, copies } from '../lib/keepNotes.js';
import { saveProgress, savePlace, loadProgress } from '../lib/learn.js';
import { backupApi, engineState } from '../lib/engine.js';

const LOST = '<p style="font:16px sans-serif;padding:20px">These notes were not found on this phone.</p>';
async function htmlOf(row) {
  const h = await Storage.get(htmlKey(row.id)); if (h) return h;
  const c = copyHtml(row.id); if (c) return c;                    // a lesson of the PC, kept on the phone
  if (engineState.online) { try { return (await backupApi.phoneNote(row.id)).html || LOST; } catch { /* not there */ } }
  return LOST;
}

/** A lesson inside the app: notes made on the phone, and copies of the PC's lessons. row: {id, title, line?, place?} */
export function Viewer({ row, onClose, html: given }) {
  const [html, setHtml] = useState(given || null);
  const frame = useRef(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => { if (!given) htmlOf(row).then(setHtml); }, [row.id, given]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') close.current(); };
    document.addEventListener('keydown', k); document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, []);
  // "Save" on a line and your place in the lesson arrive here from the page (engine/study_page.py).
  useEffect(() => {
    const f = (e) => {
      if (e.source !== frame.current?.contentWindow) return;
      const m = e.data?.fahmMark, p = e.data?.fahmPlace;
      if (m && Number.isInteger(m.line)) saveProgress({ marks: { [`${row.id}:${m.line}`]: { at: Date.now(), id: row.id, line: m.line, text: String(m.text).slice(0, 1500), title: row.title, off: false } } });
      if (p && typeof p === 'object') savePlace(row, p);
    };
    window.addEventListener('message', f); return () => window.removeEventListener('message', f);
  }, [row.id, row.title]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = async () => {
    const w = frame.current?.contentWindow, d = frame.current?.contentDocument; if (!w || !d) return;
    const place = row.line ? null : (row.place || (await loadProgress()).places[row.id]);
    if (w.fahm) { if (row.line) w.fahm.open(`l${row.line}`); else if (place) w.fahm.go(place); return; }
    // notes made before the page knew about places: one long page
    if (row.line) d.getElementById(`l${row.line}`)?.scrollIntoView({ block: 'center' });
    const root = d.scrollingElement || d.documentElement, tall = () => Math.max(1, root.scrollHeight - w.innerHeight);
    if (place?.pct) w.scrollTo(0, place.pct * tall());
    let t = 0; w.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => savePlace(row, { part: 'page', pct: Math.min(1, root.scrollTop / tall()) }), 900); }, { passive: true });
  };
  const print = () => { if (!native.printToPdf(html, row.title)) frame.current?.contentWindow?.print(); };
  return <div className="stx-viewer" role="dialog" aria-modal="true" aria-label={row.title}>
    <div className="stx-viewer-bar">
      <button className="btn-ghost" onClick={onClose}><Icon name="x" size={14} /> Close</button>
      <span className="stx-viewer-t" dir="auto">{row.title}</span>
      <button className="btn-ghost" onClick={print} disabled={!html}><Icon name="download" size={14} /> PDF</button>
    </div>
    {html ? <iframe ref={frame} title={row.title} onLoad={loaded} srcDoc={html} sandbox="allow-scripts allow-modals allow-same-origin allow-popups" />
      : <p className="stx-busy" style={{ padding: 20 }}><span className="stx-spin" /> Opening…</p>}
  </div>;
}

/** [open(row), node]: show a lesson over the page. */
export function useViewer(onClosed) {
  const [row, setRow] = useState(null);
  const done = useRef(onClosed); done.current = onClosed;
  const close = useCallback(() => { setRow(null); done.current?.(); }, []);
  return [setRow, row && <Viewer key={row.id} row={row} onClose={close} />];
}
export const canOpenHere = (id) => copies().has(id);
