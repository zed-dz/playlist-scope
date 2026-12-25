// Tests of the phone's own note jobs and of the cloud money guard. No internet, no phone.
// Run from a folder that has node_modules:  node <repo>/scripts/test-phone.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const { build } = createRequire(path.join(process.cwd(), 'x.js'))('esbuild');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function load(file, mocks) {
  const r = await build({
    entryPoints: [path.join(repo, file)], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'error', external: ['pdfjs-dist', '@mtcute/web'],
    define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'mock', setup(b) {
      b.onResolve({ filter: /.*/ }, (a) => (a.kind !== 'entry-point' && mocks[a.path.split('/').pop()] ? { path: a.path.split('/').pop(), namespace: 'mock' } : undefined));
      b.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({ contents: mocks[a.path] }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
}
const until = async (f, ms = 3000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 10)); } };
let n = 0;
const test = async (name, f) => { await f(); n++; console.log('ok', name); };

// ---------------------------------------------------------------- money guard
const T = globalThis.__t = { session: {}, calls: [], sessions: [] };
const eng = await load('api/_lib/sandbox-engine.js', { sandbox: `
  const s = () => ({ currentSession: () => globalThis.__t.session, extendTimeout: async (ms) => globalThis.__t.calls.push(['extend', ms]),
    stop: async () => { globalThis.__t.calls.push(['stop']); return { activeCpuUsageMs: 5 }; }, listSessions: async () => globalThis.__t.sessions });
  export const Sandbox = { get: async () => s() };` });
const H = 3600e3;
await test('session cost', () => {
  assert.equal(eng.sessionCost({}), 0);
  const base = { startedAt: 0.5, stoppedAt: 0.5 + 2 * H, memory: 16384, vcpus: 8 };
  assert.ok(Math.abs(eng.sessionCost({ ...base, activeCpuDurationMs: H }) - (0.128 + 2 * 16 * 0.0212)) < 1e-9);
  assert.ok(Math.abs(eng.sessionCost(base) - (2 * 8 * 0.128 + 2 * 16 * 0.0212)) < 1e-9, 'no CPU figure: count the most');
  assert.ok(Math.abs(eng.sessionCost({ startedAt: 1, memory: 0, vcpus: 4 }, 1 + H) - 4 * 0.128) < 1e-9, 'still running: until now');
});
await test('month total leaves out last month', async () => {
  const now = Date.now();
  T.sessions = [{ startedAt: now - H, stoppedAt: now, memory: 0, activeCpuDurationMs: 10 * H }, { startedAt: now - 70 * 24 * H, stoppedAt: now - 69 * 24 * H, memory: 0, activeCpuDurationMs: 99 * H }];
  assert.equal(await eng.spentThisMonth({ listSessions: async () => T.sessions }), 1.28);
});
await test('keepalive: tops up a running engine, never wakes a stopped one, obeys the cap', async () => {
  T.sessions = []; T.session = { status: 'running', startedAt: Date.now(), timeout: 10 * 60e3 };
  assert.deepEqual(await eng.keepAlive(30), { ok: true });
  assert.ok(Math.abs(T.calls[0][1] - 20 * 60e3) < 2000);
  T.calls.length = 0; T.session.status = 'stopped';
  assert.equal((await eng.keepAlive(30)).stopped, true);
  T.session.status = 'running'; T.sessions = [{ startedAt: Date.now() - H, stoppedAt: Date.now(), memory: 0, activeCpuDurationMs: 50 * H }];
  assert.equal((await eng.keepAlive(30)).cap, true);
  assert.equal(T.calls.length, 0);
});
await test('stop: a stopped engine is not woken to be stopped', async () => {
  T.session = { status: 'stopped' }; assert.equal((await eng.stop()).already, true); assert.equal(T.calls.length, 0);
  T.session = { status: 'running' }; assert.equal((await eng.stop()).cpuMs, 5); assert.deepEqual(T.calls, [['stop']]);
});

