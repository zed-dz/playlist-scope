import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import StudyTools from './StudyTools.jsx';
import Learn from './Learn.jsx';
import { saveProgress } from '../lib/learn.js';
import { friendly } from './Toast.jsx';
import { Storage } from '../lib/storage.js';
import { native } from '../lib/native.js';
import { subscribe, listNotes, onNotes, removeNote, addLink, addFiles, addMedia, remakeFull, dismiss, stopJob, htmlKey, online as isOnline } from '../lib/phoneJobs.js';

// Study without the PC: everything runs on this phone, with the cloud when there
// is internet and the phone's own AI models when there is none.

const ICON = { youtube: 'youtube', telegram: 'send', web: 'globe', book: 'book', pictures: 'camera', file: 'file', recording: 'mic', link: 'link' };

// What each offline download unlocks (ids from android/BRIDGE.md).
const PACK = [
  { kind: 'ocr', ids: ['ocr-ara'], title: 'Read pictures and scanned books', what: 'Photos of pages and scanned PDFs, offline.' },
  { kind: 'stt', ids: ['stt-lemura', 'stt-whisper-turbo', 'stt-whisper-small', 'stt-whisper-base'], title: 'Listen to audio', what: 'Recordings, Telegram lessons and audio files are written out offline. Get "Arabic" first: it is small, fast, and close to the PC on recited Quran (7% errors, the PC 5%). Add a Whisper only for other languages: "Turbo" is the best, "Small" is lighter, "Base" is the fastest.' },
  { kind: 'llm', ids: ['llm-qwen3-0.6b', 'llm-gemma4-e2b'], title: 'Polish notes', what: 'Offline notes are made at once without it. This small AI then rewrites the summary, points and questions. It needs free phone memory: when the phone is too slow, the app stops it and keeps the quick notes. "Qwen3" is the faster one; "Gemma" is better but slow.' },
];

function useOnline() {
  const [on, setOn] = useState(isOnline());
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false);
    window.addEventListener('online', a); window.addEventListener('offline', b);
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  return on;
}

