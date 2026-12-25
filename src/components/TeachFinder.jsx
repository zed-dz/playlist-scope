import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { studyApi } from '../lib/engine.js';
import { linkTo } from './Viewer.jsx';
import { phoneDocs, findToTeach } from '../lib/studyTools.js';

const KINDS = [
  { id: '', label: 'Everything' }, { id: 'quran', label: 'Verses' }, { id: 'hadith', label: 'Hadith' },
  { id: 'ruling', label: 'Rulings' }, { id: 'term', label: 'Terms' }, { id: 'benefit', label: 'Benefits' },
  { id: 'question', label: 'Questions' }, { id: 'point', label: 'Key points' }, { id: 'line', label: 'Exact words' },
];

// Find & teach: every verse, hadith, ruling, term, benefit and question across all notes,
// with search, so a student can find what to teach, share or revise.
// On the PC's page the PC searches. On the phone alone the phone searches the lessons it has.
export default function TeachFinder({ toast, sig, show, phone = false }) {
  const docs = useRef({ sig: null, all: [] });
  const find = async (text, k) => {
    if (!phone) return studyApi.find(text, k);
    if (docs.current.sig !== sig) docs.current = { sig, all: await phoneDocs() };
    return findToTeach(docs.current.all, text, k);
  };
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [res, setRes] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let on = true;
    const t = setTimeout(() => find(q.trim(), kind).then(r => on && setRes(r)).catch(() => on && setRes({ hits: [], counts: {}, total: 0 })), 250);
    return () => { on = false; clearTimeout(t); };
  }, [q, kind, open, sig]); // eslint-disable-line react-hooks/exhaustive-deps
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
          {phone ? <button type="button" className="stx-hit-o" dir="auto" onClick={() => show({ id: h.video_id, title: h.title, line: h.line })}>{h.title || 'Open'}</button>
            : <a {...linkTo({ id: h.video_id, title: h.title, src: studyApi.pageUrl(h.video_id) + (h.line ? `#l${h.line}` : '') }, show)} dir="auto">{h.title || 'Open'}</a>}
          <button type="button" className="stx-ic" onClick={() => copy(h)} aria-label="Share or copy" title="Share or copy"><Icon name="share" size={14} /></button>
        </span>
      </li>)}</ul>}
    {res && res.total > res.hits.length && <p className="tgx-hint">Showing {res.hits.length} of {res.total}. Search to narrow it down.</p>}
  </details>;
}
