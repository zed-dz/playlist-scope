import { useState, useEffect, useCallback } from 'react';
import { Storage } from './lib/storage.js';
import { useLibrary } from './hooks/useLibrary.js';
import { useToast } from './components/Toast.jsx';
import Icon from './components/Icon.jsx';
import LoadingScreen from './components/LoadingScreen.jsx';
import { formatChars } from './lib/format.js';

import BriefingTab from './components/tabs/Briefing.jsx';
import VideosTab from './components/tabs/Videos.jsx';
import SearchTab from './components/tabs/Search.jsx';
import ToolsTab from './components/tabs/Tools.jsx';
import LinksTab from './components/tabs/Links.jsx';
import ChannelsTab from './components/tabs/Channels.jsx';
import ReportsTab from './components/tabs/Reports.jsx';
import CompareTab from './components/tabs/Compare.jsx';
import LibraryView from './components/tabs/Library.jsx';
import DownloadsTab from './components/tabs/Downloads.jsx';
import WorkshopTab from './components/tabs/Workshop.jsx';
import StartView from './components/tabs/Start.jsx';
import { probeEngine, useEngine } from './lib/engine.js';

import VideoModal from './components/modal/VideoModal.jsx';
import AddModal from './components/modal/AddModal.jsx';
import AskPlaylistModal from './components/modal/AskPlaylistModal.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import EnrichmentPanel from './components/EnrichmentPanel.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import { useEnrichmentAgent } from './hooks/useEnrichmentAgent.js';

// Nothing is preloaded: the app opens on the start screen, or on the item the
// user had open last time.
const EMPTY = {
  meta: { playlist_title: '', video_count: 0, total_transcript_chars: 0, total_comments: 0, languages: {} },
  videos: [], transcripts: {}, comments: {}, tool_index: {}, link_index: {}, comment_link_index: {}, synthesis_md: '',
};

