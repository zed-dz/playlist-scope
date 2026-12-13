import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../../Icon.jsx';
import { LANG_LABELS, langKey, isRTL } from '../../../lib/i18n.js';
import { highlightMatches } from '../../../lib/markdown.jsx';
import { activeIndex, download, fmtTime, SOURCE_LABELS, toSRT, toVTT, transcriptText } from '../../../lib/transcript.js';
import {
  useEngine, startTranscription, transcribeJob, cancelTranscription, polishLines, translateLines,
} from '../../../lib/engine.js';
import { slugify } from '../../../lib/format.js';

const LANGS = [
  { id: 'auto', label: 'Auto-detect' },
  { id: 'ar', label: 'العربية' },
  { id: 'en', label: 'English' },
  { id: 'fr', label: 'Français' },
];
const TRANSLATE_TO = [
  { id: 'en', label: 'English' }, { id: 'ar', label: 'العربية' }, { id: 'fr', label: 'Français' },
  { id: 'es', label: 'Español' }, { id: 'de', label: 'Deutsch' }, { id: 'pt', label: 'Português' },
];
const BATCH = 60;

export default function TranscriptTab({
  video, transcriptObj, onUpdate, currentTime, onSeek, toast,
  ttsAvail, ttsStatus, playTTS, stopTTS, legacyTranslate,
}) {
  const engine = useEngine();
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const [view, setView] = useState('original'); // original | <lang code>
  const [job, setJob] = useState(null);        // whisper job snapshot
  const [wLang, setWLang] = useState('auto');
  const [busy, setBusy] = useState(null);       // {kind, done, total}
  const listRef = useRef(null);
  const lastActive = useRef(-1);

  const translations = transcriptObj?.translations || {};
  const segments = view === 'original' ? (transcriptObj?.segments || []) : (translations[view] || []);
  const hasSegments = segments.length > 0;
  const lang = view === 'original' ? (transcriptObj?.lang || video.content_lang || 'en') : view;
  const rtl = isRTL(lang);
  const source = SOURCE_LABELS[transcriptObj?.source] || null;

  const active = hasSegments ? activeIndex(segments, currentTime || 0) : -1;

  // Keep the playing line in view.
  useEffect(() => {
    if (!follow || active < 0 || active === lastActive.current || query) return;
    lastActive.current = active;
    const el = listRef.current?.querySelector(`[data-i="${active}"]`);
    if (el && listRef.current) {
      const box = listRef.current;
      const top = el.offsetTop - box.offsetTop - box.clientHeight / 3;
      box.scrollTo({ top, behavior: 'smooth' });
    }
  }, [active, follow, query]);

  const matches = useMemo(() => {
    if (!query.trim() || !hasSegments) return null;
    const q = query.trim().toLowerCase();
    return new Set(segments.map((s, i) => (s.text.toLowerCase().includes(q) ? i : -1)).filter(i => i >= 0));
  }, [query, segments, hasSegments]);

  // ---------------------------------------------------------------- Whisper
  const runWhisper = async () => {
    try {
      const j = await startTranscription({ videoId: video.id, url: video.url, language: wLang, title: video.title });
      setJob(j);
      toast.push('Whisper started on your GPU', { type: 'info' });
      for (;;) {
        await new Promise(r => setTimeout(r, 1200));
        const s = await transcribeJob(j.id);
        setJob(s);
        if (s.status === 'done') {
          const r = s.result;
          onUpdate({ lang: r.lang, text: r.text, segments: r.segments, source: 'whisper', model: r.model, translations: {} });
          setView('original');
          toast.push(`Transcribed: ${r.segments.length} lines (${LANG_LABELS[r.lang]?.label || r.lang})`, { type: 'success' });
          break;
        }
        if (s.status === 'error' || s.status === 'canceled') {
          if (s.status === 'error') toast.push('Whisper failed: ' + (s.error || '').slice(0, 120), { type: 'error', duration: 8000 });
          break;
        }
      }
    } catch (e) {
      toast.push('Could not start Whisper: ' + e.message.slice(0, 120), { type: 'error' });
    }
    setJob(null);
  };

  // ---------------------------------------------------------------- AI polish / translate (batched, timestamps kept)
  const runBatched = async (kind, target) => {
    const base = transcriptObj.segments;
    const out = [];
    let changed = 0;
    setBusy({ kind, done: 0, total: base.length });
    try {
      for (let i = 0; i < base.length; i += BATCH) {
        const chunk = base.slice(i, i + BATCH);
        const lines = chunk.map(s => s.text);
        const res = kind === 'polish' ? await polishLines(lines, video.title) : await translateLines(lines, target, video.title);
        res.lines.forEach((t, k) => out.push({ ...chunk[k], text: t }));
        changed += res.changed || 0;
        setBusy({ kind, done: Math.min(base.length, i + BATCH), total: base.length });
      }
      if (kind === 'polish') {
        onUpdate({ ...transcriptObj, segments: out, text: out.map(s => s.text).join(' '), polished: true });
        toast.push(`AI polish done — ${changed} lines fixed`, { type: 'success' });
      } else {
        onUpdate({ ...transcriptObj, translations: { ...translations, [target]: out } });
        setView(target);
        toast.push(`Translated to ${TRANSLATE_TO.find(l => l.id === target)?.label || target}`, { type: 'success' });
      }
    } catch (e) {
      toast.push(`${kind === 'polish' ? 'Polish' : 'Translation'} stopped: ${e.message.slice(0, 120)}`, { type: 'error', duration: 8000 });
    }
    setBusy(null);
  };

  const onTranslate = (target) => {
    if (!target) return;
    if (translations[target]) { setView(target); return; }
    if (engine.online && transcriptObj?.segments?.length) runBatched('translate', target);
    else legacyTranslate?.(target);
  };

  // ---------------------------------------------------------------- export
  const base = `${video.index || 1}_${slugify(video.title) || video.id}_${lang}`;
  const plain = hasSegments ? segments.map(s => s.text).join('\n') : transcriptText(transcriptObj);
  const exportAs = (fmt) => {
    if (fmt === 'srt') download(`${base}.srt`, toSRT(segments));
    else if (fmt === 'vtt') download(`${base}.vtt`, toVTT(segments), 'text/vtt');
    else if (fmt === 'md') download(`${base}.md`, `# ${video.title}\n\n${video.url}\n\n` + (hasSegments ? segments.map(s => `**[${fmtTime(s.start)}]** ${s.text}`).join('\n\n') : plain), 'text/markdown');
    else download(`${base}.txt`, plain);
  };

  const whisperRunning = job && ['queued', 'running'].includes(job.status);

  if (!transcriptObj && !engine.online) {
    return (
      <div className="empty-state">
        <div className="display text-2xl">No transcript</div>
        <p>Start the local engine to read captions or transcribe this video with Whisper.</p>
      </div>
    );
  }

  return (
    <div className="animate-in">
      {/* Source + Whisper bar */}
      <div className="card p-4 mb-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="text-xs flex items-center gap-2 flex-wrap" style={{ color: 'var(--text-2)' }}>
          {source && <span className={`chip chip-${source.tone}`}>{source.label}</span>}
          {transcriptObj?.polished && <span className="chip chip-success">AI-polished</span>}
          {transcriptObj && <span>{LANG_LABELS[langKey(transcriptObj.lang)]?.label || transcriptObj.lang}</span>}
          {hasSegments && <span>· <span className="num">{transcriptObj.segments.length}</span> lines</span>}
          {transcriptObj?.source === 'youtube_auto' && (
            <span style={{ color: 'var(--accent-bright)' }}>Auto-captions miss words — Whisper is much more accurate.</span>
          )}
        </div>
        {engine.online && (
          <div className="flex items-center gap-2 flex-wrap">
            <select className="input-base text-xs" value={wLang} onChange={e => setWLang(e.target.value)}
                    disabled={whisperRunning} style={{ width: 'auto', padding: '0.3rem 0.6rem' }} title="Spoken language">
              {LANGS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            {whisperRunning ? (
              <button className="btn-ghost text-xs" onClick={() => cancelTranscription(job.id)}><Icon name="x" size={12} /> Stop</button>
            ) : (
              <button className="btn-primary text-xs" onClick={runWhisper} disabled={!!busy}>
                <Icon name="mic" size={12} /> {transcriptObj?.source === 'whisper' ? 'Re-transcribe' : 'Transcribe with Whisper'}
              </button>
            )}
          </div>
        )}
        {whisperRunning && (
          <div className="w-full">
            <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-2)' }}>
              <span>{job.status === 'queued' ? 'Waiting for the GPU…' : job.stage === 'audio' ? 'Getting the audio…' : job.stage === 'loading model' ? 'Loading Whisper large-v3…' : 'Transcribing…'}</span>
              <span className="num">{Math.round((job.progress || 0) * 100)}%</span>
            </div>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${(job.progress || 0) * 100}%` }} /></div>
          </div>
        )}
      </div>

      {!transcriptObj ? (
        <div className="empty-state">
          <div className="display text-2xl">No transcript yet</div>
          <p>Press <strong>Transcribe with Whisper</strong>. A 10-minute video takes about 30 seconds on your GPU.</p>
        </div>
      ) : (
        <>
          {/* Toolbar */}
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <div className="relative flex-1 min-w-[180px]">
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search in transcript…"
                     className="input-base text-sm" style={{ paddingLeft: 30 }} />
              <span style={{ position: 'absolute', left: 9, top: 9, color: 'var(--text-3)' }}><Icon name="search" size={13} /></span>
              {matches && <span className="num text-xs" style={{ position: 'absolute', right: 10, top: 9, color: 'var(--text-2)' }}>{matches.size}</span>}
            </div>
            {Object.keys(translations).length > 0 && (
              <select className="input-base text-xs" value={view} onChange={e => setView(e.target.value)} style={{ width: 'auto', padding: '0.3rem 0.6rem' }}>
                <option value="original">Original</option>
                {Object.keys(translations).map(l => <option key={l} value={l}>{TRANSLATE_TO.find(x => x.id === l)?.label || l}</option>)}
              </select>
            )}
            <select className="input-base text-xs" value="" disabled={!!busy || whisperRunning}
                    onChange={e => onTranslate(e.target.value)} style={{ width: 'auto', padding: '0.3rem 0.6rem' }}>
              <option value="">Translate…</option>
              {TRANSLATE_TO.filter(l => l.id !== langKey(transcriptObj.lang)).map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            {engine.online && hasSegments && view === 'original' && (
              <button className="btn-ghost text-xs" onClick={() => runBatched('polish')} disabled={!!busy || whisperRunning}
                      title="Fix spelling, punctuation and misheard words. Timestamps stay the same.">
                <Icon name="sparkles" size={12} /> Polish with AI
              </button>
            )}
            {hasSegments && (
              <button className={`btn-ghost text-xs ${follow ? 'active' : ''}`} onClick={() => setFollow(f => !f)}
                      title="Scroll with the video">
                <Icon name="target" size={12} /> {follow ? 'Following' : 'Follow'}
              </button>
            )}
            {ttsAvail && (
              <button className="btn-ghost text-xs" onClick={playTTS}>
                <Icon name={ttsStatus === 'speaking' ? 'pause' : 'play'} size={12} /> {ttsStatus === 'speaking' ? 'Pause' : ttsStatus === 'paused' ? 'Resume' : 'Listen'}
              </button>
            )}
            {ttsAvail && ttsStatus !== 'idle' && <button className="btn-ghost text-xs" onClick={stopTTS}><Icon name="x" size={12} /></button>}
            <button className="btn-ghost text-xs" onClick={() => { navigator.clipboard.writeText(plain); toast.push('Copied', { type: 'success' }); }}>
              <Icon name="copy" size={12} /> Copy
            </button>
            <div className="export-group">
              {hasSegments && <button className="btn-ghost text-xs" onClick={() => exportAs('srt')}>.srt</button>}
              {hasSegments && <button className="btn-ghost text-xs" onClick={() => exportAs('vtt')}>.vtt</button>}
              <button className="btn-ghost text-xs" onClick={() => exportAs('txt')}>.txt</button>
              <button className="btn-ghost text-xs" onClick={() => exportAs('md')}>.md</button>
            </div>
          </div>

          {busy && (
            <div className="mb-3">
              <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-2)' }}>
                <span>{busy.kind === 'polish' ? 'Polishing with AI…' : 'Translating line by line…'}</span>
                <span className="num">{busy.done}/{busy.total}</span>
              </div>
              <div className="bar-track"><div className="bar-fill" style={{ width: `${(busy.done / Math.max(1, busy.total)) * 100}%` }} /></div>
            </div>
          )}

          {hasSegments ? (
            <div ref={listRef} className={`card transcript-list ${rtl ? 'rtl-content' : ''}`}>
              {segments.map((s, i) => {
                if (matches && !matches.has(i)) return null;
                return (
                  <div key={i} data-i={i} className={`tline ${i === active ? 'tline-active' : ''}`} onClick={() => onSeek(s.start)}>
                    <button className="tline-time num" onClick={(e) => { e.stopPropagation(); onSeek(s.start); }}>{fmtTime(s.start)}</button>
                    <span className="tline-text">{query ? highlightMatches(s.text, query.trim()) : s.text}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={`card p-6 ${rtl ? 'rtl-content' : ''}`}
                 style={{ maxHeight: '60vh', overflowY: 'auto', lineHeight: rtl ? '2' : '1.8', color: 'var(--text-1)', whiteSpace: 'pre-wrap' }}>
              {query ? highlightMatches(plain, query.trim()) : plain}
              {engine.online && (
                <p className="text-xs mt-4" style={{ color: 'var(--text-3)' }}>This transcript has no timestamps. Transcribe with Whisper to get clickable, timed lines.</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
