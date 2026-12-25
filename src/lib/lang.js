// The language of the menus. The app is written in English; in Arabic, each phrase on the screen is looked up in
// ar.json (loaded only then; "{}" is a value, "{1#lesson}" is a counted word from "#"). Lesson text (dir="auto" or data-raw) is never touched.
import { useSyncExternalStore } from 'react';

const KEY = 'ps_lang', subs = new Set();
const first = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
let lang = typeof window === 'undefined' ? 'en' : first() || (/^ar\b/i.test(navigator.language || '') ? 'ar' : 'en');
export const getLang = () => lang;
export function setLang(l) {
  if (l === lang) return;
  lang = l; try { localStorage.setItem(KEY, l); } catch { /* this visit only */ }
  apply(); subs.forEach(f => f());
}
/** the language for dates: Arabic month names, Western digits */
export const dateLang = () => (lang === 'ar' ? 'ar-u-nu-latn' : undefined);
export const useLang = () => [useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, getLang), setLang];

// Arabic counts in four shapes: one, two, 3-10, 11 and more (100, 101 and 102 take the bare word).
function count(v, u) {
  const n = +String(v).replace(/[^\d]/g, ''), r = n % 100;
  if (n === 1) return u[0]; if (n === 2) return u[1];
  return `${v} ${r >= 3 && r <= 10 ? u[2] : r > 10 ? u[3] : u[3].replace(/ًا$/, '')}`;
}

// ------------------------------------------------------------ one phrase
const tidy = (s) => s.replace(/\s+/g, ' ').trim();
const LATIN = /[A-Za-z]{2}/;
/** dict: { "Lessons": "…", "{} lessons": "…" } -> a function that gives the Arabic phrase, or null */
export function translator(dict) {
  const exact = new Map(), shapes = [];
  const { '#': units = {}, ...rest } = dict;
  for (const [en, ar] of Object.entries(rest)) {
    if (!en.includes('{}')) { exact.set(en, ar); continue; }
    const bits = en.split('{}');
    shapes.push({ size: bits.join('').length, ar, re: new RegExp(`^${bits.map(b => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*?)')}$`, 's') });
  }
  shapes.sort((a, b) => b.size - a.size);
  const one = (t) => {
    if (exact.has(t)) return exact.get(t);
    const m = t.match(/^([·•,:;]\s*)?(.*?)(\s*[·•:…])?$/s);
    if ((m[1] || m[3]) && LATIN.test(m[2])) { const r = one(m[2]); if (r != null) return (m[1] || '') + r + (m[3] || ''); }
    const p = t.split(' · '), r = p.length > 1 ? p.map(x => (LATIN.test(x) ? one(x) : x)) : [], join = () => r.map((x, i) => x ?? p[i]).join(' · ');
    if (r.length && r.every(x => x != null)) return join();
    for (const s of shapes) {
      const g = t.match(s.re); if (!g) continue;
      let i = 0; return s.ar.replace(/\{(\d?)(?:#(\w+))?\}/g, (_, n, unit) => { const v = g[n ? +n : ++i] || ''; return unit ? count(v.trim(), units[unit]) : (exact.get(v.trim()) ?? (LATIN.test(v) ? one(v.trim()) : null) ?? v); });
    }
    return r.some((x, i) => x != null && x !== p[i]) ? join() : null;
  };
  return (s) => { const t = tidy(s); return !LATIN.test(t) ? null : one(t); };
}

// ------------------------------------------------------------ the whole page
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
const RAW = '[dir="auto"],[data-raw],code,script,style,textarea';
const raw = (el) => { const r = el.closest(`${RAW},[data-ui]`); return !!r && !r.hasAttribute('data-ui'); };   // data-ui: our own words inside a dir="auto" line
const was = new WeakMap();            // text node -> { en, shown }
const wasAttr = new WeakMap();        // element -> { name: { en, shown } }
let say = null, eye = null;
/** One phrase now, for the phone's own question box. */
export const phrase = (s) => (lang === 'ar' && say?.(s)) || s;
export const missing = new Set();
if (typeof window !== 'undefined') window.__psMissing = missing;

const isText = (n) => n?.nodeType === 3;
function english(n) { const w = was.get(n); if (w && n.nodeValue === w.shown) return w.en; return n.nodeValue; }
function put(n, en, shown) { was.set(n, { en, shown }); if (n.nodeValue !== shown) n.nodeValue = shown; }
function run(node) {                  // "3" + " lessons" are two nodes side by side: read them as one phrase
  if (!node.parentElement || raw(node.parentElement)) return;
  let a = node; while (isText(a.previousSibling)) a = a.previousSibling;
  const all = []; for (let n = a; isText(n); n = n.nextSibling) all.push(n);
  const en = all.map(english), whole = en.join('');
  const ar = say(whole);
  if (ar == null) { all.forEach((n, i) => put(n, en[i], en[i])); if (LATIN.test(whole)) missing.add(tidy(whole)); return; }
  const pad = [whole.match(/^\s*/)[0] && ' ', whole.match(/\s*$/)[0] && ' '];
  all.forEach((n, i) => put(n, en[i], i ? '' : pad[0] + ar + pad[1]));
}
function attrs(el) {
  if (el.closest('[data-raw]')) return;
  for (const name of ATTRS) {
    if (!el.hasAttribute(name)) continue;
    const now = el.getAttribute(name), w = wasAttr.get(el) || {}, en = w[name]?.shown === now ? w[name].en : now;
    const ar = say(en); if (ar == null) { if (LATIN.test(en)) missing.add(tidy(en)); continue; }
    w[name] = { en, shown: ar }; wasAttr.set(el, w); if (now !== ar) el.setAttribute(name, ar);
  }
}
function walk(root) {
  if (isText(root)) { run(root); return; }
  if (root.nodeType !== 1) return;
  attrs(root); root.querySelectorAll('[placeholder],[title],[aria-label],[alt]').forEach(attrs);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (!isText(n.previousSibling)) run(n);
}
function restore() {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) { const o = was.get(n); if (o && n.nodeValue === o.shown) n.nodeValue = o.en; was.delete(n); }
  document.querySelectorAll('[placeholder],[title],[aria-label],[alt]').forEach(el => { const o = wasAttr.get(el); if (!o) return; for (const [k, v] of Object.entries(o)) if (el.getAttribute(k) === v.shown) el.setAttribute(k, v.en); wasAttr.delete(el); });
}
const OPTS = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS };
function seen(list) {
  eye.disconnect();                   // our own writes must not wake us up
  for (const m of list) {
    if (m.type === 'attributes') attrs(m.target);
    else if (m.type === 'characterData') { if (m.target.isConnected) run(m.target); }
    else { m.addedNodes.forEach(n => n.isConnected && walk(n)); if (m.removedNodes.length && !m.addedNodes.length) m.target.childNodes.forEach(n => isText(n) && !isText(n.previousSibling) && run(n)); }
  }
  eye.observe(document.body, OPTS);
}
async function apply() {
  const root = document.documentElement;
  root.lang = lang; root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  if (lang !== 'ar') { if (eye) { eye.disconnect(); eye = null; restore(); } return; }
  say ||= translator((await import('./ar.json')).default);
  if (lang !== 'ar' || eye) return;
  walk(document.body);
  eye = new MutationObserver(seen); eye.observe(document.body, OPTS);
}
if (typeof document !== 'undefined') apply();
