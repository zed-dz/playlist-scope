// No-PC mode: when the PC is off, the phone can use a full engine in the cloud.
//   gpu     = the same engine on a cloud GPU (Modal): fastest, same quality.
//   sandbox = the same engine on Vercel (8 CPUs, no GPU): same quality, about 4x real time.
//   phone   = everything on the phone itself (offline models).
// The cloud token comes from the PC once (Android keeps it); the website's /api/engine-cloud
// wakes the sandbox engine and answers its address.
import { connectRemoteEngine, ENGINE_TOKEN } from './engine.js';

export const SITE = 'https://playlist-scope.vercel.app';
const PREF = 'ps_cloud_pref';

export function cloudToken() {
  try { return window.PSNative?.cloudToken?.() || localStorage.getItem('ps_cloud_token') || ''; } catch { return ''; }
}
export function getPref() { try { return localStorage.getItem(PREF) || 'ask'; } catch { return 'ask'; } }
export function setPref(v) { try { localStorage.setItem(PREF, v); } catch { /* private mode */ } }

async function api(method, body) {
  const r = await fetch(`${SITE}/api/engine-cloud`, {
    method,
    headers: { Authorization: `Bearer ${cloudToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `cloud ${r.status}`);
  return j;
}

export const cloudInfo = () => api('GET');

async function waitHealthy(url, token, sec, onStep) {
  const until = Date.now() + sec * 1000;
  while (Date.now() < until) {
    try {
      const r = await fetch(`${url}/api/engine/health`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
      if (r.ok) return true;
    } catch { /* still waking up */ }
    onStep?.();
    await new Promise(r => setTimeout(r, 3000));
  }
  return false;
}

// Wake the chosen cloud engine and switch the whole app to it (the page reloads).
export async function startCloud(kind, onStatus = () => {}) {
  const token = cloudToken();
  if (!token) throw new Error('Open the app once on the PC Wi-Fi first: the phone gets the cloud key from the PC.');
  let url;
  if (kind === 'gpu') {
    onStatus('Waking the cloud GPU…');
    url = (await cloudInfo()).gpu;
    if (!url) throw new Error('The cloud GPU is not set up yet.');
    if (!await waitHealthy(url, token, 240, () => onStatus('Starting the cloud GPU (first start takes 1–2 min)…'))) throw new Error('The cloud GPU did not answer.');
  } else {
    onStatus('Starting the cloud engine…');
    const r = await api('POST', { action: 'start', minutes: 60 });
    url = r.url;
    if (!await waitHealthy(url, token, 120, () => onStatus('Starting the cloud engine…'))) throw new Error('The cloud engine did not answer.');
  }
  try { window.PSNative?.cloudUsed?.(kind); } catch { /* old app */ }
  connectRemoteEngine(url, token);
}

export async function stopCloud() {
  await fetch(`${SITE}/api/engine-cloud`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ENGINE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'stop' }),
  }).catch(() => {});
}

// The phone app opened its own copy (PC not found) and the owner chose a cloud engine before:
// go there by itself. Never on the PC, never when an engine is already chosen.
export function autoCloud() {
  try {
    const native = window.PSNative;
    if (!native?.isApp?.() || native.onPc?.()) return;
    const saved = localStorage.getItem('ps_engine_url') || '';
    if (saved && !/\.(vercel\.run|modal\.run)$/.test(saved)) return;  // a server the owner typed
    const pref = getPref();
    if (!['gpu', 'sandbox'].includes(pref) || !cloudToken()) return;
    if (sessionStorage.getItem('ps_cloud_tried')) return;
    sessionStorage.setItem('ps_cloud_tried', '1');
    // already on a cloud engine that answers: nothing to do; asleep: wake it
    (saved ? waitHealthy(saved, cloudToken(), 6) : Promise.resolve(false))
      .then(ok => { if (!ok) return startCloud(pref); })
      .catch(() => {});
  } catch { /* old app or private mode */ }
}
