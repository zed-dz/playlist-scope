import { useEffect, useState } from 'react';
import Icon from './Icon.jsx';

// "Install app" for phone and PC. Chrome / Edge / Android show their install
// prompt; iPhone and iPad need Share -> Add to Home Screen, so we say that.
let deferred = null;
const listeners = new Set();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; listeners.forEach(f => f()); });
  window.addEventListener('appinstalled', () => { deferred = null; listeners.forEach(f => f()); });
}
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export default function InstallButton({ block = false }) {
  const [, force] = useState(0);
  const [hint, setHint] = useState(false);
  useEffect(() => { const f = () => force(n => n + 1); listeners.add(f); return () => listeners.delete(f); }, []);

  if (standalone()) return block ? (
    <div className="usage-panel text-sm" style={{ color: 'var(--text-2)' }}><Icon name="check" size={13} /> Installed as an app on this device.</div>
  ) : null;
  // Inside the phone app, or on the plain-http Wi-Fi link, a browser cannot
  // install the page. Say where the real app is instead of a dead button.
  if (window.PSNative || !window.isSecureContext) {
    return block ? (
      <div className="usage-panel text-sm" style={{ color: 'var(--text-2)' }}>
        {window.PSNative ? <><Icon name="check" size={13} /> You are in the phone app.</>
          : 'To install, open playlist-scope.vercel.app, or use the Android phone app.'}
      </div>
    ) : null;
  }
  const canPrompt = !!deferred;
  const ios = isIOS();
  if (!canPrompt && !ios && !block) return null;

  const click = async () => {
    if (deferred) { deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null; force(n => n + 1); }
    else setHint(true);
  };

  if (block) {
    return (
      <div className="usage-panel">
        <div className="text-xs uppercase tracking-wider mb-2" style={{ color: 'var(--text-3)' }}>App</div>
        <p className="text-sm mb-2" style={{ color: 'var(--text-2)' }}>
          Install Playlist Scope on this phone or computer. It opens in its own window, from your home screen or Start menu, and you can share YouTube links straight to it.
        </p>
        {(canPrompt || ios) && <button className="btn-primary text-sm" onClick={click}><Icon name="download" size={13} /> Install app</button>}
        {(hint || (!canPrompt && !ios)) && (
          <p className="text-xs mt-2" style={{ color: 'var(--text-2)' }}>
            {ios ? 'On iPhone or iPad: tap the Share button in Safari, then "Add to Home Screen".'
              : 'Use the install icon at the right end of the address bar (Chrome or Edge), or the browser menu: "Install Playlist Scope".'}
          </p>
        )}
      </div>
    );
  }
  return (
    <>
      <button className="btn-ghost text-xs install-btn" onClick={click} title="Install as an app"><Icon name="download" size={13} /> <span className="install-label">Install</span></button>
      {hint && <div className="install-hint" onClick={() => setHint(false)}>Tap Share, then "Add to Home Screen".</div>}
    </>
  );
}
