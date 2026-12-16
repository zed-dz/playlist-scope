import { useState } from 'react';
import Icon from './Icon.jsx';
import { ENGINE_BASE } from '../lib/engine.js';

// Page served by the engine on the PC (or a phone on the same Wi-Fi):
// YouTube, Whisper and downloads run on the PC, so no Supadata reads are used.
const ON_PC = ENGINE_BASE === '';
import { useUsage } from '../lib/usage.js';

// How much is left of each limit. compact = one line for the start screen.
export default function UsagePanel({ compact = false, onOpen }) {
  const { usage, error, refresh, device } = useUsage();
  const sd = usage?.supadata;
  const pct = sd?.max ? Math.min(100, (sd.used / sd.max) * 100) : 0;
  const own = usage?.supadata_own;
  const tapi = usage?.transcriptapi;
  const [ownKey, setOwnKey] = useState(() => { try { return localStorage.getItem('supadata_api_key') || ''; } catch { return ''; } });
  const saveOwnKey = (v) => {
    const k = v.trim();
    setOwnKey(k);
    try { if (k) localStorage.setItem('supadata_api_key', k); else localStorage.removeItem('supadata_api_key'); } catch { /* private mode */ }
    refresh(true);
  };
  // Backups that still work when the shared Supadata reads run out.
  const backups = [own?.left > 0 && 'your Supadata key', tapi?.configured && 'TranscriptAPI'].filter(Boolean);
  const tone = !sd?.max ? 'var(--text-2)' : sd.left <= 10 ? 'var(--danger, #e57373)' : sd.left <= 30 ? 'var(--accent-bright)' : 'var(--success)';

  if (compact && ON_PC) {
    return (
      <button className="usage-chip" onClick={onOpen} title="Settings">
        <span className="usage-dot" style={{ background: 'var(--success)' }} />
        <span>Running on your PC · free, no Supadata reads</span>
      </button>
    );
  }

  if (!compact && ON_PC && !usage) {
    return (
      <div className="usage-panel text-sm" style={{ color: 'var(--text-2)' }}>
        <div className="text-xs uppercase tracking-wider mb-2" style={{ color: 'var(--text-3)' }}>Limits</div>
        Running on your PC. YouTube captions, Whisper and downloads use this PC, so no Supadata reads are spent.
        AI uses the free keys on this PC, or the PC's own model (Downloads tab → engine settings).
      </div>
    );
  }

  if (compact) {
    return (
      <button className="usage-chip" onClick={onOpen} title="See all limits">
        <span className="usage-dot" style={{ background: tone }} />
        {sd?.max != null
          ? <span><strong className="num">{sd.left}</strong> of <span className="num">{sd.max}</span> Supadata reads left this month</span>
          : <span>{error ? 'Limits: could not check' : sd?.error ? 'Shared Supadata key not working' : sd?.configured === false ? 'Supadata not set up' : 'Checking limits…'}</span>}
        {usage?.youtube?.free && <span className="usage-free">· free YouTube captions on</span>}
        {!usage?.youtube?.free && backups.length > 0 && <span className="usage-free">· backup: {backups.join(' + ')}</span>}
      </button>
    );
  }

  return (
    <div className="usage-panel">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>Limits left</div>
        <button className="btn-ghost text-xs" onClick={() => refresh(true)}><Icon name="refresh" size={12} /> Check again</button>
      </div>
      {error && <p className="text-xs mb-2" style={{ color: 'var(--danger, #e57373)' }}>{error}</p>}

      <div className="usage-row">
        <div className="flex justify-between gap-3 text-sm">
          <span style={{ color: 'var(--text-0)' }}>Supadata transcripts</span>
          <span className="num" style={{ color: tone }}>
            {sd?.max != null ? `${sd.left} of ${sd.max} left` : sd?.configured === false ? 'not set up' : sd?.error || '…'}
          </span>
        </div>
        {sd?.max != null && <div className="bar-track mt-1"><div className="bar-fill" style={{ width: `${pct}%`, background: tone }} /></div>}
        <p className="text-xs mt-1" style={{ color: 'var(--text-2)' }}>
          {sd?.plan ? `${sd.plan}. ` : ''}Used only when YouTube blocks free captions. One video = 1 read. Resets each month.
        </p>
      </div>

      <div className="usage-row">
        <div className="flex justify-between gap-3 text-sm">
          <span style={{ color: 'var(--text-0)' }}>Backup: TranscriptAPI</span>
          <span style={{ color: tapi?.configured ? 'var(--success)' : 'var(--text-2)' }}>
            {usage ? (tapi?.configured ? 'ready' : 'not set up') : '…'}
          </span>
        </div>
        <p className="text-xs mt-1" style={{ color: 'var(--text-2)' }}>
          A second paid service. It runs only when Supadata fails or has no reads left.
        </p>
      </div>

      <div className="usage-row">
        <div className="flex justify-between gap-3 text-sm">
          <span style={{ color: 'var(--text-0)' }}>Backup: your own Supadata key</span>
          <span className="num" style={{ color: own?.left > 0 ? 'var(--success)' : 'var(--text-2)' }}>
            {own?.max != null ? `${own.left} of ${own.max} left` : own?.error ? 'key not accepted' : ownKey ? '…' : 'none'}
          </span>
        </div>
        <input
          className="input-base text-xs mt-1 w-full"
          type="password"
          autoComplete="off"
          placeholder="sd_… (free at supadata.ai, 100 reads a month)"
          defaultValue={ownKey}
          onBlur={e => { if (e.target.value.trim() !== ownKey) saveOwnKey(e.target.value); }}
        />
        <p className="text-xs mt-1" style={{ color: 'var(--text-2)' }}>
          Stays on this device. Used only when the shared reads run out.
        </p>
      </div>

      <div className="usage-row">
        <div className="flex justify-between gap-3 text-sm">
          <span style={{ color: 'var(--text-0)' }}>Free YouTube captions</span>
          <span style={{ color: usage?.youtube?.free ? 'var(--success)' : 'var(--accent-bright)' }}>
            {usage ? (usage.youtube?.free ? 'working' : 'blocked here') : '…'}
          </span>
        </div>
        <p className="text-xs mt-1" style={{ color: 'var(--text-2)' }}>{usage?.youtube?.note || ' '} No limit when it works.</p>
      </div>

      <div className="usage-row">
        <div className="flex justify-between gap-3 text-sm">
          <span style={{ color: 'var(--text-0)' }}>AI (summaries, Ask, translate)</span>
          <span className="num" style={{ color: usage?.ai?.keys ? 'var(--success)' : 'var(--danger, #e57373)' }}>
            {usage ? `${usage.ai.keys} free key${usage.ai.keys === 1 ? '' : 's'}` : '…'}
          </span>
        </div>
        <p className="text-xs mt-1" style={{ color: 'var(--text-2)' }}>
          {usage?.ai?.keys ? `${usage.ai.providers.map(p => `${p.name} ×${p.keys}`).join(' · ')}. When one key reaches its daily limit, the next one takes over.`
            : usage ? 'No AI keys on this server. Paste a free key below.' : ''}
        </p>
      </div>

      <div className="usage-row">
        <div className="text-sm mb-1" style={{ color: 'var(--text-0)' }}>This device, this month</div>
        <div className="usage-grid text-xs" style={{ color: 'var(--text-2)' }}>
          <span>Supadata reads</span><span className="num">{device.supadata || 0}</span>
          {device.transcriptapi > 0 && <><span>TranscriptAPI reads</span><span className="num">{device.transcriptapi}</span></>}
          <span>Free YouTube reads</span><span className="num">{device.free || 0}</span>
          <span>AI calls</span><span className="num">{device.ai || 0}</span>
        </div>
      </div>

      {usage?.limits && (
        <p className="text-xs mt-2" style={{ color: 'var(--text-3)' }}>
          Speed limits per minute: {usage.limits.youtube_per_min} YouTube reads, {usage.limits.supadata_per_min} Supadata reads, {usage.limits.ai_per_min} AI calls, {usage.limits.share_per_min} shares.
        </p>
      )}
    </div>
  );
}
