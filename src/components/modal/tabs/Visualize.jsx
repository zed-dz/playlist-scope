import { download } from '../../../lib/transcript.js';
import { useState, useCallback, useRef } from 'react';
import { toPng } from 'html-to-image';
import Icon from '../../Icon.jsx';
import { FORMATS, generateVisualization, visualizationToMarkdown } from '../../../lib/visualize.js';
import { fileName } from '../../../lib/names.js';
import { parseTime, timestampedText, transcriptText } from '../../../lib/transcript.js';

const COLOR_MAP = {
  amber:  { bg: 'rgba(212, 163, 115, 0.10)', bd: 'rgba(212, 163, 115, 0.35)', fg: 'var(--accent-bright)' },
  blue:   { bg: 'rgba(126, 182, 212, 0.10)', bd: 'rgba(126, 182, 212, 0.35)', fg: 'var(--info)' },
  green:  { bg: 'rgba(132, 204, 138, 0.10)', bd: 'rgba(132, 204, 138, 0.35)', fg: 'var(--success)' },
  purple: { bg: 'rgba(176, 138, 212, 0.10)', bd: 'rgba(176, 138, 212, 0.35)', fg: 'var(--purple)' },
  pink:   { bg: 'rgba(198, 138, 170, 0.10)', bd: 'rgba(198, 138, 170, 0.35)', fg: 'var(--magenta)' },
  cyan:   { bg: 'rgba(126, 212, 200, 0.10)', bd: 'rgba(126, 212, 200, 0.35)', fg: '#7ed4c8' },
};
const swatch = (c) => COLOR_MAP[c] || COLOR_MAP.amber;

