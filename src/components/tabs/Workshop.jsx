import { useMemo, useRef, useState } from 'react';
import { fileName } from '../../lib/names.js';
import Icon from '../Icon.jsx';
import StudyCards from '../StudyCards.jsx';
import { friendly } from '../Toast.jsx';
import { useEngine, uploadForTranscription, transcribeJob } from '../../lib/engine.js';
import { native } from '../../lib/native.js';
import { transcript as hearFile, work } from '../../lib/phoneJobs.js';
import { buildPayloadFromVideos } from '../../lib/ingest.js';
import { fmtTime, download } from '../../lib/transcript.js';
import { ocrImage, groundedSummary, meetingMinutes, checkClaim, guessLang, ts } from '../../lib/textTools.js';

// Workshop: tools that work on any text, a picture, or your own file —
// read Arabic text from pictures, transcribe a file, grounded summary,
// study cards, meeting minutes, claim check.

const TOOLS = [
  { id: 'transcribe', icon: 'mic', en: 'Transcribe a file', ar: 'تفريغ ملف' },
  { id: 'ocr', icon: 'file', en: 'Text from pictures', ar: 'قراءة النص من الصور' },
  { id: 'summary', icon: 'sparkles', en: 'Summary', ar: 'ملخص' },
  { id: 'cards', icon: 'book', en: 'Study cards', ar: 'بطاقات المراجعة' },
  { id: 'minutes', icon: 'list', en: 'Meeting minutes', ar: 'محضر اجتماع' },
  { id: 'claim', icon: 'target', en: 'Check a claim', ar: 'تحقق من ادعاء' },
];

function hashText(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + s.length.toString(36);
}

function Quote({ q, time }) {
  if (!q) return <span className="ws-unproven">no exact quote found</span>;
  return <span className="ws-quote">«{q}»{time != null && <span className="tf-ts-static"> {ts(time)}</span>}</span>;
}