// ---------------------------------------------------------------- phone jobs
Object.assign(T, { store: new Map(), files: new Map([['/a.m4a', 9], ['/grab.m4a', 9]]), online: false, cloud: null, notes: 0, canGrab: true });
globalThis.window = { addEventListener() {}, dispatchEvent() {} };
Object.defineProperty(globalThis, 'navigator', { value: { get onLine() { return T.online; } }, configurable: true });
const seg = (k, w) => Array.from({ length: k }, (_, i) => ({ start: i * 5, end: i * 5 + 5, text: `${w} ${i} ${w}` }));
globalThis.fetch = async (url, o) => { assert.equal(url, '/api/study'); const b = JSON.parse(o.body); T.notes++; T.sent = b; return { ok: true, status: 200, json: async () => ({ html: 'full', doc: { title: b.title, lines: b.lines, provider: 'x' } }) }; };
const P = await load('src/lib/phoneJobs.js', {
  'storage.js': `const m = globalThis.__t.store; export const Storage = { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };`,
  'native.js': `const t = globalThis.__t; export const blobToB64 = 0; export const native = { ok: true, hasModel: (k) => k === 'stt', llmTooSlow: () => true, onShare() {}, stopAll() {},
    fileInfo: (p) => (t.files.has(p) ? { size: t.files.get(p) } : {}), deleteFile: (p) => t.files.delete(p), stt: async () => ({ segments: t.phone, text: t.phone.map(s => s.text).join(' '), duration: 50, lang: 'ar' }) };`,
  'ingest.js': 'export const fetchSingleVideo = 0;', 'textTools.js': 'export const ocrImage = 0;',
  'grab.js': `export const canGrab = () => globalThis.__t.canGrab; export const grabInCloud = 0; export const otherWay = async (u, s, k, e) => { throw e; }; export const grabFile = async () => ({ path: '/grab.m4a', name: 'grab.m4a', mime: 'audio/mp4', title: 'Reel', duration: 50 });`,
  'cloudStt.js': `export const cloudTranscribe = async (a) => { globalThis.__t.heard = a; if (!globalThis.__t.cloud) throw new Error('cloud down'); return { segments: globalThis.__t.cloud, duration: 50, lang: 'ar' }; };`,
  'offlineStudy.js': `export const quickNotes = async (tr, meta) => ({ html: 'quick', doc: { title: meta.title, lines: tr.segments, link: meta.link } });`,
});
const rows = () => P.listNotes();
const idle = () => until(() => !window.psBusy());
T.phone = seg(10, 'phone');

await test('heard offline: the sound file is kept with the note', async () => {
  P.addMedia({ path: '/a.m4a', name: 'a.m4a', mime: 'audio/mp4', title: 'Lesson' });
  await idle();
  const [r] = await rows();
  assert.equal(r.quality, 'quick'); assert.deepEqual(r.audio, { path: '/a.m4a', name: 'a.m4a', mime: 'audio/mp4', duration: 50, own: false });
  assert.ok(P.needsUpgrade(r));
});
await test('online, listening fails: full notes from the phone text, the sound stays for later', async () => {
  T.online = true;
  const [r] = await rows();
  P.remakeFull(r); await idle();
  const [x] = await rows();
  assert.equal(x.id, r.id); assert.equal(x.quality, 'full'); assert.equal(x.audio.path, '/a.m4a'); assert.match(T.sent.lines[0].text, /^phone/);
});
await test('a cut-off answer never replaces the longer text', async () => {
  assert.equal(P.fullEnough({ segments: seg(4, 'cloud') }, { lines: T.phone }), false);
  assert.equal(P.fullEnough({ segments: seg(9, 'cloud') }, { lines: T.phone }), true);
});
await test('online, heard again: same note id, cloud words, the owner\'s file is not deleted', async () => {
  T.cloud = seg(11, 'cloud');
  const [r] = await rows();
  P.remakeFull(r); await idle();
  const list = await rows();
  assert.equal(list.length, 1); assert.equal(list[0].id, r.id); assert.equal(list[0].audio, undefined); assert.equal(P.needsUpgrade(list[0]), false);
  assert.match(T.sent.lines[0].text, /^cloud/); assert.ok(T.files.has('/a.m4a'));
});
await test('a video the app fetched: kept until heard again, then deleted', async () => {
  T.cloud = null;                       // cloud listening is down: the phone listens
  P.addLink('https://www.tiktok.com/@a/video/123'); await idle();
  let [r] = await rows();
  assert.equal(r.audio?.own, true); assert.ok(T.files.has('/grab.m4a'));
  T.cloud = seg(10, 'cloud');
  P.remakeFull(r); await idle();
  [r] = await rows();
  assert.equal(r.audio, undefined); assert.ok(!T.files.has('/grab.m4a'));
});
await test('a note removed while it waited does not come back', async () => {
  const [r] = await rows();
  P.remakeFull(r); await P.removeNote(r); await idle();
  assert.ok(!(await rows()).some(x => x.id === r.id));
});