export default function VisualizeTab({ video, transcriptObj, lang, arabic, toast, onSeek }) {
  const [format, setFormat] = useState('summary');
  const canvasRef = useRef(null);
  const text = transcriptText(transcriptObj);
  const timed = transcriptObj?.segments?.length ? timestampedText(transcriptObj.segments, 15, 90000) : null;
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('idle'); // idle|loading|done|error
  const [error, setError] = useState(null);

  const hasTranscript = !!text;

  const run = useCallback(async (chosen) => {
    const fmt = chosen || format;
    if (!hasTranscript) {
      toast.push('No transcript available for this video', { type: 'error' });
      return;
    }
    setStatus('loading'); setError(null); setData(null);
    try {
      const result = await generateVisualization({
        format: fmt, video, transcript: text, timed, lang, arabic,
      });
      setData({ format: fmt, body: result });
      setStatus('done');
    } catch (e) {
      setError(e.message); setStatus('error');
    }
  }, [format, hasTranscript, video, text, timed, lang, arabic, toast]);

  const nameOf = (ext) => fileName({ title: video.title || video.id }, FORMATS.find(f => f.id === data.format)?.label || data.format, ext);
  const savePng = async () => {
    if (!canvasRef.current) return;
    try {
      const url = await toPng(canvasRef.current, { pixelRatio: 2, backgroundColor: '#14110f', cacheBust: true });
      const name = nameOf('png');
      if (window.PSNative?.saveBase64) window.PSNative.saveBase64(name, 'image/png', url.split(',')[1]);
      else { const a = document.createElement('a'); a.href = url; a.download = name; a.click(); }
      toast.push('Saved as image', { type: 'success' });
    } catch (e) { toast.push('Image export failed: ' + e.message, { type: 'error' }); }
  };

  const onPickFormat = (id) => {
    setFormat(id);
    if (data && data.format !== id) { setData(null); setStatus('idle'); }
  };

  const exportMarkdown = () => {
    if (!data) return;
    const md = visualizationToMarkdown(data.format, data.body, video);
    download(nameOf('md'), md, 'text/markdown');
    toast.push('Exported as Markdown', { type: 'success' });
  };

  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(data.body, null, 2));
      toast.push('JSON copied', { type: 'success' });
    } catch { toast.push('Copy failed', { type: 'error' }); }
  };

  const active = FORMATS.find(f => f.id === format);

  return (
    <div className="animate-in">
      <div className="text-xs uppercase tracking-wider mb-3" style={{ color: 'var(--text-3)' }}>
        Visual format
      </div>
      <div className="flex flex-wrap gap-2 mb-3">
        {FORMATS.map(f => (
          <button
            key={f.id}
            onClick={() => onPickFormat(f.id)}
            className="chip chip-clickable"
            style={format === f.id ? {
              background: 'var(--accent-soft)',
              color: 'var(--accent-bright)',
              borderColor: 'var(--accent-deep)',
            } : {}}
          >
            <Icon name={f.icon} size={11} /> {f.label}
          </button>
        ))}
      </div>
      <div className="text-xs mb-4" style={{ color: 'var(--text-2)' }}>{active?.blurb}</div>

      <div className="flex items-center gap-2 mb-5 flex-wrap">
        {status !== 'loading' && (!data || data.format !== format) && (
          <button onClick={() => run()} className="btn-primary" disabled={!hasTranscript}>
            <Icon name="sparkles" size={12} /> Generate {active?.label.toLowerCase()}
          </button>
        )}
        {status === 'loading' && (
          <span className="text-sm flex items-center gap-2 pulse-soft" style={{ color: 'var(--text-2)' }}>
            <span className="spinner" /> Generating {active?.label.toLowerCase()}… this may take 20-60s
          </span>
        )}
        {data && data.format === format && status === 'done' && (
          <>
            <button onClick={() => run()} className="btn-ghost text-xs">
              <Icon name="refresh" size={12} /> Regenerate
            </button>
            <button onClick={exportMarkdown} className="btn-ghost text-xs">
              <Icon name="download" size={12} /> Export Markdown
            </button>
            <button onClick={savePng} className="btn-ghost text-xs">
              <Icon name="download" size={12} /> Save as image
            </button>
            <button onClick={copyJson} className="btn-ghost text-xs">
              <Icon name="copy" size={12} /> Copy JSON
            </button>
            <button onClick={() => window.print()} className="btn-ghost text-xs">
              <Icon name="file" size={12} /> Print
            </button>
          </>
        )}
      </div>

      {!hasTranscript && (
        <div className="empty-state">
          <div className="display text-2xl"><span className="display-italic">No</span> transcript</div>
          <p>This video has no transcript text yet — visualizations need transcript content to work from.</p>
        </div>
      )}

      {status === 'error' && (
        <div className="card p-4 text-sm" style={{ borderColor: 'rgba(224, 123, 106, 0.4)', color: 'var(--danger)' }}>
          {error}
        </div>
      )}

      {data && data.format === format && status === 'done' && (
        <div ref={canvasRef} className={`animate-in viz-canvas ${arabic ? 'rtl-content' : ''}`}>
          {format === 'summary'      && <SummaryView data={data.body} onSeek={onSeek} />}
          {format === 'timeline'     && <TimelineView data={data.body} onSeek={onSeek} />}
          {format === 'tree'         && <TreeView data={data.body} arabic={arabic} />}
          {format === 'flashcards'   && <FlashcardsView data={data.body} onSeek={onSeek} />}
          {format === 'mindmap'      && <MindmapView data={data.body} arabic={arabic} />}
          {format === 'illustration' && <IllustrationView data={data.body} arabic={arabic} />}
          {format === 'workbook'     && <WorkbookView data={data.body} arabic={arabic} />}
          {format === 'guidebook'    && <GuidebookView data={data.body} arabic={arabic} />}
          {format === 'playbook'     && <PlaybookView data={data.body} arabic={arabic} />}
          {format === 'steps'        && <StepsView data={data.body} arabic={arabic} />}
        </div>
      )}
    </div>
  );
}

// ---------- SUMMARY ----------
function TimeChip({ time, onSeek }) {
  const s = parseTime(time);
  if (!time || s == null) return null;
  return <button className="ts-link" onClick={() => onSeek?.(s)}>{time}</button>;
}

