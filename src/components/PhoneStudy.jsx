import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import Learn from './Learn.jsx';
import LessonList from './LessonList.jsx';
import { useViewer, lessonRow } from './Viewer.jsx';
import Backup from './Backup.jsx';
import Storage from './Storage.jsx';
import More from './More.jsx';
import { useProgress } from '../hooks/useProgress.js';
import { loadDocs } from '../lib/learn.js';
import { copies, deleteCopy, remakeCopy, lessonPdf } from '../lib/keepNotes.js';
import { makeBook } from '../lib/studyTools.js';
import { fileName } from '../lib/names.js';
import { pageOf } from '../lib/phonePacks.js';
import LessonPacks from './LessonPacks.jsx';
import TeachFinder from './TeachFinder.jsx';
import Following from './Following.jsx';
import { startFollowing } from '../lib/followPhone.js';
import { phoneItem, Empty } from './tabs/Study.jsx';
import { firstLink, isVideoLink } from '../lib/links.js';
import { friendly } from './Toast.jsx';
import { native } from '../lib/native.js';
import { subscribe, listNotes, onNotes, removeNote, addLink, addFiles, addMedia, remakeFull, dismiss, stopJob, online as isOnline } from '../lib/phoneJobs.js';

// Study without the PC: everything runs on this phone, with the cloud when there
// is internet and the phone's own AI models when there is none.

function useOnline() {
  const [on, setOn] = useState(isOnline());
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false);
    window.addEventListener('online', a); window.addEventListener('offline', b);
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  return on;
}

export const AddHead = () => <h2 className="stx-h add-h">Learn from anything</h2>;

/** The same link, for more than notes: read a playlist, or save the video. */
export function Explore({ link, onExplore, onDownload }) {
  const url = firstLink(link || '');
  if (!url || !isVideoLink(url)) return null;
  return <div className="add-more">
    <button type="button" className="btn-ghost" onClick={() => onExplore(url)}><Icon name="library" size={14} /> Read it as a playlist</button>
    <button type="button" className="btn-ghost" onClick={() => onDownload(url)}><Icon name="download" size={14} /> Download it</button>
  </div>;
}