// ---------------------------------------------------------------- a second way for every link
const G = await load('src/lib/grab.js', {
  'native.js': `const t = globalThis.__t; export const native = { canGrab: true, deleteFile() {}, grab: async () => { throw new Error(t.phoneSays); } };`,
  'cloudEngine.js': `export const cloudToken = () => '';`,
  'phoneJobs.js': 'export const transcript = 0;',
  'cloudStt.js': `export const hearYouTube = async (id) => { globalThis.__t.google = id; return { text: 'heard', segments: [] }; };`,
});
await test('phone refused: another site goes to the cloud, YouTube goes to Google, adults-only stops', async () => {
  T.online = true; T.phoneSays = 'ERROR: HTTP Error 403'; T.asked = 0; T.cloudOk = true;
  globalThis.fetch = async (u) => { assert.equal(u, '/api/grab'); T.asked++; return { ok: T.cloudOk, status: 200, json: async () => (T.cloudOk ? { text: 'words', id: 'vid-1' } : { error: { message: 'nope' } }) }; };
  const snap = 'https://www.snapchat.com/@a/spotlight/b';
  assert.equal((await G.grabMedia(snap)).text, 'words');
  assert.equal((await G.grabMedia('https://www.youtube.com/shorts/lhRq-Y1Edf4')).text, 'heard');
  assert.equal(T.google, 'lhRq-Y1Edf4'); assert.equal(T.asked, 1);
  T.cloudOk = false; await assert.rejects(G.grabMedia(snap), /Snapchat did not give this video/);
  T.asked = 0; T.phoneSays = 'confirm your age'; await assert.rejects(G.grabMedia(snap), /adults only/);
  T.phoneSays = 'HTTP Error 403'; T.online = false; await assert.rejects(G.grabMedia(snap)); assert.equal(T.asked, 0);
});

// ---------------------------------------------------------------- Groq: no translation, no made-up lines
process.env.GROQ_API_KEY = 'test';
const S = await load('api/_lib/stt-core.js', {});
await test('an unsure "Arabic" answer is checked and becomes the English words; a made-up line is dropped', async () => {
  const say = (language, text, avg_logprob, no_speech_prob = 0) => ({ language, text, duration: 9, segments: [{ start: 0, end: 9, text, avg_logprob, no_speech_prob }] });
  let made = 0; T.quiet = false;
  globalThis.fetch = async (u, { body }) => {
    made++; const big = body.get('model') === 'whisper-large-v3', l = body.get('language');
    const j = T.quiet ? say('English', 'Thank you.', -1.1, 0.56) : l === 'en' ? say('English', 'the words', -0.18) : big ? say('Arabic', 'ترجمة', -0.62) : say('English', 'the words', -0.19);
    return { ok: true, status: 200, json: async () => j };
  };
  const hear = async (q = '') => (await S.default(new Request('http://x/api/stt?op=groq&engine=groq&name=a.m4a&mime=audio/mp4' + q, { method: 'POST', headers: { 'content-type': 'audio/mp4' }, body: new Uint8Array(9) }))).json();
  let j = await hear(); assert.equal(j.text, 'the words'); assert.equal(j.lang, 'en'); assert.equal(made, 3);
  made = 0; j = await hear('&lang=ar'); assert.equal(j.text, 'ترجمة'); assert.equal(made, 1, 'a chosen language is obeyed');
  T.quiet = true; j = await hear(); assert.equal(j.text, ''); assert.equal(j.segments.length, 0);
});