export default function App() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Know whether the local engine runs before the first AI/ingest call.
    probeEngine(1200).finally(() => setReady(true));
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

  const [tab, setTab] = useState('start');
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
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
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
    if (!id) { setActiveData(null); setActiveId(null); setTab('start'); Storage.delete('library:last'); return; }
    if (id === activeId) { setTab('briefing'); return; }
    setLoadingActive(true);
    try {
      const loaded = await library.loadPlaylist(id);
      if (loaded) { setActiveData(loaded); setActiveId(id); setTab('briefing'); Storage.set('library:last', id); }
      else if (!quiet) toast.push('Could not open that item', { type: 'error' });
    } catch (e) { if (!quiet) toast.push('Error: ' + e.message, { type: 'error' }); }
    setLoadingActive(false);
  }, [activeId, library, toast]);

  // Reopen what was open last time. No item yet: stay on the start screen.
  useEffect(() => {
    (async () => {
      const last = await Storage.get('library:last');
      if (last) switchTo(last, { quiet: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startFromUrl = useCallback((url) => {
    setAddUrl(url); setAutoAdd(true); setAddOpen(true);
  }, []);

  const handleAddClose = useCallback((newId) => {
    setAddOpen(false);
    if (newId) switchTo(newId);
  }, [switchTo]);

  // Workshop: a transcribed file becomes its own library item, then opens.
  const handleWorkshopAdded = useCallback(async (meta, payload, video) => {
    const id = await library.addToLibrary(meta, payload);
    if (!id) return;
    setActiveData(payload); setActiveId(id); setTab('videos'); Storage.set('library:last', id);
    setOpenVideo(payload.videos?.find(v => v.id === video.id) || video);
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

  const tabs = hasData ? [
    { id: 'start', label: <span className="flex items-center gap-1"><Icon name="plus" size={11} /> New</span> },
    { id: 'briefing', label: 'Briefing' },
    { id: 'downloads', label: <span className="flex items-center gap-1"><Icon name="download" size={11} /> Downloads</span> },
    { id: 'workshop', label: <span className="flex items-center gap-1"><Icon name="sparkles" size={11} /> Workshop</span> },
    { id: 'videos', label: `Videos · ${data.meta.video_count}` },
    { id: 'search', label: 'Search' },
    { id: 'tools', label: `Tools · ${Object.keys(data.tool_index || {}).length}` },
    { id: 'links', label: `Links · ${Object.keys(data.link_index || {}).length}` },
    { id: 'channels', label: 'Channels' },
    { id: 'reports', label: <span className="flex items-center gap-1"><Icon name="sparkles" size={11} /> Reports</span> },
    { id: 'compare', label: <span className="flex items-center gap-1"><Icon name="layers" size={11} /> Compare {selectedIds.size > 0 && <span className="num" style={{ color: 'var(--accent-bright)' }}>{selectedIds.size}</span>}</span> },
    { id: 'library', label: <span className="flex items-center gap-1"><Icon name="library" size={11} /> Library</span> },
  ] : [
    { id: 'start', label: 'Start' },
    { id: 'workshop', label: <span className="flex items-center gap-1"><Icon name="sparkles" size={11} /> Workshop</span> },
    { id: 'downloads', label: <span className="flex items-center gap-1"><Icon name="download" size={11} /> Downloads</span> },
    { id: 'library', label: <span className="flex items-center gap-1"><Icon name="library" size={11} /> Library{library.index.length ? ` · ${library.index.length}` : ''}</span> },
  ];

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 glass" style={{ borderBottom: '1px solid var(--border)' }}>
        <div className="max-w-[1400px] mx-auto px-6 py-4">
          <div className="flex items-start justify-between flex-wrap gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-7 h-7 rounded flex items-center justify-center text-xs font-bold"
                     style={{ background: 'var(--accent)', color: 'var(--bg-0)' }}>PS</div>
                <span className="text-xs uppercase tracking-widest" style={{ color: 'var(--text-2)' }}>{hasData ? 'Playlist Scope' : 'Download · Transcribe · Understand'}</span>
                {hasData && (
                  <span className="chip" style={{ marginLeft: 4 }}>
                    {library.index.find(x => x.id === activeId)?.source === 'single_video' ? 'Video' : 'Playlist'}
                  </span>
                )}
              </div>
              {hasData ? (<>
              <h1 className="display text-3xl md:text-4xl" style={{ color: 'var(--text-0)' }}>
                <span>{data.meta.playlist_title}</span>
                <span className="display-italic ml-2 text-2xl" style={{ color: 'var(--text-2)' }}>
                  · {data.meta.video_count} {data.meta.video_count === 1 ? 'video' : 'videos'}
                  {data.meta.total_transcript_chars > 0 && ` · ${formatChars(data.meta.total_transcript_chars)} chars`}
                </span>
              </h1>
              <div className="text-xs mt-1 flex items-center gap-3 flex-wrap" style={{ color: 'var(--text-2)' }}>
                {data.meta.playlist_url && (
                  <a href={data.meta.playlist_url} target="_blank" rel="noopener" className="hover:underline">
                    {data.meta.playlist_uploader && data.meta.playlist_uploader !== 'You' ? `by ${data.meta.playlist_uploader}` : 'view on YouTube'} ↗
                  </a>
                )}
                {data.meta.total_comments > 0 && (<><span>·</span><span className="num">{data.meta.total_comments} comments</span></>)}
                {Object.keys(data.tool_index || {}).length > 0 && (<><span>·</span><span className="num">{Object.keys(data.tool_index).length} tools</span></>)}
                {Object.keys(data.link_index || {}).length > 0 && (<><span>·</span><span className="num">{Object.keys(data.link_index).length} links</span></>)}
              </div>
              </>) : (
                <h1 className="display text-3xl md:text-4xl" style={{ color: 'var(--text-0)' }}>
                  Playlist <span className="display-italic" style={{ color: 'var(--accent-bright)' }}>Scope</span>
                </h1>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {tab === 'videos' && (
                <button className="btn-ghost"
                        style={selectMode ? { color: 'var(--accent-bright)', borderColor: 'var(--accent-deep)' } : {}}
                        onClick={() => { setSelectMode(s => !s); if (selectMode) setSelectedIds(new Set()); }}>
                  <Icon name="layers" size={12} /> {selectMode ? `Compare (${selectedIds.size})` : 'Compare mode'}
                </button>
              )}
              <span className={`engine-dot ${engine.online ? 'on' : ''}`}
                    title={engine.online ? `Local engine on${engine.health?.gpu ? ' · GPU ready' : ''}` : 'Local engine off — start Playlist Scope.cmd for downloads, Whisper and Studio'}>
                {engine.online ? (engine.health?.gpu ? 'Engine · GPU' : 'Engine on') : 'Engine off'}
              </span>
              <button className="btn-ghost" onClick={() => setPaletteOpen(true)} title="Command palette (⌘K)">
                <Icon name="search" size={12} /> <span className="hidden md:inline">Search</span>
                <span className="palette-shortcut" style={{ marginLeft: 4 }}>⌘K</span>
              </button>
              <button className="btn-icon" onClick={() => setSettingsOpen(true)} title="Settings">
                <Icon name="settings" size={14} />
              </button>
              <button className="btn-primary" onClick={() => setAddOpen(true)}>
                <Icon name="plus" size={14} /> Add
              </button>
            </div>
          </div>

          <nav className="flex mt-4 -mb-px overflow-x-auto no-scrollbar">
            {tabs.map(t => (
              <button key={t.id} className={`tab-btn ${tab === t.id ? 'active' : ''}`}
                      onClick={() => { setTab(t.id); if (t.id !== 'videos') setVideosFilter(null); }}>
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="max-w-[1400px] mx-auto px-6 py-8">
        {loadingActive && (
          <div className="text-center py-12">
            <div className="spinner spinner-lg mx-auto mb-3"></div>
            <p className="text-sm pulse-soft" style={{ color: 'var(--text-2)' }}>Loading playlist...</p>
          </div>
        )}
        {!loadingActive && tab === 'start' && (
          <StartView library={library} onStart={startFromUrl} onOpen={switchTo} onGoTab={setTab} />
        )}
        {!loadingActive && hasData && tab === 'briefing' && (
          <BriefingTab data={data} onOpenVideo={setOpenVideo} onAskPlaylist={() => setAskOpen(true)}
            enrichmentPanel={<EnrichmentPanel agent={agent} onOpenSettings={() => setSettingsOpen(true)} hasApiKey={hasApiKey} />} />
        )}
        {tab === 'downloads' && <DownloadsTab toast={toast} initialUrl={downloadUrl}
          onOpenUrl={(url) => { setAddUrl(url); setAddOpen(true); }} />}
        {!loadingActive && hasData && tab === 'videos' && <VideosTab data={data} onOpenVideo={setOpenVideo}
          initialFilter={videosFilter} bookmarks={bookmarks}
          selectMode={selectMode} selectedIds={selectedIds} onToggleSelect={toggleSelect} />}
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
      </main>

      <footer className="max-w-[1400px] mx-auto px-6 py-12 text-xs flex flex-wrap justify-between gap-4"
              style={{ color: 'var(--text-3)', borderTop: '1px solid var(--border)' }}>
        <div><span className="display-italic">Playlist Scope v4</span> · Download · Transcribe · Understand · ⌘K to search · ⌘N to add</div>
        <div className="num">Storage: {Storage.backend} · Engine: {engine.online ? `on${engine.health?.gpu ? ' (GPU)' : ''} · ${engine.health?.llm_providers?.length || 0} AI providers` : 'off'}</div>
      </footer>

      {openVideo && (
        <VideoModal video={openVideo} data={data} onClose={() => setOpenVideo(null)}
          isBookmarked={!!bookmarks[openVideo.id]} onToggleBookmark={toggleBookmark}
          notes={notes[openVideo.id] || ''} onSaveNotes={saveNotes} onTranscriptUpdate={onTranscriptUpdate} />
      )}

      {paletteOpen && <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)}
        data={data} onNavigate={(t) => setTab(t)} onOpenVideo={setOpenVideo}
        onAddClick={() => setAddOpen(true)}
        library={library} activeId={activeId} onSwitchPlaylist={switchTo} />}

      {addOpen && <AddModal onClose={(id) => { setAddUrl(''); setAutoAdd(false); handleAddClose(id); }} initialUrl={addUrl} autoStart={autoAdd}
        onAdd={(meta, payload) => library.addToLibrary(meta, payload)} />}

      {askOpen && <AskPlaylistModal data={data} onClose={() => setAskOpen(false)}
        onOpenVideo={(v) => { setOpenVideo(v); setAskOpen(false); }} />}

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
