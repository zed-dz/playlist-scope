import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import Sheet from './Sheet.jsx';
import { Viewer } from './Viewer.jsx';
import { friendly } from './Toast.jsx';
import { useEngine } from '../lib/engine.js';
import * as M from '../lib/masail.js';
import { masalaPage } from '../lib/masalaPage.js';

// تصوير المسائل: write a مسألة, get one page: the views, the evidence and the answers, the chains, the ترجيح.
const LIVE = ['waiting', 'working'];
const IDEAS = ['القصر في السفر', 'قراءة الفاتحة خلف الإمام', 'زكاة الحلي'];

function Work({ j, onStop, toast }) {
  if (j.status === 'error') return <p className="lpk-err" role="alert"><bdi>{j.text}</bdi>: <span>{friendly(j.error || '')}</span></p>;
  return <div className="msl-work"><p className="stx-busy" aria-live="polite"><span className="stx-spin" /> <span><b dir="auto" data-ui>{j.text}</b><small dir="auto" data-ui>{j.stage || '…'}</small></span></p>
    <button type="button" className="btn-ghost" onClick={() => onStop(j).catch(e => toast?.push(e.message, { type: 'error' }))}>Stop</button></div>;
}

export default function Masail({ toast }) {
  const engine = useEngine();
  const [s, setS] = useState({ items: null, jobs: [] });
  const [open, setOpen] = useState(false), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const [m, setM] = useState(null), [jump, setJump] = useState('');       // the page on the screen
  const [ask, setAsk] = useState('');                                    // the question box under the page
  const [del, setDel] = useState('');
  const waits = useRef(new Map());                                       // job -> what to do when it is ready
  useEffect(() => M.onMasail(setS), []);
  useEffect(() => { M.refresh().catch(() => {}); }, [engine.online, open]);
  const err = (e) => toast?.push(friendly(e.message), { type: 'error' });

  const show = async (id, at = '') => { try { const d = await M.getMasala(id); setJump(at); setM(d); } catch (e) { err(e); } };
  useEffect(() => {
    for (const j of s.jobs) {
      const w = waits.current.get(j.id); if (!w || LIVE.includes(j.status)) continue;
      waits.current.delete(j.id);
      if (j.status !== 'done' || !j.result) continue;
      if (w.mid) { if (now.current === w.mid) M.getMasala(w.mid).then(d => { setJump(d.asked.at(-1)?.id || ''); setM(d); }).catch(err); else toast?.push('Your answer is ready.', { type: 'success' }); }
      else if (now.current === null && openNow.current) show(j.result);
      else toast?.push('The مسألة is ready.', { type: 'success' });
    }
  }, [s.jobs]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = useRef(null); now.current = m?.id || null;
  const openNow = useRef(false); openNow.current = open;

  const make = async (t, mid = '') => {
    if (busy || !t.trim()) return false;
    setBusy(true);
    try { waits.current.set(await M.make(t, mid), { mid }); return true; } catch (e) { err(e); return false; } finally { setBusy(false); }
  };
  const page = useMemo(() => (m ? { id: `${m.id}:${m.asked.length}:${m.made}`, title: m.title, html: masalaPage(m), print: masalaPage(m, { print: true }), jump } : null), [m, jump]);
  const live = s.jobs.filter(j => LIVE.includes(j.status)), asking = m && live.find(j => j.mid === m.id);
  const failed = s.jobs.filter(j => j.status === 'error').slice(-2);
  const hear = (d) => {
    if (typeof d.fahmAsk === 'string' && m) make(d.fahmAsk.slice(0, 300), m.id);
    if (typeof d.fahmMasala === 'string') { const t = d.fahmMasala.slice(0, 300); setM(null); setOpen(true); make(t); }
  };

  return <>
    <button className="stx-tile msl-tile" type="button" onClick={() => setOpen(true)}><Icon name="layers" size={18} />
      <span><b>Study a question</b><small>{live.length ? 'Being made now…' : 'The views, the evidence and the answers, from the books'}</small></span></button>
    {open && <Sheet label="Study a question" title="Study a question" onClose={() => setOpen(false)}><div className="sx-card msl">
      <form onSubmit={async e => { e.preventDefault(); if (await make(text)) setText(''); }}>
        <label htmlFor="msl-q" className="sx-kind">Which question?</label>
        <input id="msl-q" className="input-base" dir="rtl" lang="ar" value={text} maxLength={300} onChange={e => setText(e.target.value)} placeholder="مثال: القصر في السفر" autoComplete="off" />
        <button className="btn-primary" type="submit" disabled={busy || text.trim().length < 3}>Lay it out</button>
      </form>
      {s.items?.length === 0 && !live.length && <div className="msl-ideas">{IDEAS.map(i => <button key={i} type="button" className="ask-b" dir="rtl" onClick={() => make(i)}>{i}</button>)}</div>}
      {live.map(j => <Work key={j.id} j={j} onStop={M.stop} toast={toast} />)}
      {live.some(j => !j.mid) && <p className="tgx-hint"><span>It reads about 90 books and checks every quote. This takes 5 to 10 minutes.</span> <span>{engine.online && !engine.health?.cloud ? 'You can close the app.' : 'Keep the app open.'}</span></p>}
      {!live.length && failed.map(j => <Work key={j.id} j={j} />)}
      {s.items?.length > 0 && <ul className="lrn-list msl-list">{s.items.map(r => <li key={r.id}>
        <button type="button" onClick={() => show(r.id)}><span className="sx-hit-x" dir="auto">{r.title}</span><span className="sx-hit-t">{r.views} views · {r.quotes} quotes · {r.scholars} scholars</span></button>
        <button type="button" className="stx-ic" aria-label="Delete" title="Delete" aria-expanded={del === r.id} onClick={() => setDel(d => (d === r.id ? '' : r.id))}><Icon name="trash" size={15} /></button>
        {del === r.id && <div className="stx-ask" role="group" aria-label="Delete this page"><p>Delete this page and its answers? This cannot be undone.</p>
          <div><button type="button" className="btn-ghost danger" onClick={() => { setDel(''); M.removeMasala(r.id).catch(err); }}>Delete</button><button type="button" className="btn-ghost" onClick={() => setDel('')}>Keep</button></div></div>}
      </li>)}</ul>}
    </div></Sheet>}
    {page && <Viewer key={page.id} row={page} onClose={() => { setM(null); M.refresh().catch(() => {}); }} onMessage={hear}
      foot={<form className="msl-ask" onSubmit={async e => { e.preventDefault(); if (await make(ask, m.id)) setAsk(''); }}>
        {asking ? <Work j={asking} onStop={M.stop} toast={toast} /> : <>
          <input className="input-base" dir="rtl" lang="ar" value={ask} maxLength={300} onChange={e => setAsk(e.target.value)} aria-label="Ask about this question" placeholder="اسأل: ما ترجيح الشيخ فركوس؟" autoComplete="off" />
          <button className="btn-primary" type="submit" disabled={busy || ask.trim().length < 3}>Ask</button></>}
      </form>} />}
  </>;
}
