// "The PC is off" choice: the cloud engine with a free GPU, without one, or the phone alone.
// The choice is remembered; next time the app goes there by itself.
import { useEffect, useRef, useState } from 'react';
import { startCloud, cloudInfo, cloudToken, getPref, setPref } from '../lib/cloudEngine.js';

const CHOICES = [
  { id: 'gpu', title: 'Cloud GPU (free)', note: 'Same quality as the PC. Fastest. When the free minutes of the day end, the cloud goes on without the GPU by itself.' },
  { id: 'sandbox', title: 'Vercel cloud', note: 'Same quality, no GPU: a 1-hour lesson takes about 15 min.' },
  { id: 'phone', title: 'This phone only', note: 'Works offline. Arabic close to the PC (7% errors on recited Quran, the PC 5%). Simpler notes.' },
];

export default function CloudPicker() {
  const [pref, setP] = useState(getPref());
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [used, setUsed] = useState(null);
  const tried = useRef(false);
  const hasKey = !!cloudToken();

  async function go(id, remember = true) {
    setErr(''); setInfo('');
    if (remember) { setPref(id); setP(id); }
    if (id === 'phone') { setInfo('Phone mode: notes, recording and pictures work on this phone, offline.'); return; }
    try { await startCloud(id, setBusy); } catch (e) { setBusy(''); setErr(e.message || String(e)); }
  }

  // What the cloud engine used of its monthly limit (it stops by itself at the limit).
  useEffect(() => {
    if (!hasKey) return;
    cloudInfo().then(i => { if (i.sandbox?.spent != null) setUsed(i.sandbox); }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The owner chose a cloud engine before: go there by itself, once per visit.
  useEffect(() => {
    if (tried.current || !hasKey || !['gpu', 'sandbox'].includes(pref)) return;
    tried.current = true;
    go(pref, false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-2">
      <div className="text-xs uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>PC is off? Keep working</div>
      <div className="grid gap-2">
        {CHOICES.map(c => (
          <button key={c.id} type="button" disabled={!!busy || (c.id !== 'phone' && !hasKey)}
            className={`text-start rounded-xl p-3 border ${pref === c.id ? 'chip-on' : ''}`}
            style={{ borderColor: pref === c.id ? 'var(--accent)' : 'var(--border)', background: 'var(--bg-2)', minHeight: 56 }}
            onClick={() => go(c.id)}>
            <div className="text-sm font-semibold" style={{ color: 'var(--text-0)' }}>{c.title}{pref === c.id ? ' · your choice' : ''}</div>
            <div className="text-xs mt-0.5" style={{ color: 'var(--text-2)' }}>{c.note}</div>
          </button>
        ))}
      </div>
      {busy && <p className="text-sm" style={{ color: 'var(--text-1)' }} role="status">{busy}</p>}
      {info && <p className="text-sm" style={{ color: 'var(--text-1)' }}>{info}</p>}
      {err && <p className="text-sm" style={{ color: 'var(--danger)' }}>{err}</p>}
      {used && <p className="text-xs" style={{ color: 'var(--text-3)' }}>Cloud used this month: ${used.spent.toFixed(2)} of ${used.cap}. It stops at the limit, so there is no extra bill.</p>}
      {!hasKey && <p className="text-xs" style={{ color: 'var(--text-3)' }}>Open the app once at home on the PC Wi-Fi: the phone then gets the cloud key by itself.</p>}
    </div>
  );
}