// ---------------------------------------------------------------- Ask: numbers, scopes, no answer without a line
Object.assign(T, { say: () => '', prompts: [], hits: [], asks: {}, own: null, doc: null, html: '' });
const K = await load('src/lib/ask.js', {
  'storage.js': 'export const Storage = { get: async () => globalThis.__t.own };', 'phoneJobs.js': 'export const jsonKey = (x) => x; export const work = globalThis.__t.work = { other: 0 };',
  'keepNotes.js': 'export const copyHtml = () => globalThis.__t.html; export const copyDoc = () => null;',
  'engine.js': `export const engineState = { online: true }; export const studyApi = { doc: async () => { if (!globalThis.__t.doc) throw new Error('off'); return globalThis.__t.doc; } };
    export const eFetch = async (u) => { globalThis.__t.prompts.push('S ' + decodeURIComponent(u.split('q=')[1])); return { hits: globalThis.__t.hits }; };`,
  'api.js': 'export const callClaude = async (o) => { globalThis.__t.prompts.push(o.task + " " + o.prompt); return globalThis.__t.say(o); };',
  'studyTools.js': 'export const buildSearch = async () => ({}); export const searchNotes = () => []; export const normWord = (w) => w;',
  'learn.js': 'export const PC = "p"; export const Shared = { get: async () => [] }; export const saveProgress = async (p) => { Object.assign(globalThis.__t.asks, p.asks); return globalThis.__t; }; export const changeProgress = async (f) => { const p = f(globalThis.__t); return p && saveProgress(p); };',
});
await test('ask: each sentence keeps its own line, also ranges and Arabic digits; no line, no sentence', () => {
  const p = K.readAnswer('## قول\n- الأول [٣]\nبلا سطر\nالثاني [2-4، 9]\n## فارغ', 9);
  assert.deepEqual(p, [{ head: 'قول' }, { text: 'الأول', cites: [3] }, { text: 'الثاني', cites: [2, 9] }]);
  const hits = Array.from({ length: 9 }, (_, i) => ({ id: 'a', title: 't', line: 10 + i, text: `line ${i + 1}`, kind: 'said' })), r = K.tidy(p, hits);
  assert.deepEqual(r.parts.map(x => x.cites), [undefined, [1], [2, 3]]); assert.deepEqual(r.srcs.map(x => x.line), [12, 11, 18]);
  assert.deepEqual(K.readAnswer('x [99]', 9), []);
});
await test('ask one lesson: the whole lesson is read, a book in parts, and the numbers stay right', async () => {
  T.doc = { lines: Array.from({ length: 300 }, (_, i) => ({ n: i + 1, text: `word${i + 1}` })) }; T.say = () => 'Yes [250].';
  let r = await K.ask('q?', { one: { id: 'a', title: 't' } }); assert.equal(r.srcs[0].line, 250); assert.equal(T.prompts.length, 1);
  T.doc = { lines: Array.from({ length: 1500 }, (_, i) => ({ n: i + 1, text: `${'w'.repeat(90)} ${i + 1}` })) }; let k = 0; T.say = () => (++k === 1 ? 'A [5].' : k === 2 ? 'NOT FOUND' : k === 3 ? 'C [1400].' : 'A [5].\nC [1400].');
  r = await K.ask('q?', { one: { id: 'a', title: 't' } }); assert.equal(k, 4); assert.deepEqual(r.srcs.map(x => x.line), [5, 1400]);
});
await test('ask many: extra searches, follow-up sees the talk, failures show the lines, nothing invented', async () => {
  T.hits = [{ id: 'a', title: 't', line: 7, text: 'seven', kind: 'said' }]; T.prompts.length = 0; T.say = (o) => (o.task === 'chat' ? '1. المسح على الخفين\n- مدة المسح' : 'Three days [1].');
  let r = await K.ask('how long?', { turns: [{ q: 'socks?', parts: [{ text: 'allowed', cites: [1] }] }] });
  assert.deepEqual(r.parts, [{ text: 'Three days.', cites: [1] }]); assert.equal(T.prompts.filter(x => x.startsWith('S ')).length, 3); assert.match(T.prompts.at(-1), /socks\?/);
  T.say = (o) => (o.task === 'chat' ? '' : 'Three days.'); r = await K.ask('q?'); assert.equal(r.why, 'unsure'); assert.equal(r.srcs[0].line, 7);
  T.say = () => { throw new Error('down'); }; r = await K.ask('q?'); assert.equal(r.why, 'error'); assert.equal(r.srcs.length, 1);
});
await test('ask: "not found" inside a sentence is an answer; two windows add to one talk; a deleted talk stays deleted', async () => {
  T.say = (o) => (o.task === 'chat' ? '' : 'This wording is not found in the Sunnah [1].');
  const p = K.ask('q?'); assert.equal(T.work.other, 1, 'counted as work'); const r = await p; assert.equal(r.parts.length, 1); assert.equal(T.work.other, 0);
  T.say = (o) => (o.task === 'chat' ? '' : 'NOT FOUND.'); assert.equal((await K.ask('q?')).why, 'none');
  const c = { id: 'c1', title: 't', turns: [] }; await K.addTurn(c, { q: '1' }); await Promise.all([K.addTurn(c, { q: '2' }), K.addTurn(c, { q: '3' })]);
  assert.deepEqual(T.asks.c1.turns.map(x => x.q), ['1', '2', '3']); await K.drop('c1'); assert.equal(await K.addTurn(c, { q: '4' }), null); assert.equal(T.asks.c1.off, true);
});

