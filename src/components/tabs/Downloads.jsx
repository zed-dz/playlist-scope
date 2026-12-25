import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import AiRouter from '../AiRouter.jsx';
import CloudPicker from '../CloudPicker.jsx';
import { stopCloud } from '../../lib/cloudEngine.js';
import { native } from '../../lib/native.js';
import { phrase } from '../../lib/lang.js';
import { addPhone, canPhoneFiles, onPhoneFiles, phoneAct } from '../../lib/phoneFiles.js';
import { useEngine, downloadsApi, listTranscriptions, saveSettings, connectEngine, connectRemoteEngine, disconnectEngine, engineOpenUrl, ENGINE_BASE, isRemoteEngine, jobFileUrl } from '../../lib/engine.js';

// Downloads — a download manager in the spirit of IDM / JDownloader:
// paste any links (videos, playlists, channels, other sites), pick video or
// audio, and the engine downloads several files at once, each in many parallel
// pieces. Pause keeps the partial file; resume continues from there.

const VIDEO_Q = [['best', 'Best (4K if any)'], ['2160', '2160p 4K'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']];
const PHONE_AUDIO = [['m4a', 'M4A']];
const AUDIO_Q = [['mp3', 'MP3'], ['m4a', 'M4A (AAC)'], ['opus', 'Opus'], ['wav', 'WAV']];

export const fmtBytes = (b) => {
  if (!b) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
};
const fmtEta = (s) => {
  if (s == null) return '';
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

const STATUS = {
  starting: ['Reading link', 'info'], queued: ['Queued', 'info'], downloading: ['Downloading', 'accent'],
  processing: ['Merging', 'accent'], done: ['Done', 'success'], paused: ['Paused', 'warn'],
  error: ['Error', 'danger'], canceled: ['Canceled', 'muted'],
};

export default function DownloadsTab({ toast, initialUrl = '', onOpenUrl }) {
  const engine = useEngine();
  // The phone downloads by itself. With the PC on as well, you choose where the file goes.
  const [where, setWhere] = useState('pc');
  const phone = canPhoneFiles() && (!engine.online || where === 'phone');
  const [mine, setMine] = useState([]);
  useEffect(() => onPhoneFiles(l => setMine(l.filter(j => !j.hidden).reverse())), []);
  const [phoneWrite, setPhoneWrite] = useState(false);
  const [input, setInput] = useState(initialUrl);
  const [kind, setKind] = useState('video');
  const [quality, setQuality] = useState('1080');
  const [subs, setSubs] = useState(false);
  const [pcJobs, setJobs] = useState([]);
  const jobs = phone ? mine : pcJobs;
  const [settings, setSettings] = useState(null);
  const [whisper, setWhisper] = useState([]);
  const [showSettings, setShowSettings] = useState(false);
  const [filter, setFilter] = useState('all');
  const [showDone, setShowDone] = useState(false);
  const again = useRef(() => {});

  useEffect(() => { if (initialUrl) setInput(initialUrl); }, [initialUrl]);

  useEffect(() => {
    if (!engine.online) return;
    let alive = true;
    const tick = async () => {
      try {
        const [d, w] = await Promise.all([downloadsApi.list(), listTranscriptions()]);
        if (!alive) return;
        setJobs(d.jobs);
        setSettings(s => s || d.settings);
        setWhisper(w.jobs.filter(j => ['queued', 'running'].includes(j.status) || Date.now() / 1000 - j.created < 600));
        return d.jobs.some(j => ['starting', 'queued', 'downloading', 'processing'].includes(j.status)) || w.jobs.some(j => ['queued', 'running'].includes(j.status));
      } catch { return true; }
    };
    let id;                                        // each second while something runs, else every 5
    const loop = async () => { const busy = await tick(); if (alive) id = setTimeout(loop, busy ? 1000 : 5000); };
    again.current = () => { clearTimeout(id); loop(); };
    loop();
    return () => { alive = false; clearTimeout(id); };
  }, [engine.online]);

  const urls = useMemo(() => input.split(/[\s,]+/).map(s => s.trim()).filter(s => /^https?:\/\//i.test(s)), [input]);

  const start = async () => {
    if (!urls.length) return;
    try {
      if (phone) await addPhone({ urls, kind, quality: kind === 'audio' ? 'm4a' : quality, subs, transcribe: phoneWrite });
      else await downloadsApi.add({ urls, kind, quality, subs, transcribe: !!settings?.auto_transcribe_downloads });
      toast.push(`${urls.length} link${urls.length > 1 ? 's' : ''} added`, { type: 'success' });
      setInput(''); again.current();
    } catch (e) { toast.push('Could not add: ' + e.message, { type: 'error' }); }
  };

  const pasteClipboard = async () => {
    try {
      const t = await navigator.clipboard.readText();
      setInput(v => (v ? v + '\n' : '') + t.trim());
    } catch { toast.push('Clipboard blocked — paste with Ctrl+V', { type: 'warn' }); }
  };

  const act = async (id, action) => {
    if (phone) { const no = phoneAct(id, action); if (no) toast.push(no, { type: 'error' }); return; }
    try { await downloadsApi.action(id, action); again.current(); } catch (e) { toast.push(e.message, { type: 'error' }); }
  };

  const updateSetting = async (patch) => {
    try { setSettings(await saveSettings(patch)); toast.push('Saved', { type: 'success' }); }
    catch (e) { toast.push('Save failed: ' + e.message, { type: 'error' }); }
  };

  if (!engine.online && !phone) return <EngineOffline />;

  const active = jobs.filter(j => ['downloading', 'processing'].includes(j.status));
  const totalSpeed = active.reduce((s, j) => s + (j.speed || 0), 0);
  const counts = jobs.reduce((c, j) => { c[j.status] = (c[j.status] || 0) + 1; return c; }, {});
  const shown = jobs.filter(j => (filter === 'all' ? showDone || j.status !== 'done' : filter === 'active' ? !['done', 'canceled'].includes(j.status) : j.status === filter));

  // group by playlist folder, keep order
  const groups = [];
  for (const j of shown) {
    const key = j.playlist || j.folder || '';
    let g = groups.find(x => x.key === key);
    if (!g) { g = { key, jobs: [] }; groups.push(g); }
    g.jobs.push(j);
  }

  return (
    <div className="animate-in space-y-5 dl">
      <div className="card p-5">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <div>
            <div className="display text-3xl"><span className="display-italic">Download</span> anything</div>
            <div className="text-xs" style={{ color: 'var(--text-2)' }}>Videos, playlists, channels — YouTube, Vimeo, X, TikTok, Facebook and 1,000+ more sites.</div>
          </div>
          <div className="flex gap-2">
            {!phone && !isRemoteEngine && <button className="btn-ghost text-xs" onClick={() => downloadsApi.open({})}><Icon name="folder" size={12} /> Open folder</button>}
            {!phone && <button className="btn-ghost text-xs" onClick={() => setShowSettings(s => !s)}><Icon name="settings" size={12} /> Settings</button>}
          </div>
        </div>
        {canPhoneFiles() && engine.online && (
          <div className="switch mb-3" role="group" aria-label="Save to">
            <button type="button" className={phone ? '' : 'active'} aria-pressed={!phone} onClick={() => setWhere('pc')}>Save on the PC</button>
            <button type="button" className={phone ? 'active' : ''} aria-pressed={phone} onClick={() => { setWhere('phone'); if (kind === 'audio') setQuality('m4a'); }}>Save on this phone</button>
          </div>
        )}
        {phone && <p className="text-xs mb-2" style={{ color: 'var(--text-2)' }}>Files go to Downloads/Fahm on this phone.</p>}
        <textarea value={input} onChange={e => setInput(e.target.value)} rows={3}
                  onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start(); }}
                  placeholder={'Paste one or more links (one per line)…\nhttps://www.youtube.com/watch?v=…\nhttps://www.youtube.com/playlist?list=…'}
                  className="input-base font-mono" style={{ fontSize: '0.8rem' }} />
        <div className="flex items-center gap-2 mt-3 flex-wrap">
          <div className="switch">
            <button className={kind === 'video' ? 'active' : ''} onClick={() => { setKind('video'); setQuality('1080'); }}>Video</button>
            <button className={kind === 'audio' ? 'active' : ''} onClick={() => { setKind('audio'); setQuality(phone ? 'm4a' : 'mp3'); }}>Audio only</button>
          </div>
          <select className="input-base text-xs" value={quality} onChange={e => setQuality(e.target.value)} style={{ width: 'auto', padding: '0.35rem 0.6rem' }}>
            {(kind === 'video' ? VIDEO_Q : phone ? PHONE_AUDIO : AUDIO_Q).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <label className="text-xs flex items-center gap-1" title="Save Arabic/English/French subtitles with the video">
            <input type="checkbox" checked={subs} onChange={e => setSubs(e.target.checked)} /> Subtitles
          </label>
          {phone ? <label className="text-xs flex items-center gap-1 toggle-label">
            <input type="checkbox" role="switch" checked={phoneWrite} onChange={e => setPhoneWrite(e.target.checked)} /> Also make notes
          </label> : <label className="text-xs flex items-center gap-1 toggle-label" title="Every finished download is transcribed automatically. Saved as a setting.">
            <input type="checkbox" role="switch" checked={!!settings?.auto_transcribe_downloads} disabled={!settings}
                   onChange={e => updateSetting({ auto_transcribe_downloads: e.target.checked })} /> Transcribe every download
          </label>}
          <div className="flex-1" />
          <button className="btn-ghost text-xs" onClick={pasteClipboard}><Icon name="copy" size={12} /> Paste</button>
          <button className="btn-primary" onClick={start} disabled={!urls.length}>
            <Icon name="download" size={13} /> Download{urls.length > 1 ? ` ${urls.length}` : ''}
          </button>
        </div>
        {!phone && showSettings && settings && (
          <div className="grid md:grid-cols-3 gap-3 mt-4 pt-4" style={{ borderTop: '1px solid var(--border)' }}>
            <label className="text-xs" style={{ color: 'var(--text-2)' }}>Save to
              <input className="input-base font-mono mt-1" defaultValue={settings.download_dir}
                     onBlur={e => e.target.value !== settings.download_dir && updateSetting({ download_dir: e.target.value })} />
            </label>
            <label className="text-xs" style={{ color: 'var(--text-2)' }}>Files at the same time
              <select className="input-base mt-1" value={settings.max_parallel_downloads} onChange={e => updateSetting({ max_parallel_downloads: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5, 6, 8].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label className="text-xs" style={{ color: 'var(--text-2)' }}>Connections per file
              <select className="input-base mt-1" value={settings.fragments_per_download} onChange={e => updateSetting({ fragments_per_download: Number(e.target.value) })}>
                {[1, 4, 8, 16, 32].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label className="text-xs" style={{ color: 'var(--text-2)' }}>Speech-to-text
              <select className="input-base mt-1" value={settings.whisper_backend || 'auto'} onChange={e => updateSetting({ whisper_backend: e.target.value })}>
                <option value="auto">Auto (GPU if there is one, else cloud)</option>
                <option value="local">This computer (fast Whisper + Arabic double check)</option>
                <option value="cloud">Cloud (Gemini, then Groq Whisper)</option>
              </select>
            </label>
            <label className="text-xs" style={{ color: 'var(--text-2)' }}>AI (summaries, Tafrigh, Ask)
              <select className="input-base mt-1" value={settings.ai_backend || 'auto'} onChange={e => updateSetting({ ai_backend: e.target.value })}>
                <option value="auto">Free cloud keys first, this PC last</option>
                <option value="local">This PC's model first (no keys, no limits)</option>
                <option value="local_only">This PC only (nothing leaves the PC)</option>
              </select>
              <span className="block mt-1" style={{ color: 'var(--text-3)' }}>
                {engine.health?.local_ai ? `Local model: ${engine.health.local_ai.model}` : 'Local model: LM Studio starts when needed'}
              </span>
            </label>
            <AiRouter toast={toast} />
            <div className="text-xs md:col-span-2 flex items-end gap-2" style={{ color: 'var(--text-2)' }}>
              <span>Engine: <span className="font-mono">{ENGINE_BASE || window.location.origin}</span> · speech now: <b>{engine.health?.stt_backend || '…'}</b></span>
              {engine.health?.cloud && <span className="chip">{engine.health.cloud === 'gpu' ? 'Cloud GPU' : 'Vercel cloud'}</span>}
              {engine.health?.cloud === 'sandbox' && <button className="btn-ghost text-xs" onClick={async () => { await stopCloud(); disconnectEngine(); }}>Stop cloud engine</button>}
              {ENGINE_BASE && <button className="btn-ghost text-xs" onClick={disconnectEngine}>Disconnect</button>}
            </div>
          </div>
        )}
      </div>

      {jobs.length > 0 && (
        <div className="dl-bar flex items-center gap-2 flex-wrap text-xs" style={{ color: 'var(--text-2)' }}>
          {active.length > 0 && <span className="num">{active.length} active · {fmtBytes(totalSpeed)}/s</span>}
          <div className="flex-1" />
          {['all', 'active', 'done', 'error'].map(f => (
            <button key={f} className={`chip chip-clickable ${filter === f ? 'chip-on' : ''}`} onClick={() => setFilter(f)}>
              {{ all: 'All', active: 'Active', done: 'Finished', error: 'Failed' }[f]}{f === 'done' && counts.done ? ` · ${counts.done}` : ''}{f === 'error' && counts.error ? ` · ${counts.error}` : ''}
            </button>
          ))}
          {active.length > 0 && <button className="btn-ghost text-xs" onClick={() => act('all', 'pause')}><Icon name="pause" size={12} /> Pause all</button>}
          {counts.paused > 0 && <button className="btn-ghost text-xs" onClick={() => act('all', 'resume')}><Icon name="play" size={12} /> Resume all</button>}
          {counts.done > 0 && <button className="btn-ghost text-xs" title="The files stay" onClick={() => act('all', 'clear')}><Icon name="check" size={12} /> Clear the finished list</button>}
        </div>
      )}

      {!phone && whisper.length > 0 && (
        <div className="card p-4">
          <div className="text-xs uppercase tracking-wider mb-2" style={{ color: 'var(--text-3)' }}>Whisper transcriptions</div>
          {whisper.map(w => (
            <div key={w.id} className="flex items-center gap-3 text-sm py-1">
              <Icon name="mic" size={13} />
              <span className="flex-1 truncate" dir="auto">{w.title || w.video_id}</span>
              <span className="text-xs" style={{ color: w.status === 'error' ? 'var(--danger)' : 'var(--text-2)' }}>{w.status === 'running' ? `${Math.round(w.progress * 100)}%` : w.status}</span>
            </div>
          ))}
        </div>
      )}

      {groups.map(g => (
        <div key={g.key || '_'}>
          {g.key && <div className="text-xs uppercase tracking-wider mb-2 flex items-center gap-2" style={{ color: 'var(--text-3)' }}><Icon name="folder" size={12} /> {g.key} <span className="num">· {g.jobs.length}</span></div>}
          <div className="card divide-y" style={{ borderColor: 'var(--border)' }}>
            {g.jobs.map(j => <JobRow key={j.id} j={j} act={act} onOpenUrl={onOpenUrl} phone={phone} />)}
          </div>
        </div>
      ))}

      {filter === 'all' && counts.done > 0 && (
        <button type="button" className="btn-ghost dl-done" aria-expanded={showDone} onClick={() => setShowDone(v => !v)}>
          <Icon name="check" size={14} /> <span>{showDone ? 'Hide finished downloads' : `Show ${counts.done} finished`}</span>
        </button>
      )}

      {jobs.length === 0 && (
        <div className="empty-state">
          <div className="display text-2xl">No downloads yet</div>
          {phone ? <p>Paste a link above. You can also press Share in YouTube or TikTok and choose Fahm.</p>
            : <p>Tip: drag the <BookmarkletLink /> button to your bookmarks bar. Click it on any video page to send it here.</p>}
        </div>
      )}
    </div>
  );
}

function JobRow({ j, act, onOpenUrl, phone }) {
  const film = phone && j.files?.[0];
  const there = film && native.fileThere(film.uri);
  const [label, tone] = STATUS[j.status] || [j.status, 'muted'];
  const pct = Math.round((j.progress || 0) * 100);
  const running = ['downloading', 'processing', 'queued', 'starting'].includes(j.status);
  return (
    <div className="dl-row">
      {j.thumbnail ? <img src={j.thumbnail} alt="" className="dl-thumb" loading="lazy" /> : <div className="dl-thumb" />}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm truncate" dir="auto" style={{ color: 'var(--text-0)' }} title={j.title}>{j.title}</span>
        </div>
        <div className="flex items-center gap-2 text-xs mt-1 flex-wrap" style={{ color: 'var(--text-2)' }}>
          <span className={`chip chip-${tone}`}>{label}</span>
          <span>{j.kind === 'audio' ? `Audio ${j.quality?.toUpperCase()}` : j.quality === 'best' ? 'Best' : `${j.quality}p`}</span>
          {j.status === 'downloading' && <span className="num">{pct}% · {fmtBytes(j.downloaded)}{j.total ? ` / ${fmtBytes(j.total)}` : ''} · {fmtBytes(j.speed)}/s · {fmtEta(j.eta)} left</span>}
          {j.status === 'done' && j.total && <span className="num">{fmtBytes(j.total)}</span>}
          {j.transcribe && <span><Icon name="mic" size={10} className="inline" /> transcribe</span>}
          {j.status === 'done' && phone && !there && <span>The file was deleted.</span>}
          {j.error && <span style={{ color: 'var(--danger)' }}>{j.error}</span>}
        </div>
        {(j.status === 'downloading' || j.status === 'processing' || (j.status === 'paused' && j.progress > 0)) && (
          <div className="bar-track mt-2"><div className="bar-fill" style={{ width: `${j.status === 'processing' ? 100 : pct}%`, opacity: j.status === 'paused' ? 0.5 : 1 }} /></div>
        )}
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        {running && <button className="btn-icon" title="Pause" onClick={() => act(j.id, 'pause')}><Icon name="pause" size={13} /></button>}
        {['paused', 'error', 'canceled'].includes(j.status) && <button className="btn-icon" title={j.status === 'paused' ? 'Resume' : 'Retry'} onClick={() => act(j.id, 'resume')}><Icon name={j.status === 'paused' ? 'play' : 'refresh'} size={13} /></button>}
        {there && <button className="btn-icon" title="Open" aria-label="Open" onClick={() => native.showFile(film.uri, film.mime)}><Icon name="play" size={13} /></button>}
        {there && <button className="btn-icon" title="Share" aria-label="Share" onClick={() => native.showFile(film.uri, film.mime, 'share')}><Icon name="share" size={13} /></button>}
        {j.status === 'done' && !phone && <a className="btn-icon" title="Save to this device" href={jobFileUrl(j.id)} download><Icon name="download" size={13} /></a>}
        {j.status === 'done' && !phone && !isRemoteEngine && <button className="btn-icon" title="Show in folder" onClick={() => downloadsApi.open({ job_id: j.id })}><Icon name="folder" size={13} /></button>}
        {j.status === 'done' && onOpenUrl && <button className="btn-icon" title="Open in Fahm (transcript, Ask, Studio)" onClick={() => onOpenUrl(j.url)}><Icon name="sparkles" size={13} /></button>}
        {running && <button className="btn-icon" title="Cancel" onClick={() => act(j.id, 'cancel')}><Icon name="x" size={13} /></button>}
        {there && <button className="btn-icon" title="Delete the file" aria-label="Delete the file" onClick={() => { if (confirm(phrase('Delete this file from the phone?'))) act(j.id, 'erase'); }}><Icon name="trash" size={13} /></button>}
        {!running && !there && <button className="btn-icon" title="Remove from list (file stays)" onClick={() => act(j.id, 'remove')}><Icon name="trash" size={13} /></button>}
      </div>
    </div>
  );
}

function BookmarkletLink() {
  const origin = typeof window !== 'undefined' && window.location.port === '8775' ? window.location.origin : 'http://127.0.0.1:8775';
  const code = `javascript:(()=>{window.open('${origin}/#download='+encodeURIComponent(location.href),'playlistscope')})()`;
  // React blocks javascript: hrefs in JSX, so set it on the DOM node.
  return <a className="chip chip-clickable" ref={el => el && el.setAttribute('href', code)} onClick={e => e.preventDefault()}>⬇ Send to Fahm</a>;
}

export function EngineOffline() {
  const engine = useEngine();
  // On a phone the PC steps do not help first: show the ways to work without it on top.
  const onPhone = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  return (
    <div className="card p-6 max-w-2xl space-y-4">
      <div>
        <div className="display text-2xl mb-2">The engine is not connected</div>
        <p className="text-sm" style={{ color: 'var(--text-1)' }}>In a browser, downloads and Studio need the engine on your PC or on a server. The Fahm app on the phone does them by itself.</p>
        {native.ok && !canPhoneFiles() && <p className="text-sm mt-2">Update the Fahm app on this phone: this version cannot download yet.</p>}
        {engine.authFailed && <p className="text-sm mt-2" style={{ color: 'var(--danger)' }}>The server refused the access token. Check it and connect again.</p>}
      </div>
      {onPhone && <CloudPicker />}
      <div>
        <div className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--text-3)' }}>{onPhone ? 'On your PC' : 'On this PC'}</div>
        <ol className="text-sm space-y-1 list-decimal ml-5" style={{ color: 'var(--text-1)' }}>
          <li>Double-click <code>Playlist Scope.cmd</code> (or the desktop shortcut).</li>
          {ENGINE_BASE === ''
            ? <li>This page reconnects by itself within 10 seconds.</li>
            : <li>Open <a href={engineOpenUrl} className="underline">{engineOpenUrl}</a>, or connect this page to it.</li>}
        </ol>
        {ENGINE_BASE !== '' && !isRemoteEngine && (
          <div className="flex gap-2 mt-3 flex-wrap">
            <a className="btn-primary" href={engineOpenUrl}>Open the full app</a>
            <button className="btn-ghost" onClick={() => connectEngine()}>Connect this page</button>
          </div>
        )}
      </div>
      {!onPhone && <CloudPicker />}
      <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (url) connectRemoteEngine(url, token); }}>
        <div className="text-xs uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>On a server</div>
        <input className="input-base font-mono" placeholder="https://your-engine.example.com" value={url} onChange={e => setUrl(e.target.value)} inputMode="url" />
        <input className="input-base font-mono" placeholder="Access token" type="password" value={token} onChange={e => setToken(e.target.value)} autoComplete="off" />
        <div className="flex gap-2 flex-wrap">
          <button className="btn-ghost" type="submit" disabled={!/^https?:\/\//.test(url)}>Connect to server</button>
          {isRemoteEngine && <button className="btn-ghost" type="button" onClick={disconnectEngine}>Disconnect</button>}
        </div>
      </form>
    </div>
  );
}
