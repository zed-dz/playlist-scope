import { useEffect, useState } from 'react';
import { ENGINE_BASE, engineHeaders, phoneLinks } from '../lib/engine.js';

// Shown on the PC when the engine runs in phone mode: scan the code with the
// phone camera (same Wi-Fi) and the app opens there, with this PC's engine.
export default function PhoneLink() {
  const [links, setLinks] = useState(null);
  const [qr, setQr] = useState('');
  useEffect(() => {
    let off = false;
    phoneLinks().then(d => { if (!off && d?.on && d.links?.length) setLinks(d.links); }).catch(() => {});
    return () => { off = true; };
  }, []);
  useEffect(() => {
    if (!links?.[0]) return undefined;
    let url = '';
    fetch(`${ENGINE_BASE}/api/engine/phone-qr?url=${encodeURIComponent(links[0])}`, { headers: engineHeaders() })
      .then(r => (r.ok ? r.blob() : null)).then(b => { if (b) { url = URL.createObjectURL(b); setQr(url); } }).catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [links]);
  if (!links) return null;
  return (
    <div className="usage-panel">
      <div className="text-xs uppercase tracking-wider mb-2" style={{ color: 'var(--text-3)' }}>Open on your phone</div>
      <div className="phone-link">
        {qr && <img src={qr} alt="QR code for the phone link" width="132" height="132" className="phone-qr" />}
        <div className="text-xs" style={{ color: 'var(--text-2)' }}>
          <p>1. Connect the phone to the same Wi‑Fi as this PC.</p>
          <p>2. Scan the code with the phone camera.</p>
          <p className="mt-1">Everything runs on this PC: Whisper, downloads and local AI. Keep the link private.</p>
          {links.map(l => <code key={l} className="phone-url">{l.replace(/\?k=.*/, '?k=…')}</code>)}
        </div>
      </div>
    </div>
  );
}
