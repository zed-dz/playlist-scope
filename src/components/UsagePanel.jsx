import Icon from './Icon.jsx';
import { useUsage } from '../lib/usage.js';

// How much is left of each limit. compact = one line for the start screen.
export default function UsagePanel({ compact = false, onOpen }) {
  const { usage, error, refresh, device } = useUsage();
  const sd = usage?.supadata;
  const pct = sd?.max ? Math.min(100, (sd.used / sd.max) * 100) : 0;
  const tone = !sd?.max ? 'var(--text-2)' : sd.left <= 10 ? 'var(--danger, #e57373)' : sd.left <= 30 ? 'var(--accent-bright)' : 'var(--success)';

  if (compact) {
    return (
      <button className="usage-chip" onClick={onOpen} title="See all limits">
        <span className="usage-dot" style={{ background: tone }} />
        {sd?.max != null
          ? <span><strong className="num">{sd.left}</strong> of <span className="num">{sd.max}</span> Supadata reads left this month</span>
          : <span>{error ? 'Limits: could not check' : 'Checking limits…'}</span>}
        {usage?.youtube?.free && <span className="usage-free">· free YouTube captions on</span>}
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
