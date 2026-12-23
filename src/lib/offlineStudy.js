// Offline study notes on the phone: the same Python the PC engine runs
// (engine/study.py + engine/study_page.py) runs here in the browser with
// Pyodide, so the notes look exactly like the PC's. Only the AI differs: the
// phone's own small model (through the app's PSNative bridge) writes a short
// version of the notes.
import studySrc from '../../engine/study.py?raw';
import pageSrc from '../../engine/study_page.py?raw';
import aitextSrc from '../../engine/aitext.py?raw';
import doubtsSrc from '../../engine/doubts.py?raw';
import { Storage } from './storage.js';
import { native } from './native.js';

const MUSHAF_KEY = 'ps:mushaf';
let pyPromise = null;

// Stand-ins for the engine modules that need a PC or the network.
const STUBS = `
import sys, types, os
from pathlib import Path
os.environ["PS_NO_QUEUE"] = "1"
httpx = types.ModuleType("httpx")
class HTTPError(Exception):
    pass
def _offline(*a, **k):
    raise HTTPError("offline")
httpx.HTTPError = HTTPError
httpx.get = _offline
httpx.post = _offline
sys.modules["httpx"] = httpx
config = types.ModuleType("config")
config.DATA_DIR = Path("/ps")
config.TRANSCRIPT_CACHE = Path("/ps/transcripts")
config.TRANSCRIPT_CACHE.mkdir(parents=True, exist_ok=True)
sys.modules["config"] = config
llm = types.ModuleType("llm")
def _no_llm(*a, **k):
    raise RuntimeError("the phone AI is called from JavaScript")
llm.complete = _no_llm
sys.modules["llm"] = llm
`;

function pyodideBase() {
  return new URL('/pyodide/', window.location.href).href;
}

export function loadPython() {
  if (!pyPromise) {
    pyPromise = (async () => {
      const { loadPyodide } = await import(/* @vite-ignore */ `${pyodideBase()}pyodide.mjs`);
      const py = await loadPyodide({ indexURL: pyodideBase(), convertNullToNone: true })   // else an empty time stops the page;
      py.runPython(STUBS);
      py.FS.mkdirTree('/ps/study');
      const m = await Storage.get(MUSHAF_KEY);
      if (m) py.FS.writeFile('/ps/study/_mushaf.json', typeof m === 'string' ? m : JSON.stringify(m));
      py.FS.mkdirTree('/pslib');
      py.FS.writeFile('/pslib/study.py', studySrc);
      py.FS.writeFile('/pslib/study_page.py', pageSrc);
      py.FS.writeFile('/pslib/aitext.py', aitextSrc);
      py.FS.writeFile('/pslib/doubts.py', doubtsSrc);
      py.runPython('import sys\nsys.path.insert(0, "/pslib")\nimport json, study, study_page');
      return py;
    })().catch((e) => { pyPromise = null; throw e; });
  }
  return pyPromise;
}

// ---- the mushaf, kept on the phone so Quran quotes are checked offline (2 MB)
export async function hasMushaf() { return !!(await Storage.get(MUSHAF_KEY)); }
export async function downloadMushaf() {
  const r = await fetch('https://api.alquran.cloud/v1/quran/quran-uthmani');
  if (!r.ok) throw new Error(`The Quran text could not be downloaded (${r.status}).`);
  const out = {};
  for (const su of (await r.json()).data.surahs) {
    out[`name:${su.number}`] = su.name || '';
    for (const a of su.ayahs) out[`${su.number}:${a.numberInSurah}`] = a.text;
  }
  if (Object.keys(out).length < 6000) throw new Error('The Quran text came back incomplete. Try again.');
  await Storage.set(MUSHAF_KEY, JSON.stringify(out));
  pyPromise = null; // reload with it
}

const toPy = (py, v) => py.toPy(v);
const fromPy = (x) => { const v = x.toJs({ dict_converter: Object.fromEntries }); x.destroy?.(); return v; };

// lines: [{n, start, text}] (n from 1). Returns { system, prompt, ar }.
export async function promptFor(lines, title, lite = true) {
  const py = await loadPython();
  const fn = py.globals.get('study').prompt_for;
  const res = fn(toPy(py, lines), title || '', lite);
  const [system, prompt, ar] = fromPy(res);
  return { system, prompt, ar };
}

export function linesFrom({ segments, text }) {
  const segs = (segments || []).filter(s => String(s.text || '').trim());
  if (segs.length) return segs.map((s, i) => ({ n: i + 1, start: s.start ?? null, text: String(s.text).trim() }));
  return String(text || '').split(/(?<=[.!?؟])\s+|\n{2,}/).map(t => t.trim()).filter(Boolean)
    .map((t, i) => ({ n: i + 1, start: null, text: t }));
}

// Offline notes, in two steps so nothing feels slow:
//  1. quickNotes: under a second, no AI. The lesson's central sentences in the speaker's
//     own words + sections + questions (engine study.quick_ai).
//  2. polishNotes: the phone's small AI rewrites only the summary, points and questions
//     from those few lines (a ~1,500-token prompt, ~400 tokens back): about a minute.
// tr: {segments?, text?, duration?, lang?}; meta: {id, title, series, lesson, link, date, source, channel}
function assembleDoc(py, study, meta, tr, lines, ai, ar) {
  const id = meta.id || `ph-${Date.now().toString(36)}`;
  const doc = study.assemble(id, toPy(py, meta), toPy(py, { duration: tr.duration ?? null, lang: tr.lang || (ar ? 'ar' : 'en'), source: meta.source || '' }), toPy(py, lines), ai, false);
  const html = py.globals.get('study_page').render(doc);
  return { doc: fromPy(doc), html };
}

export async function quickNotes(tr, meta = {}) {
  const lines = linesFrom(tr);
  if (lines.length < 3) throw new Error('There is almost no text to make notes from.');
  const py = await loadPython();
  const study = py.globals.get('study');
  const q = study.quick_ai(toPy(py, lines), meta.title || '');
  const ar = q.get('_ui') === 'ar';
  const quick = fromPy(study.quick_ai(toPy(py, lines), meta.title || '')); // a plain copy for step 2
  const out = assembleDoc(py, study, meta, tr, lines, q, ar);
  q.destroy?.();
  return { ...out, quick, lines };
}

export async function polishNotes({ quick, lines }, tr, meta = {}, onStage = () => {}) {
  const py = await loadPython();
  const study = py.globals.get('study');
  const [system, prompt, ar] = fromPy(study.polish_prompt(toPy(py, lines), toPy(py, quick), meta.title || ''));
  onStage('The phone AI is polishing the summary…');
  const text = await native.llm(system, prompt, 450, (p) => onStage(`The phone AI is polishing the summary… ${p.tokens || 0} words`),
    { minTps: 1.5, graceMs: 45000, maxMs: 180000 });
  const ai = study.merge_polish(toPy(py, quick), text);
  const out = assembleDoc(py, study, meta, tr, lines, ai, ar);
  ai.destroy?.();
  return out;
}

// Both steps in one call (used by tests and simple callers).
export async function makeOfflineNotes(tr, meta = {}, onStage = () => {}) {
  onStage('Making quick notes…');
  const q = await quickNotes(tr, meta);
  if (!native.hasModel?.('llm')) return { doc: q.doc, html: q.html };
  return polishNotes(q, tr, { ...meta, id: q.doc.video_id }, onStage);
}

// Render a stored document again (for example after the page design changed).
export async function renderDoc(doc) {
  const py = await loadPython();
  const d = toPy(py, doc);
  const html = py.globals.get('study_page').render(d);
  d.destroy?.();
  return html;
}
