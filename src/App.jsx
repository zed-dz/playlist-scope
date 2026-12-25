import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import { Caught } from './components/Caught.jsx';
import { Storage } from './lib/storage.js';
import { useLibrary } from './hooks/useLibrary.js';
import { useToast } from './components/Toast.jsx';
import Icon from './components/Icon.jsx';
import LoadingScreen from './components/LoadingScreen.jsx';
import { formatChars } from './lib/format.js';

import { later, warmAll } from './lib/later.js';
import StudyTab from './components/tabs/Study.jsx';
import { probeEngine, useEngine, ENGINE_BASE } from './lib/engine.js';
import { native } from './lib/native.js';
import { syncAll } from './lib/keepNotes.js';
import { useLang } from './lib/lang.js';
import './lib/phoneJobs.js'; // registers window.psStudyFromMedia and the share-sheet handler

import InstallButton from './components/InstallButton.jsx';
import { mergeVideoIntoPayload } from './lib/ingest.js';
import { getWatchlist, checkWatchlist, freshCount, CHECK_EVERY_MS } from './lib/watchlist.js';
import { useEnrichmentAgent } from './hooks/useEnrichmentAgent.js';
import { autoCloud } from './lib/cloudEngine.js';

// Only the lessons load at the start. Every other screen is its own small file, fetched right after.
const BriefingTab = later(() => import('./components/tabs/Briefing.jsx'));
const VideosTab = later(() => import('./components/tabs/Videos.jsx'));
const SearchTab = later(() => import('./components/tabs/Search.jsx'));
const ToolsTab = later(() => import('./components/tabs/Tools.jsx'));
const LinksTab = later(() => import('./components/tabs/Links.jsx'));
const ChannelsTab = later(() => import('./components/tabs/Channels.jsx'));
const ReportsTab = later(() => import('./components/tabs/Reports.jsx'));
const CompareTab = later(() => import('./components/tabs/Compare.jsx'));
const LibraryView = later(() => import('./components/tabs/Library.jsx'));
const DownloadsTab = later(() => import('./components/tabs/Downloads.jsx'));
const WorkshopTab = later(() => import('./components/tabs/Workshop.jsx'));
const TelegramTab = later(() => import('./components/tabs/Telegram.jsx'));
const Masail = later(() => import('./components/Masail.jsx'));
const VideoModal = later(() => import('./components/modal/VideoModal.jsx'));
const AddModal = later(() => import('./components/modal/AddModal.jsx'));
const AskPlaylistModal = later(() => import('./components/modal/AskPlaylistModal.jsx'));
const CommandPalette = later(() => import('./components/CommandPalette.jsx'));
const EnrichmentPanel = later(() => import('./components/EnrichmentPanel.jsx'));
const SettingsModal = later(() => import('./components/SettingsModal.jsx'));
const WatchPanel = later(() => import('./components/modal/WatchPanel.jsx'));
const Wait = <p className="stx-busy" style={{ padding: '1rem 0' }}><span className="stx-spin" /></p>;

// Nothing is preloaded: the app opens on the start screen, or on the item the
// user had open last time.
const EMPTY = {
  meta: { playlist_title: '', video_count: 0, total_transcript_chars: 0, total_comments: 0, languages: {} },
  videos: [], transcripts: {}, comments: {}, tool_index: {}, link_index: {}, comment_link_index: {}, synthesis_md: '',
};

// Four places. Everything else is inside one of them.
const MAIN = [['today', 'Today', 'sun'], ['lessons', 'Lessons', 'book'], ['add', 'Add', 'plus'], ['more', 'More', 'more']];
const MAIN_IDS = MAIN.map(m => m[0]);
const IN_MORE = { library: 'Playlists and videos', telegram: 'Telegram lessons', downloads: 'Downloads', workshop: 'Workshop' };
const PLAY = ['briefing', 'videos', 'search', 'tools', 'links', 'channels', 'reports', 'compare'];   // inside an open playlist
const parentOf = (t) => (PLAY.includes(t) ? 'library' : IN_MORE[t] ? 'more' : t === 'today' ? '' : 'today');
const OLD = { start: 'today', study: 'lessons' };        // names from before

