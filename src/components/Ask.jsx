import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import Sheet from './Sheet.jsx';
import * as A from '../lib/ask.js';
import * as L from '../lib/learn.js';
import { isAr } from '../lib/names.js';

// Ask: a question to one lesson or to many. Each sentence shows its line, the answers stay,
// and the same box keeps a note of your own.
const WHY = { none: 'Your notes do not answer this. These lines are the closest.', offline: 'No internet, so there is no written answer. These lines match your question.', unsure: 'The AI gave an answer without a line behind it, so it is not shown. These lines match your question.', error: 'The AI did not answer. Try again in a minute.', slow: 'The AI took too long. Try again.' };
// Ready questions for one lesson: [what the button says, what is asked]
const READY = {
  ar: [['اشرحه لي ببساطة', 'اشرح لي هذا الدرس شرحا مبسطا لطالب مبتدئ: ما موضوعه، ثم كل مسألة فيه بجمل قصيرة سهلة.'],
    ['الأقوال ومن قال بها', 'ما المسائل التي ذكر فيها خلاف بين أهل العلم؟ اجعل كل مسألة عنوانا، وتحته كل قول ومن قال به ودليله، وما رجحه المدرس إن رجح.'],
    ['أمثلة المدرس', 'ما الأمثلة والصور التي ضربها المدرس لتوضيح المسائل؟ اذكر كل مثال والمسألة التي يوضحها.'],
    ['أسئلة للتفكر', 'ما الأسئلة التي تجعلني أفكر في هذا الدرس وأطبقه؟ اكتب من خمسة إلى ثمانية أسئلة، كل سؤال مبني على كلام في الدرس.']],
  en: [['Explain it simply', 'Explain this lesson to a beginner: what it is about, then each matter in short, easy sentences.'],
    ['Views and who holds them', 'Which matters have more than one view? Give each matter a heading. Under it write each view, who holds it, its evidence, and which one the teacher prefers if he says so.'],
    ['The teacher’s examples', 'Which examples does the teacher give? Write each example and the matter it explains.'],
    ['Questions to think about', 'Which questions make me think about this lesson and use it? Write five to eight questions, each one built on something said in the lesson.']],
};
const first = (s) => { const t = s.split('\n')[0].trim(); return t.length > 70 ? `${t.slice(0, 70).replace(/\s+\S*$/, '')} …` : t; };
const copy = (text, toast) => navigator.clipboard.writeText(text).then(() => toast?.push('Copied', { type: 'success' }), () => toast?.push('Could not copy', { type: 'error' }));

