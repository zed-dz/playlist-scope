import { download } from '../../lib/transcript.js';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Modal from '../Modal.jsx';
import Icon from '../Icon.jsx';
import Player from '../Player.jsx';
import { useToast } from '../Toast.jsx';
import { callClaude, parseJsonLoose } from '../../lib/api.js';
import { LANG_LABELS, langKey, isArabic } from '../../lib/i18n.js';
import { fileName } from '../../lib/names.js';
import { formatNum, formatChars } from '../../lib/format.js';
import { handleTimestampClick } from '../../lib/markdown.jsx';
import { useEngine, eFetch, addDownload, canDownload } from '../../lib/engine.js';
import { fmtTime, parseTime, timestampedText, transcriptText } from '../../lib/transcript.js';

import OverviewTab from './tabs/Overview.jsx';
import TranscriptTab from './tabs/Transcript.jsx';
import CommentsTab from './tabs/Comments.jsx';
import ChaptersTab from './tabs/Chapters.jsx';
import QuotesTab from './tabs/Quotes.jsx';
import NotesTab from './tabs/Notes.jsx';
import VideoLinksTab from './tabs/VideoLinks.jsx';
import AskTab from './tabs/Ask.jsx';
import VisualizeTab from './tabs/Visualize.jsx';
import StudioTab from './tabs/Studio.jsx';
import TafrighTab from './tabs/Tafrigh.jsx';
import StudyCards from '../StudyCards.jsx';

const TARGET_LANG_NAMES = { en: 'English', ar: 'Arabic', fr: 'French', es: 'Spanish', de: 'German', pt: 'Portuguese' };