export default function PhoneStudy({ toast }) {
  const online = useOnline();
  const [jobs, setJobs] = useState([]);
  const [list, setList] = useState(null);
  const [link, setLink] = useState(() => { try { const l = localStorage.getItem('ps_study_link') || ''; localStorage.removeItem('ps_study_link'); return l; } catch { return ''; } });
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(null);
  const [rec, setRec] = useState(null);       // {stop, started}
  const [, tick] = useState(0);
  const fileRef = useRef(null), camRef = useRef(null);

  useEffect(() => subscribe(setJobs), []);
  useEffect(() => { listNotes().then(setList); return onNotes(setList); }, []);
  // A link shared to the app starts at once (one tap from Telegram or Chrome).
  const [autoGo, setAutoGo] = useState(() => { try { const a = localStorage.getItem('ps_study_auto') === '1'; localStorage.removeItem('ps_study_auto'); return a; } catch { return false; } });
  useEffect(() => {
    const onLink = (e) => {
      const d = e.detail; const url = typeof d === 'string' ? d : String(d?.url || '');
      try { localStorage.removeItem('ps_study_link'); localStorage.removeItem('ps_study_auto'); } catch {}
      setLink(url); if (d?.auto) setAutoGo(true);
    };
    window.addEventListener('ps-study-link', onLink);
    return () => window.removeEventListener('ps-study-link', onLink);
  }, []);
  useEffect(() => { if (!rec) return; const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t); }, [rec]);

  const caps = {
    ocr: native.hasModel('ocr'), stt: native.hasModel('stt'), llm: native.hasModel('llm'),
  };

  const go = () => {
    const url = link.trim();
    if (!url) return;
    setErr('');
    if (/^https?:\/\/(t\.me|telegram\.me)\//i.test(url)) {
      try { localStorage.setItem('ps_tg_link', url); } catch {}
      window.dispatchEvent(new CustomEvent('ps-go-tab', { detail: 'telegram' }));
      window.dispatchEvent(new CustomEvent('ps-tg-link', { detail: url }));
      return;
    }
    addLink(url);
    setLink('');
  };

  useEffect(() => { if (autoGo && link.trim()) { setAutoGo(false); go(); } }, [autoGo, link]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (files) => {
    if (!files?.length) return;
    setErr('');
    const { skipped } = addFiles(files);
    if (skipped) toast?.push(`${skipped} file${skipped > 1 ? 's were' : ' was'} skipped: Word and EPUB files need the PC.`, { type: 'info' });
  };

  useEffect(() => { window.__psRec = !!rec; return () => { window.__psRec = false; }; }, [rec]);

  const startRec = async () => {
    setErr('');
    try {
      if (native.ok) {
        const r = native.recordStart();
        setRec({ stop: async () => { const e = await r.stop(); return { path: e.path, name: `Recording ${new Date().toLocaleString()}.m4a`, mime: 'audio/mp4' }; }, started: Date.now() });
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream);
        const chunks = [];
        mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        mr.start(1000);
        setRec({
          started: Date.now(),
          stop: () => new Promise((resolve) => {
            mr.onstop = () => { stream.getTracks().forEach(t => t.stop()); const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' }); resolve({ blob, name: `Recording ${new Date().toLocaleString()}.webm`, mime: blob.type }); };
            mr.stop();
          }),
        });
      }
    } catch (e) { setErr(friendly(e.message || 'The microphone could not be opened.')); }
  };
  const stopRec = async () => {
    const r = rec; setRec(null);
    try { const f = await r.stop(); addMedia({ ...f, title: f.name.replace(/\.[^.]+$/, ''), source: 'recording' }); }
    catch (e) { setErr(friendly(e.message)); }
  };

  const mm = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  return <section className="tgx-panel stx">
    <header className="stx-hero">
      <span className="tgx-eyebrow">Study notes</span>
      <h2 className="stx-h">Learn from anything</h2>
      <p className="tgx-sub">A lesson, a recording, a book, a video, a web page or photos of your notes become a study document: the full text, a summary, sections, evidence and review questions.</p>
    </header>

    <ModeCard online={online} caps={caps} />
    {err && <div className="tg-err" role="alert">{err}</div>}

    <form className="stx-add" onSubmit={e => { e.preventDefault(); go(); }}>
      <label className="sr-only" htmlFor="ph-link">Link</label>
      <input id="ph-link" className="input-base" type="url" inputMode="url" autoComplete="off" value={link}
             onChange={e => setLink(e.target.value)} placeholder="Paste a link: YouTube, Telegram, web page…" />
      <button className="btn-primary" type="submit" disabled={!link.trim()}><Icon name="sparkles" size={14} /> Make notes</button>
    </form>

    <div className="stx-pick ph-pick">
      <input ref={fileRef} type="file" multiple hidden accept=".pdf,.txt,.md,.html,.htm,image/*,audio/*,video/*"
             onChange={e => { pick([...e.target.files]); e.target.value = ''; }} />
      <input ref={camRef} type="file" accept="image/*" capture="environment" multiple hidden
             onChange={e => { pick([...e.target.files]); e.target.value = ''; }} />
      <button className="stx-tile" type="button" onClick={() => fileRef.current?.click()}>
        <Icon name="upload" size={18} /><span><b>Add files</b><small>PDF, pictures, audio, video</small></span>
      </button>
      <button className="stx-tile" type="button" onClick={() => camRef.current?.click()}>
        <Icon name="camera" size={18} /><span><b>Photograph pages</b><small>One or many, in reading order</small></span>
      </button>
      {!rec
        ? <button className="stx-tile" type="button" onClick={startRec}>
            <Icon name="mic" size={18} /><span><b>Record a class</b><small>Keeps going with the screen off</small></span>
          </button>
        : <button className="stx-tile ph-rec" type="button" onClick={stopRec} aria-live="polite">
            <span className="ph-dot" aria-hidden /><span><b>Stop · {mm(Date.now() - rec.started)}</b><small>Then the notes are made</small></span>
          </button>}
    </div>

    {jobs.length > 0 && <ul className="stx-jobs ph-jobs" aria-live="polite">
      {jobs.map(j => <li key={j.id} className={j.status === 'error' ? 'err' : j.status === 'done' ? 'ok' : ''}>
        {j.status === 'running' ? <span className="stx-spin" /> : j.status === 'error' ? <Icon name="x" size={14} /> : j.status === 'done' ? <Icon name="check" size={14} /> : <Icon name="clock" size={14} />}
        <span className="stx-job-t" dir="auto">{j.row?.title || j.title}</span>
        <small>{j.stage}</small>
        {j.progress != null && j.status === 'running' && <span className="tgx-meter" aria-hidden><i style={{ width: `${Math.round(j.progress * 100)}%` }} /></span>}
        {j.status === 'done' && j.row && <button className="tgx-pill done" onClick={() => setOpen(j.row)}>Read</button>}
        {(j.status === 'running' || j.status === 'waiting') && <button className="btn-icon" aria-label={`Stop ${j.title || ''}`} title="Stop" onClick={() => stopJob(j.id)}><Icon name="x" size={12} /></button>}
        {(j.status === 'error' || j.status === 'stopped') && <button className="btn-icon" aria-label="Dismiss" onClick={() => dismiss(j.id)}><Icon name="trash" size={12} /></button>}
      </li>)}
    </ul>}

    <Learn toast={toast} sig={(list || []).map(r => `${r.id}:${r.made}`).join('|')} onOpen={(id, line) => { const r = (list || []).find(x => x.id === id); if (r) setOpen({ ...r, line }); }} />
    {list && list.length > 0 && <>
      <StudyTools list={list} onOpen={setOpen} toast={toast} />
      <h3 className="stx-sub">On this phone</h3>
      <ul className="tgx-series">
        {list.map(r => <li key={r.id} className="tgx-s stx-one">
          <div className="tgx-l done stx-row">
            <button className="stx-open" onClick={() => setOpen(r)}>
              <span className="tgx-l-n" aria-hidden><Icon name={ICON[r.source] || 'file'} size={13} /></span>
              <span className="tgx-l-main">
                <span className="tgx-l-title" dir="auto">{r.title}</span>
                <span className="tgx-l-meta">
                  {r.quality === 'quick' ? <em className="ph-q">Quick · offline</em> : r.quality === 'short' ? <em className="ph-q">Phone AI</em> : <span className="ph-q full">Full</span>}
                  {r.sections ? ` · ${r.sections} sections` : ''}{r.evidence ? ` · ${r.evidence} quotes` : ''} · {new Date(r.made).toLocaleDateString()}
                </span>
              </span>
              <span className="tgx-pill done">Read</span>
            </button>
            {(r.quality === 'short' || r.quality === 'quick') && online && <button className="btn-icon" title="Make full notes with the cloud" aria-label={`Make full notes for ${r.title}`} onClick={() => remakeFull(r)}><Icon name="sparkles" size={14} /></button>}
            <button className="btn-icon" aria-label={`Remove ${r.title}`} onClick={() => removeNote(r)}><Icon name="trash" size={14} /></button>
          </div>
        </li>)}
      </ul>
    </>}
    {list && list.length === 0 && !jobs.length && <p className="tgx-hint">Notes you make here are kept on this phone and open without internet.</p>}

    <OfflinePack toast={toast} />
    {open && <Viewer row={open} onClose={() => setOpen(null)} />}
  </section>;
}

