// The lesson pack maker, on the phone. The same Python the PC runs (engine/lesson_pack.py) runs here with
// Pyodide, in its own worker: the app stays quick, and Stop ends it at once.
// The AI is the cloud's (/api/claude); the books come through /api/library and the Shamela server.
import studySrc from '../../engine/study.py?raw';
import aitextSrc from '../../engine/aitext.py?raw';
import doubtsSrc from '../../engine/doubts.py?raw';
import librarySrc from '../../engine/library.py?raw';
import researchSrc from '../../engine/research.py?raw';
import hadithSrc from '../../engine/hadith_check.py?raw';
import masalaSrc from '../../engine/masala.py?raw';
import ferkousSrc from '../../engine/ferkous.json?raw';
import renderSrc from '../../engine/pack_render.py?raw';
import fontsSrc from '../../engine/pack_fonts.py?raw';
import packSrc from '../../engine/lesson_pack.py?raw';
import teachSrc from '../../engine/teach.py?raw';
import teachPageSrc from '../../engine/teach_page.py?raw';
import styleSrc from '../../engine/pack_style.css?raw';

const FILES = { 'study.py': studySrc, 'aitext.py': aitextSrc, 'doubts.py': doubtsSrc, 'library.py': librarySrc, 'research.py': researchSrc, 'hadith_check.py': hadithSrc, 'masala.py': masalaSrc, 'ferkous.json': ferkousSrc,
  'pack_render.py': renderSrc, 'pack_fonts.py': fontsSrc, 'teach.py': teachSrc, 'teach_page.py': teachPageSrc, 'lesson_pack.py': packSrc, 'pack_style.css': styleSrc };

