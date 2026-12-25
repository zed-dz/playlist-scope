import { useEffect, useRef, useState } from 'react';
import Icon from '../../Icon.jsx';
import { callClaude, parseJsonLoose } from '../../../lib/api.js';
import { useEngine, hasLocalVideo, ensureLocalVideo, makeClip, clipUrl, canDownload, downloadsApi } from '../../../lib/engine.js';
import { native } from '../../../lib/native.js';
import { fmtTime, parseTime, timestampedText } from '../../../lib/transcript.js';

// Studio — turn the transcript into new videos, on the PC (ffmpeg) or on the phone itself (Cut.kt):
// a highlight reel the AI picks, a subtitled copy (original or translated),
// or a hand-picked clip.

export default function StudioTab({ video, transcriptObj, currentTime, toast }) {
  const engine = useEngine();
  const [local, setLocal] = useState(null);      // null=checking, false, 'pc', 'phone'
  const can = canDownload(engine.online) && !!video.url;
  const [dl, setDl] = useState(null);            // download progress snapshot
  const [moments, setMoments] = useState([]);
  const [count, setCount] = useState(5);
  const [finding, setFinding] = useState(false);
  const [job, setJob] = useState(null);          // {label, progress}
  const [result, setResult] = useState(null);    // finished clip job
  const [subLang, setSubLang] = useState('original');
  const [from, setFrom] = useState('0:00');
  const [to, setTo] = useState('0:30');
  const [burnClip, setBurnClip] = useState(true);

  const segments = transcriptObj?.segments || [];
  const translations = transcriptObj?.translations || {};
  const subSegments = subLang === 'original' ? segments : (translations[subLang] || []);

  useEffect(() => {
    let alive = true;
    hasLocalVideo(video.id, video.url).then(h => alive && setLocal(h.phone ? 'phone' : h.video ? 'pc' : false));
    return () => { alive = false; };
  }, [engine.online, video.id, video.url]);

  const abortRef = useRef(null);
  const cutJob = useRef(null);                   // the phone's clip being made, for Stop
  useEffect(() => () => abortRef.current?.abort(), []);

  if (!canDownload(engine.online) && !local) {
    return (
      <div className="empty-state">
        <div className="display text-2xl">Studio needs the app or your PC</div>
        <p>{native.ok ? 'Update the Fahm app on this phone: this version cannot cut videos yet.' : 'Open Fahm in the phone app, or start it on your PC. A browser alone cannot cut videos.'}</p>
      </div>
    );
  }

  const getVideo = async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await ensureLocalVideo(video, { quality: '1080', onProgress: setDl, signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      setLocal(engine.online ? 'pc' : 'phone');
      toast.push('Video downloaded', { type: 'success' });
    } catch (e) {
      if (ctrl.signal.aborted) return;
      toast.push('Download failed: ' + e.message.slice(0, 120), { type: 'error' });
    }
    setDl(null);
  };

  const findMoments = async () => {
    if (!segments.length) { toast.push('Needs a timed transcript (Transcript tab → Whisper).', { type: 'warn' }); return; }
    setFinding(true);
    try {
      const raw = await callClaude({
        prompt: `Pick the ${count} best moments of this video for a highlight reel: the most useful, surprising or important parts. Each moment must be a complete thought, 15 to 60 seconds long, and must use times from the transcript line markers.

Return ONLY a JSON array: [{"start": "m:ss", "end": "m:ss", "label": "short title in the transcript's language"}] in time order.

Video: "${video.title}"
TRANSCRIPT:
${timestampedText(segments, 10, 120000)}`,
        maxTokens: 1500,
      });
      const arr = parseJsonLoose(raw, 'array')
        .map(m => ({ start: parseTime(m.start), end: parseTime(m.end), label: m.label || '' }))
        .filter(m => m.start != null && m.end != null && m.end > m.start)
        .sort((a, b) => a.start - b.start);
      if (!arr.length) throw new Error('no usable moments');
      setMoments(arr);
    } catch (e) { toast.push('Could not pick moments: ' + e.message.slice(0, 120), { type: 'error' }); }
    setFinding(false);
  };

  const run = async (label, ranges, burn, segs) => {
    setResult(null);
    setJob({ label, progress: 0 });
    try {
      const done = await makeClip({
        videoId: video.id, url: video.url, ranges, title: `${video.title} - ${label}`, burn, segments: burn ? segs : [],
        onProgress: (j) => setJob({ label, progress: j.progress || 0 }), onJob: (id) => { cutJob.current = id; },
      });
      setResult(done);
      toast.push(`${label} ready`, { type: 'success' });
    } catch (e) { if (e.message !== 'Stopped.') toast.push(`${label} failed: ${e.message.slice(0, 160)}`, { type: 'error', duration: 8000 }); }
    cutJob.current = null;
    setJob(null);
  };

  const busy = !!job || !!dl;

  return (
    <div className="animate-in space-y-4">
      {/* Source file */}
      <div className="card p-4 flex items-center justify-between gap-3 flex-wrap">
        <div className="text-sm" style={{ color: 'var(--text-1)' }}>
          {local === null ? 'Checking for a local copy…' : local
            ? <><Icon name="check" size={13} className="inline" /> {local === 'phone' ? 'Video is on this phone.' : 'Video is on your PC.'}</>
            : 'Studio works on a downloaded copy of the video.'}
        </div>
        {local === false && !dl && can && <button className="btn-primary text-xs" onClick={getVideo}><Icon name="download" size={12} /> Download video (1080p)</button>}
        {dl && (
          <div className="w-full">
            <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-2)' }}>
              <span>{dl.status === 'processing' ? 'Merging…' : 'Downloading…'}</span><span className="num">{Math.round((dl.progress || 0) * 100)}%</span>
            </div>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${(dl.progress || 0) * 100}%` }} /></div>
          </div>
        )}
      </div>

      {/* Highlight reel */}
      <div className="card p-5">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
          <div>
            <div className="display text-xl">Highlight reel</div>
            <div className="text-xs" style={{ color: 'var(--text-2)' }}>AI picks the best moments and joins them into one short video.</div>
          </div>
          <div className="flex items-center gap-2">
            <select className="input-base text-xs" value={count} onChange={e => setCount(Number(e.target.value))} style={{ width: 'auto', padding: '0.3rem 0.6rem' }}>
              {[3, 4, 5, 6, 8, 10].map(n => <option key={n} value={n}>{n} moments</option>)}
            </select>
            <button className="btn-ghost text-xs" onClick={findMoments} disabled={finding || busy}>
              {finding ? <span className="spinner" /> : <Icon name="sparkles" size={12} />} Find moments
            </button>
          </div>
        </div>
        {moments.length > 0 && (
          <>
            <div className="divide-y mt-3" style={{ borderColor: 'var(--border)' }}>
              {moments.map((m, i) => (
                <div key={i} className="py-2 flex items-center gap-3 text-sm">
                  <span className="num text-xs chip">{fmtTime(m.start)}–{fmtTime(m.end)}</span>
                  <span className="flex-1" dir="auto" style={{ color: 'var(--text-1)' }}>{m.label}</span>
                  <button className="btn-icon" title="Remove" onClick={() => setMoments(ms => ms.filter((_, k) => k !== i))}><Icon name="x" size={12} /></button>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-3 mt-3 flex-wrap">
              <span className="text-xs" style={{ color: 'var(--text-2)' }}>
                Total {fmtTime(moments.reduce((s, m) => s + (m.end - m.start), 0))}
              </span>
              <button className="btn-primary text-xs" disabled={!local || busy}
                      onClick={() => run('Highlights', moments.map(m => ({ start: m.start, end: m.end })), segments.length > 0, subSegments)}>
                <Icon name="play" size={12} /> Make highlight video
              </button>
            </div>
          </>
        )}
      </div>

      {/* Subtitled copy */}
      <div className="card p-5">
        <div className="display text-xl">Subtitled video</div>
        <div className="text-xs mb-3" style={{ color: 'var(--text-2)' }}>
          Burns the subtitles into the picture, so they show on any phone or app. Translate first (Transcript tab) to get other languages.
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <select className="input-base text-xs" value={subLang} onChange={e => setSubLang(e.target.value)} style={{ width: 'auto', padding: '0.3rem 0.6rem' }}>
            <option value="original">Original language</option>
            {Object.keys(translations).map(l => <option key={l} value={l}>Translated: {l.toUpperCase()}</option>)}
          </select>
          <button className="btn-primary text-xs" disabled={!local || busy || !subSegments.length}
                  onClick={() => run('Subtitled', [], true, subSegments)}>
            <Icon name="file" size={12} /> Make subtitled video
          </button>
          {!segments.length && <span className="text-xs" style={{ color: 'var(--text-3)' }}>Needs a timed transcript.</span>}
        </div>
      </div>

      {/* Manual clip */}
      <div className="card p-5">
        <div className="display text-xl">Cut a clip</div>
        <div className="flex items-center gap-2 flex-wrap mt-3 text-sm">
          <label>From</label>
          <input className="input-base num" value={from} onChange={e => setFrom(e.target.value)} style={{ width: 90 }} />
          <button className="btn-ghost text-xs" onClick={() => setFrom(fmtTime(currentTime || 0))} title="Use the player's time">now</button>
          <label>to</label>
          <input className="input-base num" value={to} onChange={e => setTo(e.target.value)} style={{ width: 90 }} />
          <button className="btn-ghost text-xs" onClick={() => setTo(fmtTime(currentTime || 0))}>now</button>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={burnClip} onChange={e => setBurnClip(e.target.checked)} /> subtitles</label>
          <button className="btn-primary text-xs" disabled={!local || busy}
                  onClick={() => {
                    const a = parseTime(from), b = parseTime(to);
                    if (a == null || b == null || b <= a) { toast.push('Check the times (m:ss)', { type: 'warn' }); return; }
                    run('Clip', [{ start: a, end: b }], burnClip && subSegments.length > 0, subSegments);
                  }}>
            <Icon name="layers" size={12} /> Cut
          </button>
        </div>
      </div>

      {job && (
        <div className="card p-4">
          <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-2)' }}>
            <span>Making the video…</span><span className="num">{Math.round(job.progress * 100)}%</span>
          </div>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${job.progress * 100}%` }} /></div>
          {cutJob.current && <button className="btn-ghost text-xs mt-3" onClick={() => native.stopJob(cutJob.current)}><Icon name="x" size={12} /> Stop</button>}
        </div>
      )}

      {result && (
        <div className="card p-4">
          <video src={clipUrl(result.id)} controls style={{ width: '100%', borderRadius: 8, background: '#000' }} />
          <div className="flex gap-2 mt-3 flex-wrap">
            {result.phone ? <>
              <button className="btn-primary text-xs" onClick={() => native.showFile(result.uri, result.mime, 'share')}><Icon name="share" size={12} /> Share</button>
              <button className="btn-ghost text-xs" onClick={() => native.showFile(result.uri, result.mime)}><Icon name="play" size={12} /> Open</button>
            </> : <button className="btn-ghost text-xs" onClick={() => downloadsApi.open({ clip_id: result.id })}><Icon name="folder" size={12} /> Show in folder</button>}
            <span className="text-xs self-center font-mono break-all" style={{ color: 'var(--text-3)' }}>{result.output}</span>
          </div>
        </div>
      )}
    </div>
  );
}
