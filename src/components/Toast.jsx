import { createContext, useContext, useState, useRef, useCallback, useEffect } from 'react';

const ToastContext = createContext({ push: () => {} });

// Browsers say "Failed to fetch" for every lost connection. Say what it means.
export function friendly(message) {
  const m = String(message ?? '');
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(m)) {
    return typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'No internet. Saved notes still open; new ones wait until you are back online.'
      : 'Could not reach the server. Check the connection (or that the PC is on) and try again.';
  }
  return m;
}

// A thin bar at the top while the device has no internet.
function OfflineBar() {
  const [off, setOff] = useState(typeof navigator !== 'undefined' && navigator.onLine === false);
  useEffect(() => {
    const on = () => setOff(false), down = () => setOff(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', down); };
  }, []);
  if (!off) return null;
  return <div className="offline-bar" role="status">Offline. Saved notes and the library still work.</div>;
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);

  const push = useCallback((message, opts = {}) => {
    const id = ++idRef.current;
    const type = opts.type || 'info';
    setToasts(t => [...t, { id, message: friendly(message), type }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), opts.duration || (type === 'error' ? 5000 : 3000));
  }, []);

  return (
    <ToastContext.Provider value={{ push }}>
      <OfflineBar />
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map(t => (
          <div key={t.id} style={{
            background: t.type === 'error' ? '#3a1c18' : t.type === 'success' ? '#1c2a1f' : t.type === 'warn' ? '#352818' : '#1c1815',
            color: '#f5ede1',
            padding: '10px 16px',
            borderRadius: 8,
            border: t.type === 'warn' ? '1px solid rgba(212,163,115,0.4)' : '1px solid rgba(255,240,220,0.14)',
            fontSize: 14,
          }}>
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
