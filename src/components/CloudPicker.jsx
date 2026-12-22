// "The PC is off" choice: same engine on a cloud GPU, on Vercel, or the phone alone.
// The choice is remembered; next time the app goes there by itself.
import { useEffect, useRef, useState } from 'react';
import { startCloud, cloudToken, getPref, setPref } from '../lib/cloudEngine.js';

const CHOICES = [
  { id: 'gpu', title: 'Cloud GPU', note: 'Same engine and quality as the PC. Fastest.' },
  { id: 'sandbox', title: 'Vercel cloud', note: 'Same engine and quality. No GPU: a 1-hour lesson takes about 15 min.' },
  { id: 'phone', title: 'This phone only', note: 'Works offline. Lower quality: about 3x the transcript errors of the PC, simpler notes.' },
];

export default function CloudPicker() {
  const [pref, setP] = useState(getPref());
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const tried = useRef(false);
  const hasKey = !!cloudToken();

  async function go(id, remember = true) {
    setErr(''); setInfo('');
    if (remember) { setPref(id); setP(id); }
    if (id === 'phone') { setInfo('Phone mode: notes, recording and pictures work on this phone, offline.'); return; }
    try { await startCloud(id, setBusy); } catch (e) { setBusy(''); setErr(e.message || String(e)); }
  }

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
      {!hasKey && <p className="text-xs" style={{ color: 'var(--text-3)' }}>Open the app once at home on the PC Wi-Fi: the phone then gets the cloud key by itself.</p>}
    </div>
  );
}
