import { useEffect, useState } from 'react';
import { fileName } from '../lib/names.js';
import Icon from './Icon.jsx';
import { Storage } from '../lib/storage.js';
import { makeStudyCards, nextCard, ts } from '../lib/textTools.js';
import { download } from '../lib/transcript.js';

// Study cards: every answer is backed by an exact quote from the source.
// List view + practice view (Leitner boxes, saved per source).
export default function StudyCards({ storeKey, notesKey, text, segments, lang, onSeek, title = 'study-cards' }) {
  const [lineNotes, setLineNotes] = useState({});
  const [cards, setCards] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState('list');
  const [cur, setCur] = useState(-1);
  const [shown, setShown] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    let alive = true;
    setCards([]); setMode('list');
    if (storeKey) Storage.get(storeKey).then(c => { if (alive && Array.isArray(c)) setCards(c); });
    return () => { alive = false; };
  }, [storeKey]);

  useEffect(() => {
    let alive = true;
    setLineNotes({});
    if (notesKey) Storage.get(notesKey).then(n => { if (alive && n && typeof n === 'object') setLineNotes(n); });
    return () => { alive = false; };
  }, [notesKey]);

  const save = (c) => { setCards(c); if (storeKey) Storage.set(storeKey, c); };

  // Your own line notes become cards: the note is the cue, the line is the answer.
  const noteCards = Object.entries(lineNotes).map(([k, note]) => {
    const t = Number(k);
    const seg = (segments || []).reduce((best, s) => (Math.abs(s.start - t) < Math.abs((best?.start ?? Infinity) - t) ? s : best), null);
    return seg ? { q: note, a: seg.text, quote: seg.text, time: seg.start, box: 1, mine: true } : null;
  }).filter(Boolean).filter(nc => !cards.some(c => c.mine && c.time === nc.time && c.q === nc.q));
  const addNoteCards = () => save([...cards, ...noteCards]);

  const make = async () => {
    setBusy(true); setError(''); setNote('');
    try {
      const r = await makeStudyCards(text, { lang, segments });
      if (!r.cards.length) throw new Error('No card passed the quote check. Try again.');
      save(r.cards);
      if (r.asked > r.cards.length) setNote(`${r.asked - r.cards.length} card(s) were dropped: their answer was not found in the text.`);
    } catch (e) { setError(e.message || String(e)); }
    setBusy(false);
  };

  const startPractice = () => { setMode('practice'); setShown(false); setCur(nextCard(cards)); };
  const grade = (right) => {
    const next = cards.map((c, i) => i === cur ? { ...c, box: right ? Math.min(5, (c.box || 1) + 1) : 1 } : c);
    save(next);
    setShown(false);
    setCur(nextCard(next, cur));
  };
  const exportCsv = () => {
    const esc = (s) => `"${String(s).replace(/"/g, '""')}"`;
    download(fileName({ title }, 'cards', 'csv'), '﻿' + ['question,answer,quote,time', ...cards.map(c => [c.q, c.a, c.quote, ts(c.time)].map(esc).join(','))].join('\n'), 'text/csv');
  };

  const mastered = cards.filter(c => (c.box || 1) >= 4).length;
  const card = cards[cur];

  return (
    <div dir="auto">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button className="btn-primary" onClick={make} disabled={busy || !text}>
          <Icon name="sparkles" size={14} /> {busy ? 'Making cards…' : cards.length ? 'Make new cards' : 'Make study cards'}
        </button>
        {cards.length > 0 && <>
          {mode === 'list'
            ? <button className="btn-ghost" onClick={startPractice}><Icon name="play" size={14} /> Practice</button>
            : <button className="btn-ghost" onClick={() => setMode('list')}><Icon name="list" size={14} /> All cards</button>}
          <button className="btn-ghost" onClick={exportCsv}><Icon name="download" size={14} /> CSV</button>
          <span className="chip">{mastered}/{cards.length} known</span>
        </>}
        {noteCards.length > 0 && (
          <button className="btn-ghost" onClick={addNoteCards} title="Make a card from each note you wrote on a transcript line">
            <Icon name="edit" size={14} /> Add my {noteCards.length} note{noteCards.length > 1 ? 's' : ''} as cards
          </button>
        )}
      </div>
      {error && <div className="text-sm mb-3" style={{ color: 'var(--danger, #e57373)' }}>{error}</div>}
      {note && <div className="text-xs mb-3" style={{ color: 'var(--text-2)' }}>{note}</div>}
      {!cards.length && !busy && <p className="text-sm" style={{ color: 'var(--text-2)' }}>
        Review questions from the text. Each answer comes with the exact sentence it is taken from. Cards whose answer is not in the text are thrown away.
      </p>}

      {mode === 'list' && cards.map((c, i) => (
        <div key={i} className="sc-card">
          <div className="sc-q"><span className="sc-n">{i + 1}</span> {c.mine && <span className="chip mr-1">my note</span>}{c.q}</div>
          <details>
            <summary>Answer</summary>
            <div className="sc-a">{c.a}</div>
            <blockquote className="sc-quote">
              {c.time != null && onSeek && <button className="tf-ts" onClick={() => onSeek(c.time)}>{ts(c.time)}</button>}
              «{c.quote}»
            </blockquote>
          </details>
        </div>
      ))}

      {mode === 'practice' && card && (
        <div className="sc-practice">
          <div className="text-xs mb-2" style={{ color: 'var(--text-2)' }}>Box {card.box || 1} of 5</div>
          <div className="sc-q sc-big">{card.q}</div>
          {!shown
            ? <button className="btn-primary mt-4" onClick={() => setShown(true)}>Show answer</button>
            : <>
              <div className="sc-a sc-big">{card.a}</div>
              <blockquote className="sc-quote">
                {card.time != null && onSeek && <button className="tf-ts" onClick={() => onSeek(card.time)}>{ts(card.time)}</button>}
                «{card.quote}»
              </blockquote>
              <div className="flex gap-2 mt-3">
                <button className="btn-ghost" onClick={() => grade(false)}><Icon name="refresh" size={14} /> Again</button>
                <button className="btn-primary" onClick={() => grade(true)}><Icon name="check" size={14} /> I knew it</button>
              </div>
            </>}
        </div>
      )}
    </div>
  );
}