function SummaryView({ data, onSeek }) {
  return (
    <div className="card p-6 space-y-4">
      <div className="display text-3xl">{data.title}</div>
      {data.tldr && <p className="text-base" style={{ color: 'var(--text-0)', lineHeight: 1.7 }}>{data.tldr}</p>}
      <ul className="space-y-2">
        {(data.key_points || []).map((k, i) => (
          <li key={i} className="flex gap-3 items-start text-sm" style={{ color: 'var(--text-1)' }}>
            <span className="num" style={{ color: 'var(--accent-bright)', minWidth: 18 }}>{i + 1}.</span>
            <span className="flex-1">{k.point}</span>
            <TimeChip time={k.time} onSeek={onSeek} />
          </li>
        ))}
      </ul>
      {(data.who_for || data.verdict) && (
        <div className="grid md:grid-cols-2 gap-3">
          {data.who_for && <div className="card p-3" style={{ background: 'var(--bg-2)' }}><div className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--text-3)' }}>Who it is for</div><div className="text-sm">{data.who_for}</div></div>}
          {data.verdict && <div className="card p-3" style={{ background: 'var(--bg-2)' }}><div className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--text-3)' }}>Verdict</div><div className="text-sm">{data.verdict}</div></div>}
        </div>
      )}
    </div>
  );
}