export default function WorkshopTab({ data, toast, onAdded }) {
  const engine = useEngine();
  const [tool, setTool] = useState('ocr');
  const [source, setSource] = useState('');
  const [sourceVideo, setSourceVideo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [claim, setClaim] = useState('');
  const abortRef = useRef(null);

  // ---- videos with transcripts, usable as a source
  const videosWithText = useMemo(() => (data?.videos || []).filter(v => data?.transcripts?.[v.id]?.text), [data]);
  const srcSegments = sourceVideo ? data?.transcripts?.[sourceVideo]?.segments : null;
  const pickVideo = (id) => {
    setSourceVideo(id);
    setSource(id ? (data.transcripts[id].text || '') : '');
    setResult(null);
  };
  const lang = guessLang(source);

  const run = async (fn) => {
    setBusy(true); setError(''); setResult(null);
    const ac = new AbortController(); abortRef.current = ac;
    try { setResult(await fn(ac.signal)); }
    catch (e) { if (!ac.signal.aborted) setError(friendly(e.message || String(e))); }
    setBusy(false); abortRef.current = null;
  };

  // ---- OCR
  const [ocrFiles, setOcrFiles] = useState([]); // [{name, preview, text, status}]
  const ocrInput = useRef(null);
  const addOcrFiles = (files) => {
    const list = [...files].filter(f => f.type.startsWith('image/'));
    if (!list.length) return;
    const items = list.map(f => ({ file: f, name: f.name || 'pasted image', preview: URL.createObjectURL(f), text: '', status: 'waiting' }));
    setOcrFiles(prev => [...prev, ...items]);
  };
  const runOcr = async () => {
    setBusy(true); setError('');
    const next = [...ocrFiles];
    for (let i = 0; i < next.length; i++) {
      if (next[i].status === 'done') continue;
      next[i] = { ...next[i], status: 'reading' }; setOcrFiles([...next]);
      try { next[i] = { ...next[i], text: await ocrImage(next[i].file), status: 'done' }; }
      catch (e) { next[i] = { ...next[i], status: 'error', text: e.message }; }
      setOcrFiles([...next]);
    }
    setBusy(false);
  };
  const ocrText = ocrFiles.filter(f => f.status === 'done' && f.text).map(f => f.text).join('\n\n');

  // Handwritten class notes -> a reading document: the text of all pages, in
  // the order they were added, becomes a library item and opens on تفريغ,
  // which adds headings, paragraphs, highlights, a summary and key terms.
  const makeReadingNotes = async () => {
    const first = ocrText.split('\n').map(l => l.replace(/^[#*\s\-–•]+/, '').trim()).find(l => l.length > 3) || 'Class notes';
    const title = first.slice(0, 80);
    const id = 'notes-' + hashText(ocrText);
    const lang = guessLang(ocrText);
    const video = {
      id, title, uploader: 'Your notes', url: '', thumbnail: null, duration: 0, duration_hms: '',
      content_lang: lang, transcript: ocrText, transcript_lang: lang, transcript_source: 'pictures',
      segments: [], bullets: [], tools_mentioned: [], description_links: [], source: 'notes',
    };
    const payload = buildPayloadFromVideos([video], title, { id, url: '' });
    payload.synthesis_md = `# ${title}\n\n_${ocrFiles.length} page${ocrFiles.length === 1 ? '' : 's'} of notes, read on ${new Date().toLocaleDateString()}_`;
    toast?.push('Opening your notes as a reading document…', { type: 'success' });
    await onAdded?.({ title, source: 'notes', videoCount: 1, language: lang || 'ar' }, payload, { ...video, _tab: 'tafrigh' });
  };

  // ---- file transcription (engine)
  const [upload, setUpload] = useState(null); // {name, stage, progress}
  const [upLang, setUpLang] = useState('auto');
  const fileInput = useRef(null);
  // No PC: the cloud listens, and the phone's own model does it with no internet.
  const hearHere = async (file, ac) => {
    let path = null; work.other++;
    const stop = () => native.stopAll(); ac.signal.addEventListener('abort', stop);
    try {
      if (native.ok) { setUpload({ name: file.name, stage: 'Saving the file on the phone', progress: 0 }); path = await native.saveBlob(file, file.name || 'media'); }
      const r = await hearFile({ path, blob: path ? null : file, name: file.name, mime: file.type }, (s, p) => {
        if (ac.signal.aborted) throw new Error('stopped');
        setUpload(u => ({ ...(u || { name: file.name }), stage: s.replace(/[\s…]*\d+%/, ''), progress: p || 0 }));
      });
      if (ac.signal.aborted) throw new Error('stopped');
      if (!(r.text || '').trim() && !r.segments?.length) throw new Error('No speech was found in this file.');
      const text = r.text || r.segments.map(s => s.text).join(' ');
      return { id: `file-${hashText(file.name + text)}`, title: file.name.replace(/\.[^.]+$/, ''), source: r.heardOn === 'phone' ? 'phone' : 'whisper',
        r: { text, segments: r.segments || [], duration: r.duration || 0, lang: !r.lang || r.lang === 'auto' ? guessLang(text) : r.lang } };
    } finally { work.other--; ac.signal.removeEventListener('abort', stop); if (path) native.deleteFile(path); }
  };
  const hearOnPc = async (file, ac) => {
    const up = await uploadForTranscription(file, { language: upLang, signal: ac.signal, onProgress: p => setUpload(u => ({ ...u, progress: p })) });
    let job = up.job;
    while (!['done', 'error', 'canceled'].includes(job.status)) {
      if (ac.signal.aborted) throw new Error('stopped');
      setUpload(u => ({ ...u, stage: job.stage === 'transcribing' || job.status === 'running' ? 'Transcribing' : 'Waiting', progress: job.progress || 0 }));
      await new Promise(r => setTimeout(r, 1500));
      job = await transcribeJob(job.id);
    }
    if (job.status !== 'done') throw new Error(job.error || 'Transcription failed.');
    return { id: up.video_id, title: up.title, source: 'whisper', r: job.result };
  };
  const transcribeFile = async (file) => {
    if (!file) return;
    setError(''); setUpload({ name: file.name, stage: 'Uploading', progress: 0 });
    const ac = new AbortController(); abortRef.current = ac;
    try {
      const up = engine.online ? await hearOnPc(file, ac) : await hearHere(file, ac), r = up.r;
      const video = {
        id: up.id, title: up.title, uploader: 'You', url: '', thumbnail: null,
        duration: r.duration, duration_hms: r.duration ? fmtTime(r.duration) : '',
        content_lang: r.lang, transcript: r.text, transcript_lang: r.lang, transcript_source: up.source,
        segments: r.segments, bullets: [], tools_mentioned: [], description_links: [], source: 'upload',
      };
      const payload = buildPayloadFromVideos([video], up.title, { id: up.id, url: '' });
      payload.synthesis_md = `# ${up.title}\n\n_Your file, transcribed on ${new Date().toLocaleDateString()}_`;
      setUpload(u => ({ ...u, stage: 'Done', progress: 1 }));
      toast?.push('Transcribed. Opening it…', { type: 'success' });
      await onAdded?.({ title: up.title, source: 'upload', videoCount: 1, language: r.lang || 'en' }, payload, video);
    } catch (e) {
      if (!ac.signal.aborted) setError(friendly(e.message || String(e)));
      setUpload(null);
    }
    abortRef.current = null;
  };

  const needsSource = ['summary', 'cards', 'minutes', 'claim'].includes(tool);

  return (
    <div className="ws">
      <div className="ws-tools">
        {TOOLS.map(t => (
          <button key={t.id} className={`ws-tool ${tool === t.id ? 'active' : ''}`} onClick={() => { setTool(t.id); setResult(null); setError(''); }}>
            <Icon name={t.icon} size={16} />
            <span className="ws-tool-en">{t.en}</span>
            <span className="ws-tool-ar">{t.ar}</span>
          </button>
        ))}
      </div>

      {/* ---------------- transcribe a file */}
      {tool === 'transcribe' && <section className="card p-4">
        <h3 className="ws-h">Transcribe your own audio or video</h3>
        <>
            <p className="text-sm mb-3" style={{ color: 'var(--text-2)' }}>{engine.online
              ? 'MP3, WAV, M4A, MP4, MKV… up to 4 GB. The file is kept in your Downloads folder, and the transcript opens as a new item, ready for تفريغ, Ask and study cards.'
              : 'MP3, WAV, M4A, MP4… The cloud listens. With no internet, the phone listens with its offline pack.'}</p>
            <div className="flex flex-wrap items-center gap-2">
              {engine.online && <select className="input-base" value={upLang} onChange={e => setUpLang(e.target.value)} style={{ width: 'auto' }}>
                <option value="auto">Language: auto</option>
                <option value="ar">العربية</option>
                <option value="en">English</option>
                <option value="fr">Français</option>
              </select>}
              <input ref={fileInput} type="file" accept="audio/*,video/*,.mkv" hidden onChange={e => transcribeFile(e.target.files?.[0])} />
              <button className="btn-primary" disabled={!!upload && upload.stage !== 'Done'} onClick={() => fileInput.current?.click()}><Icon name="upload" size={14} /> Choose a file</button>
              {upload && upload.stage !== 'Done' && <button className="btn-ghost" onClick={() => abortRef.current?.abort()}><Icon name="x" size={14} /> Stop</button>}
            </div>
            {upload && <div className="mt-3">
              <div className="text-xs mb-1" style={{ color: 'var(--text-2)' }}>{upload.name} · {upload.stage} {Math.round((upload.progress || 0) * 100)}%</div>
              <div className="tf-bar"><div style={{ width: `${Math.round((upload.progress || 0) * 100)}%` }} /></div>
            </div>}
          </>
      </section>}

      {/* ---------------- OCR */}
      {tool === 'ocr' && <section className="card p-4"
        onPaste={e => addOcrFiles(e.clipboardData?.files || [])}
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); addOcrFiles(e.dataTransfer.files); }}>
        <h3 className="ws-h">Read text from pictures</h3>
        <p className="text-sm mb-3" style={{ color: 'var(--text-2)' }}>Photos of handwritten class notes, book pages, slides or screenshots. Add pages in reading order, then press Make reading notes. Arabic is kept letter for letter, with harakat when printed. Drop, paste, or pick pictures.</p>
        <input ref={ocrInput} type="file" accept="image/*" multiple hidden onChange={e => { addOcrFiles(e.target.files); e.target.value = ''; }} />
        <div className="flex flex-wrap gap-2 mb-3">
          <button className="btn-ghost" onClick={() => ocrInput.current?.click()}><Icon name="upload" size={14} /> Add pictures</button>
          {ocrFiles.some(f => f.status !== 'done') && <button className="btn-primary" disabled={busy} onClick={runOcr}><Icon name="sparkles" size={14} /> {busy ? 'Reading…' : 'Read text'}</button>}
          {ocrText && <>
            <button className="btn-ghost" onClick={() => { navigator.clipboard?.writeText(ocrText); toast?.push('Copied', { type: 'success' }); }}><Icon name="copy" size={14} /> Copy</button>
            <button className="btn-ghost" onClick={() => download(fileName({ title: ocrText.trim().split('\n')[0].slice(0, 80) }, 'ocr', 'txt'), ocrText)}><Icon name="download" size={14} /> .txt</button>
            <button className="btn-primary" onClick={makeReadingNotes}><Icon name="book" size={14} /> Make reading notes</button>
            <button className="btn-ghost" onClick={() => { setSource(ocrText); setSourceVideo(''); setTool('summary'); }}><Icon name="sparkles" size={14} /> Use this text</button>
          </>}
          {ocrFiles.length > 0 && <button className="btn-ghost" onClick={() => setOcrFiles([])}><Icon name="trash" size={14} /> Clear</button>}
        </div>
        {ocrFiles.map((f, i) => (
          <div key={i} className="ws-ocr">
            <img src={f.preview} alt="" />
            <div className="ws-ocr-text" dir="auto">
              {f.status === 'waiting' && <span style={{ color: 'var(--text-3)' }}>Waiting…</span>}
              {f.status === 'reading' && <span style={{ color: 'var(--text-2)' }}>Reading…</span>}
              {f.status === 'error' && <span style={{ color: 'var(--danger, #e57373)' }}>{f.text}</span>}
              {f.status === 'done' && (f.text || <span style={{ color: 'var(--text-3)' }}>No text in this picture.</span>)}
            </div>
          </div>
        ))}
      </section>}

      {/* ---------------- source for text tools */}
      {needsSource && <section className="card p-4 mb-3">
        <div className="flex flex-wrap items-center gap-2 mb-2">
          <h3 className="ws-h" style={{ margin: 0 }}>Source text</h3>
          {videosWithText.length > 0 && <select className="input-base" style={{ width: 'auto', maxWidth: '100%' }} value={sourceVideo} onChange={e => pickVideo(e.target.value)}>
            <option value="">Paste text, or pick a video…</option>
            {videosWithText.map(v => <option key={v.id} value={v.id}>{(v.title || v.id).slice(0, 70)}</option>)}
          </select>}
          <span className="text-xs" style={{ color: 'var(--text-3)' }}>{source.length.toLocaleString()} characters</span>
        </div>
        <textarea className="input-base ws-source" dir="auto" rows={6} value={source}
          onChange={e => { setSource(e.target.value); setSourceVideo(''); setResult(null); }}
          placeholder="Paste a lesson, an article, a meeting transcript…" />
      </section>}

      {tool === 'summary' && <section>
        <button className="btn-primary mb-3" disabled={busy || !source.trim()} onClick={() => run(s => groundedSummary(source, { lang, segments: srcSegments, signal: s }))}>
          <Icon name="sparkles" size={14} /> {busy ? 'Working…' : 'Summarise'}
        </button>
        {result && <div className="card p-4" dir="auto">
          {result.title && <h3 className="tf-title" style={{ fontSize: '1.15rem' }}>{result.title}</h3>}
          {result.overview && <p className="mb-3" style={{ color: 'var(--text-1)' }}>{result.overview}</p>}
          <ol className="tf-list">{result.points.map((p, i) => <li key={i}><div>{p.point}</div><Quote q={p.quote} time={p.time} /></li>)}</ol>
        </div>}
      </section>}

      {tool === 'cards' && <section className="card p-4">
        <StudyCards storeKey={source.trim() ? `cards:${sourceVideo || hashText(source)}` : null} text={source} segments={srcSegments} lang={lang} title="study-cards" />
      </section>}

      {tool === 'minutes' && <section>
        <button className="btn-primary mb-3" disabled={busy || !source.trim()} onClick={() => run(s => meetingMinutes(source, { lang, segments: srcSegments, signal: s }))}>
          <Icon name="sparkles" size={14} /> {busy ? 'Working…' : 'Write minutes'}
        </button>
        {result && <div className="card p-4" dir="auto">
          {result.title && <h3 className="tf-title" style={{ fontSize: '1.15rem' }}>{result.title}</h3>}
          {result.summary && <p className="mb-3" style={{ color: 'var(--text-1)' }}>{result.summary}</p>}
          <h4 className="ws-sub">Decisions</h4>
          {result.decisions.length ? <ul className="tf-list">{result.decisions.map((d, i) => <li key={i}><div>{d.text}</div><Quote q={d.quote} time={d.time} /></li>)}</ul> : <p className="text-sm" style={{ color: 'var(--text-3)' }}>None found.</p>}
          <h4 className="ws-sub">Tasks</h4>
          {result.tasks.length ? <ul className="tf-list">{result.tasks.map((t, i) => <li key={i}>
            <div>{t.task}{t.owner && <span className="chip ms-2">{t.owner}</span>}{t.due && <span className="chip ms-2">{t.due}</span>}</div><Quote q={t.quote} time={t.time} />
          </li>)}</ul> : <p className="text-sm" style={{ color: 'var(--text-3)' }}>None found.</p>}
          {result.open_questions.length > 0 && <><h4 className="ws-sub">Open questions</h4><ul className="tf-list">{result.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul></>}
        </div>}
      </section>}

      {tool === 'claim' && <section>
        <div className="flex flex-wrap gap-2 mb-3">
          <input className="input-base" style={{ flex: '1 1 220px' }} dir="auto" value={claim} onChange={e => setClaim(e.target.value)} placeholder="Type a claim to check against the source…" />
          <button className="btn-primary" disabled={busy || !source.trim() || !claim.trim()} onClick={() => run(s => checkClaim(source, claim, { segments: srcSegments, signal: s }))}>
            <Icon name="target" size={14} /> {busy ? 'Checking…' : 'Check'}
          </button>
        </div>
        {result && <div className="card p-4" dir="auto">
          <span className={`ws-verdict v-${result.unproven ? 'unproven' : result.verdict}`}>
            {result.unproven ? 'Not proven' : { supports: 'Supported', contradicts: 'Contradicted', partly: 'Partly supported', not_mentioned: 'Not mentioned' }[result.verdict]}
          </span>
          {result.quote && <blockquote className="sc-quote">«{result.quote}»{result.time != null && <span className="tf-ts-static"> {ts(result.time)}</span>}</blockquote>}
          {result.explanation && <p className="mt-2" style={{ color: 'var(--text-1)' }}>{result.explanation}</p>}
        </div>}
      </section>}

      {busy && needsSource && tool !== 'cards' && <button className="btn-ghost mt-2" onClick={() => abortRef.current?.abort()}><Icon name="x" size={14} /> Stop</button>}
      {error && <div className="card p-3 mt-3 text-sm" style={{ color: 'var(--danger, #e57373)' }}>{error}</div>}
    </div>
  );
}