export default function App() {
  const [ready, setReady] = useState(ENGINE_BASE === '');     // the engine sent this page: nothing to wait for
  useEffect(() => { autoCloud(); warmAll(); }, []);
  useEffect(() => {
    // Know whether the local engine runs before the first AI/ingest call.
    probeEngine(ENGINE_BASE === '' ? 6000 : 1500).finally(() => setReady(true));
  }, []);
  if (!ready) return <LoadingScreen message="Starting…" />;
  return <AppShell />;
}

function AppShell() {
  const library = useLibrary();
  const engine = useEngine();
  const [downloadUrl, setDownloadUrl] = useState('');
  const [addUrl, setAddUrl] = useState('');
  const [activeId, setActiveId] = useState(null);
  const [activeData, setActiveData] = useState(null);
  const [loadingActive, setLoadingActive] = useState(false);
  const [autoAdd, setAutoAdd] = useState(false);
  const data = activeData || EMPTY;
  const hasData = !!activeData;

  const [tab, setTabRaw] = useState('today');
  // Each main place keeps where you scrolled to. A tap on the place you are in goes to its top.
  const tabNow = useRef('today'), spots = useRef({});
  const setTab = useCallback((t) => {
    const to = OLD[t] || t, from = tabNow.current;
    if (to === from) { spots.current[to] = 0; window.scrollTo(0, 0); return; }
    spots.current[from] = window.scrollY; tabNow.current = to; setTabRaw(to);
  }, []);
  useLayoutEffect(() => { window.scrollTo(0, MAIN_IDS.includes(tab) ? spots.current[tab] || 0 : 0); }, [tab]);
  const [lang, setLang] = useLang();
  const [openVideo, setOpenVideo] = useState(null);
  const [videosFilter, setVideosFilter] = useState(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());

  const [bookmarks, setBookmarks] = useState({});
  const [notes, setNotes] = useState({});
  const [reports, setReports] = useState({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const [watchlist, setWatchlist] = useState([]);
  const [bgJob, setBgJob] = useState(null); // playlist filling in behind the scenes

  const toast = useToast();

  // Links sent from the bookmarklet / other apps: #download=<url> or #add=<url>
  useEffect(() => {
    const onHash = () => {
      const m = window.location.hash.match(/^#(download|add)=(.+)$/);
      if (!m) return;
      const url = decodeURIComponent(m[2]);
      if (m[1] === 'download') { setDownloadUrl(url); setTab('downloads'); }
      else { setAddUrl(url); setAddOpen(true); }
      history.replaceState(null, '', window.location.pathname);
    };
    onHash();
    // Installed app: links shared to it (share sheet) and its shortcuts arrive as ?url= / ?text= / ?open=
    const q = new URLSearchParams(window.location.search);
    const shared = [q.get('url'), q.get('text'), q.get('title')].join(' ').match(/https?:\/\/\S*(youtube\.com|youtu\.be)\/\S*/i)?.[0];
    if (shared) { setAddUrl(shared); setAutoAdd(true); setAddOpen(true); }
    if (q.get('open') === 'watch') setWatchOpen(true);
    if (q.get('open') === 'library') setTab('library');
    if (q.get('open') === 'telegram') setTab('telegram');
    if (['study', 'today', 'lessons', 'add'].includes(q.get('open'))) setTab(q.get('open'));
    const otherLink = !shared && [q.get('url'), q.get('text')].join(' ').match(/https?:\/\/\S+/i)?.[0];
    if (otherLink) {
      if (/^https?:\/\/(t\.me|telegram\.me)\//i.test(otherLink)) { try { localStorage.setItem('ps_tg_link', otherLink); } catch {} setTab('telegram'); }
      else { try { localStorage.setItem('ps_study_link', otherLink); } catch {} setTab('add'); window.dispatchEvent(new CustomEvent('ps-study-link', { detail: { url: otherLink } })); }
    }
    if (shared || otherLink || q.get('open') || q.get('source')) history.replaceState(null, '', window.location.pathname);
    window.addEventListener('hashchange', onHash);
    // Other parts (Telegram on the phone, the share sheet) can switch tabs.
    const onGo = (e) => { if (typeof e.detail === 'string') setTab(e.detail); };
    window.addEventListener('ps-go-tab', onGo);
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('ps-go-tab', onGo); };
  }, []);

  // Transcript changed inside the video window (Whisper, AI polish, translation).
  const onTranscriptUpdate = useCallback((videoId, tObj) => {
    setActiveData(prev => {
      if (!prev) return prev;
      const transcripts = { ...prev.transcripts, [videoId]: tObj };
      const videos = prev.videos.map(v => v.id === videoId ? {
        ...v, transcript_chars: (tObj.text || '').length, transcript_lang: tObj.lang || v.transcript_lang,
        content_lang: (tObj.lang || v.content_lang || 'en').split('-')[0],
      } : v);
      const total_transcript_chars = Object.values(transcripts).reduce((s, t) => s + (t.text?.length || 0), 0);
      const next = { ...prev, transcripts, videos, meta: { ...prev.meta, total_transcript_chars } };
      if (activeId) library.updatePlaylist(activeId, next).catch(e => console.error('persist failed:', e));
      return next;
    });
  }, [activeId, library]);

  // Mutation callback used by the enrichment agent. Updates the active
  // playlist's data in-place (state + persisted storage) when a video gets
  // its full transcript + metadata from web_search.
  const onVideoEnriched = useCallback(async (videoId, enriched) => {
    setActiveData(prev => {
      if (!prev) return prev;
      const videos = prev.videos.map(v => v.id === videoId ? {
        ...v,
        title: enriched.title || v.title,
        uploader: enriched.uploader || v.uploader,
        channel_url: enriched.channel_url || v.channel_url,
        duration_hms: enriched.duration_hms || v.duration_hms,
        duration_sec: enriched.duration_sec || v.duration_sec,
        view_count: enriched.view_count ?? v.view_count,
        like_count: enriched.like_count ?? v.like_count,
        comment_count: enriched.comment_count ?? v.comment_count,
        upload_date: enriched.upload_date || v.upload_date,
        description: enriched.description || v.description,
        transcript_lang: enriched.transcript_lang || v.transcript_lang,
        transcript_chars: enriched.transcript ? enriched.transcript.length : v.transcript_chars,
        content_lang: enriched.content_lang || v.content_lang,
        description_links: enriched.description_links?.length ? enriched.description_links : v.description_links,
        tools_mentioned: enriched.tools_mentioned?.length ? enriched.tools_mentioned : v.tools_mentioned,
        tags: enriched.tags?.length ? enriched.tags : v.tags,
        bullets: enriched.bullets?.length ? enriched.bullets : v.bullets,
      } : v);

      const transcripts = { ...prev.transcripts };
      if (enriched.transcript) {
        transcripts[videoId] = { lang: enriched.transcript_lang || 'en', text: enriched.transcript };
      }

      // Patch tool_index + link_index incrementally
      const tool_index = { ...prev.tool_index };
      const link_index = { ...prev.link_index };
      const v = videos.find(x => x.id === videoId);
      (enriched.tools_mentioned || []).forEach(t => {
        if (!tool_index[t]) tool_index[t] = [];
        if (!tool_index[t].some(e => e.id === videoId)) {
          tool_index[t].push({ id: videoId, index: v.index, title: v.title, channel: v.uploader });
        }
      });
      (enriched.description_links || []).forEach(l => {
        const c = l.replace(/\/$/, '');
        if (!link_index[c]) link_index[c] = [];
        if (!link_index[c].some(e => e.id === videoId)) {
          link_index[c].push({ id: videoId, index: v.index, title: v.title });
        }
      });

      const total_transcript_chars = Object.values(transcripts).reduce((s, t) => s + (t.text?.length || 0), 0);
      const next = {
        ...prev,
        videos, transcripts, tool_index, link_index,
        meta: { ...prev.meta, total_transcript_chars, _partial: undefined, _partial_reason: undefined },
      };

      // Persist (non-blocking; failures are logged but don't stop the agent)
      if (activeId) {
        library.updatePlaylist(activeId, next).catch(e => console.error('persist failed:', e));
      }
      return next;
    });
  }, [activeId, library]);

  const agent = useEnrichmentAgent({ playlistId: activeId || 'none', data: activeData, onVideoEnriched });
  const hasApiKey = (() => { try { return !!(localStorage.getItem('llm_api_key') || localStorage.getItem('anthropic_api_key')); } catch { return false; } })();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!activeId) { if (!cancelled) { setBookmarks({}); setNotes({}); setReports({}); } return; }
      const b = await Storage.get(`library:bookmarks:${activeId}`) || {};
      const n = await Storage.get(`library:notes:${activeId}`) || {};
      const r = await Storage.get(`library:reports:${activeId}`) || {};
      if (!cancelled) { setBookmarks(b); setNotes(n); setReports(r); }
    })();
    return () => { cancelled = true; };
  }, [activeId]);

  useEffect(() => {
    const h = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); setPaletteOpen(o => !o); }
      else if ((e.metaKey || e.ctrlKey) && e.key === 'n') { e.preventDefault(); setAddOpen(true); }
      else if (e.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
        e.preventDefault(); setPaletteOpen(true);
      }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, []);

  const switchTo = useCallback(async (id, { quiet = false } = {}) => {
    if (!id) { setActiveData(null); setActiveId(null); setTab('library'); Storage.delete('library:last'); return; }
    if (id === activeId) { setTab('briefing'); return; }
    if (!quiet) setLoadingActive(true);
    try {
      const loaded = await library.loadPlaylist(id);
      if (loaded) { setActiveData(loaded); setActiveId(id); if (!quiet) setTab('briefing'); Storage.set('library:last', id); }
      else if (!quiet) toast.push('Could not open that item', { type: 'error' });
    } catch (e) { if (!quiet) toast.push('Error: ' + e.message, { type: 'error' }); }
    setLoadingActive(false);
  }, [activeId, library, toast]);

  // Load the playlist that was open last time, so More can go on with it. The app still opens on Today.
  useEffect(() => {
    (async () => {
      const last = await Storage.get('library:last');
      if (last) switchTo(last, { quiet: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Progressive playlist import: the playlist opens at once, transcripts fill in after.
  const bgRef = useRef(null);
  const activeIdRef = useRef(null);
  const activeDataRef = useRef(null);
  useEffect(() => { activeIdRef.current = activeId; activeDataRef.current = activeData; }, [activeId, activeData]);
  const background = useMemo(() => ({
    start: async (meta, payload) => {
      const id = await library.addToLibrary(meta, payload);
      bgRef.current = { id, data: payload, n: 0 };
      activeIdRef.current = id;
      setActiveData(payload); setActiveId(id); setTab('videos'); Storage.set('library:last', id);
      setBgJob({ id, title: meta.title, done: 0, total: payload.videos.length });
      return id;
    },
    video: (id, i, v) => {
      const bg = bgRef.current;
      if (!bg || bg.id !== id) return;
      bg.data = mergeVideoIntoPayload(bg.data, i, v);
      if (activeIdRef.current === id) setActiveData(prev => (prev ? mergeVideoIntoPayload(prev, i, v) : prev));
      bg.n++;
      setBgJob(j => (j && j.id === id ? { ...j, done: j.done + 1 } : j));
      if (bg.n % 5 === 0) {
        const cur = activeIdRef.current === id && activeDataRef.current ? activeDataRef.current : bg.data;
        library.updatePlaylist(id, cur);
      }
    },
    finish: async (id, finalPayload, note) => {
      const bg = bgRef.current;
      const cur = (activeIdRef.current === id && activeDataRef.current) || bg?.data;
      // Keep work the user did while it was loading (Whisper, polish, translations, skips).
      const kept = Object.fromEntries(Object.entries(cur?.transcripts || {}).filter(([, t]) =>
        t.source === 'whisper' || t.polished || t.skips || Object.keys(t.translations || {}).length));
      const next = { ...finalPayload, transcripts: { ...finalPayload.transcripts, ...kept } };
      await library.updatePlaylist(id, next);
      if (activeIdRef.current === id) setActiveData(next);
      bgRef.current = null;
      setBgJob(null);
      toast.push(note, { type: 'success' });
    },
    fail: (id, message) => {
      const bg = bgRef.current;
      if (bg?.id === id) library.updatePlaylist(id, (activeIdRef.current === id && activeDataRef.current) || bg.data);
      bgRef.current = null;
      setBgJob(null);
      toast.push('Stopped reading transcripts: ' + String(message).slice(0, 120), { type: 'error', duration: 8000 });
    },
  }), [library, toast]);

  // ---- Notes and lessons are copied both ways (phone and PC) when the PC answers and after each new note.
  useEffect(() => {
    const go = () => { syncAll(); };
    const t = setTimeout(go, 3000);
    window.addEventListener('ps-note-kept', go);
    return () => { clearTimeout(t); window.removeEventListener('ps-note-kept', go); };
  }, [engine.online]);

  // ---- In the phone app, on the PC's page, and the PC went away: go on in the app's own copy (it has everything it
  // needs inside). Not while you read, type, or something is being made. The app comes back when the PC answers.
  useEffect(() => {
    if (engine.online || window.location.port !== '8775' || !window.PSNative?.openOffline) return;
    let n = 0;
    const t = setInterval(async () => {
      if (document.hidden || window.psBusy?.() || window.psHold?.()) { n = 0; return; }
      if (await fetch('/api/engine/health', { signal: AbortSignal.timeout(4000), cache: 'no-store' }).then(r => r.ok, () => false)) { n = 0; return; }
      if (++n >= 2) window.PSNative.openOffline(`/?open=${tab}`);
    }, 5000);
    return () => clearInterval(t);
  }, [engine.online, tab]);

  // ---- The phone's back button: close what is open, then go up one place, then leave the app.
  useEffect(() => {
    window.psBack = () => {
      const open = document.querySelector('.modal-overlay, .palette-overlay, [aria-modal="true"]');
      if (open) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; }
      const up = parentOf(tab); if (!up) return false;
      setTab(up); return true;
    };
    window.psToday = () => setTab('today');     // a tap on the daily reminder
    return () => { delete window.psBack; delete window.psToday; };
  }, [tab, setTab]);

  // ---- Watchlist: check on open and every 30 minutes.
  useEffect(() => {
    let alive = true;
    const run = async (first) => {
      const list = await getWatchlist();
      if (!list.length) { if (alive) setWatchlist([]); return; }
      if (first && alive) setWatchlist(list);
      try {
        const r = await checkWatchlist();
        if (!alive) return;
        setWatchlist(r.list);
        if (r.added && 'Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
          new Notification('Fahm', { body: `${r.added} new video${r.added > 1 ? 's' : ''} in your watchlist` });
        }
      } catch { /* offline: try again next time */ }
    };
    run(true);
    const t = setInterval(() => run(false), CHECK_EVERY_MS);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const newCount = freshCount(watchlist);

  const startFromUrl = useCallback((url) => {
    setAddUrl(url); setAutoAdd(true); setAddOpen(true);
  }, []);

  const handleAddClose = useCallback((newId) => {
    setAddOpen(false);
    if (newId) switchTo(newId);
  }, [switchTo]);

  // Phone app: a link shared to the app (Share → Playlist Scope).
  useEffect(() => {
    const onShared = (e) => {
      // The app keeps the link until it is taken: take it here so it is handled once.
      const N = window.PSNative;
      let url = String(e.detail || '');
      if (N?.takeShared) { const t = N.takeShared(); if (!t) return; url = t; }
      if (/^https?:\/\/(t\.me|telegram\.me)\//i.test(url)) {
        try { localStorage.setItem('ps_tg_link', url); } catch {}
        setTab('telegram');
        window.dispatchEvent(new CustomEvent('ps-tg-link', { detail: url }));
      } else if (url) {
        // Any other link (YouTube, a web page, a PDF): one tap from the share sheet makes study notes.
        try { localStorage.setItem('ps_study_link', url); localStorage.setItem('ps_study_auto', '1'); } catch {}
        setTab('add');
        window.dispatchEvent(new CustomEvent('ps-study-link', { detail: { url, auto: true } }));
      }
    };
    window.addEventListener('ps-shared', onShared);
    window.__psSharedTaken = true;
    // A share that came before this listener existed.
    if (window.__psSharedPending || window.PSNative?.takeShared) { const d = window.__psSharedPending || ''; window.__psSharedPending = null; onShared({ detail: d }); }
    return () => { window.removeEventListener('ps-shared', onShared); window.__psSharedTaken = false; };
  }, [startFromUrl]);

  // Workshop: a transcribed file becomes its own library item, then opens.
  const handleWorkshopAdded = useCallback(async (meta, payload, video) => {
    const id = await library.addToLibrary(meta, payload);
    if (!id) return;
    setActiveData(payload); setActiveId(id); setTab('videos'); Storage.set('library:last', id);
    if (!video) return; // a whole series (Telegram): open the list, not one item
    const v = payload.videos?.find(x => x.id === video.id) || video;
    setOpenVideo(video._tab ? { ...v, _tab: video._tab } : v);
  }, [library]);

  const toggleBookmark = useCallback(async (videoId) => {
    const next = { ...bookmarks };
    if (next[videoId]) delete next[videoId]; else next[videoId] = true;
    setBookmarks(next);
    await Storage.set(`library:bookmarks:${activeId}`, next);
    toast.push(next[videoId] ? 'Bookmarked' : 'Removed bookmark', { type: 'success' });
  }, [bookmarks, activeId, toast]);

  const saveNotes = useCallback(async (videoId, text) => {
    const next = { ...notes, [videoId]: text };
    setNotes(next);
    await Storage.set(`library:notes:${activeId}`, next);
  }, [notes, activeId]);

  const saveReport = useCallback(async (key, text) => {
    const next = { ...reports, [key]: text };
    setReports(next);
    await Storage.set(`library:reports:${activeId}`, next);
  }, [reports, activeId]);

  const handleJumpToVideos = useCallback((videoId, filter = null) => {
    if (videoId) {
      const v = data.videos.find(vv => vv.id === videoId);
      if (v) setOpenVideo(v);
    } else if (filter) { setVideosFilter(filter); setTab('videos'); }
  }, [data]);

  const toggleSelect = useCallback((id) => {
    setSelectedIds(s => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else if (next.size < 4) next.add(id);
      else toast.push('Max 4 videos for compare', { type: 'info' });
      return next;
    });
  }, [toast]);

  const inPlay = PLAY.includes(tab) && hasData;
  const place = MAIN_IDS.includes(tab) ? tab : 'more';
  const playTabs = !inPlay ? [] : [
    ['briefing', 'Briefing'], ['videos', `Videos · ${data.meta.video_count}`], ['search', 'Search'],
    ['tools', `Tools · ${Object.keys(data.tool_index || {}).length}`], ['links', `Links · ${Object.keys(data.link_index || {}).length}`],
    ['channels', 'Channels'], ['reports', 'Reports'], ['compare', selectedIds.size ? `Compare · ${selectedIds.size}` : 'Compare'],
  ];
  const pc = engine.online ? (engine.health?.cloud ? 'Cloud on' : 'PC on') : engine.looking || !engine.checkedAt ? 'Looking for your PC…' : 'PC off';
  const showPc = engine.online || engine.looking || native.hasPc() || ENGINE_BASE === '';
  const nav = (cls) => <nav className={cls} aria-label="Main">
    {MAIN.map(([id, name, icon]) => <button key={id} type="button" className={place === id ? 'on' : ''} aria-current={place === id ? 'page' : undefined} onClick={() => setTab(id)}>
      <Icon name={icon} size={20} /><span>{name}</span></button>)}
  </nav>;

  return (
    <div className="min-h-screen">
      {/* Phone first: the sticky bar holds only the brand, the icon buttons and
          the tabs. The title block scrolls with the page, full width. */}
      <header className="sticky top-0 z-40 glass" style={{ borderBottom: '1px solid var(--border)' }}>
        <div className="max-w-[1400px] mx-auto px-4 md:px-6 pt-3 md:pt-4">
          <div className="topbar">
            <button className="topbar-brand" onClick={() => setTab('today')} title="Fahm — learn from anything">
              <span className="topbar-logo" aria-hidden="true" data-raw>ف</span>
              <span className="topbar-name" data-raw>{lang === 'ar' ? 'فهم' : 'Fahm'}</span>
            </button>
            {nav('nav-top')}
            <div className="topbar-actions">
              {showPc && <span className={`engine-dot ${engine.online ? 'on' : ''}`} title={pc}><span className="engine-label">{pc}</span></span>}
              <InstallButton />
              {newCount > 0 && (
                <button className="btn-icon bell-btn" onClick={() => setWatchOpen(true)} title="New videos" aria-label={`New videos: ${newCount}`}>
                  <Icon name="bell" size={16} /><span className="bell-badge num">{newCount > 99 ? '99+' : newCount}</span>
                </button>
              )}
              <button className="btn-icon" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} title={lang === 'ar' ? 'English' : 'العربية'} aria-label={lang === 'ar' ? 'English' : 'العربية'} data-raw>
                <span className="lang-b">{lang === 'ar' ? 'EN' : 'ع'}</span>
              </button>
              {hasData && <button className="btn-icon" onClick={() => setPaletteOpen(true)} title="Search the open playlist" aria-label="Search the open playlist">
                <Icon name="search" size={16} />
              </button>}
            </div>
          </div>

          {(inPlay || IN_MORE[tab]) && <div className="subbar">
            <button type="button" className="subbar-back" onClick={() => setTab(parentOf(tab))}><Icon name="chevron_right" size={16} /> <span>{inPlay ? 'Playlists' : 'More'}</span></button>
            {inPlay && <nav className="subbar-tabs no-scrollbar" aria-label="Playlist">{playTabs.map(([id, name]) =>
              <button key={id} className={`tab-btn ${tab === id ? 'active' : ''}`} onClick={() => { setTab(id); if (id !== 'videos') setVideosFilter(null); }}>{name}</button>)}</nav>}
          </div>}
        </div>
      </header>

      <main className="max-w-[1400px] mx-auto px-4 md:px-6 py-6 md:py-8">
        {inPlay && (
          <section className="page-title">
            <div className="min-w-0">
              <span className="chip">
                {library.index.find(x => x.id === activeId)?.source === 'single_video' ? 'Video' : 'Playlist'}
              </span>
              <h1 className="display page-title-h">{data.meta.playlist_title}</h1>
              <div className="page-title-meta">
                <span className="num">{data.meta.video_count} {data.meta.video_count === 1 ? 'video' : 'videos'}</span>
                {data.meta.total_transcript_chars > 0 && <><span>·</span><span className="num">{formatChars(data.meta.total_transcript_chars)} chars</span></>}
                {data.meta.total_comments > 0 && (<><span>·</span><span className="num">{data.meta.total_comments} comments</span></>)}
                {Object.keys(data.tool_index || {}).length > 0 && (<><span>·</span><span className="num">{Object.keys(data.tool_index).length} tools</span></>)}
                {Object.keys(data.link_index || {}).length > 0 && (<><span>·</span><span className="num">{Object.keys(data.link_index).length} links</span></>)}
                {data.meta.playlist_url && (<><span>·</span>
                  <a href={data.meta.playlist_url} target="_blank" rel="noopener" className="hover:underline">
                    {data.meta.playlist_uploader && data.meta.playlist_uploader !== 'You' ? `by ${data.meta.playlist_uploader}` : 'YouTube'} ↗
                  </a></>
                )}
              </div>
            </div>
            {tab === 'videos' && (
              <button className="btn-ghost flex-shrink-0"
                      style={selectMode ? { color: 'var(--accent-bright)', borderColor: 'var(--accent-deep)' } : {}}
                      onClick={() => { setSelectMode(s => !s); if (selectMode) setSelectedIds(new Set()); }}>
                <Icon name="layers" size={12} /> {selectMode ? `Compare (${selectedIds.size})` : 'Compare'}
              </button>
            )}
          </section>
        )}
        {bgJob && (
          <div className="card p-3 mb-4 bg-job" role="status">
            <div className="flex justify-between text-xs mb-1 gap-3" style={{ color: 'var(--text-2)' }}>
              <span className="truncate">Reading transcripts · {bgJob.title}</span>
              <span className="num flex-shrink-0">{bgJob.done}/{bgJob.total}</span>
            </div>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${(bgJob.done / Math.max(1, bgJob.total)) * 100}%` }} /></div>
          </div>
        )}
        {loadingActive && (
          <div className="text-center py-12">
            <div className="spinner spinner-lg mx-auto mb-3"></div>
            <p className="text-sm pulse-soft" style={{ color: 'var(--text-2)' }}>Loading playlist...</p>
          </div>
        )}
        <div hidden={!MAIN_IDS.includes(tab)}>
          <StudyTab toast={toast} view={MAIN_IDS.includes(tab) ? tab : 'today'} shown={MAIN_IDS.includes(tab)} onGoTab={setTab} onExplore={startFromUrl}
            onDownload={(url) => { setDownloadUrl(url); setTab('downloads'); }}
            more={{ library, activeTitle: hasData ? data.meta.playlist_title : '', onSettings: () => setSettingsOpen(true), onWatch: () => setWatchOpen(true) }} />
        </div>
        {/* here, not in the study screen: an open page stays open when the PC goes on or off */}
        <div className="tgx-panel" hidden={tab !== 'today'}><Caught at="masail"><Suspense fallback={null}><Masail toast={toast} /></Suspense></Caught></div>
        <Caught at={tab}><Suspense fallback={Wait}>
        {!loadingActive && hasData && tab === 'briefing' && (
          <BriefingTab data={data} onOpenVideo={setOpenVideo} onAskPlaylist={() => setAskOpen(true)}
            enrichmentPanel={<EnrichmentPanel agent={agent} onOpenSettings={() => setSettingsOpen(true)} hasApiKey={hasApiKey} />} />
        )}
        {tab === 'downloads' && <DownloadsTab toast={toast} initialUrl={downloadUrl}
          onOpenUrl={(url) => { setAddUrl(url); setAddOpen(true); }} />}
        {!loadingActive && hasData && tab === 'videos' && <VideosTab data={data} onOpenVideo={setOpenVideo}
          initialFilter={videosFilter} bookmarks={bookmarks}
          selectMode={selectMode} selectedIds={selectedIds} onToggleSelect={toggleSelect} />}
        {!loadingActive && tab === 'telegram' && <TelegramTab toast={toast} />}
        {!loadingActive && tab === 'workshop' && <WorkshopTab data={data} toast={toast} onAdded={handleWorkshopAdded} />}
        {!loadingActive && hasData && tab === 'search' && <SearchTab data={data} onOpenVideo={setOpenVideo} />}
        {!loadingActive && hasData && tab === 'tools' && <ToolsTab data={data} onJumpToVideos={handleJumpToVideos} onOpenVideo={setOpenVideo} />}
        {!loadingActive && hasData && tab === 'links' && <LinksTab data={data} onOpenVideo={setOpenVideo} />}
        {!loadingActive && hasData && tab === 'channels' && <ChannelsTab data={data} onJumpToVideos={handleJumpToVideos} onOpenVideo={setOpenVideo} />}
        {!loadingActive && hasData && tab === 'reports' && <ReportsTab data={data} reports={reports} onSaveReport={saveReport} onOpenVideo={setOpenVideo} />}
        {!loadingActive && hasData && tab === 'compare' && <CompareTab data={data} selectedIds={selectedIds}
          onClearSelection={() => { setSelectedIds(new Set()); setSelectMode(false); }}
          onOpenVideo={setOpenVideo} onToggleSelect={toggleSelect} />}
        {!loadingActive && tab === 'library' && <LibraryView library={library} activeId={activeId}
          onSwitch={switchTo} onAddClick={() => setAddOpen(true)}
          onDelete={async (id) => { await library.deletePlaylist(id); if (activeId === id) switchTo(null); toast.push('Deleted', { type: 'success' }); }} />}
        </Suspense></Caught>
      </main>

      {nav('nav-bot')}

      <Caught at={`${openVideo?.id}${paletteOpen}${addOpen}${watchOpen}${askOpen}${settingsOpen}`}><Suspense fallback={null}>
      {openVideo && (
        <VideoModal video={openVideo} data={data} onClose={() => setOpenVideo(null)}
          isBookmarked={!!bookmarks[openVideo.id]} onToggleBookmark={toggleBookmark}
          notes={notes[openVideo.id] || ''} onSaveNotes={saveNotes} onTranscriptUpdate={onTranscriptUpdate}
          initialTab={openVideo._tab} />
      )}

      {paletteOpen && <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)}
        data={data} onNavigate={(t) => setTab(t)} onOpenVideo={setOpenVideo}
        onAddClick={() => setAddOpen(true)}
        library={library} activeId={activeId} onSwitchPlaylist={switchTo} />}

      {addOpen && <AddModal onClose={(id) => { setAddUrl(''); setAutoAdd(false); handleAddClose(id); }} initialUrl={addUrl} autoStart={autoAdd}
        onAdd={(meta, payload) => library.addToLibrary(meta, payload)} background={bgJob ? null : background} />}

      {watchOpen && <WatchPanel list={watchlist} setList={setWatchlist} toast={toast}
        onClose={() => setWatchOpen(false)} onRead={(url) => { setWatchOpen(false); startFromUrl(url); }} />}

      {askOpen && <AskPlaylistModal data={data} onClose={() => setAskOpen(false)}
        onOpenVideo={(v) => { setOpenVideo(v); setAskOpen(false); }} />}

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      </Suspense></Caught>
    </div>
  );
}