// What works right now, and at what quality.
function ModeCard({ online, caps }) {
  const rows = [
    { what: 'YouTube and web pages', ok: online, how: online ? 'Cloud' : 'Needs internet' },
    { what: 'Photos and scanned books', ok: online || caps.ocr, how: online ? 'Cloud' : caps.ocr ? 'Phone' : 'Download "Read pictures"' },
    { what: 'Recordings, audio, Telegram', ok: online || caps.stt, how: online ? 'Cloud' : caps.stt ? 'Phone (slower)' : 'Download "Listen to audio"' },
    { what: 'Notes', ok: true, how: online ? 'Full notes (cloud AI)' : caps.llm && !native.llmTooSlow() ? 'Quick notes now, phone AI polish after' : 'Quick notes now (full when online)' },
  ];
  return <div className={`ph-mode ${online ? 'on' : 'off'}`}>
    <div className="ph-mode-h">
      <Icon name={online ? 'globe' : 'wifi-off'} size={16} />
      <b>{online ? 'Online · your PC is off' : 'Offline'}</b>
      <small>{online ? 'The cloud does the work.' : 'The phone does the work with its own AI.'}</small>
    </div>
    <ul>
      {rows.map(r => <li key={r.what} className={r.ok ? 'ok' : 'no'}>
        <Icon name={r.ok ? 'check' : 'x'} size={12} /><span>{r.what}</span><small>{r.how}</small>
      </li>)}
    </ul>
  </div>;
}

function OfflinePack({ toast }) {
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
  return <details className="ph-pack">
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

export function Viewer({ row, onClose, html: given }) {
  const [html, setHtml] = useState(given || null);
  const frame = useRef(null);
  useEffect(() => { if (!given) Storage.get(htmlKey(row.id)).then(h => setHtml(h || '<p style="font:16px sans-serif;padding:20px">These notes were not found on this phone.</p>')); }, [row.id, given]);
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, [onClose]);
  // "Save" on a line of the page (engine/study_page.py) arrives here.
  useEffect(() => {
    const f = (e) => {
      const m = e.source === frame.current?.contentWindow && e.data?.fahmMark;
      if (m && Number.isInteger(m.line)) saveProgress({ marks: { [`${row.id}:${m.line}`]: { at: Date.now(), id: row.id, line: m.line, text: String(m.text).slice(0, 1500), title: row.title, off: false } } });
    };
    window.addEventListener('message', f); return () => window.removeEventListener('message', f);
  }, [row.id, row.title]);
  const print = () => { if (!native.printToPdf(html, row.title)) frame.current?.contentWindow?.print(); };
  return <div className="stx-viewer" role="dialog" aria-modal="true" aria-label={row.title}>
    <div className="stx-viewer-bar">
      <button className="btn-ghost" onClick={onClose}><Icon name="x" size={14} /> Close</button>
      <span className="stx-viewer-t" dir="auto">{row.title}</span>
      <button className="btn-ghost" onClick={print} disabled={!html}><Icon name="download" size={14} /> PDF</button>
    </div>
    {html && <iframe ref={frame} title={row.title} onLoad={() => { if (row.line) frame.current?.contentDocument?.getElementById(`l${row.line}`)?.scrollIntoView({ block: 'center' }); }} srcDoc={html} sandbox="allow-scripts allow-modals allow-same-origin allow-popups" />}
  </div>;
}
