import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { friendly } from './Toast.jsx';
import { backupApi, studyApi, useEngine } from '../lib/engine.js';
import { exportFile, importFile, syncAll, inFiles, copies, copyLessons, LAST } from '../lib/keepNotes.js';
import { download } from '../lib/transcript.js';
import { today } from '../lib/learn.js';
import { dateLang } from '../lib/lang.js';

const when = (ms) => (ms ? new Date(ms).toLocaleString(dateLang(), { dateStyle: 'medium', timeStyle: 'short' }) : '');

// Backup: what is safe, where it is, and how to bring a lesson back.
export default function Backup({ toast }) {
  const engine = useEngine();
  const [s, setS] = useState(null), [busy, setBusy] = useState(''), [open, setOpen] = useState(false), [step, setStep] = useState('');
  const file = useRef(null);
  const load = useCallback(async () => { if (engine.online) { try { setS(await backupApi.status()); } catch { setS({ old: true }); } } else setS(null); }, [engine.online]);
  useEffect(() => { if (open) load(); }, [open, load]);
  const run = (name, f) => async () => { setBusy(name); try { await f(); } catch (e) { toast?.push(friendly(e.message), { type: 'error' }); } finally { setBusy(''); setStep(''); } };
  const now = run('now', async () => { await syncAll(); setS(await backupApi.run()); toast?.push('Backup done.', { type: 'success' }); });
  const back = (ids) => run('back', async () => { const r = await backupApi.restore(ids); toast?.push(r.restored === 1 ? '1 lesson is back.' : `${r.restored} lessons are back.`, { type: 'success' }); await load(); });
  const all = s?.missing?.length > 1;
  const save = run('save', async () => { const d = await exportFile(); download(`Fahm backup - ${d.notes.length} notes - ${today()}.json`, JSON.stringify(d), 'application/json'); toast?.push(`${d.notes.length} notes saved. Look in Downloads.`, { type: 'success' }); });
  const read = (f) => f && run('read', async () => { const n = await importFile(await f.text()); toast?.push(n === 1 ? '1 note came back.' : `${n} notes came back.`, { type: 'success' }); })();
  let last = 0; try { last = +localStorage.getItem(LAST) || 0; } catch { /* none */ }
  return <details className="stx-find" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Icon name="refresh" size={15} /> <b>Backup</b><small>A second copy, only when you ask for it</small></summary>
    {engine.online && s?.at && <div className="bk">
      <p className="bk-ok"><Icon name="check" size={15} /> <span>Last backup: {when(s.at * 1000)}</span></p>
      <p className="tgx-hint">{s.in_drive ? 'It is in your Google Drive folder.' : 'It is on this PC.'} <code dir="ltr">{s.folder}</code></p>
      {s.wiped > 0 && <p className="tg-err">{s.wiped} lessons are gone from the app at once. The backup kept them all.</p>}
    </div>}
    {engine.online && s?.old && <p className="tgx-hint">The PC program is older than this page. Start it again to get the backup.</p>}
    {engine.online && !s?.old && <p className="tgx-hint">Nothing is copied by itself. The backup takes space, so make one only when you want it.</p>}
    {engine.online && <div className="lrn-row">
      <button className="btn-ghost" type="button" disabled={!!busy} onClick={now}><Icon name="refresh" size={14} /> {busy === 'now' ? 'Copying…' : 'Back up now'}</button>
      {s?.can_open && <button className="btn-ghost" type="button" onClick={() => studyApi.openFolder('backup').catch(e => toast?.push(friendly(e.message), { type: 'error' }))}><Icon name="folder" size={14} /> Open folder</button>}
    </div>}
    {s?.missing?.length > 0 && <div className="bk-old"><b>Deleted lessons</b>
      {all && <button className="btn-ghost" type="button" disabled={!!busy} onClick={back(null)}><Icon name="refresh" size={14} /> Bring everything back</button>}
      <ul className="lrn-list">{s.missing.slice(0, 50).map(m => <li key={m.id}><span className="bk-t"><span dir="auto">{m.title}</span></span>
        <button className="btn-ghost" type="button" disabled={!!busy} onClick={back([m.id])}>Bring back</button></li>)}</ul></div>}
    {inFiles() && <div className="bk"><p className="tgx-hint">{copies().size} lessons of your PC open on this phone without the PC.{step && ` ${step}`}</p>
      {engine.online && <button className="btn-ghost" type="button" disabled={!!busy} onClick={run('copy', () => copyLessons((i, n) => setStep(`${i} / ${n}`)))}><Icon name="download" size={14} /> {busy === 'copy' ? 'Copying…' : 'Copy new lessons now'}</button>}</div>}
    <div className="bk-old"><b>One file with everything</b>
      <p className="tgx-hint">{last ? `Your phone notes were last copied to the PC on ${when(last)}.` : 'Notes made on this device also fit in one file. Keep it anywhere, and open it here on a new phone.'}</p>
      <div className="lrn-row">
        <button className="btn-ghost" type="button" disabled={!!busy} onClick={save}><Icon name="download" size={14} /> Save the file</button>
        <button className="btn-ghost" type="button" disabled={!!busy} onClick={() => file.current?.click()}><Icon name="upload" size={14} /> Open a backup file</button>
        <input ref={file} type="file" hidden accept=".json,application/json" onChange={e => { read(e.target.files?.[0]); e.target.value = ''; }} />
      </div></div>
  </details>;
}
