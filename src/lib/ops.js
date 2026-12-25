// What you changed on the phone in something that lives on the PC (a lesson deleted, a word fixed) while the
// PC was off. The phone shows the change at once; the PC gets it as soon as it answers.
import { eFetch, studyApi, packApi, masailApi } from './engine.js';

const N = () => (typeof window !== 'undefined' && typeof window.PSNative?.notePut === 'function' ? window.PSNative : null);
let last = 0;
/** what: delete | fix | remake | unpack | unmasala */
export function addOp(what, id, data = {}) {
  const at = last = Math.max(Date.now(), last + 1);
  const ok = !!N()?.notePut(`op-${at}`, JSON.stringify({ kind: 'op', what, of: id, data, made: at }), '{}');
  setTimeout(() => window.dispatchEvent(new Event('ps-note-kept')), 0);       // the PC answers now? then it gets it now
  return ok;
}
const DO = {
  delete: (id) => studyApi.control(id, 'delete'),
  fix: (id, d) => eFetch(`/api/transcript/${encodeURIComponent(id)}/fix`, { method: 'POST', body: d }),
  remake: (id) => studyApi.remake(id),
  unpack: (id) => packApi.remove(id),
  unmasala: (id) => masailApi.remove(id),
};
/** In the order you did them. onDone(op) after each one the PC took. */
export async function runOps(onDone) {
  let l = []; try { l = JSON.parse(N()?.noteList() || '[]').filter(f => f.kind === 'op'); } catch { return; }
  for (const o of l.sort((a, b) => a.made - b.made)) {
    try { await DO[o.what]?.(o.of, o.data); await onDone?.(o); }
    catch (e) { if (!(e.status >= 400 && e.status < 500) || e.status === 401 || e.status === 403) throw e; }   // 4xx: it is not there any more, nothing to do
    N().noteDelete(o.id);
  }
}
