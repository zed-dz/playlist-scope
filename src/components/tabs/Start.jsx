import { useState } from 'react';
import Icon from '../Icon.jsx';
import { formatDateAgo } from '../../lib/format.js';
import { firstLink } from '../../lib/links.js';

// The first screen: no built-in playlist. Paste any YouTube video or
// playlist link and the app reads it; recent items reopen in one tap.
import UsagePanel from '../UsagePanel.jsx';

export default function StartView({ library, onStart, onOpen, onGoTab, onWatch, onOpenSettings }) {
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const recent = (library.index || []).slice(0, 6);

  const go = (e) => {
    e?.preventDefault();
    if (!url.trim()) return;
    const u = firstLink(url);
    if (!u) { setErr('No link was found in this text. Copy the link of the video, then paste it here.'); return; }
    setErr('');
    onStart(u);
  };

  return (
    <div className="start animate-in">
      <section className="start-hero">
        <p className="start-kicker">Learn from anything</p>
        <h2 className="display start-title">
          Any lesson. <span className="display-italic">Clear notes you can study.</span>
        </h2>
        <p className="start-sub">
          Paste a video link from any site (YouTube, TikTok, Instagram, Facebook, X…), or add a file, a picture of a page, a web page or a Telegram lesson.
          Fahm writes every word down, then makes notes, a summary and review questions. It works offline too.
        </p>
        <form className="start-form" onSubmit={go}>
          <input
            type="text" inputMode="url" autoFocus
            className="input-base start-input"
            placeholder="Paste any video, reel or playlist link"
            value={url}
            onChange={(e) => { setUrl(e.target.value); setErr(''); }}
            aria-label="Video, reel or playlist link"
          />
          <button className="btn-primary start-go" type="submit" disabled={!url.trim()}>
            <Icon name="sparkles" size={14} /> Read it
          </button>
        </form>
        {err && <p className="start-err">{err}</p>}
        <div className="start-chips">
          <button className="chip" onClick={() => onGoTab('workshop')}><Icon name="upload" size={11} /> Transcribe a file</button>
          <button className="chip" onClick={() => onGoTab('workshop')}><Icon name="file" size={11} /> Text from a picture</button>
          <button className="chip" onClick={() => onGoTab('downloads')}><Icon name="download" size={11} /> Download a video</button>
          {onWatch && <button className="chip" onClick={onWatch}><Icon name="bell" size={11} /> Follow a channel</button>}
        </div>
        <div className="start-usage">
          <UsagePanel compact onOpen={onOpenSettings} />
        </div>
      </section>

      {recent.length > 0 && (
        <section className="start-recent">
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-xs uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>Pick up where you left off</h3>
            {library.index.length > recent.length && (
              <button className="text-xs hover:underline" style={{ color: 'var(--text-2)' }} onClick={() => onGoTab('library')}>
                All {library.index.length} →
              </button>
            )}
          </div>
          <div className="start-grid">
            {recent.map((e) => (
              <button key={e.id} className="library-card start-card" onClick={() => onOpen(e.id)}>
                <span className="start-card-icon"><Icon name={e.source === 'single_video' ? 'play' : 'library'} size={16} /></span>
                <span className="min-w-0 text-left">
                  <span className="block truncate font-medium" style={{ color: 'var(--text-0)' }}>{e.title}</span>
                  <span className="block text-xs mt-0.5" style={{ color: 'var(--text-2)' }}>
                    <span className="num">{e.videoCount}</span> {e.videoCount === 1 ? 'video' : 'videos'} · {formatDateAgo(e.dateAdded)}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="start-steps">
        {[
          ['1', 'Paste', 'A video, a playlist, or many links at once.'],
          ['2', 'Read', 'Real captions with timestamps. Arabic, English, French and more.'],
          ['3', 'Use it', 'Ask, summarise, study cards, تفريغ, charts and downloads.'],
        ].map(([n, h, d]) => (
          <div key={n} className="start-step">
            <span className="num start-step-n">{n}</span>
            <div>
              <div className="font-medium" style={{ color: 'var(--text-0)' }}>{h}</div>
              <div className="text-sm" style={{ color: 'var(--text-2)' }}>{d}</div>
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
