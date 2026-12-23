import { useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { friendly } from './Toast.jsx';
import { native } from '../lib/native.js';
import { online as isOnline } from '../lib/phoneJobs.js';

// What each offline download unlocks (ids from android/BRIDGE.md).
const PACK = [
  { kind: 'ocr', ids: ['ocr-ara'], title: 'Read pictures and scanned books', what: 'Photos of pages and scanned PDFs, offline.' },
  { kind: 'stt', ids: ['stt-lemura', 'stt-whisper-turbo', 'stt-whisper-small', 'stt-whisper-base'], title: 'Listen to audio', what: 'Recordings, Telegram lessons and audio files are written out offline. Get "Arabic" first: it is small, fast, and close to the PC on recited Quran (7% errors, the PC 5%). Add a Whisper only for other languages: "Turbo" is the best, "Small" is lighter, "Base" is the fastest.' },
  { kind: 'llm', ids: ['llm-qwen3-0.6b', 'llm-gemma4-e2b'], title: 'Polish notes', what: 'Offline notes are made at once without it. This small AI then rewrites the summary, points and questions. It needs free phone memory: when the phone is too slow, the app stops it and keeps the quick notes. "Qwen3" is the faster one; "Gemma" is better but slow.' },
];

/** What this phone can do with no internet and no PC: the parts to download. The same card with the PC on and off. */
export default function OfflinePack({ toast, open = false }) {
  const [models, setModels] = useState(() => native.models());
  const [prog, setProg] = useState({});
  const [mushaf, setMushaf] = useState(null);
  const [busyM, setBusyM] = useState(false);
  useEffect(() => { import('../lib/offlineStudy.js').then(m => m.hasMushaf()).then(setMushaf).catch(() => setMushaf(false)); }, []);
  const refresh = () => setModels(native.models());
  useEffect(() => {
    if (!native.ok) return;
    const offs = models.map(m => native.watchDownload(m.id, (e) => {
      if (e.type === 'progress') setProg(p => ({ ...p, [m.id]: e.progress }));
      else { setProg(p => { const n = { ...p }; delete n[m.id]; return n; }); refresh(); if (e.type === 'error') toast?.push(e.message || 'Download failed.', { type: 'error' }); }
    }));
    return () => offs.forEach(f => f());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models.length]);

  const getMushaf = async () => {
    setBusyM(true);
    try { const m = await import('../lib/offlineStudy.js'); await m.downloadMushaf(); setMushaf(true); toast?.push('The Quran text is on this phone now.', { type: 'success' }); }
    catch (e) { toast?.push(friendly(e.message), { type: 'error' }); }
    finally { setBusyM(false); }
  };

  const total = models.filter(m => m.installed).reduce((s, m) => s + (m.sizeMb || 0), 0);
  return <details className="ph-pack" open={open || undefined}>
    <summary><Icon name="download" size={14} /> Offline pack <small>{native.ok ? `${Math.round(total)} MB on this phone · ${native.freeSpaceMb()} MB free` : 'in the Android app'}</small></summary>
    {!native.ok
      ? <p className="tgx-hint">Offline notes run in the Fahm Android app, which can download the AI models to the phone. In a browser, notes need the internet.</p>
      : <ul className="ph-pack-l">
        {PACK.map(p => {
          const ms = models.filter(m => p.ids.includes(m.id));
          return <li key={p.kind}>
            <div><b>{p.title}</b><small>{p.what}</small></div>
            {ms.map(m => {
              const pr = prog[m.id] ?? (m.downloading ? m.progress : null);
              return <div className="ph-m" key={m.id}>
                <span>{m.name} · {m.sizeMb >= 1000 ? `${(m.sizeMb / 1000).toFixed(1)} GB` : `${m.sizeMb} MB`}</span>
                {m.installed ? <button className="btn-ghost" onClick={() => { native.deleteModel(m.id); refresh(); }}>Remove</button>
                  : pr != null ? <><span className="tgx-meter"><i style={{ width: `${Math.round(pr * 100)}%` }} /></span>
                      <button className="btn-ghost" onClick={() => { native.cancelDownload(m.id); refresh(); }}>Stop</button></>
                  : <button className="btn-primary" onClick={() => { window.PSNative.downloadModel(m.id); setProg(x => ({ ...x, [m.id]: 0 })); }}>Download</button>}
              </div>;
            })}
          </li>;
        })}
      </ul>}
    <div className="ph-m">
      <span>Quran text (checks verses offline) · 2 MB</span>
      {mushaf ? <span className="ph-q full">On this phone</span>
        : <button className="btn-ghost" onClick={getMushaf} disabled={busyM || !isOnline()}>{busyM ? 'Downloading…' : 'Download'}</button>}
    </div>
    <p className="tgx-hint">Wi-Fi is best: the whole pack is about 3 GB. Each part works alone.</p>
  </details>;
}