// ---------------------------------------------------------------- downloads, following and changes made with no PC
Object.assign(T, { kv: new Map(), run: new Map(), dropped: [], there: new Set(), added: [], online: true });
const kvMock = "kvGet: (k) => t.kv.get(k) || '', kvSet: (k, v) => { t.kv.set(k, v); return true; },";
globalThis.CustomEvent ??= class { constructor(n, o) { this.type = n; this.detail = o?.detail; } };
const D = await load('src/lib/phoneFiles.js', {
  'native.js': `const t = globalThis.__t; let n = 0; export const native = { canFetch: true, ${kvMock} fileThere: (u) => t.there.has(u), fetchDrop: (k) => t.dropped.push(k),
    fileRemove: (u) => t.there.delete(u), stopJob: (j) => t.run.get(j)?.no(new Error('Stopped.')),
    fetchList: async () => ({ title: 'Series', entries: [1, 2, 3].map(i => ({ url: 'https://youtu.be/aaaaaaaaaa' + i, title: 'L' + i })) }),
    fetchVideo: (url, o, on, job) => new Promise((ok, no) => { const j = 'j' + (++n); job(j); t.run.set(j, { url, o, on, ok: () => { t.there.add('content://' + o.key); ok({ id: url.slice(-11), title: 'T', link: url, files: [{ uri: 'content://' + o.key, name: 'T.mp4', mime: 'video/mp4', size: 9 }] }); }, no }); }),
    cutVideo: async (o) => { t.cut = o; return { uri: 'content://cut', name: 'c.mp4', mime: 'video/mp4' }; } };`,
  'phoneJobs.js': 'export const addLink = (u) => globalThis.__t.added.push(u);',
});
const row = (i) => D.phoneJobsList()[i], tick = () => new Promise(r => setTimeout(r, 5));
await test('downloads: a playlist becomes its videos, two at once, pause keeps the part, resume goes on', async () => {
  await D.addPhone({ urls: ['https://www.youtube.com/playlist?list=PLabcdefghijkl'], transcribe: true }); await tick();
  assert.deepEqual(D.phoneJobsList().map(j => j.status), ['downloading', 'downloading', 'queued']); assert.equal(row(0).playlist, 'Series');
  T.run.get('j1').on({ step: 'get', progress: 0.5, total: 10 }); assert.equal(row(0).downloaded, 5);
  D.phoneAct(row(0).id, 'pause'); await tick(); assert.equal(row(0).status, 'paused'); assert.equal(row(2).status, 'downloading'); assert.deepEqual(T.dropped, []);
  T.run.get('j2').ok(); await tick(); assert.equal(row(1).status, 'done'); assert.deepEqual(T.added, ['https://youtu.be/aaaaaaaaaa2']);
  D.phoneAct(row(0).id, 'resume'); await tick(); assert.equal(T.run.get('j4').o.key, row(0).id, 'the same key: it goes on from its part');
  T.run.get('j4').no(new Error('ERROR: <urlopen error timed out>')); await tick(); assert.equal(row(0).status, 'error'); assert.match(row(0).error, /internet stopped/);
});
await test('downloads: a watch link with a list is one video; the kept list survives a restart; delete removes the file', async () => {
  const before = D.phoneJobsList().length; T.run.get('j3').ok(); await tick();
  await D.addPhone({ urls: ['https://www.youtube.com/watch?v=bbbbbbbbbbb&list=PLabcdefghijkl'], kind: 'audio' }); assert.equal(D.phoneJobsList().length, before + 1); assert.equal(row(3).quality, 'm4a');
  assert.equal(JSON.parse(T.kv.get('ps:downloads')).length, before + 1);
  assert.equal(D.phoneVideo('aaaaaaaaaa2').name, 'T.mp4'); assert.equal(D.phoneVideo('bbbbbbbbbbb'), null);
  D.phoneAct(row(1).id, 'erase'); assert.equal(D.phoneVideo('aaaaaaaaaa2'), null);
});
await test('clips on the phone: subtitles never overlap and the file is named', async () => {
  const r = await D.phoneClip({ videoId: 'aaaaaaaaaa3', ranges: [{ start: 1, end: 9 }], title: 'x', burn: true, segments: [{ start: 0, duration: 9, text: 'a' }, { start: 4, text: 'b' }] });
  assert.deepEqual(T.cut.cues, [{ start: 0, end: 4, text: 'a' }, { start: 4, end: 8, text: 'b' }]); assert.equal(r.id, 'phone:content://cut');
  await assert.rejects(D.phoneClip({ videoId: 'nope' }), /Download the video first/);
});
Object.assign(T, { vids: ['a', 'b'], jobsOut: [], fail: false });
const F = await load('src/lib/followPhone.js', {
  'native.js': `const t = globalThis.__t; export const native = { ${kvMock} canFetch: false };`, 'apiBase.js': 'export const BUNDLED = true;', 'engine.js': 'export const engineState = { online: false };',
  'tgPhone.js': 'export {}', 'tgRunner.js': 'export {}',
  'ingest.js': `export const isChannelUrl = (u) => /\\/@/.test(u); export const fetchFree = async () => { const t = globalThis.__t; if (t.fail) throw new Error('blocked'); return { ok: true, uploader: 'Ch', videos: t.vids.map(id => ({ id: id.repeat(11), title: id })) }; };`,
  'phoneJobs.js': `const t = globalThis.__t; export const online = () => t.online; export const addLink = (u) => { t.jobsOut.push(u); return 'job'; }; export const subscribe = (f) => { queueMicrotask(() => f([{ id: 'job', status: t.end || 'done' }])); return () => {}; };`,
});
await test('following: the first look adds nothing, then only the new ones, oldest first; a bad video does not block', async () => {
  await F.followPhone.add('https://www.youtube.com/@ch'); let [f] = (await F.followPhone.list()).items;
  assert.equal(f.title, 'Ch'); assert.equal(f.known, 2); assert.equal(T.jobsOut.length, 0);
  await assert.rejects(F.followPhone.add('https://www.youtube.com/@CH/'), /already/);
  T.vids = ['a', 'b', 'x', 'y']; F.followPhone.check(f.id); await tick(); await tick(); assert.equal(T.jobsOut.length, 0, 'older videos in a longer list are not new');
  T.vids = ['d', 'c', 'a', 'b']; F.followPhone.check(f.id); await until(() => T.jobsOut.length === 2);
  assert.match(T.jobsOut[0], /ccc/); await until(async () => !(await F.followPhone.list()).items[0].waiting);
  T.vids = ['e', 'd']; T.end = 'error'; F.followPhone.check(f.id); await until(async () => /No notes for: e/.test((await F.followPhone.list()).items[0].error)); assert.equal(T.jobsOut.length, 4);
  T.fail = true; await assert.rejects(F.followPhone.add('https://www.youtube.com/@other'), /blocked/); assert.equal((await F.followPhone.list()).items.length, 1);
});
T.done = []; globalThis.window.PSNative = (() => { const m = new Map(); return { notePut: (id, x) => { m.set(id, { ...JSON.parse(x), id }); return true; }, noteList: () => JSON.stringify([...m.values()]), noteDelete: (id) => m.delete(id) }; })();
const O = await load('src/lib/ops.js', { 'engine.js': `const t = globalThis.__t; const go = async (...a) => { if (t.pc) throw Object.assign(new Error('x'), { status: t.pc }); t.done.push(a); };
  export const eFetch = (u, o) => go('fix', u, o.body); export const studyApi = { control: (id, w) => go(w, id), remake: (id) => go('remake', id) }; export const packApi = { remove: (id) => go('unpack', id) }; export const masailApi = { remove: (id) => go('unmasala', id) };` });
