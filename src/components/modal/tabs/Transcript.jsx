import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../../Icon.jsx';
import { LANG_LABELS, langKey, isRTL } from '../../../lib/i18n.js';
import { highlightMatches } from '../../../lib/markdown.jsx';
import { activeIndex, download, fmtTime, parseTime, SOURCE_LABELS, timestampedText, toSRT, toVTT, transcriptText } from '../../../lib/transcript.js';
import {
  engineState, useEngine, startTranscription, transcribeJob, listTranscriptions, fixWord, cancelTranscription, pauseTranscription, transcriptFor, polishLines, translateLines,
} from '../../../lib/engine.js';
import { callClaude, parseJsonLoose } from '../../../lib/api.js';
import { native } from '../../../lib/native.js';
import { addOp } from '../../../lib/ops.js';
import { work } from '../../../lib/phoneJobs.js';
import { listenToLink, fetchFree, fetchViaSupadata, captionLang, setCaptionLang } from '../../../lib/ingest.js';
import { fetchUsage } from '../../../lib/usage.js';
import { Storage } from '../../../lib/storage.js';
import { fileName } from '../../../lib/names.js';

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
const SKIP_LABEL = { intro: 'Intro', sponsor: 'Ad', outro: 'Outro', other: 'Off-topic' };
const BATCH = 60;
const noteKey = (s) => Number(s.start || 0).toFixed(1);
const langName = (code) => LANG_LABELS[langKey(code)]?.label || TRANSLATE_TO.find(l => l.id === code)?.label || code;