// Stand-ins for the PC-only modules. Every good answer is kept (`remember`), so a stopped pack goes on from there.
const STUBS = `
import sys, types, os, json, hashlib, time, re
from pathlib import Path
import fahmjs
os.environ["PS_NO_QUEUE"] = "1"

def _key(*a):
    return hashlib.sha1(json.dumps(a, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:24]

httpx = types.ModuleType("httpx")
class HTTPError(Exception):
    pass
class Response:
    def __init__(self, status, text):
        self.status_code, self.text = status, text
    def json(self):
        return json.loads(self.text)
    def raise_for_status(self):
        if self.status_code >= 400:
            raise HTTPError(f"HTTP {self.status_code}")
        return self
def _call(method, url, body, timeout):
    k = _key(method, url, body)
    t = fahmjs.recall(k)
    if t:
        return Response(200, t)
    r = fahmjs.http(method, url, json.dumps(body, ensure_ascii=False) if body is not None else "", int((timeout or 60) * 1000)).to_py()
    if not r[0]:
        if "/quranjson/" in url:              # no verse is ever dropped because the internet was weak
            raise ConnectionError("The internet stopped while the verses were checked. Try again.")
        raise HTTPError("no answer")
    if r[0] < 400 and '"isError":true' not in r[1][:4000]:
        fahmjs.remember(k, r[1])
    return Response(r[0], r[1])
httpx.HTTPError = HTTPError
httpx.get = lambda url, timeout=30, **k: _call("GET", url, None, timeout)
httpx.post = lambda url, json=None, timeout=60, **k: _call("POST", url, json, timeout)
sys.modules["httpx"] = httpx

config = types.ModuleType("config")
config.DATA_DIR = Path("/ps")
config.TRANSCRIPT_CACHE = Path("/ps/transcripts")
config.TRANSCRIPT_CACHE.mkdir(parents=True, exist_ok=True)
sys.modules["config"] = config

import aitext
llm = types.ModuleType("llm")
class ProviderError(Exception):
    pass
def _whole(t):
    """The reply holds one whole JSON object. Only then it is kept: a cut-off reply is asked again next time."""
    bare = re.sub(r"^\\s*\x60*(json)?\\s*", "", t).startswith("[")
    a, b = (t.find("["), t.rfind("]")) if bare else (t.find("{"), t.rfind("}"))
    try:
        return isinstance(json.loads(re.sub(r",\\s*([}\\]])", r"\\1", t[a:b + 1])), list if bare else dict)
    except ValueError:
        return False
def _answer(k, r):
    """(reply, error)"""
    status, text = r
    try:
        d = json.loads(text)
        t = "".join(b.get("text") or "" for b in d.get("content") or [])
    except (ValueError, AttributeError):
        d, t = {}, ""
    if status == 200 and t.strip():
        out = {"t": t, "p": (d.get("_meta") or {}).get("provider")}
        if _whole(t):
            fahmjs.remember(k, json.dumps(out, ensure_ascii=False))
        return out, ""
    e = d.get("error") if isinstance(d, dict) else None
    return None, str((e.get("message") if isinstance(e, dict) else e) or (f"HTTP {status}" if status else "The internet stopped. Try again."))
def _body(req):
    return json.dumps({k: v for k, v in req.items() if k != "task"}, ensure_ascii=False)
def complete(req):
    k = _key("ai", req)
    kept, err = fahmjs.recall(k), ""
    d = json.loads(kept) if kept else None
    for wait in (0, 6, 20):
        if d:
            return {"content": [{"type": "text", "text": d["t"]}], "provider": d.get("p")}
        if wait:
            time.sleep(wait)
        d, err = _answer(k, fahmjs.http("POST", fahmjs.AI, _body(req), 295000).to_py())
    if d:
        return {"content": [{"type": "text", "text": d["t"]}], "provider": d.get("p")}
    raise ProviderError(err or "The cloud AI did not answer.")
def warm(reqs, step=lambda n: None):
    """Ask for several answers at the same time (3 at once). What fails here is asked again, one by one, by complete()."""
    todo = [(_key("ai", r), r) for r in reqs]
    todo = [(k, r) for k, r in todo if not fahmjs.recall(k)]
    done = [len(reqs) - len(todo)]
    step(done[0])
    try:
        from pyodide.ffi import run_sync, can_run_sync, create_proxy
        if not can_run_sync():
            return
    except ImportError:
        return
    def got(i, status, text):
        if _answer(todo[i][0], (status, text))[0]:
            done[0] += 1
            step(done[0])
    p = create_proxy(got)
    try:
        run_sync(fahmjs.httpMany(fahmjs.AI, json.dumps([_body(r) for _, r in todo]), p))
    finally:
        p.destroy()
llm.ProviderError, llm.complete, llm.warm, llm.parse_json_obj = ProviderError, complete, warm, aitext.parse_json_obj
sys.modules["llm"] = llm
sys.modules["pack_office"] = types.ModuleType("pack_office")
`;

const RUN = `
import json, library, lesson_pack, pack_render, research
library.URL = fahmjs.LIBRARY

def _site(url):
    """A page of Sheikh Ferkous's site, read by the phone app itself. Empty when it cannot: then the page shows the title and the link."""
    try:
        from pyodide.ffi import run_sync, can_run_sync
        return run_sync(fahmjs.site(url)) if can_run_sync() else ""
    except Exception:
        return ""
library.web = _site

def fahm_make(job_json):
    j = json.loads(job_json)
    if j.get("masala"):
        import masala
        m = masala.ask(j["m"], j["masala"], fahmjs.note) if j.get("m") else masala.build(j["masala"], fahmjs.note)
        if j.get("old"):
            old = j["old"] if j["old"]["id"] == m["id"] else None
            m = masala.merge(m, old) if old else m
        return json.dumps({"m": m, "row": masala.row(m)}, ensure_ascii=False)
    doc = j.get("doc") or {}
    if j.get("pack"):                       # draw a finished pack again
        pack, rep = j["pack"], j["report"]
        if j.get("teach"):                  # only its teaching guide: the slides and the guidebook stay as they are
            import teach
            pack["teach"] = teach.make(pack, fahmjs.note)
            page = lesson_pack.teach_html(pack)
            if not page:
                raise ValueError("The teaching guide could not be drawn.")
            return json.dumps({"pack": pack, "teach": page}, ensure_ascii=False)
    elif j.get("quick"):
        pack, rep = lesson_pack.pack_from_notes(doc)
    else:
        def step(pack):
            res = doc.get("research")
            if res and (res.get("version") or 1) >= research.VERSION:
                return res
            if doc.get("summary"):
                try:
                    return research.run(doc, fahmjs.note)
                except Exception:           # research is extra; the pack still gets made
                    return None
            return lesson_pack.research_for(pack, j["meta"], fahmjs.note)
        pack, rep = lesson_pack.make_pack(j["lines"], j["meta"], j.get("matn") or "", step, fahmjs.note)
    fahmjs.note("رسم الشرائح والدليل")
    checks = {"slides": "__SLIDES__", "flags": ["__FLAGS__"], "docx_pages": None}
    return json.dumps({"pack": pack, "report": rep, "deck": pack_render.deck(pack), "guide": pack_render.guidebook(pack), "teach": lesson_pack.teach_html(pack),
                       "reportHtml": lesson_pack._report_html(pack, rep, checks)}, ensure_ascii=False)
`;