export default function VideoModal({ video, data, onClose, isBookmarked, onToggleBookmark, notes, onSaveNotes, onTranscriptUpdate, initialTab }) {
  const engine = useEngine();
  const toast = useToast();
  const [tab, setTab] = useState(initialTab || 'transcript');
  const [tObj, setTObj] = useState(data.transcripts?.[video.id] || null);
  const comments = data.comments?.[video.id] || video.comments || [];
  const lang = tObj?.lang || video.content_lang || 'en';
  const arabic = isArabic(lang);
  const fullText = transcriptText(tObj);
  const segments = tObj?.segments || [];
  const hasTimes = segments.length > 0;

  // Player
  const playerRef = useRef(null);
  // Notes made from pictures have nothing to play.
  const noMedia = video?.source === 'notes';
  const [showPlayer, setShowPlayer] = useState(!noMedia);
  const [currentTime, setCurrentTime] = useState(0);
  const seek = useCallback((sec) => {
    setShowPlayer(true);
    setTimeout(() => playerRef.current?.seekTo(sec), showPlayer ? 0 : 400);
  }, [showPlayer]);

  useEffect(() => { setTObj(data.transcripts?.[video.id] || null); }, [video.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Skip intro / ads / outro: when on, the player jumps over the marked parts.
  const [skipOn, setSkipOn] = useState(() => { try { return localStorage.getItem('ps:skipOn') !== '0'; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem('ps:skipOn', skipOn ? '1' : '0'); } catch { /* private mode */ } }, [skipOn]);
  const lastSkip = useRef(-1);
  useEffect(() => {
    // Only while playing: a paused player at 0:00 must not start by itself.
    if (!skipOn || !tObj?.skips?.length || currentTime < 0.25) return;
    const r = tObj.skips.find(x => currentTime >= x.start && currentTime < x.end - 0.5);
    if (r && lastSkip.current !== r.start) {
      lastSkip.current = r.start;
      playerRef.current?.seekTo(r.end);
    } else if (!r) lastSkip.current = -1;
  }, [currentTime, skipOn, tObj]);

  const updateTranscript = useCallback((next) => {
    setTObj(next);
    onTranscriptUpdate?.(video.id, next);
  }, [video.id, onTranscriptUpdate]);

  // A Whisper transcript made earlier (e.g. from the Downloads tab) beats captions.
  useEffect(() => {
    if (!engine.online || tObj?.source === 'whisper') return;
    let alive = true;
    eFetch(`/api/transcript/${encodeURIComponent(video.id)}`).then(r => {
      if (alive && r?.segments?.length) {
        updateTranscript({ lang: r.lang, text: r.text, segments: r.segments, source: 'whisper', model: r.model, translations: {} });
        toast.push('Loaded your Whisper transcript', { type: 'success' });
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [engine.online, video.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Notes
  const [notesLocal, setNotesLocal] = useState(notes || '');
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesSaved, setNotesSaved] = useState(false);
  useEffect(() => { setNotesLocal(notes || ''); }, [notes, video.id]);

  // Quotes + Chapters caches
  const [quotes, setQuotes] = useState(null);
  const [quotesLoading, setQuotesLoading] = useState(false);
  const [chapters, setChapters] = useState(null);
  const [chaptersLoading, setChaptersLoading] = useState(false);

  // TTS
  const [ttsStatus, setTtsStatus] = useState('idle');
  const ttsAvail = typeof window !== 'undefined' && 'speechSynthesis' in window;
  useEffect(() => () => { if (ttsAvail) window.speechSynthesis.cancel(); }, [video.id, ttsAvail]);

  const playTTS = () => {
    if (!ttsAvail || !fullText) return;
    const synth = window.speechSynthesis;
    if (ttsStatus === 'paused') { synth.resume(); setTtsStatus('speaking'); return; }
    if (ttsStatus === 'speaking') { synth.pause(); setTtsStatus('paused'); return; }
    synth.cancel();
    const langTag = (lang || 'en').replace(/_/g, '-');
    const sentences = fullText.match(/[^.!?؟۔]+[.!?؟۔]+|\S+/g) || [fullText];
    const chunks = [];
    let cur = '';
    for (const s of sentences) {
      if (cur.length + s.length > 220) { chunks.push(cur); cur = s; } else cur += ' ' + s;
    }
    if (cur.trim()) chunks.push(cur);
    chunks.forEach((chunk, i) => {
      const u = new SpeechSynthesisUtterance(chunk.trim());
      u.lang = langTag;
      u.rate = arabic ? 0.95 : 1.05;
      if (i === chunks.length - 1) u.onend = () => setTtsStatus('idle');
      synth.speak(u);
    });
    setTtsStatus('speaking');
  };
  const stopTTS = () => { if (ttsAvail) { window.speechSynthesis.cancel(); setTtsStatus('idle'); } };

  // Fallback translation when there are no timed lines or no engine.
  const legacyTranslate = async (targetLang) => {
    if (!fullText) return;
    toast.push('Translating…', { type: 'info' });
    try {
      const langName = TARGET_LANG_NAMES[targetLang] || targetLang;
      const text = fullText.length > 60000 ? fullText.slice(0, 60000) + '…' : fullText;
      const result = await callClaude({
        prompt: `Translate the following transcript into ${langName}. Preserve paragraph structure. Keep proper nouns, brand names, URLs, and code references in their original form. Output ONLY the translation.\n\nTRANSCRIPT:\n${text}`,
        maxTokens: 8000,
      });
      updateTranscript({ ...tObj, translations: { ...(tObj?.translations || {}), [targetLang]: [{ start: 0, end: 0, text: result.trim() }] } });
      toast.push(`Translated to ${langName}`, { type: 'success' });
    } catch (e) {
      toast.push(`Translation failed: ${e.message.slice(0, 80)}`, { type: 'error' });
    }
  };

  const existingChapters = useMemo(() => {
    if (video.chapters?.length) return video.chapters.map(c => ({ time: fmtTime(c.start), sec: c.start, title: c.title }));
    if (!video.description) return [];
    const ch = [];
    const re = /(?:^|\n)(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)/g;
    let m;
    while ((m = re.exec(video.description)) !== null) ch.push({ time: m[1], sec: parseTime(m[1]), title: m[2].trim() });
    return ch;
  }, [video.description, video.chapters]);

  const aiSource = hasTimes ? timestampedText(segments, 15, 90000) : fullText.slice(0, 80000);
  const langNote = arabic ? 'Write titles and text in Arabic.' : langKey(lang) === 'fr' ? 'Write titles and text in French.' : '';

  const extractQuotes = async () => {
    if (quotes) return;
    setQuotesLoading(true);
    try {
      const result = await callClaude({
        prompt: `Extract the 5 most memorable, quotable lines from this video transcript: sentences that stand alone and carry real insight. Quote them exactly as spoken.

Return ONLY a JSON array: [{"quote": "...", "context": "what they meant", "time": "m:ss"}]${hasTimes ? ' — "time" is the [m:ss] marker of the line the quote comes from.' : ' — use "" for time.'}
${langNote}

Transcript:
${aiSource}`,
        maxTokens: 1500,
      });
      setQuotes(parseJsonLoose(result, 'array'));
    } catch (e) { toast.push('Failed to extract quotes: ' + e.message, { type: 'error' }); }
    setQuotesLoading(false);
  };

  const generateChapters = async () => {
    if (chapters) return;
    setChaptersLoading(true);
    try {
      const result = await callClaude({
        prompt: hasTimes
          ? `Split this ${video.duration_hms || ''} video into 5-12 chapters where the topic really changes. Each chapter starts at one of the [m:ss] markers in the transcript (use the exact marker). The first chapter starts at 0:00.

Return ONLY a JSON array: [{"approx_time": "m:ss", "title": "short chapter title", "summary": "one sentence"}]
${langNote}

Transcript:
${aiSource}`
          : `This is a transcript of a ${video.duration_hms} YouTube video. Generate 6-10 logical chapters with rough timestamps (treat the transcript as evenly paced). Return ONLY a JSON array: [{"approx_time": "MM:SS", "title": "...", "summary": "..."}]
${langNote}

Transcript:
${aiSource}`,
        maxTokens: 2000,
      });
      setChapters(parseJsonLoose(result, 'array'));
    } catch (e) { toast.push('Failed to generate chapters: ' + e.message, { type: 'error' }); }
    setChaptersLoading(false);
  };

  const saveNotes = async () => {
    setNotesSaving(true);
    await onSaveNotes(video.id, notesLocal);
    setNotesSaving(false);
    setNotesSaved(true);
    setTimeout(() => setNotesSaved(false), 1500);
  };

  const canSave = canDownload(engine.online) && !!video.url;
  const queueDownload = async (kind, quality) => {
    try {
      await addDownload({ urls: [video.url], kind, quality });
      toast.push(kind === 'audio' ? 'Audio added to Downloads' : `Video (${quality}p) added to Downloads`, { type: 'success' });
    } catch (e) { toast.push('Download failed to start: ' + e.message.slice(0, 100), { type: 'error' }); }
  };

  const exportAsMarkdown = () => {
    const ts = hasTimes ? segments.map(s => `**[${fmtTime(s.start)}]** ${s.text}`).join('\n\n') : fullText;
    const md = `# ${video.title}

**Channel:** ${video.uploader}
**Duration:** ${video.duration_hms}
**URL:** ${video.url}
**Views:** ${formatNum(video.view_count)}
**Language:** ${LANG_LABELS[langKey(lang)]?.label || lang}

## Key Bullets

${(video.bullets || []).map((b, i) => `${i + 1}. ${b}`).join('\n') || '—'}

## Description Links

${(video.description_links || []).map(l => `- ${l}`).join('\n') || 'None'}

${notesLocal ? `## My Notes\n\n${notesLocal}\n` : ''}
## Transcript

${ts}
`;
    download(fileName({ title: video.title || video.id }, 'page', 'md'), md, 'text/markdown');
    toast.push('Exported as Markdown', { type: 'success' });
  };

  const tabs = [
    { id: 'transcript', label: `Transcript${fullText ? ' · ' + formatChars(fullText.length) : ''}` },
    { id: 'tafrigh', label: <span className="flex items-center gap-1"><Icon name="book" size={12} /> تفريغ</span> },
    { id: 'study', label: <span className="flex items-center gap-1"><Icon name="check" size={12} /> Study</span> },
    { id: 'ask', label: <span className="flex items-center gap-1"><Icon name="sparkles" size={12} /> Ask</span> },
    { id: 'visualize', label: <span className="flex items-center gap-1"><Icon name="layers" size={12} /> Visualize</span> },
    { id: 'studio', label: <span className="flex items-center gap-1"><Icon name="play" size={12} /> Studio</span> },
    { id: 'chapters', label: 'Chapters' },
    { id: 'overview', label: 'Overview' },
    { id: 'quotes', label: 'Quotes' },
    { id: 'comments', label: `Comments · ${comments.length}` },
    { id: 'notes', label: 'Notes' },
    { id: 'links', label: 'Links' },
  ];

  return (
    <Modal onClose={onClose}>
      <div className="vm-head flex flex-col-reverse sm:flex-row sm:items-start sm:justify-between gap-3 p-4 sm:p-5" style={{ borderBottom: '1px solid var(--border)' }}>
        <div className="flex-1 min-w-0">
          <div className="vm-meta flex items-center gap-3 mb-2 text-xs flex-wrap" style={{ color: 'var(--text-2)' }}>
            <span className="num">#{video.index} of {data.meta.video_count}</span>
            <span>·</span>
            <a href={video.channel_url} target="_blank" rel="noopener noreferrer" className="hover:underline" style={{ color: 'var(--text-1)' }}>{video.uploader}</a>
            <span>·</span>
            <span className="lang-flag">{LANG_LABELS[langKey(lang)]?.flag || langKey(lang).toUpperCase()}</span>
            <span>·</span>
            <span className="num">{video.duration_hms}</span>
            {video.view_count > 0 && (<><span className="vm-views">·</span><span className="num vm-views">{formatNum(video.view_count)} views</span></>)}
          </div>
          <h2 className="vm-title display text-2xl md:text-3xl" dir="auto" style={{ color: 'var(--text-0)' }}>{video.title}</h2>
        </div>
        <div className="flex items-center gap-2 self-end sm:self-auto sm:ml-4 flex-shrink-0">
          {!noMedia && <button onClick={() => setShowPlayer(s => !s)} className={`btn-icon ${showPlayer ? 'active' : ''}`} title={showPlayer ? 'Hide player' : 'Show player'}>
            <Icon name="play" size={14} />
          </button>}
          <button onClick={() => onToggleBookmark(video.id)} className={`btn-icon ${isBookmarked ? 'active' : ''}`}
                  title={isBookmarked ? 'Remove bookmark' : 'Bookmark this video'}>
            <Icon name="bookmark" size={16} className={isBookmarked ? 'bookmark-active' : ''} />
          </button>
          {canSave && (
            <div className="dl-menu">
              <button className="btn-icon" title="Download"><Icon name="download" size={14} /></button>
              <div className="dl-menu-list">
                <button onClick={() => queueDownload('video', '1080')}>Video · 1080p</button>
                <button onClick={() => queueDownload('video', 'best')}>Video · best (4K if any)</button>
                <button onClick={() => queueDownload('video', '720')}>Video · 720p</button>
                <button onClick={() => queueDownload('audio', engine.online ? 'mp3' : 'm4a')}>{engine.online ? 'Audio · MP3' : 'Audio · M4A'}</button>
                <button onClick={exportAsMarkdown}>Notes + transcript · .md</button>
              </div>
            </div>
          )}
          {!canSave && <button onClick={exportAsMarkdown} className="btn-icon" title="Export as Markdown"><Icon name="download" size={14} /></button>}
          <a href={video.url} target="_blank" rel="noopener noreferrer" className="btn-icon" title="Open on the original site"><Icon name="link" size={14} /></a>
          <button onClick={onClose} className="btn-icon" title="Close (Esc)"><Icon name="x" size={16} /></button>
        </div>
      </div>

      <div className={`flex-1 overflow-y-auto modal-scroll ${showPlayer ? 'has-player' : ''}`}>
        {showPlayer && (
          <div className="player-wrap">
            <Player ref={playerRef} video={video} onTime={setCurrentTime} />
          </div>
        )}

        <div className="px-5 flex overflow-x-auto no-scrollbar sticky-tabs" style={{ borderBottom: '1px solid var(--border)' }}>
          {tabs.map(t => (
            <button key={t.id} className={`tab-btn ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
        </div>

        <div className="p-5" onClick={tab === 'chapters' || tab === 'quotes' ? handleTimestampClick(seek) : undefined}>
          {tab === 'overview' && <OverviewTab video={video} lang={lang} arabic={arabic} />}
          {tab === 'transcript' && <TranscriptTab
            video={video} transcriptObj={tObj} onUpdate={updateTranscript}
            currentTime={currentTime} onSeek={seek} toast={toast} legacyTranslate={legacyTranslate}
            skipOn={skipOn} setSkipOn={setSkipOn}
            ttsAvail={ttsAvail} ttsStatus={ttsStatus} playTTS={playTTS} stopTTS={stopTTS} />}
          {tab === 'comments' && <CommentsTab video={video} comments={comments} />}
          {tab === 'chapters' && <ChaptersTab
            arabic={arabic} existingChapters={existingChapters} onSeek={seek}
            chapters={chapters} chaptersLoading={chaptersLoading}
            generateChapters={generateChapters} setChapters={setChapters} />}
          {tab === 'quotes' && <QuotesTab
            video={video} arabic={arabic} quotes={quotes} quotesLoading={quotesLoading}
            extractQuotes={extractQuotes} setQuotes={setQuotes} toast={toast} onSeek={seek} />}
          {tab === 'notes' && <NotesTab
            arabic={arabic} notesLocal={notesLocal} setNotesLocal={setNotesLocal}
            saveNotes={saveNotes} notesSaving={notesSaving} notesSaved={notesSaved} />}
          {tab === 'links' && <VideoLinksTab video={video} arabic={arabic} />}
          {tab === 'visualize' && <VisualizeTab
            video={video} transcriptObj={tObj} lang={lang} arabic={arabic} toast={toast} onSeek={seek} />}
          {tab === 'studio' && <StudioTab video={video} transcriptObj={tObj} currentTime={currentTime} toast={toast} />}
          {tab === 'tafrigh' && <TafrighTab video={video} transcriptObj={tObj} lang={lang} onSeek={seek} toast={toast} />}
          {tab === 'study' && (fullText
            ? <StudyCards storeKey={`cards:${video.id}`} notesKey={`linenotes:${video.id}`} text={fullText} segments={segments} lang={lang} onSeek={seek} title={video.title || video.id} />
            : <div className="text-sm" style={{ color: 'var(--text-2)' }}>No transcript yet. Open the Transcript tab first.</div>)}
          {tab === 'ask' && <AskTab video={video} transcriptObj={tObj} lang={lang} onSeek={seek} />}
        </div>
      </div>
    </Modal>
  );
}
