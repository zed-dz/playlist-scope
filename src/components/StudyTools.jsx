import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { native } from '../lib/native.js';
import { dueCards, grade, GRADES, previewIntervals, buildSearch, searchNotes, seriesGroups, makeBook } from '../lib/studyTools.js';

// Review · Search · Books, over every note kept on this phone. Works offline.
export default function StudyTools({ list, onOpen, toast }) {
  const [due, setDue] = useState(null);         // {due:[], total}
  const [reviewing, setReviewing] = useState(null); // null | {name, ids|null}
  const [q, setQ] = useState('');
  const [index, setIndex] = useState(null);
  const [busyBook, setBusyBook] = useState('');
  const sig = (list || []).map(r => `${r.id}:${r.made}`).join('|');

  useEffect(() => { let on = true; dueCards().then(d => on && setDue(d)).catch(() => on && setDue({ due: [], total: 0 })); return () => { on = false; }; }, [sig, reviewing]);
  useEffect(() => { setIndex(null); }, [sig]);
  useEffect(() => {
    if (q.trim().length < 2 || index) return;
    let on = true; buildSearch().then(i => on && setIndex(i)); return () => { on = false; };
  }, [q, index]);

  const hits = useMemo(() => searchNotes(index, q), [index, q]);
  const books = useMemo(() => seriesGroups(list), [list]);

  const book = async (g) => {
    setBusyBook(g.name);
    try {
      const html = await makeBook(g.name, g.rows);
      if (!native.printToPdf(html, g.name)) {
        const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        const w = window.open(url, '_blank');
        if (!w) throw new Error('Allow pop-ups to make the book.');
        w.addEventListener('load', () => setTimeout(() => w.print(), 300));
        setTimeout(() => URL.revokeObjectURL(url), 120000);
      }
    } catch (e) { toast?.push(e.message || 'The book could not be made.', { type: 'error' }); }
    finally { setBusyBook(''); }
  };

  if (!list?.length) return null;
  const n = due?.due.length || 0;

  return <div className="sx-tools">
    <div className="sx-row">
      <button className="sx-review" type="button" onClick={() => setReviewing({ name: 'All notes', ids: null })} disabled={!n}>
        <Icon name="cards" size={18} />
        <span><b>{n ? `Review ${n} card${n > 1 ? 's' : ''}` : 'Review'}</b>
          <small>{due == null ? 'Counting…' : due.total ? (n ? 'Due today, from your notes' : `All ${due.total} done for now`) : 'Cards come from the terms and questions in your notes'}</small></span>
      </button>
    </div>

    <label className="sx-search">
      <Icon name="search" size={16} />
      <span className="sr-only">Search all notes</span>
      <input type="search" dir="auto" value={q} onChange={e => setQ(e.target.value)} placeholder="Search all your notes" />
    </label>
    {q.trim().length >= 2 && <ul className="sx-hits" aria-live="polite">
      {!index && <li className="sx-none">Searching…</li>}
      {index && !hits.length && <li className="sx-none">Nothing found for “{q}”.</li>}
      {hits.map((h, i) => {
        const row = list.find(r => r.id === h.noteId);
        return <li key={i}><button type="button" onClick={() => row && onOpen(row)}>
          <span className="sx-hit-t" dir="auto">{h.title}{h.n ? ` · line ${h.n}` : ''}</span>
          <span className="sx-hit-x" dir="auto">{h.text.length > 180 ? h.text.slice(0, 180) + '…' : h.text}</span>
        </button></li>;
      })}
    </ul>}

    {books.length > 0 && <div className="sx-books">
      <h3 className="stx-sub">Books</h3>
      {books.map(g => {
        const ids = new Set(g.rows.map(r => r.id));
        const dueHere = (due?.due || []).filter(c => ids.has(c.noteId)).length;
        return <div key={g.name} className="sx-book">
          <button type="button" className="stx-tile" onClick={() => book(g)} disabled={busyBook === g.name}>
            <Icon name="book" size={18} /><span><b dir="auto">{g.name}</b><small>{busyBook === g.name ? 'Making the PDF…' : `${g.rows.length} lessons in one PDF`}</small></span>
          </button>
          <button type="button" className="btn-ghost sx-book-rev" disabled={!dueHere} onClick={() => setReviewing({ name: g.name, ids })}>
            <Icon name="cards" size={14} /> {dueHere ? `Review ${dueHere}` : 'Reviewed'}
          </button>
        </div>;
      })}
    </div>}

    {reviewing && <Review title={reviewing.name} cards={(due?.due || []).filter(c => !reviewing.ids || reviewing.ids.has(c.noteId))} onClose={() => setReviewing(null)} onOpen={(id) => { const r = list.find(x => x.id === id); setReviewing(null); r && onOpen(r); }} />}
  </div>;
}

function Review({ title, cards, onClose, onOpen }) {
  const [queue, setQueue] = useState(cards);
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(0);
  const first = useRef(null);
  const c = queue[0];
  const iv = useMemo(() => (c ? previewIntervals(c) : {}), [c]);

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); if (e.key === ' ' && !shown) { e.preventDefault(); setShown(true); } };
    window.addEventListener('keydown', k); document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, [onClose, shown]);
  useEffect(() => { first.current?.focus(); }, [c?.id, shown]);

  const rate = async (r) => {
    const next = await grade(c.id, r);
    setShown(false); setDone(d => d + 1);
    // "Again" comes back in this session when it is due within 10 minutes.
    const soon = next && new Date(next.card.due) - Date.now() < 10 * 60000;
    setQueue(q => soon ? [...q.slice(1), next] : q.slice(1));
  };

  return <div className="stx-viewer sx-rev" role="dialog" aria-modal="true" aria-label="Review cards">
    <div className="stx-viewer-bar">
      <button className="btn-ghost" onClick={onClose}><Icon name="x" size={14} /> Close</button>
      <span className="stx-viewer-t" dir="auto">{c ? `${title} · ${queue.length} left` : title}</span>
      <span />
    </div>
    {!c ? <div className="sx-card sx-end"><b>Done for now.</b><p>Cards come back on the day you are about to forget them.</p>
        <button className="btn-primary" onClick={onClose} ref={first}>Close</button></div>
      : <div className="sx-card">
        <span className="sx-kind">{c.kind === 'term' ? 'Term' : 'Question'} · <span dir="auto">{c.title}</span></span>
        <p className="sx-front" dir="auto">{c.front}</p>
        {shown && <>
          <hr />
          <p className="sx-back" dir="auto">{c.back}</p>
          {c.kind === 'question' && <button className="btn-ghost sx-src" onClick={() => onOpen(c.noteId)}>Open the lesson{c.at ? ` (line ${c.at})` : ''}</button>}
        </>}
        <div className="sx-grades">
          {!shown ? <button className="btn-primary sx-show" ref={first} onClick={() => setShown(true)}>Show answer</button>
            : GRADES.map((g, i) => <button key={g.r} ref={i === 2 ? first : null} className={`sx-g sx-g${g.r}`} onClick={() => rate(g.r)}>
                <b>{g.label}</b><small>{iv[g.r]}</small></button>)}
        </div>
      </div>}
  </div>;
}