export default function TranscriptTab({
  video, transcriptObj, onUpdate, currentTime, onSeek, toast,
  ttsAvail, ttsStatus, playTTS, stopTTS, legacyTranslate, skipOn, setSkipOn,
}) {
  const engine = useEngine();
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const [view, setView] = useState('original'); // original | <lang code>
  const [both, setBoth] = useState(false);      // original + translation, line by line
  const [job, setJob] = useState(null);         // whisper job snapshot
  const [wLang, setWLang] = useState('auto');
  const [busy, setBusy] = useState(null);       // {kind, done, total}
  const [stamps, setStamps] = useState(() => { try { return localStorage.getItem('ps:stampCopy') === '1'; } catch { return false; } });
  const [langPanel, setLangPanel] = useState(null); // {loading, tracks, blocked, error}
  const [defLang, setDefLang] = useState(captionLang());
  const [notes, setNotes] = useState({});
  const [editing, setEditing] = useState(null);  // note key being edited
  const [fixing, setFixing] = useState(null);    // {seg, d, saving, error}: a marked word being fixed
  const [draft, setDraft] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const listRef = useRef(null);
  const lastActive = useRef(-1);

  const isYT = /^[A-Za-z0-9_-]{11}$/.test(video.id || '');
  const base = transcriptObj?.segments || [];
  const translations = transcriptObj?.translations || {};
  // Translations made line by line keep the same number of lines: they can sit side by side.
  const pairLangs = Object.keys(translations).filter(l => base.length > 1 && translations[l]?.length === base.length);
  const pairLang = pairLangs.includes(view) ? view : pairLangs[0];
  const showBoth = both && !!pairLang;
  const segments = showBoth || view === 'original' ? base : (translations[view] || []);
  const second = showBoth ? translations[pairLang] : null;
  const hasSegments = segments.length > 0;
  const lang = showBoth || view === 'original' ? (transcriptObj?.lang || video.content_lang || 'en') : view;
  const rtl = isRTL(lang) && !showBoth;
  const source = SOURCE_LABELS[transcriptObj?.source] || null;
  const skips = transcriptObj?.skips || [];
  const inSkip = (t) => skips.some(r => t >= r.start && t < r.end);
  const hiding = skipOn && skips.length > 0;

  const active = hasSegments ? activeIndex(segments, currentTime || 0) : -1;

  // Line notes, saved per video on this device.
  useEffect(() => {
    let alive = true;
    setNotes({}); setEditing(null); setShareUrl(''); setLangPanel(null);
    Storage.get(`linenotes:${video.id}`).then(n => { if (alive && n && typeof n === 'object') setNotes(n); });
    return () => { alive = false; };
  }, [video.id]);
  const saveNote = (key, text) => {
    const next = { ...notes };
    if (text.trim()) next[key] = text.trim(); else delete next[key];
    setNotes(next);
    Storage.set(`linenotes:${video.id}`, next);
    setEditing(null);
  };

  // Keep the playing line in view. On phones the list does not scroll by
  // itself (the window does), so scroll the line into view instead.
  useEffect(() => {
    if (!follow || active < 0 || active === lastActive.current || query || editing) return;
    lastActive.current = active;
    const box = listRef.current;
    const el = box?.querySelector(`[data-i="${active}"]`);
    if (!el || !box) return;
    if (box.scrollHeight > box.clientHeight + 4) {
      const top = el.offsetTop - box.offsetTop - box.clientHeight / 3;
      box.scrollTo({ top, behavior: 'smooth' });
    } else {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [active, follow, query, editing]);

  const matches = useMemo(() => {
    if (!query.trim() || !hasSegments) return null;
    const q = query.trim().toLowerCase();
    return new Set(segments.map((s, i) => (s.text.toLowerCase().includes(q) || second?.[i]?.text?.toLowerCase().includes(q) ? i : -1)).filter(i => i >= 0));
  }, [query, segments, second, hasSegments]);

  // ---------------------------------------------------------------- Whisper
  const watchCheck = async (id, r) => {
    for (let k = 0; k < 600; k++) {
      await new Promise(res => setTimeout(res, 3000));
      const s = await transcribeJob(id).catch(() => null);
      if (!s || !['waiting', 'running'].includes(s.check)) {
        if (s?.check === 'done') {
          const t = await transcriptFor(video.id).catch(() => null);
          if (t?.segments) {
            onUpdate({ lang: t.lang, text: t.text, segments: t.segments, source: 'whisper', model: t.model, translations: {} });
            toast.push(`Checked: ${s.doubts || 0} unsure word${s.doubts === 1 ? '' : 's'} marked`, { type: 'info' });
          }
        }
        return;
      }
    }
  };
  // Opened while the Arabic check still runs (e.g. right after "Transcribe a file"): wait for it,
  // then show the full set of marks.
  useEffect(() => {
    if (!video?.id || !engineState.online) return;
    let live = true;
    listTranscriptions().then(r => {
      const j = (r?.jobs || []).find(x => x.video_id === video.id && ['waiting', 'running'].includes(x.check));
      if (j && live) watchCheck(j.id);
    }).catch(() => {});
    return () => { live = false; };
  }, [video?.id]);  // eslint-disable-line react-hooks/exhaustive-deps

  // No PC: the phone gets the sound of the video, the cloud (or the phone's own model) listens.
  const hearing = useRef(null);
  const hearHere = async () => {
    const me = hearing.current = { stopped: false };
    const now = (current) => { if (me.stopped) throw new Error('Stopped.'); setJob({ here: true, status: 'running', stage: current, progress: Number(/(\d+)%/.exec(current)?.[1] || 0) / 100 }); };
    work.other++;
    try {
      now('Getting the audio…');
      const v = await listenToLink(video.url, { known: { title: video.title, channel: video.uploader, duration: video.duration_sec }, onProgress: p => now(p.current) });
      if (me.stopped) return;
      onUpdate({ lang: v.transcript_lang, text: v.transcript, segments: v.segments || [], source: v.transcript_source, translations: {} });
      setView('original');
      toast.push('Written out.', { type: 'success' });
    } catch (e) { if (!me.stopped) toast.push(e.message.slice(0, 200), { type: 'error', duration: 8000 }); }
    finally { work.other--; if (hearing.current === me) { hearing.current = null; setJob(null); } }
  };
  const stopHere = () => { if (hearing.current) { hearing.current.stopped = true; hearing.current = null; native.stopAll(); setJob(null); } };
  useEffect(() => stopHere, [video.id]);  // eslint-disable-line react-hooks/exhaustive-deps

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
          if (s.check === 'waiting') watchCheck(j.id, r);  // Arabic: the second model marks unsure words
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
        toast.push(`Translated to ${langName(target)}`, { type: 'success' });
      }
    } catch (e) {
      toast.push(`${kind === 'polish' ? 'Polish' : 'Translation'} stopped: ${e.message.slice(0, 120)}`, { type: 'error', duration: 8000 });
    }
    setBusy(null);
  };

  const onTranslate = (target) => {
    if (!target) return;
    if (translations[target]) { setView(target); return; }
    if (base.length) runBatched('translate', target);
    else legacyTranslate?.(target);
  };

  // ---------------------------------------------------------------- intro / ad / outro finder
  const findSkips = async () => {
    setBusy({ kind: 'skips', done: 0, total: 1 });
    try {
      const raw = await callClaude({
        prompt: `Find the parts of this video transcript that are NOT the main content:
- "intro": greeting, channel intro, "subscribe" requests at the start, a preview of what comes later
- "sponsor": sponsor or ad reads, product promotion, "this video is sponsored by"
- "outro": goodbye, "like and subscribe", end-screen talk, plugs at the end

Each line starts with an [m:ss] marker. "start" is the marker where the part begins. "end" is the marker where the main content starts again.
Only mark parts you are sure about. A short greeting under 10 seconds does not count.

Return ONLY a JSON array: [{"start": "m:ss", "end": "m:ss", "kind": "intro|sponsor|outro", "label": "a few words"}]. Return [] if there are none.

Transcript:
${timestampedText(base, 10, 90000)}`,
        maxTokens: 800,
      });
      const found = (parseJsonLoose(raw, 'array') || [])
        .map(r => ({ start: parseTime(r.start), end: parseTime(r.end), kind: SKIP_LABEL[r.kind] ? r.kind : 'other', label: String(r.label || '').slice(0, 60) }))
        .filter(r => r.start != null && r.end != null && r.end > r.start);
      onUpdate({ ...transcriptObj, skips: found });
      if (found.length) { setSkipOn(true); toast.push(`Found ${found.length} part${found.length > 1 ? 's' : ''} to skip`, { type: 'success' }); }
      else toast.push('No intro, ad or outro found', { type: 'info' });
    } catch (e) {
      toast.push('Could not check: ' + e.message.slice(0, 120), { type: 'error' });
    }
    setBusy(null);
  };

  // ---------------------------------------------------------------- caption languages (free reader)
  // Free route first (YouTube itself). When YouTube blocks the server, the
  // list comes from Supadata: saved with the transcript, or asked for (1 read).
  const supadataTracks = (langs) => (langs || []).map(l => ({ lang: l, name: langName(l) || l, kind: 'supadata' }));
  const loadLeft = () => fetchUsage().then(u => u?.supadata?.left).catch(() => null);
  const openLanguages = async () => {
    if (langPanel) { setLangPanel(null); return; }
    setLangPanel({ loading: true, tracks: [] });
    try {
      const d = await fetchFree({ videoId: video.id });
      if (d.tracks?.length) { setLangPanel({ loading: false, tracks: d.tracks }); return; }
      const saved = supadataTracks(transcriptObj?.langs);
      setLangPanel({ loading: false, tracks: saved, viaSupadata: true, noFree: !(d.ok && !d.blocked && !d._partial), left: await loadLeft() });
    } catch (e) {
      setLangPanel({ loading: false, tracks: supadataTracks(transcriptObj?.langs), viaSupadata: true, error: e.message, left: await loadLeft() });
    }
  };
  const askSupadataList = async () => {
    setLangPanel(p => ({ ...p, loading: true }));
    try {
      const s = await fetchViaSupadata(video.id, { noMeta: true });
      if (s.available_langs?.length) onUpdate({ ...(transcriptObj || {}), langs: s.available_langs, ...(transcriptObj ? {} : { lang: s.transcript_lang, text: s.transcript, segments: s.segments, source: s._source || 'supadata', translations: {} }) });
      setLangPanel(p => ({ ...p, loading: false, tracks: supadataTracks(s.available_langs), asked: true, left: p.left != null ? p.left - 1 : p.left }));
    } catch (e) {
      setLangPanel(p => ({ ...p, loading: false, error: e.message.slice(0, 140) }));
    }
  };
  const getTrack = async (t) => {
    if (t.kind === 'supadata') {
      const s = await fetchViaSupadata(video.id, { noMeta: true, lang: t.lang });
      setLangPanel(p => (p && p.left != null ? { ...p, left: p.left - 1 } : p));
      if (!s?.segments?.length) throw new Error('No captions came back in this language.');
      return { ...s, transcript_source: s._source || 'supadata' };
    }
    const d = await fetchFree({ videoId: video.id, lang: t.lang, kind: t.kind });
    if (!d?.segments?.length) throw new Error('YouTube did not send this caption file. Try again.');
    return d;
  };
  const applyTrack = async (t) => {
    try {
      const d = await getTrack(t);
      onUpdate({ lang: d.transcript_lang || t.lang, text: d.transcript, segments: d.segments, source: d.transcript_source, translations: {}, langs: transcriptObj?.langs });
      setView('original'); setBoth(false);
      toast.push(`Now showing: ${t.name}`, { type: 'success' });
    } catch (e) { toast.push(e.message, { type: 'error' }); }
  };
  const downloadTrack = async (t, fmt) => {
    try {
      const d = await getTrack(t);
      const name = (kind, ext) => fileName({ title: video.title || video.id }, kind, ext, `${t.lang}${t.kind === 'auto' ? ' auto' : ''}`);
      if (fmt === 'srt') download(name('subs', 'srt'), toSRT(d.segments));
      else if (fmt === 'vtt') download(name('subs', 'vtt'), toVTT(d.segments), 'text/vtt');
      else download(name('text', 'txt'), d.segments.map(s => s.text).join('\n'));
    } catch (e) { toast.push(e.message, { type: 'error' }); }
  };
  const pickDefault = (l) => {
    setDefLang(l); setCaptionLang(l);
    toast.push(l ? `New videos will use ${langName(l)} captions when they have them` : 'New videos will use their own language', { type: 'success' });
  };

  // ---------------------------------------------------------------- export (respects "hide skipped parts" and the times switch)
  const keep = (s) => !(hiding && inSkip(s.start));
  const visible = hasSegments ? segments.filter(keep) : [];
  const fileFor = (kind, ext, l = lang) => fileName({ title: video.title || video.id }, kind, ext, l);
  const plain = hasSegments
    ? visible.map(s => (stamps ? `[${fmtTime(s.start)}] ${s.text}` : s.text)).join('\n')
    : transcriptText(transcriptObj);
  const bilingual = () => base.map((s, i) => ({ ...s, text: `${s.text}\n${second?.[i]?.text || ''}`.trim() })).filter(keep);
  const exportAs = (fmt) => {
    if (fmt === 'srt') download(fileFor('subs', 'srt'), toSRT(visible));
    else if (fmt === 'srt2') download(fileFor('subs', 'srt', `${lang} + ${pairLang}`), toSRT(bilingual()));
    else if (fmt === 'vtt') download(fileFor('subs', 'vtt'), toVTT(visible), 'text/vtt');
    else if (fmt === 'md') download(fileFor('text', 'md'), `# ${video.title}\n\n${video.url}\n\n` + (hasSegments ? visible.map(s => `**[${fmtTime(s.start)}]** ${s.text}`).join('\n\n') : plain), 'text/markdown');
    else download(fileFor('text', 'txt'), plain);
  };
  const toggleStamps = () => {
    setStamps(v => { try { localStorage.setItem('ps:stampCopy', v ? '0' : '1'); } catch { /* private mode */ } return !v; });
  };

  // ---------------------------------------------------------------- share page
  const share = async () => {
    setBusy({ kind: 'share', done: 0, total: 1 });
    try {
      const r = await fetch('/api/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: { id: video.id, title: video.title, uploader: video.uploader, url: video.url, duration_hms: video.duration_hms },
          transcript: { lang, source: transcriptObj?.source, segments: hasSegments ? visible : [], text: hasSegments ? '' : plain },
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.url) throw new Error(j.error || `Share failed (${r.status})`);
      setShareUrl(j.url);
      try { await navigator.clipboard.writeText(j.url); toast.push('Link copied', { type: 'success' }); } catch { /* shown below */ }
    } catch (e) {
      toast.push(e.message.slice(0, 140), { type: 'error' });
    }
    setBusy(null);
  };

  const whisperRunning = job && ['queued', 'running', 'paused'].includes(job.status);
  const busyLabel = { polish: 'Polishing with AI…', translate: 'Translating line by line…', skips: 'Looking for the intro, ads and outro…', share: 'Making the share page…' };

  if (!transcriptObj && !engine.online && !video.url) {
    return (
      <div className="empty-state">
        <div className="display text-2xl">No transcript</div>
        <p>This file is on your PC. Turn the PC on to write it out.</p>
      </div>
    );
  }

  const pickWord = async (pick) => {
    const f = fixing;
    if (!f) return;
    setFixing({ ...f, saving: true, error: '' });
    const line = segments.slice(0, f.seg + 1).filter(x => String(x.text || '').trim()).length;
    if (!engine.online) {          // here now; the PC learns it when it is back
      const next = base.map((s, k) => (k === f.seg ? fixedLine(s, f.d, pick) : s));
      onUpdate({ ...transcriptObj, segments: next, text: next.map(s => s.text).join(' '), translations: {} });
      if (transcriptObj?.source === 'whisper') addOp('fix', video.id, { line, i: f.d.i, heard: f.d.w, pick });
      setFixing(null);
      toast.push(pick === f.d.w ? 'Kept.' : 'Fixed.', { type: 'success' });
      return;
    }
    try {
      await fixWord(video.id, { line, i: f.d.i, heard: f.d.w, pick });
      const t = await transcriptFor(video.id);
      if (t?.segments) onUpdate({ lang: t.lang, text: t.text, segments: t.segments, source: transcriptObj?.source || 'whisper', model: t.model, translations: {} });
      setFixing(null);
      toast.push(pick === f.d.w ? 'Kept. Fahm will remember.' : 'Fixed. Fahm will remember.', { type: 'success' });
    } catch (e) {
      setFixing({ ...f, saving: false, error: e.message || 'Not saved. Check the PC is on.' });
    }
  };

  return (
    <div className="animate-in">
      {fixing && (
        <div className="fixs" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) setFixing(null); }}>
          <div className="fixs-in" role="dialog" aria-modal="true" aria-labelledby="fixs-h">
            <p id="fixs-h" className="fixs-h"><bdi dir="ltr">Which word did you hear?</bdi> · <bdi dir="rtl" lang="ar">أيّ كلمة سمعتَ؟</bdi></p>
            <div className="fixs-o">
              {(fixing.d.alts || []).map(a => a === '(—)'
                ? <button key={a} type="button" className="fixs-n" disabled={fixing.saving} onClick={() => pickWord(a)}><bdi dir="ltr">No word here</bdi> · <bdi dir="rtl" lang="ar">لا كلمة هنا</bdi></button>
                : <button key={a} type="button" className="fixs-a" dir="rtl" disabled={fixing.saving} onClick={() => pickWord(a)}>{a}{a === fixing.d.you ? <small className="fixs-y"> · اخترتَها من قبل</small> : null}</button>)}
              <button type="button" className="fixs-k" disabled={fixing.saving} onClick={() => pickWord(fixing.d.w)}><bdi dir="ltr">Keep</bdi> · <bdi dir="rtl" lang="ar">أبقِ «{fixing.d.w}»</bdi></button>
            </div>
            <p className="fixs-m" aria-live="polite">{fixing.saving ? 'Saving…' : fixing.error}</p>
            <button type="button" className="fixs-x" onClick={() => setFixing(null)}><bdi dir="ltr">Close</bdi> · <bdi dir="rtl" lang="ar">إغلاق</bdi></button>
          </div>
        </div>
      )}
      {/* Source + Whisper bar */}
      <div className="card p-4 mb-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="text-xs flex items-center gap-2 flex-wrap" style={{ color: 'var(--text-2)' }}>
          {source && <span className={`chip chip-${source.tone}`}>{source.label}</span>}
          {transcriptObj?.polished && <span className="chip chip-success">AI-polished</span>}
          {transcriptObj && <span>{langName(transcriptObj.lang)}</span>}
          {base.length > 0 && <span>· <span className="num">{base.length}</span> lines</span>}
          {transcriptObj?.source === 'youtube_auto' && (
            <span style={{ color: 'var(--accent-bright)' }}>{engine.online ? 'Auto-captions miss words — Whisper is much more accurate.' : 'Auto-captions miss words. Listen again to get them right.'}</span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {isYT && (
            <button className={`btn-ghost text-xs ${langPanel ? 'active' : ''}`} onClick={openLanguages} title="Every caption language this video has">
              <Icon name="languages" size={12} /> Languages
            </button>
          )}
          {!engine.online && video.url && (job?.here
            ? <button className="btn-ghost text-xs" onClick={stopHere}><Icon name="x" size={12} /> Stop</button>
            : <button className="btn-primary text-xs" onClick={hearHere} disabled={!!busy}><Icon name="mic" size={12} /> {transcriptObj ? 'Listen again' : 'Listen and write it'}</button>)}
          {engine.online && <>
            <select className="input-base text-xs" value={wLang} onChange={e => setWLang(e.target.value)}
                    disabled={whisperRunning} style={{ width: 'auto', padding: '0.3rem 0.6rem' }} title="Spoken language">
              {LANGS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            {whisperRunning ? (
              <>
                <button className="btn-ghost text-xs" onClick={() => pauseTranscription(job.id, job.status === 'paused').then(r => r?.job && setJob?.(r.job)).catch(() => {})}>
                  <Icon name={job.status === 'paused' ? 'play' : 'pause'} size={12} /> {job.status === 'paused' ? 'Resume' : 'Pause'}
                </button>
                <button className="btn-ghost text-xs" onClick={() => cancelTranscription(job.id)}><Icon name="x" size={12} /> Stop</button>
              </>
            ) : (
              <button className="btn-primary text-xs" onClick={runWhisper} disabled={!!busy}>
                <Icon name="mic" size={12} /> {transcriptObj?.source === 'whisper' ? 'Re-transcribe' : 'Transcribe with Whisper'}
              </button>
            )}
          </>}
        </div>
        {whisperRunning && (
          <div className="w-full">
            <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-2)' }}>
              <span>{job.here ? job.stage : job.status === 'paused' ? 'Paused' : job.status === 'queued' ? 'Waiting for the GPU…' : job.stage === 'audio' ? 'Getting the audio…' : job.stage === 'loading model' ? 'Loading the speech model…' : 'Transcribing…'}</span>
              <span className="num">{Math.round((job.progress || 0) * 100)}%</span>
            </div>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${(job.progress || 0) * 100}%` }} /></div>
            {job.note && <p className="text-xs mt-1.5" style={{ color: 'var(--text-2)' }}>{job.note}</p>}
          </div>
        )}
      </div>

      {/* Caption languages */}
      {langPanel && (
        <div className="card p-4 mb-3 lang-panel">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
            <div className="text-sm font-medium" style={{ color: 'var(--text-0)' }}>Caption languages</div>
            <label className="text-xs flex items-center gap-2" style={{ color: 'var(--text-2)' }}>
              Always use
              <select className="input-base text-xs" value={defLang} onChange={e => pickDefault(e.target.value)} style={{ width: 'auto', padding: '0.25rem 0.5rem' }}>
                <option value="">The video's own language</option>
                {[...new Set(['en', 'ar', 'fr', ...langPanel.tracks.map(t => t.lang.split('-')[0])])].map(l => <option key={l} value={l}>{langName(l)}</option>)}
              </select>
            </label>
          </div>
          {langPanel.loading && <div className="text-xs" style={{ color: 'var(--text-2)' }}><span className="spinner" /> Asking YouTube…</div>}
          {langPanel.viaSupadata && (
            <p className="text-xs mb-2" style={{ color: 'var(--text-2)' }}>
              {langPanel.noFree ? 'YouTube blocks free caption lists on the website server, so these come from Supadata. ' : ''}
              Each language you open or download uses 1 Supadata read{langPanel.left != null ? <> · <strong className="num" style={{ color: 'var(--text-0)' }}>{langPanel.left}</strong> left this month</> : ''}.
            </p>
          )}
          {langPanel.error && <p className="text-xs mb-2" style={{ color: 'var(--danger, #e57373)' }}>{langPanel.error}</p>}
          {!langPanel.loading && langPanel.tracks.length === 0 && (
            langPanel.viaSupadata && !langPanel.asked ? (
              <button className="btn-primary text-xs" onClick={askSupadataList} disabled={langPanel.left === 0}>
                <Icon name="languages" size={12} /> Get the language list (1 Supadata read)
              </button>
            ) : <p className="text-xs" style={{ color: 'var(--text-2)' }}>This video has no other caption languages.</p>
          )}
          {langPanel.tracks.map(t => (
            <div key={`${t.lang}-${t.kind}`} className="lang-row">
              <span className="text-sm flex-1 min-w-0 truncate" style={{ color: 'var(--text-1)' }}>{t.name}</span>
              {t.kind !== 'supadata' && <span className={`chip ${t.kind === 'auto' ? 'chip-warn' : 'chip-success'}`}>{t.kind === 'auto' ? 'auto' : 'human'}</span>}
              {t.kind === 'supadata' && langKey(t.lang) === langKey(transcriptObj?.lang || '') && <span className="chip chip-success">showing</span>}
              <button className="btn-ghost text-xs" onClick={() => applyTrack(t)}>Use</button>
              <button className="btn-ghost text-xs" onClick={() => downloadTrack(t, 'srt')}>.srt</button>
              <button className="btn-ghost text-xs" onClick={() => downloadTrack(t, 'vtt')}>.vtt</button>
              <button className="btn-ghost text-xs" onClick={() => downloadTrack(t, 'txt')}>.txt</button>
            </div>
          ))}
        </div>
      )}

      {!transcriptObj ? (
        <div className="empty-state">
          <div className="display text-2xl">No transcript yet</div>
          <p>{engine.online
            ? <>Press <strong>Transcribe with Whisper</strong>. A 10-minute video takes about 30 seconds on your GPU.</>
            : isYT ? 'Press Languages to pick the captions, or press Listen and write it.' : 'Press Listen and write it.'}</p>
        </div>
      ) : (
        <>
          {/* Search + follow */}
          <div className="flex items-center gap-2 mb-2">
            <div className="relative flex-1 min-w-0">
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search in transcript…"
                     className="input-base text-sm" style={{ paddingInlineStart: 30 }} />
              <span style={{ position: 'absolute', insetInlineStart: 9, top: 9, color: 'var(--text-3)' }}><Icon name="search" size={13} /></span>
              {matches && <span className="num text-xs" style={{ position: 'absolute', insetInlineEnd: 10, top: 9, color: 'var(--text-2)' }}>{matches.size}</span>}
            </div>
            {hasSegments && (
              <button className={`btn-ghost text-xs flex-shrink-0 ${follow ? 'active' : ''}`} onClick={() => setFollow(f => !f)}
                      title="Scroll with the video">
                <Icon name="target" size={12} /> {follow ? 'Following' : 'Follow'}
              </button>
            )}
          </div>

          {/* Tools */}
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <select className="input-base text-xs" value="" disabled={!!busy || whisperRunning} aria-label="Translate"
                    onChange={e => onTranslate(e.target.value)} style={{ width: 'auto', padding: '0.3rem 0.6rem' }}>
              <option value="">Translate…</option>
              {TRANSLATE_TO.filter(l => l.id !== langKey(transcriptObj.lang)).map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            {Object.keys(translations).length > 0 && (
              <select className="input-base text-xs" value={view} onChange={e => setView(e.target.value)} aria-label="Language shown"
                      style={{ width: 'auto', padding: '0.3rem 0.6rem' }}>
                <option value="original">Original</option>
                {Object.keys(translations).map(l => <option key={l} value={l}>{langName(l)}</option>)}
              </select>
            )}
            {pairLangs.length > 0 && (
              <button className={`btn-ghost text-xs ${showBoth ? 'active' : ''}`} onClick={() => setBoth(b => !b)}
                      title="Show the original and the translation line by line">
                <Icon name="languages" size={12} /> Both languages
              </button>
            )}
            {base.length > 0 && (skips.length === 0 ? (
              <button className="btn-ghost text-xs" onClick={findSkips} disabled={!!busy} title="Find the intro, sponsor reads and outro with AI">
                <Icon name="skip" size={12} /> Skip intro & ads
              </button>
            ) : (
              <button className={`btn-ghost text-xs ${skipOn ? 'active' : ''}`} onClick={() => setSkipOn(v => !v)}
                      title={skips.map(r => `${SKIP_LABEL[r.kind]} ${fmtTime(r.start)}–${fmtTime(r.end)}`).join(', ')}>
                <Icon name="skip" size={12} /> {skipOn ? `Skipping ${skips.length}` : `Skip ${skips.length} part${skips.length > 1 ? 's' : ''}`}
              </button>
            ))}
            {base.length > 0 && view === 'original' && !showBoth && (
              <button className="btn-ghost text-xs" onClick={() => runBatched('polish')} disabled={!!busy || whisperRunning}
                      title="Fix spelling, punctuation and misheard words. Timestamps stay the same.">
                <Icon name="sparkles" size={12} /> Polish
              </button>
            )}
            {ttsAvail && (
              <button className="btn-ghost text-xs" onClick={playTTS}>
                <Icon name={ttsStatus === 'speaking' ? 'pause' : 'play'} size={12} /> {ttsStatus === 'speaking' ? 'Pause' : ttsStatus === 'paused' ? 'Resume' : 'Listen'}
              </button>
            )}
            {ttsAvail && ttsStatus !== 'idle' && <button className="btn-ghost text-xs" onClick={stopTTS} aria-label="Stop reading"><Icon name="x" size={12} /></button>}
            <button className="btn-ghost text-xs" onClick={share} disabled={!!busy} title="Make a public page with this transcript">
              <Icon name="share" size={12} /> Share
            </button>
            <button className="btn-ghost text-xs" onClick={() => { navigator.clipboard.writeText(plain); toast.push('Copied', { type: 'success' }); }}>
              <Icon name="copy" size={12} /> Copy
            </button>
            <details className="menu">
              <summary className="btn-ghost text-xs"><Icon name="download" size={12} /> Export</summary>
              <div className="menu-list">
                <label className="menu-check">
                  <input type="checkbox" checked={stamps} onChange={toggleStamps} /> Times in Copy and .txt
                </label>
                {hasSegments && <button onClick={() => exportAs('srt')}>Subtitles · .srt</button>}
                {hasSegments && <button onClick={() => exportAs('vtt')}>Subtitles · .vtt</button>}
                {showBoth && <button onClick={() => exportAs('srt2')}>2-language subtitles · .srt</button>}
                <button onClick={() => exportAs('txt')}>Text · .txt</button>
                <button onClick={() => exportAs('md')}>Markdown · .md</button>
                {hiding && <div className="menu-note">Skipped parts are left out.</div>}
              </div>
            </details>
          </div>

          {shareUrl && (
            <div className="card p-3 mb-3 text-xs flex items-center gap-2 flex-wrap" style={{ color: 'var(--text-2)' }}>
              <Icon name="share" size={12} /> Public page:
              <a href={shareUrl} target="_blank" rel="noopener noreferrer" className="hover:underline break-all" style={{ color: 'var(--accent-bright)' }}>{shareUrl}</a>
            </div>
          )}

          {busy && (
            <div className="mb-3">
              <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-2)' }}>
                <span>{busyLabel[busy.kind]}</span>
                {busy.total > 1 && <span className="num">{busy.done}/{busy.total}</span>}
              </div>
              <div className="bar-track"><div className={`bar-fill ${busy.total <= 1 ? 'bar-indeterminate' : ''}`} style={{ width: busy.total > 1 ? `${(busy.done / Math.max(1, busy.total)) * 100}%` : '35%' }} /></div>
            </div>
          )}

          {hasSegments ? (
            <div ref={listRef} className={`card transcript-list ${rtl ? 'rtl-content' : ''}`}>
              {segments.map((s, i) => {
                if (matches && !matches.has(i)) return null;
                const skipped = skips.length > 0 && inSkip(s.start);
                if (skipped && skipOn && !query) {
                  // One marker for each skipped part, at its first line.
                  const r = skips.find(x => s.start >= x.start && s.start < x.end);
                  const first = i === 0 || !(segments[i - 1].start >= r.start && segments[i - 1].start < r.end);
                  return first ? (
                    <button key={i} data-i={i} className="tline-skip" onClick={() => setSkipOn(false)} title="Show these lines">
                      <Icon name="skip" size={11} /> {SKIP_LABEL[r.kind]} skipped · {fmtTime(r.start)}–{fmtTime(r.end)}{r.label ? ` · ${r.label}` : ''}
                    </button>
                  ) : null;
                }
                const k = noteKey(s);
                return (
                  <div key={i} data-i={i} className={`tline-wrap ${skipped ? 'tline-dim' : ''}`}>
                    <div className={`tline ${i === active ? 'tline-active' : ''}`} onClick={() => onSeek(s.start)}>
                      <button className="tline-time num" onClick={(e) => { e.stopPropagation(); onSeek(s.start); }}>{fmtTime(s.start)}</button>
                      <span className="tline-body">
                        <span className="tline-text" dir={showBoth ? 'auto' : undefined}>{query ? highlightMatches(s.text, query.trim()) : (s.doubt?.length && (showBoth || view === 'original') ? markDoubts(s.text, s.doubt, (d) => setFixing({ seg: i, d })) : s.text)}</span>
                        {second && <span className="tline-sub" dir="auto">{query ? highlightMatches(second[i]?.text || '', query.trim()) : second[i]?.text}</span>}
                      </span>
                      <button className={`tline-note-btn ${notes[k] ? 'has' : ''}`} aria-label="Add a note to this line" title="Note"
                              onClick={(e) => { e.stopPropagation(); setEditing(k); setDraft(notes[k] || ''); }}>
                        <Icon name="edit" size={12} />
                      </button>
                    </div>
                    {editing === k ? (
                      <div className="tline-note-edit" onClick={e => e.stopPropagation()}>
                        <textarea className="input-base text-sm" rows={2} autoFocus value={draft} dir="auto"
                                  onChange={e => setDraft(e.target.value)} placeholder="Your note on this line…"
                                  onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) saveNote(k, draft); if (e.key === 'Escape') setEditing(null); }} />
                        <div className="flex gap-2 mt-1">
                          <button className="btn-primary text-xs" onClick={() => saveNote(k, draft)}>Save</button>
                          {notes[k] && <button className="btn-ghost text-xs" onClick={() => saveNote(k, '')}>Delete</button>}
                          <button className="btn-ghost text-xs" onClick={() => setEditing(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : notes[k] ? (
                      <div className="tline-note" dir="auto" onClick={() => { setEditing(k); setDraft(notes[k]); }}>{notes[k]}</div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={`card p-6 ${rtl ? 'rtl-content' : ''}`}
                 style={{ maxHeight: '60vh', overflowY: 'auto', lineHeight: rtl ? '2' : '1.8', color: 'var(--text-1)', whiteSpace: 'pre-wrap' }}>
              {query ? highlightMatches(plain, query.trim()) : plain}
              {(engine.online || video.url) && (
                <p className="text-xs mt-4" style={{ color: 'var(--text-3)' }}>{engine.online ? 'This transcript has no timestamps. Transcribe with Whisper to get clickable, timed lines.' : 'This transcript has no timestamps. Press Listen again to get timed lines.'}</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}


// The line with the picked word in place of the marked one; the marks after it move along.
export function fixedLine(s, d, pick) {
  const w = String(s.text || '').split(' ');
  const put = pick === '(—)' ? [] : pick.split(/\s+/).filter(Boolean);
  if (w[d.i] !== d.w && pick !== d.w) return s;
  w.splice(d.i, 1, ...put);
  return { ...s, text: w.join(' '), doubt: (s.doubt || []).filter(x => x.i !== d.i).map(x => (x.i > d.i ? { ...x, i: x.i + put.length - 1 } : x)) };
}

// A word the speech models were not sure about: wavy underline, the other possible words in «».
// Green = the exact word from the mushaf (the line recites an ayah).
function markDoubts(text, doubt, onPick) {
  const toks = text.split(' ');
  const at = new Map(doubt.map(d => [d.i, d]));
  return toks.map((t, i) => {
    const d = at.get(i);
    const sp = i ? ' ' : '';
    if (!d) return sp + t;
    const q = (d.why || []).includes('mushaf');
    const tip = (q ? `Mushaf ${d.ref || ''}` : 'Unsure word') + (d.you ? ` · you chose «${d.you}» before` : '') + (onPick ? ' · tap to fix' : '');
    const act = onPick ? { role: 'button', tabIndex: 0, onClick: (e) => { e.stopPropagation(); onPick(d); },
      onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onPick(d); } } } : {};
    return <span key={i}>{sp}<span className={`tdbt${q ? ' q' : ''}`} title={tip} {...act}>{t}</span>
      {d.alts?.length ? <small className={`talts${q ? ' q' : ''}`}> «{d.alts.join(' / ')}»</small> : null}</span>;
  });
}