function Turn({ t, open, k }) {
  const jump = (n) => document.getElementById(`src-${k}-${n}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const lines = <ol className="lrn-srcs">{t.srcs.map((h, i) => <li key={i} id={`src-${k}-${i + 1}`}><button type="button" onClick={() => open(h.id, h.line)}>
    <span className="sx-hit-t" dir="auto">{i + 1} · {h.title}{h.line ? <i data-ui> · line {h.line}</i> : null}{h.kind === 'said' ? null : <i data-ui> · from the notes</i>}</span><span className="sx-hit-x" dir="auto">{h.text}</span></button></li>)}</ol>;
  return <article className="ask-t">
    <h4 dir="auto">{t.name || t.q}</h4>
    {t.parts.length > 0 ? <><div className="lrn-reply">{t.parts.map((p, i) => (p.head ? <h5 key={i} dir="auto">{p.head}</h5>
      : <p key={i} dir="auto">{p.text} {p.cites.map(n => <button key={n} type="button" className="lrn-c" aria-label={`Source ${n}`} onClick={() => { const d = document.getElementById(`more-${k}`); if (d) d.open = true; jump(n); }}>{n}</button>)}</p>))}
      <small>Written by AI from the lines below. Check the line before you rely on it.</small></div>
      <details className="ask-src" id={`more-${k}`}><summary>{t.srcs.length} lines behind this answer</summary>{lines}</details></>
      : <><p className="tgx-hint">{t.srcs.length || /error|slow/.test(t.why) ? WHY[t.why] : 'Nothing in your notes matches this question.'}</p>{lines}</>}
  </article>;
}

/** docs: the lessons to pick from. ids: picked at the start (null = all). one: {id, title}: only this lesson. */
export default function Ask({ docs = [], ids: start = null, one = null, open, toast, onClose }) {
  const [prog, setProg] = useState(L.peekProgress);
  const [ids, setIds] = useState(start);
  const [chat, setChat] = useState(null);              // {id, title, one, ids, turns}
  const [q, setQ] = useState(''), [busy, setBusy] = useState(''), [asked, setAsked] = useState('');
  const stop = useRef(null), end = useRef(null), live = useRef(true);
  useEffect(() => { live.current = true; L.loadProgress().then(setProg); return () => { live.current = false; }; }, []);
  const lesson = one || (ids?.length === 1 ? docs.find(d => d.id === ids[0]) : null);
  const mine = useMemo(() => (ids ? docs.filter(d => ids.includes(d.id)) : docs), [ids, docs]);
  const ar = isAr(lesson ? lesson.title : mine[0]?.title) || (!lesson && mine.some(d => d.ui !== 'en'));
  const series = [...new Set(mine.map(d => d.series))];
  const label = lesson ? lesson.topic || lesson.title : !ids ? 'All lessons' : series.length === 1 && series[0] ? series[0] : `${ids.length} lessons`;
  const chats = A.kept(prog, 'chat').filter(([, c]) => !one || c.one?.id === one.id), buttons = A.kept(prog, 'btn');

  const send = async (text, name) => {
    const say = text.trim(); if (!say || busy) return;
    const c = chat || { id: A.newId(), title: name || first(say), one: lesson ? { id: lesson.id, title: lesson.topic || lesson.title } : null, ids: lesson ? null : ids, turns: [] };
    setBusy('Searching your notes…'); setAsked(name || say); setQ('');
    setTimeout(() => end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 50);
    stop.current = new AbortController();
    try {
      const t = await A.ask(say, { one: c.one, ids: c.ids, ar, turns: c.turns, step: (s) => live.current && setBusy(s), signal: stop.current.signal });
      const { error, ...turn } = { ...t, ...(name ? { name } : {}) };
      const next = { ...c, turns: [...c.turns, turn] };
      // An answer is kept even when you closed the window while the AI was writing.
      if (turn.parts.length) { const p = await A.addTurn(c, turn); if (live.current) { if (p) setProg(p); } else if (p) toast?.push('Your answer is ready. It is under Saved.', { type: 'success' }); }
      if (error && live.current) { console.info('[ask]', error); if (!name) setQ(say); }
      if (live.current) { setChat(next); setTimeout(() => document.querySelector('.ask-t:last-of-type')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); }
    } catch (e) { if (live.current) { if (!name) setQ(say); if (!stop.current.signal.aborted) toast?.push(e.message, { type: 'error' }); } }
    finally { if (live.current) { setBusy(''); setAsked(''); } }
  };
  const note = async () => {
    setProg(await A.keep(A.newId(), { kind: 'note', title: first(q), text: q.trim(), one: lesson ? { id: lesson.id, title: lesson.topic || lesson.title } : null }));
    setQ(''); toast?.push('Your note is saved. It is under Saved.', { type: 'success' });
  };
  const last = chat?.turns.at(-1);
  const isButton = last && (buttons.some(([, b]) => b.text === last.q) || Object.values(READY).flat().some(r => r[1] === last.q));
  return <Sheet label="Ask your notes" title={label} onClose={onClose}><div className="sx-card lrn-ask">
    {!one && !chat && !busy && docs.length > 1 && <Pick docs={docs} ids={ids} setIds={setIds} label={label} />}
    {chat?.turns.map((t, i) => <Turn key={i} t={t} k={i} open={open} />)}
    {busy && <article className="ask-t"><h4 dir="auto">{asked}</h4><p className="stx-busy" aria-live="polite"><span className="stx-spin" /> <span>{busy}</span></p>
      <button className="btn-ghost" type="button" onClick={() => stop.current?.abort()}>Stop</button></article>}
    {!busy && last?.parts.length > 0 && <div className="lrn-row">
      <button className="btn-ghost" type="button" onClick={() => copy(L.turnText(last), toast)}><Icon name="copy" size={14} /> Copy</button>
      {!isButton && <button className="btn-ghost" type="button" onClick={async () => { setProg(await A.keep(A.newId(), { kind: 'btn', title: first(last.q), text: last.q })); toast?.push('Saved as a button. Use it on any lesson.', { type: 'success' }); }}><Icon name="plus" size={14} /> Keep as a button</button>}
      <button className="btn-ghost" type="button" onClick={() => setChat(null)}>New question</button>
    </div>}
    {!busy && <form onSubmit={e => { e.preventDefault(); send(q); }}><label htmlFor="lrn-ask" className="sx-kind">{chat ? 'Ask more about this' : 'Your question'}</label>
      <textarea id="lrn-ask" className="input-base" dir="auto" rows={2} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(q); } }} placeholder="What did the teacher say about…" />
      <div className="ask-go"><button className="btn-primary" type="submit" disabled={!q.trim()}>Ask</button>
        <button className="btn-ghost" type="button" disabled={!q.trim()} onClick={note}>Save as my note</button></div></form>}
    {!busy && !chat && (lesson || buttons.length > 0) && <div className="ask-r"><span className="sx-kind">Ready questions</span>
      {lesson && READY[ar ? 'ar' : 'en'].map(([t, p]) => <button key={t} type="button" className="ask-b" dir="auto" onClick={() => send(p, t)}><Icon name="sparkles" size={15} /> {t}</button>)}
      {buttons.map(([id, b]) => <span key={id} className="ask-own"><button type="button" className="ask-b" dir="auto" onClick={() => send(b.text, b.title === b.text ? '' : b.title)}><Icon name="bookmark" size={15} /> {b.title}</button>
        <button type="button" className="stx-ic" aria-label="Remove this button" title="Remove" onClick={async () => setProg(await A.drop(id))}><Icon name="x" size={14} /></button></span>)}
    </div>}
    {!busy && !chat && chats.length > 0 && <details className="ask-old" open={!!one}><summary>Earlier answers ({chats.length})</summary>
      <ul className="lrn-list">{chats.map(([id, c]) => <li key={id}><button type="button" onClick={() => setChat({ ...c, id })}><span className="sx-hit-x" dir="auto">{c.title}</span></button>
        <button type="button" className="stx-ic" aria-label="Delete this answer" title="Delete" onClick={async () => setProg(await A.drop(id))}><Icon name="trash" size={15} /></button></li>)}</ul></details>}
    <span ref={end} />
  </div></Sheet>;
}

// Which lessons to ask: all, a series, or single ones.
function Pick({ docs, ids, setIds, label }) {
  const groups = useMemo(() => { const g = new Map(); for (const d of docs) { const k = d.series || ''; if (!g.has(k)) g.set(k, []); g.get(k).push(d); } for (const l of g.values()) l.sort((a, b) => (a.lesson || 1e9) - (b.lesson || 1e9)); return [...g]; }, [docs]);
  const on = new Set(ids || docs.map(d => d.id));
  const set = (list, v) => { const n = new Set(ids || (v ? [] : docs.map(d => d.id))); list.forEach(d => (v ? n.add(d.id) : n.delete(d.id))); setIds(n.size === docs.length || !n.size ? null : [...n]); };
  return <details className="ask-pick"><summary><span className="sx-kind">Ask</span> <b dir="auto" data-ui>{label}</b></summary>
    <button className="btn-ghost" type="button" disabled={!ids} onClick={() => setIds(null)}>All lessons</button>
    {groups.map(([s, list]) => { const all = ids && list.every(d => on.has(d.id)); return <details key={s} className="ask-g"><summary><input type="checkbox" checked={!!all} aria-label={s || 'Other lessons'} onClick={e => e.stopPropagation()} onChange={e => set(list, e.target.checked)} /> <span dir="auto" {...(s ? {} : { 'data-ui': true })}>{s || 'Other lessons'}</span><small>{list.length}</small></summary>
      {list.map(d => <label key={d.id}><input type="checkbox" checked={!!ids && on.has(d.id)} onChange={e => set([d], e.target.checked)} /> <span dir="auto">{d.lesson ? `${d.lesson}. ` : ''}{d.topic || d.title}</span></label>)}</details>; })}
  </details>;
}

// ------------------------------------------------------------ saved: notes, answers, lines
export function Saved({ prog, setProg, docs, open, toast }) {
  const lines = Object.entries(prog.marks || {}).filter(([, m]) => !m.off).sort((a, b) => b[1].at - a[1].at);
  const notes = A.kept(prog, 'note'), chats = A.kept(prog, 'chat'), n = lines.length + notes.length + chats.length;
  const [at, setAt] = useState(null);                  // the note or answer that is open
  const del = async (id) => { setAt(null); setProg(await A.drop(id)); };
  const row = (id, a, kind) => <li key={id}><button type="button" onClick={() => setAt({ id, ...a })}><span className="sx-hit-t" dir="auto"><i data-ui>{kind}</i>{a.one ? ` · ${a.one.title}` : ''}</span><span className="sx-hit-x" dir="auto">{a.title}</span></button>
    <button type="button" className="stx-ic" aria-label="Delete" title="Delete" onClick={() => del(id)}><Icon name="trash" size={15} /></button></li>;
  return <details className="stx-find">
    <summary><Icon name="bookmark" size={15} /> <b>Saved{n ? ` (${n})` : ''}</b><small>Your notes, answers and lines</small></summary>
    <button className="btn-ghost" type="button" onClick={() => setAt({ id: A.newId(), kind: 'note', text: '', fresh: true })}><Icon name="edit" size={14} /> Write a note</button>
    {!n && <p className="tgx-hint">Nothing saved yet. Ask your notes, or tap a line in a lesson and press Save.</p>}
    <ul className="lrn-list">
      {notes.map(([id, a]) => row(id, a, 'My note'))}{chats.map(([id, a]) => row(id, a, 'Answer'))}
      {lines.map(([k, m]) => <li key={k}><button type="button" onClick={() => open(m.id, m.line)}><span className="sx-hit-t" dir="auto">{m.title} · line {m.line}</span><span className="sx-hit-x" dir="auto">{m.text}</span></button>
        <button type="button" className="stx-ic" aria-label="Remove this line" title="Remove" onClick={async () => setProg(await L.saveProgress({ marks: { [k]: { ...m, at: Date.now(), off: true } } }))}><Icon name="x" size={14} /></button></li>)}
    </ul>
    {at?.kind === 'chat' && <Sheet label="Answer" title={at.one?.title || at.title} onClose={() => setAt(null)}><div className="sx-card lrn-ask">
      {at.turns.map((t, i) => <Turn key={i} t={t} k={i} open={open} />)}
      <div className="lrn-row"><button className="btn-ghost" type="button" onClick={() => copy(at.turns.map(L.turnText).join('\n\n'), toast)}><Icon name="copy" size={14} /> Copy</button>
        <button className="btn-ghost" type="button" onClick={() => del(at.id)}><Icon name="trash" size={14} /> Delete</button></div></div></Sheet>}
    {at?.kind === 'note' && <Note at={at} docs={docs} open={open} onClose={() => setAt(null)} onDelete={() => del(at.id)} onSave={async (text) => { setProg(await A.keep(at.id, { kind: 'note', title: first(text), text, one: at.one || null })); setAt(null); }} />}
  </details>;
}

function Note({ at, open, onClose, onSave, onDelete }) {
  const [text, setText] = useState(at.text);
  const done = () => (text.trim() && text !== at.text ? onSave(text.trim()) : onClose());      // closing never loses words
  return <Sheet label="My note" title={at.one?.title || 'My note'} onClose={done}><div className="sx-card lrn-ask">
    <textarea className="input-base ask-note" dir="auto" autoFocus={!!at.fresh} value={text} onChange={e => setText(e.target.value)} aria-label="My note" placeholder="Write here…" />
    <div className="lrn-row"><button className="btn-primary" type="button" disabled={!text.trim()} onClick={done}>Save</button>
      {at.one && <button className="btn-ghost" type="button" onClick={() => open(at.one.id)}><Icon name="book" size={14} /> Open the lesson</button>}
      {!at.fresh && <button className="btn-ghost" type="button" onClick={onDelete}><Icon name="trash" size={14} /> Delete</button>}</div>
  </div></Sheet>;
}