export default function PhoneStudy({ toast, view = 'today', onGoTab, onExplore, onDownload, more }) {
  const online = useOnline();
  const [jobs, setJobs] = useState([]);
  const [list, setList] = useState(null);
  const [link, setLink] = useState(() => { try { const l = localStorage.getItem('ps_study_link') || ''; localStorage.removeItem('ps_study_link'); return l; } catch { return ''; } });
  const [err, setErr] = useState('');
  const [prog, again] = useProgress();
  const [setOpen, viewer] = useViewer(again);
  const [pc, setPc] = useState([]);            // the PC's lessons, from the small copies on this phone
  const [copied, setCopied] = useState(0);
  useEffect(() => { const f = () => { if (!document.hidden) setCopied(n => n + 1); }; window.addEventListener('ps-copied', f); document.addEventListener('visibilitychange', f); return () => { window.removeEventListener('ps-copied', f); document.removeEventListener('visibilitychange', f); }; }, []);
  useEffect(() => { loadDocs({ cached: true }).then(ds => { const have = copies(); setPc(ds.filter(d => !d.onPhone).map(d => ({ video_id: d.id, title: d.title, topic: d.topic, series: d.series, lesson: d.lesson, channel: d.channel, source: '', status: 'done', made: d.made, sections: d.sections?.length || 0, local: true, copy: true, away: !have.has(d.id) }))); }).catch(() => {}); }, [copied]);
  const [rec, setRec] = useState(null);       // {stop, started}
  const [, tick] = useState(0);
  const fileRef = useRef(null), camRef = useRef(null);

  useEffect(() => { startFollowing(); return subscribe(setJobs); }, []);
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
    if (skipped) toast?.push(`${skipped} file${skipped > 1 ? 's were' : ' was'} skipped: that type is not supported.`, { type: 'info' });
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

  const items = useMemo(() => { const own = new Set((list || []).map(r => r.id)); return [...(list || []).map(phoneItem), ...pc.filter(p => !own.has(p.video_id))]; }, [list, pc]);
  const [packReq, setPackReq] = useState(null);
  const [making, setMaking] = useState('');            // a file being made: it takes some seconds
  const file = async (what, f) => { setErr(''); setMaking(what); try { await f(); } catch (e) { setErr(friendly(e.message)); } finally { setMaking(''); } };
  const act = {
    toast, onOpen: (it, place) => it.away ? toast?.push('This lesson is on your PC. It opens when the PC is on.', { type: 'info' }) : setOpen({ id: it.video_id, title: it.title, place, file: lessonRow(it).file }), onRemake: () => {},
    onControl: (it) => (it.copy ? deleteCopy(it.video_id) : removeNote(it.row)),
    onFull: online ? (it) => { if (it.copy) remakeCopy(it); else remakeFull(it.row); toast?.push('Making full notes…'); } : null,
    onPack: (it) => setPackReq(it),
    onShare: (it) => file('Making the PDF…', () => lessonPdf(it)),
    onBook: (name, rows) => file('Making the book…', async () => setOpen({ id: `s:${name}`, title: name, file: fileName({ title: name }, 'book'), html: await makeBook(name, rows.map(r => ({ id: r.video_id, title: r.title }))) })),
  };
  return <section className="tgx-panel stx">
    {err && <div className="tg-err" role="alert">{err}</div>}
    {making && <p className="stx-busy" aria-live="polite"><span className="stx-spin" /> <span>{making}</span></p>}

    {view === 'add' && <>
    <AddHead />
    <form className="stx-add" onSubmit={e => { e.preventDefault(); go(); }}>
      <label className="sr-only" htmlFor="ph-link">Link</label>
      <input id="ph-link" className="input-base" type="url" inputMode="url" autoComplete="off" value={link}
             onChange={e => setLink(e.target.value)} placeholder="Paste any link" />
      <button className="btn-primary" type="submit" disabled={!link.trim()}><Icon name="sparkles" size={14} /> Make notes</button>
    </form>

    <Explore link={link} onExplore={onExplore} onDownload={onDownload} />
    <div className="stx-pick ph-pick">
      <input ref={fileRef} type="file" multiple hidden accept=".pdf,.docx,.epub,.txt,.md,.html,.htm,image/*,audio/*,video/*"
             onChange={e => { pick([...e.target.files]); e.target.value = ''; }} />
      <input ref={camRef} type="file" accept="image/*" capture="environment" multiple hidden
             onChange={e => { pick([...e.target.files]); e.target.value = ''; }} />
      <button className="stx-tile" type="button" onClick={() => fileRef.current?.click()}>
        <Icon name="upload" size={18} /><span><b>Add files</b><small>PDF, Word, EPUB, pictures, audio, video</small></span>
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
    <Following phone toast={toast} />
    <ModeCard online={online} caps={caps} onGoTab={onGoTab} />
    </>}
    {rec && view !== 'add' && <button className="stx-tile ph-rec" type="button" onClick={stopRec}><span className="ph-dot" aria-hidden /><span><b>Stop · {mm(Date.now() - rec.started)}</b><small>Then the notes are made</small></span></button>}

    {jobs.length > 0 && <ul className="stx-jobs ph-jobs" aria-live="polite">
      {jobs.map(j => <li key={j.id} className={j.status === 'error' ? 'err' : j.status === 'done' ? 'ok' : ''}>
        {j.status === 'running' ? <span className="stx-spin" /> : j.status === 'error' ? <Icon name="x" size={14} /> : j.status === 'done' ? <Icon name="check" size={14} /> : <Icon name="clock" size={14} />}
        <span className="stx-job-t" dir="auto">{j.row?.title || j.title}</span>
        <small>{j.stage}</small>
        {j.progress != null && j.status === 'running' && <span className="tgx-meter" aria-hidden><i style={{ width: `${Math.round(j.progress * 100)}%` }} /></span>}
        {j.status === 'done' && j.row?.pack && <button className="tgx-pill done" onClick={() => file('Opening…', async () => setOpen({ id: `${j.row.pack}:${j.row.page || 'd'}`, title: j.row.title, noPdf: true, html: await pageOf({ id: j.row.pack }, j.row.page || 'deck') }))}>{j.row.page ? 'Teaching guide' : 'Slides'}</button>}
        {j.status === 'done' && j.row && !j.row.pack && <button className="tgx-pill done" onClick={() => setOpen(j.row)}>Read</button>}
        {(j.status === 'running' || j.status === 'waiting') && <button className="btn-icon" aria-label={`Stop ${j.title || ''}`} title="Stop" onClick={() => stopJob(j.id)}><Icon name="x" size={12} /></button>}
        {(j.status === 'error' || j.status === 'stopped') && <button className="btn-icon" aria-label="Dismiss" onClick={() => dismiss(j.id)}><Icon name="trash" size={12} /></button>}
      </li>)}
    </ul>}

    {view === 'today' && list && <Learn part="today" toast={toast} onGoTab={onGoTab} sig={(list || []).map(r => `${r.id}:${r.made}`).join('|')} />}
    {view === 'lessons' && list && <>
      <h2 className="stx-h">Lessons</h2>
      {items.length > 0 ? <LessonList items={items} act={act} places={prog?.places} /> : !jobs.length && <Empty onGoTab={onGoTab} />}
      {items.length > 0 && <TeachFinder phone toast={toast} sig={`${items.length}:${copied}:${list[0]?.made || 0}`} show={setOpen} />}
      <Learn part="tools" toast={toast} sig={String(list.length)} />
      <LessonPacks phone toast={toast} request={packReq} onRequestDone={() => setPackReq(null)} />
    </>}
    {view === 'more' && <More {...more} onGoTab={onGoTab} toast={toast}>
      <Storage toast={toast} />
      <Backup toast={toast} />
    </More>}
    {viewer}
  </section>;
}

// What works right now. One line when all is well; what is missing when it is not.
function ModeCard({ online, caps, onGoTab }) {
  const lack = [!caps.ocr && 'pictures', !caps.stt && 'recordings'].filter(Boolean);
  return <div className={`ph-mode ${online ? 'on' : 'off'}`}>
    <div className="ph-mode-h">
      <Icon name={online ? 'globe' : 'wifi-off'} size={16} />
      <b>{online ? (native.hasPc() ? 'Your PC is off. The cloud does the work.' : 'The cloud does the work.') : 'No internet. This phone does the work.'}</b>
      {!online && <small>{lack.length === 2 ? 'Pictures and recordings need the offline pack.' : lack.length ? (caps.stt ? 'Pictures need the offline pack.' : 'Recordings need the offline pack.') : 'Links need the internet. Pictures, books and recordings work now.'}</small>}
    </div>
    {!online && lack.length > 0 && native.ok && <button type="button" className="btn-ghost" onClick={() => onGoTab('more')}>Offline pack</button>}
  </div>;
}
