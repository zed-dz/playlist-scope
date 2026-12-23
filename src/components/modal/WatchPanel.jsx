import { useState } from 'react';
import Modal from '../Modal.jsx';
import Icon from '../Icon.jsx';
import { addWatch, removeWatch, markSeen, checkWatchlist } from '../../lib/watchlist.js';
import { dateLang } from '../../lib/lang.js';

// Followed playlists and channels, with the videos you have not seen yet.
export default function WatchPanel({ list, setList, onClose, onRead, toast }) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState('');

  const add = async (e) => {
    e?.preventDefault();
    if (!input.trim()) return;
    setBusy('add');
    try {
      setList(await addWatch(input));
      setInput('');
      toast.push('Added. New videos will show here.', { type: 'success' });
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    } catch (err) { toast.push(err.message, { type: 'error' }); }
    setBusy('');
  };

  const checkNow = async () => {
    setBusy('check');
    try {
      const r = await checkWatchlist();
      setList(r.list);
      toast.push(r.added ? `${r.added} new video${r.added > 1 ? 's' : ''}` : 'Nothing new yet', { type: r.added ? 'success' : 'info' });
    } catch (err) { toast.push(err.message, { type: 'error' }); }
    setBusy('');
  };

  return (
    <Modal onClose={onClose} narrow>
      <div className="p-5" style={{ borderBottom: '1px solid var(--border)' }}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="display text-2xl" style={{ color: 'var(--text-0)' }}>Watchlist</h2>
          <button className="btn-icon" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>
        <p className="text-sm mt-1" style={{ color: 'var(--text-2)' }}>
          Follow a playlist or a channel. The app checks it every 30 minutes while it is open and shows the new videos here.
        </p>
        <form onSubmit={add} className="flex gap-2 mt-3">
          <input className="input-base text-sm flex-1 min-w-0" value={input} onChange={e => setInput(e.target.value)}
                 placeholder="Playlist link, channel link or @handle" aria-label="Playlist or channel" />
          <button className="btn-primary text-sm" disabled={!!busy || !input.trim()}>
            {busy === 'add' ? <span className="spinner" /> : <Icon name="plus" size={13} />} Watch
          </button>
        </form>
      </div>

      <div className="p-5 overflow-y-auto" style={{ maxHeight: '65vh' }}>
        {list.length === 0 && (
          <p className="text-sm" style={{ color: 'var(--text-2)' }}>You do not follow anything yet.</p>
        )}
        {list.length > 0 && (
          <div className="flex justify-end mb-3">
            <button className="btn-ghost text-xs" onClick={checkNow} disabled={!!busy}>
              <Icon name="refresh" size={12} /> {busy === 'check' ? 'Checking…' : 'Check now'}
            </button>
          </div>
        )}
        {list.map(w => (
          <div key={w.id} className="card p-4 mb-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium truncate" style={{ color: 'var(--text-0)' }} dir="auto">{w.title}</div>
                <div className="text-xs" style={{ color: 'var(--text-3)' }}>
                  {w.kind === 'channel' ? 'Channel' : 'Playlist'} · checked {new Date(w.lastCheck).toLocaleTimeString(dateLang(), { hour: '2-digit', minute: '2-digit' })}
                  {w.error && <span style={{ color: 'var(--accent-bright)' }}> · {w.error}</span>}
                </div>
              </div>
              <div className="flex gap-1 flex-shrink-0">
                {w.fresh.length > 0 && (
                  <button className="btn-ghost text-xs" onClick={async () => setList(await markSeen(w.id))}>Mark all seen</button>
                )}
                <button className="btn-icon" title="Stop watching" aria-label="Stop watching"
                        onClick={async () => setList(await removeWatch(w.id))}><Icon name="trash" size={13} /></button>
              </div>
            </div>
            {w.fresh.length === 0 && <div className="text-xs mt-2" style={{ color: 'var(--text-2)' }}>No new videos.</div>}
            {w.fresh.map(v => (
              <div key={v.id} className="watch-row">
                <div className="min-w-0 flex-1">
                  <div className="text-sm line-clamp-2" dir="auto" style={{ color: 'var(--text-1)' }}>{v.title}</div>
                  <div className="text-xs num" style={{ color: 'var(--text-3)' }}>{v.duration_hms}</div>
                </div>
                <div className="flex flex-col gap-1 flex-shrink-0">
                  <button className="btn-primary text-xs" onClick={async () => {
                    setList(await markSeen(w.id, v.id));
                    onRead(`https://www.youtube.com/watch?v=${v.id}`);
                  }}>Read it</button>
                  <button className="btn-ghost text-xs" onClick={async () => setList(await markSeen(w.id, v.id))}>Seen</button>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}