// ---------- TIMELINE ----------
function TimelineView({ data, onSeek }) {
  return (
    <div className="card p-6">
      <div className="display text-2xl mb-4">{data.title}</div>
      <div className="timeline">
        {(data.events || []).map((e, i) => (
          <div key={i} className="timeline-item">
            <div className="timeline-dot" />
            <div className="flex items-center gap-2 mb-1"><TimeChip time={e.time} onSeek={onSeek} /><span className="font-medium text-sm" style={{ color: 'var(--text-0)' }}>{e.title}</span></div>
            {e.detail && <div className="text-xs" style={{ color: 'var(--text-2)' }}>{e.detail}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- CONCEPT TREE (SVG) ----------
const TREE_COLORS = { amber: '#f5b97a', blue: '#7eb6d4', green: '#84cc8a', purple: '#b08ad4', pink: '#c68aaa', cyan: '#7ed4c8' };

function layoutTree(root) {
  // Tidy layout: leaves get consecutive rows; parents sit at the middle of their children.
  let row = 0;
  const nodes = [], links = [];
  const walk = (n, depth, color, parent) => {
    const kids = n.children || [];
    const me = { label: n.label, depth, color };
    nodes.push(me);
    if (parent) links.push([parent, me]);
    if (!kids.length) { me.row = row++; }
    else {
      const placed = kids.map(k => walk(k, depth + 1, color, me));
      me.row = (placed[0].row + placed[placed.length - 1].row) / 2;
    }
    return me;
  };
  const rootNode = { label: root.title, depth: 0, color: '#f5ede1' };
  nodes.push(rootNode);
  const tops = (root.branches || []).map(b => walk(b, 1, TREE_COLORS[b.color] || TREE_COLORS.amber, rootNode));
  rootNode.row = tops.length ? (tops[0].row + tops[tops.length - 1].row) / 2 : 0;
  return { nodes, links, rows: Math.max(1, row) };
}

function TreeView({ data, arabic }) {
  const { nodes, links, rows } = layoutTree(data);
  const colW = 230, rowH = 34, padX = 20, padY = 24;
  const maxDepth = Math.max(...nodes.map(n => n.depth));
  const W = padX * 2 + (maxDepth + 1) * colW, H = padY * 2 + rows * rowH;
  const x = (n) => arabic ? W - padX - n.depth * colW - 180 : padX + n.depth * colW;
  const y = (n) => padY + n.row * rowH + rowH / 2;
  return (
    <div className="card p-4 overflow-x-auto">
      {data.subtitle && <div className="text-xs mb-2" style={{ color: 'var(--text-2)' }}>{data.subtitle}</div>}
      <svg width={W} height={H} style={{ display: 'block', minWidth: W }} direction={arabic ? 'rtl' : 'ltr'}>
        {links.map(([a, b], i) => {
          const x1 = arabic ? x(a) : x(a) + 180, x2 = arabic ? x(b) + 180 : x(b);
          const mx = (x1 + x2) / 2;
          return <path key={i} d={`M${x1},${y(a)} C${mx},${y(a)} ${mx},${y(b)} ${x2},${y(b)}`} fill="none" stroke={b.color} strokeOpacity="0.55" strokeWidth={b.depth === 1 ? 2.2 : 1.4} />;
        })}
        {nodes.map((n, i) => (
          <g key={i} transform={`translate(${x(n)},${y(n) - 13})`}>
            <rect width="180" height="26" rx="13" fill={n.depth === 0 ? '#322a24' : '#1c1815'} stroke={n.color} strokeOpacity={n.depth <= 1 ? 0.9 : 0.4} />
            <text x="90" y="17" textAnchor="middle" fontSize={n.depth <= 1 ? 12.5 : 11.5} fill={n.depth <= 1 ? n.color : '#c9bfb0'}
                  fontWeight={n.depth <= 1 ? 600 : 400} fontFamily="Geist, system-ui, sans-serif">
              {(n.label || '').length > 28 ? n.label.slice(0, 27) + '…' : n.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

// ---------- FLASHCARDS ----------
function FlashcardsView({ data, onSeek }) {
  const [flipped, setFlipped] = useState({});
  return (
    <div>
      <div className="display text-2xl mb-3">{data.title}</div>
      <div className="grid md:grid-cols-2 gap-3">
        {(data.cards || []).map((c, i) => (
          <div key={i} className={`flashcard card p-5 ${flipped[i] ? 'flipped' : ''}`} onClick={() => setFlipped(f => ({ ...f, [i]: !f[i] }))}>
            <div className="text-xs uppercase tracking-wider mb-2" style={{ color: 'var(--text-3)' }}>{flipped[i] ? 'Answer' : `Card ${i + 1}`}</div>
            <div className="text-sm" style={{ color: flipped[i] ? 'var(--accent-bright)' : 'var(--text-0)', lineHeight: 1.6 }}>{flipped[i] ? c.a : c.q}</div>
            {flipped[i] && c.time && <div className="mt-2" onClick={e => e.stopPropagation()}><TimeChip time={c.time} onSeek={onSeek} /></div>}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- MINDMAP ----------
function MindmapView({ data }) {
  return (
    <div className="mindmap-root">
      <div className="mindmap-center">
        <div className="display text-2xl">{data.title}</div>
        {data.subtitle && <div className="text-xs mt-1" style={{ color: 'var(--text-2)' }}>{data.subtitle}</div>}
      </div>
      <div className="mindmap-branches">
        {(data.branches || []).map((b, i) => (
          <MindmapBranch key={i} branch={b} />
        ))}
      </div>
    </div>
  );
}

function MindmapBranch({ branch }) {
  const c = swatch(branch.color);
  return (
    <div className="mindmap-branch" style={{ background: c.bg, borderColor: c.bd }}>
      <div className="mindmap-branch-label" style={{ color: c.fg }}>{branch.label}</div>
      {branch.children && branch.children.length > 0 && (
        <ul className="mindmap-children">
          {branch.children.map((ch, i) => <MindmapNode key={i} node={ch} />)}
        </ul>
      )}
    </div>
  );
}

function MindmapNode({ node }) {
  return (
    <li>
      <span>{node.label}</span>
      {node.children && node.children.length > 0 && (
        <ul className="mindmap-children">
          {node.children.map((c, i) => <MindmapNode key={i} node={c} />)}
        </ul>
      )}
    </li>
  );
}

// ---------- ILLUSTRATION ----------
function IllustrationView({ data }) {
  return (
    <div>
      <div className="mb-6 text-center">
        <div className="display text-4xl mb-1">{data.title}</div>
        {data.subtitle && <div className="text-sm" style={{ color: 'var(--text-2)' }}>{data.subtitle}</div>}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {(data.sections || []).map((s, i) => {
          const c = swatch(s.color);
          return (
            <div key={i} className="card p-5 card-hover" style={{ background: c.bg, borderColor: c.bd }}>
              {s.emoji && <div className="text-4xl mb-3">{s.emoji}</div>}
              <div className="display text-lg mb-2" style={{ color: c.fg }}>{s.heading}</div>
              <div className="text-sm" style={{ color: 'var(--text-1)', lineHeight: 1.55 }}>{s.body}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- WORKBOOK ----------
function WorkbookView({ data }) {
  return (
    <div>
      <div className="mb-5">
        <div className="display text-3xl mb-1">{data.title}</div>
        {data.intro && <div className="text-sm" style={{ color: 'var(--text-2)' }}>{data.intro}</div>}
      </div>
      <div className="space-y-5">
        {(data.modules || []).map((m, i) => (
          <div key={i} className="card p-5">
            <div className="flex items-baseline gap-3 mb-2">
              <span className="num text-xs px-2 py-1 rounded" style={{ background: 'var(--bg-2)', color: 'var(--accent-bright)' }}>
                MODULE {i + 1}
              </span>
              <div className="display text-xl">{m.title}</div>
            </div>
            <div className="text-sm mb-3" style={{ color: 'var(--text-1)', lineHeight: 1.6 }}>{m.lesson}</div>
            {m.key_terms?.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-4">
                {m.key_terms.map((t, j) => <span key={j} className="chip chip-accent">{t}</span>)}
              </div>
            )}
            {m.exercises?.length > 0 && (
              <div className="space-y-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
                <div className="text-xs uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>Exercises</div>
                {m.exercises.map((e, j) => <Exercise key={j} ex={e} n={j + 1} />)}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Exercise({ ex, n }) {
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState('');
  const typeColor = ex.type === 'quiz' ? 'var(--purple)' : ex.type === 'fill_blank' ? 'var(--info)' : 'var(--accent-bright)';
  return (
    <div className="p-3 rounded" style={{ background: 'var(--bg-1)', border: '1px solid var(--border)' }}>
      <div className="flex items-start gap-3 mb-2">
        <span className="num text-xs" style={{ color: typeColor, minWidth: 28 }}>Q{n}</span>
        <div className="flex-1">
          <div className="text-xs uppercase tracking-wider mb-1" style={{ color: typeColor }}>{ex.type?.replace('_', ' ')}</div>
          <div className="text-sm" style={{ color: 'var(--text-0)' }}>{ex.prompt}</div>
        </div>
      </div>
      <textarea
        className="input-base text-sm"
        placeholder="Write your answer here…"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        style={{ minHeight: 60 }}
      />
      {(ex.hint || ex.answer) && (
        <div className="mt-2">
          <button className="text-xs" onClick={() => setOpen(o => !o)} style={{ color: 'var(--text-2)' }}>
            {open ? '▼' : '▶'} {ex.answer ? 'Reveal answer' : 'Show hint'}
          </button>
          {open && (
            <div className="text-xs mt-1 p-2 rounded" style={{ background: 'var(--bg-2)', color: 'var(--text-1)' }}>
              {ex.answer || ex.hint}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- GUIDEBOOK ----------
function GuidebookView({ data }) {
  return (
    <div>
      <div className="mb-6 pb-4" style={{ borderBottom: '1px solid var(--border)' }}>
        <div className="display text-4xl mb-1">{data.title}</div>
        {data.subtitle && <div className="display-italic text-lg" style={{ color: 'var(--text-2)' }}>{data.subtitle}</div>}
      </div>
      <div className="space-y-6">
        {(data.chapters || []).map((c, i) => (
          <div key={i} className="card p-6">
            <div className="flex items-baseline gap-3 mb-3">
              <span className="num text-xs px-2 py-1 rounded" style={{ background: 'var(--bg-2)', color: 'var(--accent-bright)' }}>
                CH {String(i + 1).padStart(2, '0')}
              </span>
              <div className="display text-2xl">{c.title}</div>
            </div>
            {c.intro && <div className="text-sm mb-4" style={{ color: 'var(--text-1)', lineHeight: 1.7 }}>{c.intro}</div>}
            {c.key_points?.length > 0 && (
              <ul className="mb-4 space-y-1.5">
                {c.key_points.map((p, j) => (
                  <li key={j} className="text-sm flex gap-2" style={{ color: 'var(--text-1)' }}>
                    <span style={{ color: 'var(--accent)' }}>•</span><span>{p}</span>
                  </li>
                ))}
              </ul>
            )}
            {c.example && (
              <div className="p-3 mb-3 rounded text-sm display-italic"
                   style={{ background: 'var(--bg-2)', borderInlineStart: '3px solid var(--accent)', color: 'var(--text-1)' }}>
                {c.example}
              </div>
            )}
            {c.takeaway && (
              <div className="text-sm pt-3" style={{ borderTop: '1px solid var(--border)', color: 'var(--accent-bright)' }}>
                <span className="text-xs uppercase tracking-wider mr-2" style={{ color: 'var(--text-3)' }}>Takeaway:</span>
                {c.takeaway}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- PLAYBOOK ----------
function PlaybookView({ data }) {
  return (
    <div>
      <div className="mb-6">
        <div className="display text-3xl mb-1">{data.title}</div>
        {data.subtitle && <div className="text-sm" style={{ color: 'var(--text-2)' }}>{data.subtitle}</div>}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(data.plays || []).map((p, i) => (
          <div key={i} className="card p-5 card-hover">
            <div className="flex items-baseline gap-2 mb-3">
              <span className="num text-xl" style={{ color: 'var(--accent-deep)' }}>{String(i + 1).padStart(2, '0')}</span>
              <div className="display text-xl flex-1">{p.name}</div>
            </div>
            {p.when && (
              <div className="mb-3">
                <div className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--info)' }}>When</div>
                <div className="text-sm" style={{ color: 'var(--text-1)' }}>{p.when}</div>
              </div>
            )}
            {p.how?.length > 0 && (
              <div className="mb-3">
                <div className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--accent-bright)' }}>How</div>
                <ol className="text-sm space-y-1">
                  {p.how.map((step, j) => (
                    <li key={j} className="flex gap-2" style={{ color: 'var(--text-1)' }}>
                      <span className="num" style={{ color: 'var(--text-3)' }}>{j + 1}.</span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {p.outcome && (
              <div className="mb-3 p-2 rounded text-sm"
                   style={{ background: 'rgba(132, 204, 138, 0.08)', border: '1px solid rgba(132, 204, 138, 0.25)', color: 'var(--success)' }}>
                <span className="text-xs uppercase tracking-wider mr-2">Outcome:</span>{p.outcome}
              </div>
            )}
            {p.pitfalls?.length > 0 && (
              <div>
                <div className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--danger)' }}>Pitfalls</div>
                <ul className="text-sm space-y-1">
                  {p.pitfalls.map((pf, j) => (
                    <li key={j} className="flex gap-2" style={{ color: 'var(--text-1)' }}>
                      <span style={{ color: 'var(--danger)' }}>⚠</span><span>{pf}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- STEPS ----------
function StepsView({ data }) {
  return (
    <div>
      <div className="mb-6">
        <div className="display text-3xl mb-1">{data.title}</div>
        {data.goal && (
          <div className="text-sm mb-3" style={{ color: 'var(--text-2)' }}>
            <span className="text-xs uppercase tracking-wider mr-2" style={{ color: 'var(--text-3)' }}>Goal:</span>{data.goal}
          </div>
        )}
        {data.prerequisites?.length > 0 && (
          <div className="card p-3 inline-block">
            <div className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--text-3)' }}>Prerequisites</div>
            <ul className="text-sm">
              {data.prerequisites.map((p, i) => (
                <li key={i} style={{ color: 'var(--text-1)' }}>· {p}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="step-timeline">
        {(data.steps || []).map((s, i) => (
          <div key={i} className="step-node">
            <div className="step-bullet num">{i + 1}</div>
            <div className="step-body card p-4">
              <div className="display text-lg mb-2" style={{ color: 'var(--text-0)' }}>{s.title}</div>
              {s.what && <div className="text-sm mb-2" style={{ color: 'var(--text-1)', lineHeight: 1.6 }}>{s.what}</div>}
              {s.why && (
                <div className="text-xs" style={{ color: 'var(--text-2)' }}>
                  <span className="uppercase tracking-wider mr-2" style={{ color: 'var(--text-3)' }}>Why:</span>{s.why}
                </div>
              )}
              {s.tip && (
                <div className="mt-3 p-2 rounded text-xs"
                     style={{ background: 'var(--accent-soft)', borderInlineStart: '2px solid var(--accent)', color: 'var(--accent-bright)' }}>
                  <span className="uppercase tracking-wider mr-1">Tip:</span>{s.tip}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
