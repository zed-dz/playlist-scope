import { useEffect, useMemo, useState } from 'react';
import Icon from './Icon.jsx';
import { fileName } from '../lib/names.js';
import { native } from '../lib/native.js';
import { buildSearch, searchNotes, seriesGroups, makeBook } from '../lib/studyTools.js';

// Search · Books, over every note kept on this phone. Works offline.
export default function StudyTools({ list, onOpen, toast }) {
  const [q, setQ] = useState('');
  const [index, setIndex] = useState(null);
  const [busyBook, setBusyBook] = useState('');
  const sig = (list || []).map(r => `${r.id}:${r.made}`).join('|');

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
      if (!native.printToPdf(html, fileName({ title: g.name }, 'book'))) {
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

  return <div className="sx-tools">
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
          <span className="sx-hit-t" dir="auto">{h.title}{h.n ? <i data-ui> · line {h.n}</i> : null}</span>
          <span className="sx-hit-x" dir="auto">{h.text.length > 180 ? h.text.slice(0, 180) + '…' : h.text}</span>
        </button></li>;
      })}
    </ul>}

    {books.length > 0 && <div className="sx-books">
      <h3 className="stx-sub">Books</h3>
      {books.map(g => {
        return <div key={g.name} className="sx-book">
          <button type="button" className="stx-tile" onClick={() => book(g)} disabled={busyBook === g.name}>
            <Icon name="book" size={18} /><span><b dir="auto">{g.name}</b><small>{busyBook === g.name ? 'Making the PDF…' : `${g.rows.length} lessons in one PDF`}</small></span>
          </button>
        </div>;
      })}
    </div>}

  </div>;
}
