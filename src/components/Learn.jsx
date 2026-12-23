import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { Empty } from './tabs/Study.jsx';
import { native, blobToB64 } from '../lib/native.js';
import { useEngine } from '../lib/engine.js';
import { onNotes } from '../lib/phoneJobs.js';
import { download } from '../lib/transcript.js';
import * as L from '../lib/learn.js';
import { lessonNames, arNum, isAr, fileName } from '../lib/names.js';
import { useViewer, canOpenHere, here, lessonRow } from './Viewer.jsx';

// Learn: what a student does once the notes are made. The same card on the PC, on the phone with the
// PC, and on the phone alone. Review · Test · Ask · Listen · Linked lessons · Saved lines · Exports.
// part "today": your lesson, your cards. part "tools": listen, linked lessons, exports.
export default function Learn({ toast, part = 'today', onGoTab, sig = '' }) {
  const engine = useEngine();
  const [docs, setDocs] = useState(L.peekDocs);
  const [prog, setProg] = useState(L.peekProgress);
  const [from, setFrom] = useState('');          // '' = every lesson, else a series name
  const [view, setView] = useState('');          // review | test | ask
  const [show, viewer] = useViewer(() => L.syncProgress().then(setProg));

  const load = useCallback(async () => {
    L.loadDocs({ cached: true }).then(d => d.length && setDocs(o => o || d));                      // yesterday's list at once, the new one when it comes
    L.loadProgress().then(p => setProg(o => o || p));
    await Promise.all([L.loadDocs({ fresh: true }).then(setDocs), L.syncProgress().then(setProg)]);   // each on its own: a slow list must not bring old progress back
  }, []);
  useEffect(() => { load().catch(() => { setDocs([]); setProg({ cards: {}, days: {}, marks: {}, missed: {}, places: {} }); }); }, [load, engine.online, sig]);
  useEffect(() => onNotes(() => { load().catch(() => {}); }), [load]);
  // A line saved on a study page in another tab shows up when you come back.
  useEffect(() => { const f = () => { if (!document.hidden) L.syncProgress().then(setProg); }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f); }, []);

  const series = useMemo(() => [...new Set((docs || []).map(d => d.series).filter(Boolean))].sort(), [docs]);
  const mine = useMemo(() => (docs || []).filter(d => !from || d.series === from), [docs, from]);
  const cards = useMemo(() => L.cardsOf(mine), [mine]);
  const plan = useMemo(() => (prog ? L.plan(cards, prog) : null), [cards, prog]);
  const open = useCallback((id, line, place) => {
    const d = (docs || []).find(x => x.id === id);
    if (d?.onPhone || (!engine.online && canOpenHere(id))) { show(lessonRow(d || { id, title: '' }, { line, place })); return; }
    if (engine.online && here()) { show(lessonRow(d || { id, title: '' }, { src: place ? `${L.openUrl(id)}#go` : L.openUrl(id, line) })); return; }
    if (engine.online) { window.open(place ? `${L.openUrl(id)}#go` : L.openUrl(id, line), '_blank', 'noopener'); return; }
    toast?.push('This lesson is on your PC. It opens when the PC is on.', { type: 'info' });
  }, [docs, engine.online, toast, show]);

  if (!docs || !plan) return docs === null ? <p className="tgx-hint">Getting your lessons…</p> : null;
  if (!docs.length) return part === 'today' ? <Empty onGoTab={onGoTab} /> : null;
  if (part === 'tools') return <section className="lrn" aria-label="Study tools">
    <Listen engine={engine.online} docs={docs} toast={toast} />
    <Linked docs={docs} open={open} />
    <Exports docs={docs} cards={cards} toast={toast} />
    {viewer}
  </section>;
  const done = prog.days[L.today()] || 0, days = L.streak(prog.days);
  const next = Math.min(L.SESSION, plan.queue.length);

  return <section className="lrn" aria-label="Today">
    <Continue docs={docs} prog={prog} open={open} />
    <div className="lrn-top">
      <h3 className="stx-sub">Review</h3>
      <span className="lrn-day">{done ? `${done} reviewed today` : 'Nothing reviewed today'}{days > 1 ? ` · ${days} days in a row` : ''}</span>
    </div>
    {series.length > 0 && <label className="lrn-from"><span className="sr-only">Lessons to learn from</span>
      <select value={from} onChange={e => setFrom(e.target.value)}>
        <option value="">All lessons ({docs.length})</option>
        {series.map(s => <option key={s} value={s}>{s} ({docs.filter(d => d.series === s).length})</option>)}
      </select></label>}
    <button className="lrn-main" type="button" onClick={() => setView('review')} disabled={!plan.queue.length}>
      <Icon name="cards" size={20} />
      <span><b>{next ? `Review ${next} card${next === 1 ? '' : 's'}` : 'All reviewed'}</b>
        <small>{plan.due.length ? `${plan.due.length} due today · ` : ''}{plan.fresh.length} new · {plan.known} of {plan.total} well known</small></span>
    </button>
    <div className="lrn-two">
      <button className="stx-tile" type="button" onClick={() => setView('test')}><Icon name="target" size={18} /><span><b>Practice test</b><small>10 questions, or only your mistakes</small></span></button>
      <button className="stx-tile" type="button" onClick={() => setView('ask')}><Icon name="message" size={18} /><span><b>Ask your notes</b><small>Each answer shows its line</small></span></button>
    </div>
    <Saved marks={prog.marks} open={open} onRemove={async (k, m) => setProg(await L.saveProgress({ marks: { [k]: { ...m, at: Date.now(), off: true } } }))} />
    <Reminder toast={toast} />
    {view === 'review' && <Review queue={plan.queue} prog={prog} setProg={setProg} open={open} onClose={() => setView('')} />}
    {view === 'test' && <Test docs={mine} all={docs} prog={prog} setProg={setProg} open={open} onClose={() => setView('')} />}
    {view === 'ask' && <Ask ids={from ? new Set(mine.map(d => d.id)) : null} from={from} open={open} onClose={() => setView('')} />}
    {viewer}
  </section>;
}