function http(method, url, body, ms) {
  try {
    const x = new XMLHttpRequest();
    x.open(method, url, false);
    x.timeout = ms;
    if (body) { x.setRequestHeader('Content-Type', 'application/json'); x.setRequestHeader('Accept', 'application/json, text/event-stream'); }
    x.send(body || null);
    return [x.status, x.responseText];
  } catch { return [0, '']; }
}

const waiting = new Map(); let asks = 0;      // pages asked from the app itself
self.onmessage = async (e) => {
  if (e.data.page) { const [n, text] = e.data.page; waiting.get(n)?.(text || ''); waiting.delete(n); return; }
  const { job, cache, base, cloud, mushaf } = e.data;
  try {
    const { loadPyodide } = await import(/* @vite-ignore */ `${base}pyodide.mjs`);
    const py = await loadPyodide({ indexURL: base, convertNullToNone: true });
    const kept = { ...cache };
    py.registerJsModule('fahmjs', {
      AI: `${cloud}/api/claude`, LIBRARY: `${cloud}/api/library`,
      note: (s) => self.postMessage({ note: String(s) }),
      recall: (k) => kept[k] || '',
      remember: (k, v) => { kept[k] = v; self.postMessage({ keep: [k, v] }); },
      http,
      site: (url) => new Promise((ok) => { const n = ++asks; waiting.set(n, ok); self.postMessage({ site: [n, url] }); }),
      httpMany: async (url, bodies, got) => {
        const all = JSON.parse(bodies); let next = 0;
        const one = async () => {
          while (next < all.length) {
            const i = next++; let r;
            try { const a = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: all[i], signal: AbortSignal.timeout(295000) }); r = [a.status, await a.text()]; } catch { r = [0, '']; }
            got(i, r[0], r[1]);
          }
        };
        await Promise.all([one(), one(), one()]);
      },
    });
    py.FS.mkdirTree('/ps/study'); py.FS.mkdirTree('/ps/fonts'); py.FS.mkdirTree('/pslib');
    py.FS.writeFile('/ps/fonts/brand-fonts.css', '/*FAHM-FONTS*/');       // the 900 KB of fonts go in when a file is opened or saved
    if (mushaf) py.FS.writeFile('/ps/study/_mushaf.json', mushaf);
    for (const [n, src] of Object.entries(FILES)) py.FS.writeFile(`/pslib/${n}`, src);
    py.runPython('import sys\nsys.path.insert(0, "/pslib")');
    py.runPython(STUBS); py.runPython(RUN);
    py.globals.set('fahm_job', JSON.stringify(job));
    self.postMessage({ done: JSON.parse(await py.runPythonAsync('fahm_make(fahm_job)')) });
  } catch (err) {
    const line = String(err?.message || err).trim().split('\n').pop().replace(/^[\w.]*(?:Error|Exception): /, '');
    self.postMessage({ error: line || 'The pack could not be made.' });
  }
};