await test('changes made with the PC off reach it in order; a PC that is off keeps them; a lesson that is gone does not block', async () => {
  O.addOp('fix', 'a', { pick: 'x' }); O.addOp('delete', 'b'); O.addOp('unpack', 'c');
  T.pc = 503; await assert.rejects(O.runOps()); assert.equal(T.done.length, 0);
  T.pc = 0; await O.runOps(); assert.deepEqual(T.done.map(x => x[0]), ['fix', 'delete', 'unpack']);
  O.addOp('remake', 'z'); T.pc = 404; await O.runOps(); T.pc = 0; await O.runOps(); assert.equal(T.done.length, 3);
});
// ------------------------------------------------ the sound of a lesson, file names, and marks in one line
Object.assign(T, { files: new Map(), got: [], app: true, me: true, online: true });
const SND = await load('src/lib/lessonSound.js', {
  'native.js': `const t = globalThis.__t; export const native = { ${kvMock} canFetch: true, playing() {}, fileInfo: (p) => (t.files.has(p) ? { size: 9 } : {}), grab: async (u) => { t.got.push(u); t.files.set('/g', 1); return { path: '/g' }; } };`,
  'phoneFiles.js': 'export const mediaUrl = (p) => "u:" + p;', 'phoneJobs.js': 'export const online = () => globalThis.__t.online;',
  'tgPhone.js': `const t = globalThis.__t; export const getApp = () => t.app, me = async () => t.me, friendlyTg = (e) => e.message, postAt = async (c, i) => ({ c, i }), download = async (p, on) => { on(.5); t.got.push(p); t.files.set('/t', 1); return { path: '/t' }; };`,
});
await test('lesson sound: where it comes from', async () => {
  assert.deepEqual(SND.soundFrom('tg-3367761262-80'), { chat: -1003367761262, msg: 80 });
  assert.deepEqual(SND.soundFrom('k1', { link: 'https://t.me/c/123/9/45' }), { chat: -100123, msg: 45 });
  assert.deepEqual(SND.soundFrom('k1', { link: 'https://t.me/some_name/45?single' }), { chat: 'some_name', msg: 45 });
  assert.deepEqual(SND.soundFrom('jNQXAC9IVRw', {}), { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
  assert.equal(SND.soundFrom('web-1', { link: 'https://a.b/c' }), null); assert.equal(SND.soundFrom('k1', { source: 'file' }), null);
});
await test('lesson sound: one download for two taps, kept after, got again when the file went, clear words when it cannot', async () => {
  const id = 'tg-5-7', steps = []; const [a, b] = await Promise.all([SND.getSound(id, {}, p => steps.push(p)), SND.getSound(id, {})]);
  assert.equal(a, '/t'); assert.equal(b, '/t'); assert.equal(T.got.length, 1); assert.deepEqual(steps, [.5]); assert.equal(SND.soundPath(id), '/t');
  T.online = false; assert.equal(await SND.getSound(id, {}), '/t'); T.files.clear(); assert.equal(SND.soundPath(id), ''); await assert.rejects(SND.getSound(id, {}), /Connect to the internet/);
  T.online = true; T.me = false; await assert.rejects(SND.getSound(id, {}), /Log in once/); T.me = true; assert.equal(await SND.getSound(id, {}), '/t');
  assert.equal(SND.withPlayer('<main></main>').includes('id="au"'), true); assert.equal(SND.withPlayer(SND.withPlayer('<main></main>')).split('id="au"').length, 2);
});
T.kv.clear(); T.names = [];
globalThis.window.PSNative = { bridgeVersion: () => 9, kvGet: k => T.kv.get(k) || '', kvSet: (k, v) => { T.kv.set(k, v); return true; }, makeFile: (job, h, name) => { T.names.push(name); setTimeout(() => globalThis.window.PSNativeEvent({ job, type: 'done', name }), 5); } };
const { native: NV } = await load('src/lib/native.js', { 'paper.js': 'export const forPaper = (h) => h;' });
await test('files: two lessons with one name get two files, the same lesson keeps its own', async () => {
  const p = NV.makeFile('x', 'N', 'pdf', null, 'a'); assert.equal(NV.working(), true); await p; assert.equal(NV.working(), false);
  for (const o of ['b', 'a', 'b']) await NV.makeFile('x', 'N', 'pdf', null, o);
  assert.deepEqual(T.names, ['N', 'N (2)', 'N', 'N (2)']);
});
console.log(`${n} passed`);
process.exit(0);
