import { useCallback, useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { friendly } from './Toast.jsx';
import { followApi as pcApi } from '../lib/engine.js';
import { followPhone } from '../lib/followPhone.js';

// Following: Telegram channels and YouTube channels / playlists the PC checks on its own.
// Each new upload is downloaded, written out and turned into study notes, like a lesson
// added by hand. The first check only notes what is there already.

const EVERY = { 3: 'Every 3 hours', 6: 'Every 6 hours', 12: 'Twice a day', 24: 'Once a day', 72: 'Every 3 days', 168: 'Once a week' };

export function ago(t) {
  if (!t) return 'not yet';
  const s = Date.now() / 1000 - t;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export default function Following({ toast, phone = false }) {
  const followApi = phone ? followPhone : pcApi;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  const [link, setLink] = useState('');
  const [every, setEvery] = useState(6);
  const [old, setOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const refresh = useCallback(async () => {
    try { const r = await followApi.list(); setItems(r.items || []); } catch (e) { setErr(friendly(e.message)); }
  }, [followApi]);
  useEffect(() => { if (open) refresh(); }, [open, refresh]);
  const checking = (items || []).some(f => f.checking || f.waiting);
  useEffect(() => {
    if (!open || !checking) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [open, checking, refresh]);

  const add = async (e) => {
    e.preventDefault();
    if (!link.trim()) return;
    setBusy(true); setErr('');
    try {
      await followApi.add(link.trim(), every, old);
      setLink(''); setOld(false);
      toast?.push(old ? 'Following. The old lessons are being added too.' : 'Following. New uploads will be added on their own.', { type: 'success' });
      await refresh();
    } catch (e2) { setErr(friendly(e2.message)); }
    finally { setBusy(false); }
  };
  const act = async (fn, msg) => {
    try { await fn(); if (msg) toast?.push(msg); refresh(); } catch (e) { setErr(friendly(e.message)); }
  };

  return <details className="stx-find fol" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="bell" size={15} /> <b>Following</b><small>{phone ? 'Channels and playlists this phone checks for new lessons' : 'Channels and playlists the PC checks for new lessons'}</small></summary>
    {err && <div className="tg-err" role="alert">{err}</div>}
    <form className="lpk-form" onSubmit={add}>
      <label className="sr-only" htmlFor="fol-link">Channel or playlist link</label>
      <input id="fol-link" className="input-base" type="url" inputMode="url" autoComplete="off" value={link}
             onChange={e => setLink(e.target.value)} placeholder="Telegram channel, YouTube channel or playlist" />
      <div className="lpk-opts">
        <label className="fol-sel"><span className="sr-only">How often</span>
          <select className="input-base" value={every} onChange={e => setEvery(Number(e.target.value))}>
            {Object.entries(EVERY).map(([h, l]) => <option key={h} value={h}>{l}</option>)}
          </select></label>
        <label className="fol-chk"><input type="checkbox" checked={old} onChange={e => setOld(e.target.checked)} /> Also the lessons already there</label>
      </div>
      <button className="btn-primary" type="submit" disabled={!link.trim() || busy}><Icon name="bell" size={14} /> {busy ? 'Adding…' : 'Follow'}</button>
    </form>
    {items && items.length > 0 && <ul className="lpk-list">{items.map(f => <li key={f.id} className={`lpk-item ${f.error ? 'error' : ''}`}>
      <div className="lpk-top">
        <Icon name={f.kind === 'telegram' ? 'send' : 'youtube'} size={14} />
        <span className="lpk-t" dir="auto">{f.title || f.link}</span>
        <span className="stx-ctl">
          <button type="button" className="stx-ic" disabled={f.checking} onClick={() => act(() => followApi.check(f.id))} aria-label="Check now" title="Check now"><Icon name="refresh" size={14} /></button>
          <button type="button" className="stx-ic" onClick={() => act(() => followApi.update(f.id, { paused: !f.paused }), f.paused ? 'Checking again.' : 'Paused.')} aria-label={f.paused ? 'Resume' : 'Pause'} title={f.paused ? 'Resume' : 'Pause'}><Icon name={f.paused ? 'play' : 'pause'} size={14} /></button>
          <button type="button" className="stx-ic del" onClick={() => act(() => followApi.remove(f.id), 'Not following any more. Lessons already made stay.')} aria-label="Stop following" title="Stop following"><Icon name="trash" size={14} /></button>
        </span>
      </div>
      <p className="lpk-check">
        {f.checking ? 'Checking now…' : f.paused ? 'Paused' : `${EVERY[f.every_h] || `Every ${f.every_h} h`} · checked ${ago(f.last_check)}`}
        {f.new_total ? ` · ${f.new_total} new lesson${f.new_total > 1 ? 's' : ''} added` : ''}{f.last_new ? ` (last ${ago(f.last_new)})` : ''} · {f.known} known{f.waiting ? ` · ${f.waiting} to do` : ''}
      </p>
      {f.error && <p className="lpk-err">{f.error}</p>}
      <select className="input-base fol-every" value={f.every_h} aria-label="How often" onChange={e => act(() => followApi.update(f.id, { every_h: Number(e.target.value) }))}>
        {Object.entries(EVERY).map(([h, l]) => <option key={h} value={h}>{l}</option>)}
      </select>
    </li>)}</ul>}
    {items && !items.length && <p className="tgx-hint">Nothing followed yet. Paste a channel or playlist above. {phone ? 'The phone checks while Fahm is open.' : 'The PC keeps checking while it is on.'}</p>}
    {phone && items?.length > 0 && <p className="tgx-hint">The phone checks while Fahm is open. Your PC has its own list.</p>}
  </details>;
}

// One button for the Telegram channel screen.
export function FollowButton({ link, toast, phone = false, chat = null }) {
  const followApi = phone ? followPhone : pcApi;
  const [f, setF] = useState(undefined);
  useEffect(() => {
    let on = true;
    followApi.list().then(r => on && setF((r.items || []).find(x => x.link.replace(/\/$/, '').toLowerCase() === link.replace(/\/$/, '').toLowerCase()) || null)).catch(() => on && setF(null));
    return () => { on = false; };
  }, [link, followApi]);
  if (f === undefined) return null;
  const go = async () => {
    try {
      if (f) { await followApi.remove(f.id); setF(null); toast?.push('Not following any more.'); }
      else { setF(await followApi.add(link, 6, false, chat)); toast?.push('Following. New voice notes will be written out on their own.', { type: 'success' }); }
    } catch (e) { toast?.push(friendly(e.message), { type: 'error' }); }
  };
  return <button className={`btn-ghost fol-btn ${f ? 'on' : ''}`} onClick={go} aria-pressed={!!f} title={f ? `Checked ${ago(f.last_check)}` : 'Check this channel for new voice notes on its own'}>
    <Icon name="bell" size={14} /> {f ? 'Following' : 'Follow'}
  </button>;
}