// ------------------------------------------------------------ your lesson
const PARTS = { sum: 'Summary', map: 'Map', rul: 'Rulings', ev: 'Evidence', res: 'Research', matn: 'Full text', rev: 'Review' };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function Continue({ docs, prog, open }) {
  const w = useMemo(() => L.whereToGo(docs, prog), [docs, prog]);
  const names = useMemo(() => lessonNames(docs), [docs]);
  if (!w.now) return null;
  const d = w.now, p = w.place, name = names.get(d.id) || d.title;
  const num = (x) => (x.lesson ? (isAr(x.series) ? `الدرس ${arNum(x.lesson)}` : `Lesson ${x.lesson}`) : '');
  const where = p && [PARTS[p.part], p.part === 'matn' && p.line ? `line ${p.line}` : '', p.sec ? clock(p.sec) : ''].filter(Boolean);
  return <div className="go">
    <button type="button" className="go-now" onClick={() => open(d.id, null, p)}>
      {d.series && <span className="go-s" dir="auto">{d.series}{d.lesson ? ` · ${num(d)}` : ''}</span>}
      <b className="go-t" dir="auto">{name}</b>
      {p?.pct > 0.02 && <span className="tgx-meter" aria-hidden><i style={{ width: `${Math.round(p.pct * 100)}%` }} /></span>}
      <span className="go-a"><Icon name="play" size={15} /> <span>{p ? 'Continue' : 'Start'}</span>{where?.length > 0 && <small>{where.map((x, i) => <span key={i}>{x}</span>)}</small>}</span>
    </button>
    {w.next && <button type="button" className="go-next" onClick={() => open(w.next.id, null, prog.places?.[w.next.id])}><small>Next</small><span dir="auto">{num(w.next)}{names.get(w.next.id) !== num(w.next) ? ` · ${names.get(w.next.id)}` : ''}</span></button>}
  </div>;
}

// ------------------------------------------------------------ reminder (phone app)
function Reminder({ toast }) {
  const [at, setAt] = useState(() => native.reminder());      // '' or 'HH:MM'
  if (!native.canRemind) return null;
  const set = (v) => { const ok = native.setReminder(v); setAt(native.reminder()); if (v && !ok) toast?.push('Allow notifications for Fahm in the phone settings.', { type: 'error' }); };
  return <div className="remind"><Icon name="bell" size={17} />
    <label htmlFor="rem"><b>Remind me every day</b><small>Only when you did not review yet</small></label>
    {at && <input type="time" value={at} onChange={e => e.target.value && set(e.target.value)} aria-label="Time" />}
    <input id="rem" type="checkbox" role="switch" className="sw" checked={!!at} onChange={e => set(e.target.checked ? '19:00' : '')} /></div>;
}

