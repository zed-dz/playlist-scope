// Limits the user can see: what the server reports (/api/usage) plus what this
// device used this month (kept in localStorage).
import { useCallback, useEffect, useState } from 'react';

const month = () => new Date().toISOString().slice(0, 7);
const KEY = () => `ps:use:${month()}`;

export function deviceUse() {
  try { return JSON.parse(localStorage.getItem(KEY()) || '{}'); } catch { return {}; }
}

// kind: 'supadata' / 'transcriptapi' (credits), 'ai' (calls), 'free' (free YouTube reads)
export function countUse(kind, n = 1) {
  try {
    const u = deviceUse();
    u[kind] = (u[kind] || 0) + n;
    localStorage.setItem(KEY(), JSON.stringify(u));
  } catch { /* private mode */ }
  if (kind === 'supadata' || kind === 'transcriptapi') window.dispatchEvent(new Event('ps-usage'));
}

let cache = null;
export async function fetchUsage(force = false) {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.value;
  // Served by the PC engine (port 8775): there is no cloud /api/usage there.
  if (typeof window !== 'undefined' && window.location.port === '8775') return null;
  // Send the user's own Supadata key (if any) so the server can show what is left on it too.
  const own = (() => { try { return localStorage.getItem('supadata_api_key') || ''; } catch { return ''; } })();
  const r = await fetch('/api/usage', own ? { headers: { 'x-user-api-key': own } } : undefined);
  if (!r.ok) throw new Error(`Usage check failed (${r.status})`);
  const value = await r.json();
  cache = { at: Date.now(), value };
  return value;
}

export function useUsage() {
  const [usage, setUsage] = useState(cache?.value || null);
  const [error, setError] = useState('');
  const refresh = useCallback(async (force = true) => {
    try { setUsage(await fetchUsage(force)); setError(''); }
    catch (e) { setError(e.message); }
  }, []);
  useEffect(() => {
    refresh(false);
    const h = () => refresh(true);
    window.addEventListener('ps-usage', h);
    return () => window.removeEventListener('ps-usage', h);
  }, [refresh]);
  return { usage, error, refresh, device: deviceUse() };
}
