import { useCallback, useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { friendly } from './Toast.jsx';
import { eFetch } from '../lib/engine.js';

// AI keys and which AI does which job. Auto: the PC picks the best AI and model for each job
// (quality, speed, cost, and what it measured). Manual: you set the order per job.
// Keys themselves never come to the browser: only provider, model and key number.

const COST = ['Free', 'Cheap', 'Paid', 'Costly'];
const ago = (t) => { if (!t) return 'never'; const s = Date.now() / 1000 - t; return s < 90 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
const sec = (ms) => ms ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : '–';

export default function AiRouter({ toast }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(null);
  const [task, setTask] = useState('notes_ar');
  const [tests, setTests] = useState({});
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try { setV(await eFetch('/api/ai/router')); } catch (e) { setErr(friendly(e.message)); }
  }, []);
  useEffect(() => { if (open) load(); }, [open, load]);

  const save = async (body) => {
    try { setV(await eFetch('/api/ai/router', { method: 'POST', body })); } catch (e) { setErr(friendly(e.message)); }
  };
  const t = v?.tasks.find(x => x.id === task);
  const move = (i, d) => {
    const ids = t.order.map(o => o.slot);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    save({ mode: 'manual', order: { [task]: ids } });
  };
  const test = async (slot) => {
    setTests(x => ({ ...x, [slot]: { busy: true } }));
    try { const r = await eFetch(`/api/ai/test/${encodeURIComponent(slot)}`, { method: 'POST' }); setTests(x => ({ ...x, [slot]: r })); load(); }
    catch (e) { setTests(x => ({ ...x, [slot]: { ok: false, error: friendly(e.message) } })); }
  };
  const testAll = async () => { for (const s of v.slots) await test(s.slot); toast?.push('All keys tested.'); };

  // one row per provider, its keys and models inside
  const providers = v ? Object.values(v.slots.reduce((acc, s) => {
    (acc[s.provider] ||= { name: s.provider_name, id: s.provider, keys: s.keys, rows: [] }).rows.push(s); return acc;
  }, {})) : [];

  return <details className="stx-find air md:col-span-2" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="sparkles" size={15} /> <b>AI keys and models</b><small>Which AI does which job, and how each key is doing</small></summary>
    {err && <div className="tg-err" role="alert">{err}</div>}
    {!v ? <p className="tgx-hint">Loading…</p> : <>
      <div className="air-mode" role="radiogroup" aria-label="Who picks the AI">
        <button role="radio" aria-checked={v.mode === 'auto'} className={v.mode === 'auto' ? 'on' : ''} onClick={() => save({ mode: 'auto' })}>
          <b>Automatic</b><small>Best AI and model for each job: quality first where it matters, fast and free where it does not</small></button>
        <button role="radio" aria-checked={v.mode === 'manual'} className={v.mode === 'manual' ? 'on' : ''} onClick={() => save({ mode: 'manual' })}>
          <b>My order</b><small>You set the order for each job with the arrows</small></button>
      </div>
      <div className={`air-plan ${v.claude_plan?.ok ? 'on' : ''}`}>
        <span className={`air-dot ${v.claude_plan?.ok ? 'ok' : 'bad'}`} aria-hidden />
        <span className="air-m"><b>Your Claude plan</b>
          <small>{v.claude_plan?.ok
            ? 'Connected through Claude Code on this PC. Claude jobs use your plan first, not paid API tokens. It shares your plan\'s limits.'
            : `Not connected: ${v.claude_plan?.why || 'unknown'}. Open a terminal, run claude, type /login and pick your Claude account. Then press Check.`}</small></span>
        <button type="button" className="btn-ghost air-t" onClick={async () => { try { await eFetch('/api/ai/claude-plan/check', { method: 'POST' }); load(); } catch (e) { setErr(friendly(e.message)); } }}>Check</button>
      </div>
      {v.backend !== 'auto' && <p className="lpk-err">The AI setting above is “{v.backend}”: this PC's model is used {v.backend === 'local_only' ? 'only' : 'first'}.</p>}

      <label className="air-job"><span>Job</span>
        <select className="input-base" value={task} onChange={e => setTask(e.target.value)}>
          {v.tasks.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select></label>
      {t && <ol className="air-order">{t.order.slice(0, 8).map((o, i) => {
        const s = v.slots.find(x => x.slot === o.slot) || {};
        return <li key={o.slot} className={s.cooling ? 'cool' : ''}>
          <span className="air-rank num">{i + 1}</span>
          <span className="air-main"><b>{s.provider_name || o.provider}</b> · <code>{o.model}</code>{s.keys > 1 && s.provider !== 'claude_sub' ? ` · key ${s.key_no}` : ''}
            <small>{o.why}{s.cooling ? ` · resting ${Math.ceil(s.cooling / 60)} min` : ''}</small></span>
          <span className="air-mv">
            <button type="button" className="stx-ic" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up" title="Move up">▲</button>
            <button type="button" className="stx-ic" onClick={() => move(i, 1)} aria-label="Move down" title="Move down">▼</button>
          </span>
        </li>;
      })}</ol>}
      {t && t.order.length > 8 && <p className="tgx-hint">{t.order.length - 8} more as backup, in the same order.</p>}

      <div className="air-head"><h4>Your keys</h4><button type="button" className="btn-ghost" onClick={testAll}><Icon name="check" size={14} /> Test all</button></div>
      <ul className="air-prov">{providers.map(p => {
        const calls = p.rows.reduce((a, r) => a + r.calls, 0), ok = p.rows.reduce((a, r) => a + r.ok, 0);
        const bad = p.rows.some(r => r.cooling) || p.rows.every(r => r.last_error && r.calls && !r.ok);
        return <li key={p.id}>
          <div className="air-ph"><span className={`air-dot ${bad ? 'bad' : calls ? 'ok' : ''}`} aria-hidden /><b>{p.name}</b>
            <small>{p.id === 'local' ? 'no key' : p.id === 'claude_sub' ? 'your plan' : `${p.keys} key${p.keys > 1 ? 's' : ''}`} · {calls} calls{calls ? ` · ${Math.round(100 * ok / calls)}% ok` : ''}</small></div>
          <ul>{p.rows.map(r => { const tr = tests[r.slot]; return <li key={r.slot}>
            <span className="air-m"><code>{r.model}</code>{r.keys > 1 ? <small> key {r.key_no}</small> : null}
              <small>{r.provider === 'claude_sub' ? 'In your plan' : COST[r.cost]} · Arabic {r.q_ar}/10 · speed {r.speed}/10{r.calls ? ` · ${r.ok}/${r.calls} ok · ${sec(r.ms)} · used ${ago(r.last)}` : ''}{r.last_error ? ` · last error: ${r.last_error}` : ''}</small></span>
            <button type="button" className="btn-ghost air-t" onClick={() => test(r.slot)} disabled={tr?.busy}>
              {tr?.busy ? '…' : tr ? (tr.ok ? `OK ${sec(tr.ms)}` : `✕ ${tr.error || 'failed'}`) : 'Test'}</button>
          </li>; })}</ul>
        </li>;
      })}</ul>
      <p className="tgx-hint">Scores start from our own estimate of each model and change with real use: a key that fails or is slow moves down by itself. Keys stay on the PC in claude-secrets.</p>
    </>}
  </details>;
}