function Sheet({ title, onClose, label, children }) {
  const box = useRef(null), last = useRef(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    last.current = document.activeElement;
    const k = (e) => { if (e.key === 'Escape') close.current(); };
    window.addEventListener('keydown', k); document.body.style.overflow = 'hidden';
    if (!box.current?.contains(document.activeElement)) box.current?.querySelector('button')?.focus();
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; last.current?.focus?.(); };
  }, []);
  return <div className="stx-viewer sx-rev" role="dialog" aria-modal="true" aria-label={label} ref={box}>
    <div className="stx-viewer-bar">
      <button className="btn-ghost" type="button" onClick={onClose}><Icon name="x" size={14} /> Close</button>
      <span className="stx-viewer-t" dir="auto" data-ui>{title}</span><span />
    </div>
    {children}
  </div>;
}

// ------------------------------------------------------------ review
const KIND = { term: 'What does it mean?', question: 'Question', verse: 'Complete the verse' };
function Review({ queue: all, prog, setProg, open, onClose }) {
  const [rest, setRest] = useState(all);                       // cards after this session
  const [queue, setQueue] = useState(() => all.slice(0, L.SESSION));
  const [shown, setShown] = useState(false);
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState(false);
  const c = queue[0];
  const iv = useMemo(() => (c && shown ? L.previewIntervals(prog, c.id) : {}), [c, shown, prog]);
  const more = () => { const r = rest.slice(L.SESSION); setRest(r); setQueue(r.slice(0, L.SESSION)); setN(0); };
  const rate = async (r) => {
    if (busy) return;
    setBusy(true);
    try {
      const out = await L.grade(c.id, r);
      setProg(out.prog); setShown(false); setN(x => x + 1);
      const soon = new Date(out.card.due) - Date.now() < 10 * 60000;   // "Again" comes back in this session
      setQueue(q => (soon ? [...q.slice(1), q[0]] : q.slice(1)));
    } finally { setBusy(false); }
  };
  useEffect(() => {
    const k = (e) => {
      if (e.target.closest?.('button') && (e.key === ' ' || e.key === 'Enter')) return;
      if (!shown && (e.key === ' ' || e.key === 'Enter') && c) { e.preventDefault(); setShown(true); }
      else if (shown && /^[1-4]$/.test(e.key)) rate(L.GRADES[e.key - 1].r);
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  });
  return <Sheet label="Review cards" title={c ? `${queue.length} left` : 'Review'} onClose={onClose}>
    {!c ? <div className="sx-card sx-end"><b>{n} answers. Done for now.</b><p>Each card comes back on the day you are about to forget it.</p>
        {rest.length > L.SESSION && <button className="btn-primary" type="button" onClick={more}>Review {Math.min(L.SESSION, rest.length - L.SESSION)} more</button>}
        <button className="btn-ghost" type="button" onClick={onClose}>Close</button></div>
      : <div className="sx-card">
        <span className="sx-kind">{KIND[c.kind]}</span>
        <p className={`sx-front ${c.kind === 'verse' ? 'lrn-q' : ''}`} dir="auto">{c.front}{c.kind === 'verse' && ' …'}</p>
        <small className="lrn-src" dir="auto">{c.kind === 'verse' ? c.ref : c.title}</small>
        {shown && <div aria-live="polite" className="lrn-ans">
          {c.back && <p className={c.kind === 'verse' ? 'lrn-q' : 'sx-back'} dir="auto">{c.back}</p>}
          {c.said && <blockquote className="lrn-said" dir="auto"><small data-ui>{c.back ? 'Said in the lesson' : 'The answer is in these words'}</small>{c.said}</blockquote>}
          <button className="btn-ghost sx-src" type="button" onClick={() => open(c.noteId, c.at)}><Icon name="book" size={14} /> Open the lesson{c.at ? ` at line ${c.at}` : ''}</button>
        </div>}
        <div className="sx-grades">
          {!shown ? <button className="btn-primary sx-show" type="button" autoFocus onClick={() => setShown(true)}>Show answer</button>
            : L.GRADES.map(g => <button key={g.r} type="button" disabled={busy} className={`sx-g sx-g${g.r}`} onClick={() => rate(g.r)}><b>{g.label}</b><small>{iv[g.r]}</small></button>)}
        </div>
      </div>}
  </Sheet>;
}

// ------------------------------------------------------------ practice test
function Test({ docs, all, prog, setProg, open, onClose }) {
  const pool = useMemo(() => L.questionsFor(docs, { all }), [docs, all]);
  const wrong = pool.filter(q => prog.missed[q.id] && !prog.missed[q.id].off);
  const [t, setT] = useState(undefined);
  useEffect(() => { L.savedTest().then(s => setT(s?.qs?.length && s.i < s.qs.length ? { ...s, ask: true } : null)); }, []);
  const put = (x) => { setT(x); L.keepTest(x && x.i < x.qs.length ? x : null); };
  const start = (qs, n) => put(L.newTest(qs, n));
  if (t === undefined) return null;
  if (!t || t.ask) return <Sheet label="Practice test" title="Practice test" onClose={onClose}><div className="sx-card lrn-menu">
    {!pool.length ? <p className="tgx-hint">There are not enough terms and verses in these lessons for a test yet.</p> : <>
      {t?.ask && <button className="lrn-main" type="button" onClick={() => put({ ...t, ask: false })}><Icon name="play" size={18} /><span><b>Go on with your test</b><small>Question {t.i + 1} of {t.qs.length}</small></span></button>}
      <button className={t?.ask ? 'stx-tile' : 'lrn-main'} type="button" onClick={() => start(pool, 10)}><Icon name="target" size={18} /><span><b>New test, 10 questions</b><small>Terms and verses from {docs.length} lesson{docs.length === 1 ? '' : 's'}</small></span></button>
      <button className="stx-tile" type="button" onClick={() => start(pool, pool.length)}><Icon name="list" size={18} /><span><b>All {pool.length} questions</b><small>You can stop and go on later</small></span></button>
      <button className="stx-tile" type="button" disabled={!wrong.length} onClick={() => start(wrong, wrong.length)}><Icon name="refresh" size={18} /><span><b>Only my mistakes</b><small>{wrong.length ? `${wrong.length} to get right` : 'No mistakes waiting'}</small></span></button>
      <p className="tgx-hint">The questions are made from your notes, without AI. Rulings and hadith are not in the test, because a wrong choice there would show a wrong ruling.</p></>}
  </div></Sheet>;
  if (t.i >= t.qs.length) {
    const good = t.qs.filter(q => t.answers[q.id] === q.right).length, bad = t.qs.filter(q => t.answers[q.id] !== q.right);
    return <Sheet label="Practice test" title="Your result" onClose={onClose}><div className="sx-card">
      <p className="lrn-score"><b className="num">{good}</b> of {t.qs.length} right</p>
      {bad.length > 0 && <ul className="lrn-bad">{bad.map(q => <li key={q.id}><p dir="auto" className={q.kind === 'surah' ? 'lrn-q sm' : ''}>{q.ask}</p>
        <span dir="auto"><Icon name="check" size={12} /> {q.ref || q.right}</span>
        <button className="btn-ghost" type="button" onClick={() => open(q.noteId, q.at)}>Open the lesson</button></li>)}</ul>}
      <div className="lrn-row">{bad.length > 0 && <button className="btn-primary" type="button" onClick={() => start(bad, bad.length)}>Try the {bad.length} again</button>}
        <button className={bad.length ? 'btn-ghost' : 'btn-primary'} type="button" onClick={() => put(null)}>New test</button></div>
    </div></Sheet>;
  }
  const q = t.qs[t.i], a = t.answers[q.id];
  const pick = async (x) => {
    if (a) return;
    put({ ...t, answers: { ...t.answers, [q.id]: x } });
    setProg(await L.answered(q, x === q.right));
  };
  return <Sheet label="Practice test" title={`Question ${t.i + 1} of ${t.qs.length}`} onClose={onClose}><div className="sx-card">
    <span className="tgx-meter" aria-hidden><i style={{ width: `${t.i / t.qs.length * 100}%` }} /></span>
    <span className="sx-kind">{q.kind === 'surah' ? 'Which surah is this verse from?' : 'Which word has this meaning?'}</span>
    <p className={`sx-front ${q.kind === 'surah' ? 'lrn-q' : ''}`} dir="auto">{q.ask}</p>
    <div className="lrn-ch" role="group" aria-label="Choices">
      {q.choices.map(x => <button key={x} type="button" dir="auto" aria-disabled={!!a} className={a ? (x === q.right ? 'ok' : x === a ? 'no' : '') : ''} onClick={() => pick(x)}>
        {x}{a && x === q.right && <Icon name="check" size={16} />}{a === x && x !== q.right && <Icon name="x" size={16} />}</button>)}
    </div>
    {a && <div className="lrn-next" aria-live="polite"><b>{a === q.right ? 'Right.' : 'Not this one.'}</b> <span dir="auto">{q.ref || (a !== q.right ? q.right : '')}</span>
      <button className="btn-primary" type="button" autoFocus onClick={() => put({ ...t, i: t.i + 1 })}>{t.i + 1 < t.qs.length ? 'Next' : 'See the result'}</button></div>}
  </div></Sheet>;
}

// ------------------------------------------------------------ ask
const WHY = { wait: 'Writing the answer. These are the lines it reads.', none: 'Your notes do not answer this. These lines are the closest.', offline: 'No internet, so there is no written answer. These lines match your question.', unsure: 'The AI gave an answer without a line behind it, so it is not shown. These lines match your question.', error: 'The AI did not answer. These lines match your question.', slow: 'The AI took too long. These lines match your question.' };
function Ask({ ids, from, open, onClose }) {
  const [q, setQ] = useState(''), [busy, setBusy] = useState(false), [r, setR] = useState(null);
  const go = async (e) => {
    e.preventDefault(); if (!q.trim() || busy) return;
    setBusy(true); setR(null);
    try { setR({ q: q.trim(), ...(await L.askNotes(q.trim(), { ids, onHits: hits => setR({ q, hits, parts: [], why: 'wait' }) })) }); }
    catch (x) { setR({ q, hits: [], parts: [], why: 'error', error: x.message }); }
    finally { setBusy(false); }
  };
  const used = r ? (r.parts.length ? [...new Set(r.parts.flatMap(p => p.cites))] : r.hits.map((_, i) => i + 1).slice(0, 8)) : [];
  return <Sheet label="Ask your notes" title={from || 'All lessons'} onClose={onClose}><div className="sx-card lrn-ask">
    <form onSubmit={go}><label htmlFor="lrn-ask" className="sx-kind">Your question</label>
      <textarea id="lrn-ask" className="input-base" dir="auto" rows={2} autoFocus value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) go(e); }} placeholder="What did the teacher say about…" />
      <button className="btn-primary" type="submit" disabled={!q.trim() || busy}>{busy ? 'Reading your notes…' : 'Ask'}</button></form>
    {r && <div aria-live="polite">
      {r.parts.length > 0 ? <div className="lrn-reply">{r.parts.map((p, i) => <p key={i} dir="auto">{p.text} {p.cites.map(n => <a key={n} href={`#src-${n}`} className="lrn-c" onClick={e => { e.preventDefault(); document.getElementById(`src-${n}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}>{n}</a>)}</p>)}
        <small>Written by AI from the lines below. Check the line before you rely on it.</small></div>
        : <p className="tgx-hint">{r.hits.length ? WHY[r.why] : 'Nothing in your notes matches this question.'}</p>}
      <ol className="lrn-srcs">{used.map(n => { const h = r.hits[n - 1]; return h && <li key={n} id={`src-${n}`}><button type="button" onClick={() => open(h.id, h.line)}>
        <span className="sx-hit-t" dir="auto">{n} · {h.title}{h.line ? <i data-ui> · line {h.line}</i> : null}{h.kind === 'said' ? null : <i data-ui> · from the notes</i>}</span><span className="sx-hit-x" dir="auto">{h.text}{r.parts.length && h.more ? ` ${h.more}` : ''}</span></button></li>; })}</ol>
    </div>}
  </div></Sheet>;
}

// ------------------------------------------------------------ listen
function Listen({ docs, toast, engine }) {
  const [on, setOn] = useState(null);         // {id, i, n, text}
  const [id, setId] = useState('');
  const [rate, setRate] = useState(1);
  const run = useRef(0), sound = useRef(null), ahead = useRef(new Map());
  const can = native.canSpeak || (typeof window !== 'undefined' && ('speechSynthesis' in window || engine) && !native.ok);
  const stop = useCallback(() => { run.current++; setOn(null); native.stopSpeak(); sound.current?.pause(); sound.current?.done?.(); try { window.speechSynthesis?.cancel(); } catch { /* none */ } }, []);
  useEffect(() => stop, [stop]);
  if (!can || !docs.length) return null;
  const doc = docs.find(d => d.id === id) || docs[0];
  const browserHas = (lang) => (window.speechSynthesis?.getVoices() || []).some(v => v.lang.toLowerCase().startsWith(lang));
  const fetchVoice = (text) => { const k = `${rate}|${text}`; if (!ahead.current.has(k)) { const p = L.voiceUrl(text, rate); p.catch(() => ahead.current.delete(k)); ahead.current.set(k, p); } return ahead.current.get(k); };
  // The engine's own Arabic voice; the next part is made while this one plays.
  const sayByEngine = async (text, next, me) => {
    const url = await fetchVoice(text);
    if (run.current !== me) return;
    ahead.current.delete(`${rate}|${text}`);   // this address dies after it played: "Back" makes a new one
    if (next) fetchVoice(next).catch(() => {});
    await new Promise((ok, no) => { const a = new Audio(url); a.done = ok; sound.current = a; a.onended = ok; a.onerror = () => no(new Error('The voice stopped.')); a.play().catch(e => (e.name === 'AbortError' ? ok() : no(e))); });
    URL.revokeObjectURL(url);
  };
  const say = (text, lang) => (native.canSpeak ? native.speak(text, lang, rate) : new Promise((ok, no) => {
    const v = speechSynthesis.getVoices().filter(x => x.lang.toLowerCase().startsWith(lang));
    if (!v.length && speechSynthesis.getVoices().length) { no(new Error(lang === 'ar' ? 'This computer has no Arabic voice. Add one in Windows Settings, Time & language, Speech.' : 'This computer has no voice for this language.')); return; }
    const u = new SpeechSynthesisUtterance(text); u.lang = lang === 'ar' ? 'ar-SA' : lang; u.rate = rate; if (v[0]) u.voice = v.find(x => /natural|online/i.test(x.name)) || v[0];
    u.onend = ok; u.onerror = (e) => (/interrupted|canceled/.test(e.error) ? ok() : no(new Error('The voice stopped.'))); speechSynthesis.speak(u);
  }));
  const play = async (at = 0) => {
    stop(); const me = run.current; const parts = L.script(doc);
    try { for (let i = at; i < parts.length; i++) { if (run.current !== me) return; setOn({ id: doc.id, i, n: parts.length, text: parts[i] }); const lang = doc.ui === 'en' ? 'en' : 'ar'; if (lang === 'ar' && engine && !native.canSpeak && !browserHas('ar')) await sayByEngine(parts[i], parts[i + 1], me); else await say(parts[i], lang); } }
    catch (e) { if (run.current === me) toast?.push(e.message, { type: 'error' }); }
    if (run.current === me) setOn(null);
  };
  // Opening this part makes the first words ready, so Listen starts at once.
  const useEngineVoice = engine && !native.canSpeak && doc.ui !== 'en' && !browserHas('ar');
  const ready = (d = doc) => { if (useEngineVoice) fetchVoice(L.script(d)[0]).catch(() => {}); };
  return <details className="stx-find" onToggle={e => { if (e.currentTarget.open) ready(); }}>
    <summary><Icon name="mic" size={15} /> <b>Listen to your notes</b><small>A voice reads the summary, points, terms and questions</small></summary>
    <label className="lrn-from"><span className="sr-only">Lesson</span><select dir="auto" value={doc.id} onChange={e => { stop(); setId(e.target.value); }}>{docs.map(d => <option key={d.id} value={d.id}>{d.lesson ? `${d.lesson}. ` : ''}{d.topic || d.title}</option>)}</select></label>
    <div className="lrn-row">
      {on ? <button className="btn-primary" type="button" onClick={stop}><Icon name="pause" size={14} /> Stop</button> : <button className="btn-primary" type="button" onClick={() => play()}><Icon name="play" size={14} /> Listen</button>}
      {on && <button className="btn-ghost" type="button" onClick={() => play(Math.max(0, on.i - 1))}>Back</button>}
      {on && <button className="btn-ghost" type="button" onClick={() => play(Math.min(on.n - 1, on.i + 1))}>Next</button>}
      <button className="btn-ghost" type="button" disabled={!!on} onClick={() => setRate(r => (r >= 1.5 ? 0.75 : r + 0.25))} aria-label={`Speed ${rate}`}>{rate}×</button>
    </div>
    {on && <p className="lrn-now" dir="auto"><small dir="ltr">{on.i + 1} / {on.n}</small> {on.text}</p>}
    <p className="tgx-hint">The voice does not read verses. For the recitation, open the lesson and hear the teacher.</p>
  </details>;
}

// ------------------------------------------------------------ saved lines
function Saved({ marks, open, onRemove }) {
  const list = Object.entries(marks || {}).filter(([, m]) => !m.off).sort((a, b) => b[1].at - a[1].at);
  return <details className="stx-find">
    <summary><Icon name="bookmark" size={15} /> <b>Saved lines{list.length ? ` (${list.length})` : ''}</b><small>Tap a line in a lesson, then Save</small></summary>
    {!list.length ? <p className="tgx-hint">Nothing saved yet. Open a lesson, tap a line of the full text, and press Save.</p>
      : <ul className="lrn-list">{list.map(([k, m]) => <li key={k}><button type="button" onClick={() => open(m.id, m.line)}><span className="sx-hit-t" dir="auto">{m.title} · line {m.line}</span><span className="sx-hit-x" dir="auto">{m.text}</span></button>
        <button type="button" className="stx-ic" aria-label="Remove this line" title="Remove" onClick={() => onRemove(k, m)}><Icon name="x" size={14} /></button></li>)}</ul>}
  </details>;
}

// ------------------------------------------------------------ linked lessons
function Linked({ docs, open }) {
  const [on, setOn] = useState(false), [n, setN] = useState(20);
  const all = useMemo(() => (on ? L.links(docs) : []), [on, docs]);
  if (docs.length < 2) return null;
  return <details className="stx-find" onToggle={e => setOn(e.currentTarget.open)}>
    <summary><Icon name="link" size={15} /> <b>Linked lessons</b><small>The same verse or term in more than one lesson</small></summary>
    {on && !all.length && <p className="tgx-hint">No verse or term is in two lessons yet.</p>}
    <ul className="lrn-links">{all.slice(0, n).map(x => <li key={x.key}><details><summary><span dir="auto">{x.label}</span><small>{x.in.length} lessons</small></summary>
      <ul>{x.in.map(d => <li key={d.id}><button type="button" dir="auto" onClick={() => open(d.id, d.line)}>{d.title}</button></li>)}</ul></details></li>)}</ul>
    {all.length > n && <button className="btn-ghost" type="button" onClick={() => setN(n + 40)}>Show more ({all.length - n})</button>}
  </details>;
}

// ------------------------------------------------------------ exports
function Exports({ docs, cards, toast }) {
  // the file says which lessons are in it, and the day
  const all = [...new Set(docs.map(d => d.series))], ar = docs.some(d => isAr(d.title));
  const row = { title: all.length === 1 && all[0] ? all[0] : ar ? `كل الدروس (${docs.length})` : `All lessons (${docs.length})` };
  const zipName = fileName(row, 'obsidian', '').concat(` ${L.today()}.zip`), ankiName = fileName(row, 'anki', '').concat(` ${L.today()}.txt`);
  const saveZip = async () => {
    const files = L.obsidianFiles(docs), blob = L.zip(files);
    if (native.ok && window.PSNative?.saveBase64) window.PSNative.saveBase64(zipName, 'application/zip', await blobToB64(blob));
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = zipName; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
    toast?.push(`${docs.length} lessons saved. Look in Downloads.`, { type: 'success' });
  };
  return <details className="stx-find">
    <summary><Icon name="download" size={15} /> <b>Take your notes out</b><small>Anki cards or an Obsidian vault</small></summary>
    <div className="lrn-row">
      <button className="btn-ghost" type="button" disabled={!cards.length} onClick={() => { download(ankiName, L.ankiText(cards)); toast?.push(`${cards.length} cards saved in Downloads. In Anki: File, Import.`, { type: 'success' }); }}><Icon name="cards" size={14} /> Anki · {cards.length} cards</button>
      <button className="btn-ghost" type="button" onClick={saveZip}><Icon name="folder" size={14} /> Obsidian · {docs.length} lessons</button>
    </div>
  </details>;
}
