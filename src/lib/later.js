import { lazy } from 'react';

// A screen in its own file: the app starts with less to read. The files are fetched soon after the start,
// so the first tap does not wait and they also open with no connection.
const all = [];
const nap = (ms) => new Promise(r => setTimeout(r, ms));
export function later(get) {
  const load = () => get().catch(() => nap(700).then(get));
  all.push(load);
  return lazy(() => load().catch((e) => {
    // The app was updated while this page was open, so its old files are gone: open the new page, once.
    let did = false; try { did = Date.now() - (+sessionStorage.getItem('ps_fresh') || 0) < 60000; } catch { did = true; }
    if (did || window.psBusy?.() || window.__psUp) throw e;
    sessionStorage.setItem('ps_fresh', String(Date.now())); window.location.reload();
    return new Promise(() => {});
  }));
}
export async function warmAll() {
  await nap(2500);
  for (const f of all) { await new Promise(r => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 2000 }) : setTimeout(r, 50))); await f().catch(() => {}); }
}
