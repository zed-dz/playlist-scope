import { useCallback, useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { friendly } from './Toast.jsx';
import { storageApi, saveSettings, useEngine } from '../lib/engine.js';
import { native } from '../lib/native.js';
import { fmtSize } from '../lib/size.js';
import { soundIsSafe } from '../lib/keepNotes.js';

// Models that stay asleep because the app takes another one that is on this phone (the order of Engines.kt).
const SLEEPS = { 'llm-gemma4-e2b': ['llm-qwen3-0.6b'], 'stt-whisper-small': ['stt-whisper-turbo'], 'stt-whisper-base': ['stt-whisper-turbo', 'stt-whisper-small'] };

/** What uses space, on this phone and on the PC, and one button that takes only what is not needed. */
export default function Storage({ toast }) {
  const engine = useEngine();
  const [open, setOpen] = useState(false);
  return <details className="stx-find" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="drive" size={15} /> <b>Storage</b><small>What uses space, and a clean-up of what you do not need</small></summary>
    {open && <>
      <Phone toast={toast} />
      {engine.online && !engine.health?.cloud && <Pc toast={toast} />}
      {!native.ok && !engine.online && <p className="tgx-hint">Turn on your PC to see its storage.</p>}
    </>}
  </details>;
}

const Row = ({ label, why, bytes, free, on, onPick }) => <li>
  <label className={onPick ? 'pick' : ''}>
    {onPick ? <input type="checkbox" checked={on} onChange={e => onPick(e.target.checked)} /> : <i aria-hidden />}
    <span><b>{label}</b>{why && <small>{why}</small>}</span>
    <span className="num">{fmtSize(bytes)}{onPick && free < bytes && <small>{fmtSize(free)} can go</small>}</span>
  </label>
</li>;

function Pc({ toast }) {
  const [s, setS] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const [on, setOn] = useState({ cache: true, left: true });
  useEffect(() => { storageApi.get().then(setS).catch(e => setErr(/404|not found/i.test(e.message) ? 'The PC program is older than this page. Start it again.' : friendly(e.message))); }, []);
  if (err) return <p className="tgx-hint">{err}</p>;
  if (!s) return <p className="tgx-hint">Looking…</p>;
  const rows = s.rows.filter(r => r.bytes > 0), picked = rows.filter(r => r.free > 0 && on[r.key]), free = picked.reduce((n, r) => n + r.free, 0);
  const clean = async () => {
    setBusy(true);
    try {
      const r = await storageApi.clean(picked.map(p => p.key)); setS(r);
      if (r.freed || r.kept || r.moved || !r.error) toast?.push(`${fmtSize(r.freed)} freed on the PC.${r.kept ? ` ${r.kept} sound files stay: Telegram did not confirm them.` : ''}${r.moved ? ` ${r.moved} texts moved to the 30-day folder.` : ''}`, { type: 'success' });
      if (r.error) toast?.push(r.error, { type: 'info' });
    } catch (e) { toast?.push(friendly(e.message), { type: 'error' }); }
    setBusy(false);
  };
  const auto = async () => { const v = !s.auto; setS({ ...s, auto: v }); try { await saveSettings({ storage_auto: v }); } catch (e) { setS({ ...s, auto: !v }); toast?.push(friendly(e.message), { type: 'error' }); } };
  return <section className="sto">
    <h3>On the PC <span className="num">{fmtSize(rows.reduce((n, r) => n + r.bytes, 0))}</span></h3>
    <ul>{rows.map(r => <Row key={r.key} {...r} on={!!on[r.key]} onPick={r.free > 0 ? (v) => setOn(o => ({ ...o, [r.key]: v })) : null} />)}</ul>
    {rows.some(r => r.free > 0) && <button type="button" className="btn-primary" disabled={busy || !free} onClick={clean}>{busy ? 'Cleaning…' : <><Icon name="trash" size={14} /> Free up {free > 0 && <span className="num">{fmtSize(free)}</span>}</>}</button>}
    <label className="sto-auto"><input type="checkbox" checked={s.auto} onChange={auto} /><span><b>Clean by itself, once a day</b>
      <small>It takes leftovers, and lesson sound you did not play for 30 days. It first asks Telegram that the sound is still there. Notes and words always stay.</small></span></label>
  </section>;
}

function Phone({ toast }) {
  const [s, setS] = useState(() => native.storage());
  const [rec, setRec] = useState(false);
  const load = useCallback(() => setS(native.storage()), []);
  if (!native.ok) return null;
  if (!s) return <p className="tgx-hint">Update the Fahm app to see the storage of this phone.</p>;
  const have = native.models().filter(m => m.installed), asleep = have.filter(m => SLEEPS[m.id]?.some(b => have.some(x => x.id === b)));
  const free = s.unused + (rec ? s.recordings : 0);
  const clean = async () => {
    if (window.psBusy?.()) return toast?.push('Fahm works on a file now. Try again when it is done.', { type: 'info' });
    if (!(await soundIsSafe())) return toast?.push('A note is not saved in the app yet, so its sound stays. Try again in a minute.', { type: 'info' });
    const n = native.clean(rec ? 'all' : 'hand'); toast?.push(`${fmtSize(n)} freed on this phone.`, { type: 'success' }); setRec(false); load(); };
  return <section className="sto">
    <h3>On this phone <span className="num">{fmtSize(s.models + s.notes + s.media + s.page)}</span></h3>
    <ul>
      <Row label="Offline pack" bytes={s.models} />
      <Row label="Lessons to read without the PC" bytes={s.notes} />
      {s.inUse > 0 && <Row label="Sound that a note still needs" bytes={s.inUse} />}
      {s.unused > 0 && <Row label="Sound from links that no note needs" why="The link gives it again." bytes={s.unused} />}
      {s.recordings > 0 && <Row label="Your recordings and shared files with no note" why={<>Fahm can have the only copy.{s.yours?.length ? <span className="sto-names" dir="auto">{s.yours.join(' · ')}</span> : null}</>} bytes={s.recordings} free={s.recordings} on={rec} onPick={setRec} />}
      <Row label="App pages" bytes={s.page} />
    </ul>
    {(s.unused > 0 || s.recordings > 0) && <button type="button" className="btn-primary" disabled={!free} onClick={clean}><Icon name="trash" size={14} /> Free up {free > 0 && <span className="num">{fmtSize(free)}</span>}</button>}
    {asleep.map(m => <div className="sto-m" key={m.id}><span><b>{m.name}</b><small>Not used: the app takes the other one on this phone. {m.sizeMb} MB</small></span>
      <button type="button" className="btn-ghost" onClick={() => { native.deleteModel(m.id); load(); toast?.push('Removed. You can download it again.', { type: 'success' }); }}>Remove</button></div>)}
    <p className="tgx-hint">Sound from links that no note needs goes by itself after 3 days. Your recordings and shared files never go by themselves.</p>
  </section>;
}
