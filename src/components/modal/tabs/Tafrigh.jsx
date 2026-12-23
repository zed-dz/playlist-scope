import { useEffect, useRef, useState } from 'react';
import Icon from '../../Icon.jsx';
import { Storage } from '../../../lib/storage.js';
import { isRTL, langKey } from '../../../lib/i18n.js';
import { fmtTime, download } from '../../../lib/transcript.js';
import { fileName } from '../../../lib/names.js';
import { buildTafrigh, tafrighToMarkdown, TAFRIGH_VERSION } from '../../../lib/tafrigh.js';

// تفريغ — one structured, word-for-word document: summary, key takeaways,
// contents, the full text in sections with highlights, terms and quotes.

const T = {
  ar: { make: 'أنشئ التفريغ', remake: 'أعد الإنشاء', summary: 'الملخص', takeaways: 'أهم الفوائد', contents: 'المحتويات', text: 'التفريغ الكامل', terms: 'مصطلحات', quotes: 'اقتباسات', actions: 'خطوات عملية', working: 'جارٍ العمل', verbatim: 'حرفي', copy: 'نسخ', print: 'طباعة / PDF', md: 'تنزيل', intro: 'يحوّل التفريغ النص إلى مستند مرتب: عناوين، فقرات، إبراز للأهم، ملخص وفوائد. النص يبقى حرفيًا.', stop: 'إيقاف', notext: 'لا يوجد نص بعد. افتح تبويب النص أولًا.' },
  fr: { make: 'Créer le tafrigh', remake: 'Recréer', summary: 'Résumé', takeaways: 'Points clés', contents: 'Sommaire', text: 'Texte intégral', terms: 'Termes clés', quotes: 'Citations', actions: 'À faire', working: 'En cours', verbatim: 'mot à mot', copy: 'Copier', print: 'Imprimer / PDF', md: 'Télécharger', intro: 'Le tafrigh transforme la transcription en document clair : titres, paragraphes, passages clés surlignés, résumé et points clés. Le texte reste mot à mot.', stop: 'Arrêter', notext: 'Pas encore de transcription. Ouvrez d’abord l’onglet Transcript.' },
  en: { make: 'Make the tafrigh', remake: 'Make again', summary: 'Summary', takeaways: 'Key takeaways', contents: 'Contents', text: 'Full text', terms: 'Key terms', quotes: 'Quotes', actions: 'Action points', working: 'Working', verbatim: 'word for word', copy: 'Copy', print: 'Print / PDF', md: 'Download', intro: 'Tafrigh turns the transcript into one clean document: headings, paragraphs, highlighted key lines, a summary and key takeaways. The text stays word for word.', stop: 'Stop', notext: 'No transcript yet. Open the Transcript tab first.' },
};

// **bold** and ==highlight== -> React nodes (no innerHTML).
function Rich({ text }) {
  const parts = String(text).split(/(\*\*[^*]+\*\*|==[^=]+==)/g).filter(Boolean);
  return parts.map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**')) return <strong key={i} className="tf-key">{p.slice(2, -2)}</strong>;
    if (p.startsWith('==') && p.endsWith('==')) return <mark key={i} className="tf-mark">{p.slice(2, -2)}</mark>;
    return <span key={i}>{p}</span>;
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const richHtml = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/==([^=]+)==/g, '<mark>$1</mark>');

function printDoc(doc, L, video, rtl) {
  const o = doc.overview || {};
  const html = `<!doctype html><html lang="${esc(doc.lang || 'en')}" dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${esc(fileName({ title: video.title }, 'tafrigh'))}</title>
<style>
body{font-family:${rtl ? "'Amiri','Traditional Arabic','Segoe UI',serif" : "Georgia,'Segoe UI',serif"};max-width:760px;margin:32px auto;padding:0 20px;color:#1d1d1f;line-height:${rtl ? 2.1 : 1.75};font-size:${rtl ? '18px' : '16px'}}
h1{font-size:1.7em;margin:0 0 4px}h2{font-size:1.2em;border-bottom:2px solid #d4a373;padding-bottom:4px;margin-top:2em}h3{font-size:1.05em;color:#7a5530;margin-top:1.6em}
.meta{color:#666;font-size:.85em}.box{background:#faf5ee;border-radius:8px;padding:12px 16px}
mark{background:#ffe6a8;padding:0 2px}strong{color:#5a3a14}.ts{color:#a67c4a;font-size:.75em;font-family:monospace}
blockquote{border-${rtl ? 'right' : 'left'}:3px solid #d4a373;margin:8px 0;padding:2px 12px;color:#333}
</style></head><body>
<h1>${esc(o.title || video.title)}</h1><div class="meta">${esc(video.uploader || '')} · ${esc(video.url || '')}</div>
${o.summary ? `<h2>${L.summary}</h2><div class="box">${esc(o.summary)}</div>` : ''}
${o.key_takeaways?.length ? `<h2>${L.takeaways}</h2><ol>${o.key_takeaways.map(t => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}
<h2>${L.contents}</h2><ol>${doc.sections.map(s => `<li>${esc(s.heading)}${s.start != null ? ` <span class="ts">${fmtTime(s.start)}</span>` : ''}</li>`).join('')}</ol>
<h2>${L.text}</h2>
${doc.sections.map(s => `<h3>${esc(s.heading)}${s.start != null ? ` <span class="ts">${fmtTime(s.start)}</span>` : ''}</h3>${s.paragraphs.map(p => `<p>${richHtml(p.text)}</p>`).join('')}`).join('')}
${o.key_terms?.length ? `<h2>${L.terms}</h2><ul>${o.key_terms.map(t => `<li><strong>${esc(t.term)}</strong>: ${esc(t.meaning)}</li>`).join('')}</ul>` : ''}
${o.quotes?.length ? `<h2>${L.quotes}</h2>${o.quotes.map(q => `<blockquote>${esc(q.text)}${q.time ? ` <span class="ts">${esc(q.time)}</span>` : ''}</blockquote>`).join('')}` : ''}
${o.action_points?.length ? `<h2>${L.actions}</h2><ul>${o.action_points.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
<script>window.onload=()=>setTimeout(()=>window.print(),300)</script></body></html>`;
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write(html); w.document.close();
  return true;
}

export default function TafrighTab({ video, transcriptObj, lang, onSeek, toast }) {
  const k = langKey(transcriptObj?.lang || lang);
  const L = T[k] || T.en;
  const rtl = isRTL(transcriptObj?.lang || lang);
  const storeKey = `tafrigh:${video.id}`;
  const [doc, setDoc] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const abortRef = useRef(null);
  const hasText = !!(transcriptObj?.segments?.length || transcriptObj?.text);

  useEffect(() => {
    let alive = true;
    Storage.get(storeKey).then(d => { if (alive && d?.version === TAFRIGH_VERSION) setDoc(d); });
    return () => { alive = false; abortRef.current?.abort(); };
  }, [storeKey]);

  const run = async () => {
    setBusy(true); setError(null); setProgress({ done: 0, total: 1 });
    const ac = new AbortController(); abortRef.current = ac;
    try {
      const d = await buildTafrigh({ transcriptObj, lang: transcriptObj?.lang || lang, title: video.title, onProgress: setProgress, signal: ac.signal });
      setDoc(d);
      Storage.set(storeKey, d);
    } catch (e) {
      if (!ac.signal.aborted) setError(e.message || String(e));
    } finally { setBusy(false); setProgress(null); abortRef.current = null; }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(tafrighToMarkdown(doc, video)); toast?.push('Copied', { type: 'success' }); } catch { toast?.push('Copy failed', { type: 'error' }); }
  };

  if (!hasText) return <div className="text-sm" style={{ color: 'var(--text-2)' }}>{L.notext}</div>;

  const o = doc?.overview;
  const pct = progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : 0;

  return (
    <div className={`tafrigh ${rtl ? 'rtl-content' : ''}`} dir={rtl ? 'rtl' : 'ltr'}>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        {!busy && <button className="btn-primary" onClick={run}><Icon name="sparkles" size={14} /> {doc ? L.remake : L.make}</button>}
        {busy && <button className="btn-ghost" onClick={() => abortRef.current?.abort()}><Icon name="x" size={14} /> {L.stop}</button>}
        {doc && !busy && <>
          <button className="btn-ghost" onClick={copy}><Icon name="copy" size={14} /> {L.copy}</button>
          <button className="btn-ghost" onClick={() => download(fileName({ title: video.title }, 'tafrigh', 'md'), tafrighToMarkdown(doc, video), 'text/markdown')}><Icon name="download" size={14} /> {L.md} .md</button>
          <button className="btn-ghost" onClick={() => { if (!printDoc(doc, L, video, rtl)) toast?.push('Allow pop-ups to print', { type: 'warn' }); }}><Icon name="file" size={14} /> {L.print}</button>
        </>}
      </div>

      {busy && <div className="mb-4">
        <div className="text-xs mb-1" style={{ color: 'var(--text-2)' }}>{L.working}… {pct}%</div>
        <div className="tf-bar"><div style={{ width: `${pct}%` }} /></div>
      </div>}
      {error && <div className="card p-3 mb-4 text-sm" style={{ color: 'var(--danger, #e57373)' }}>{error}</div>}
      {!doc && !busy && <p className="text-sm" style={{ color: 'var(--text-2)' }}>{L.intro}</p>}

      {doc && <article className="tf-doc">
        <h2 className="tf-title">{o?.title || video.title}</h2>
        <div className="tf-meta">
          <span className="chip" title={`${doc.verbatim?.fixed || 0} / ${doc.verbatim?.total || 0} paragraphs restored from the original text`}><Icon name="check" size={11} /> {L.verbatim}</span>
          <span>{doc.sections.length} · {fmtTime(doc.sections.at(-1)?.paragraphs.at(-1)?.start ?? 0)}</span>
        </div>

        {o?.summary && <section className="tf-card"><h3>{L.summary}</h3><p>{o.summary}</p></section>}

        {o?.key_takeaways?.length > 0 && <section className="tf-card">
          <h3>{L.takeaways}</h3>
          <ol className="tf-list">{o.key_takeaways.map((t, i) => <li key={i}>{t}</li>)}</ol>
        </section>}

        <section className="tf-card">
          <h3>{L.contents}</h3>
          <ol className="tf-toc">{doc.sections.map((s, i) => (
            <li key={i}>
              <a href={`#tf-s${i}`} onClick={(e) => { e.preventDefault(); document.getElementById(`tf-s${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>{s.heading}</a>
              {s.start != null && <button className="tf-ts" onClick={() => onSeek?.(s.start)}>{fmtTime(s.start)}</button>}
            </li>
          ))}</ol>
        </section>

        <h3 className="tf-section-label">{L.text}</h3>
        {doc.sections.map((s, i) => (
          <section key={i} id={`tf-s${i}`} className="tf-section">
            <h4>{s.heading}{s.start != null && <button className="tf-ts" onClick={() => onSeek?.(s.start)}>{fmtTime(s.start)}</button>}</h4>
            {s.paragraphs.map((p, j) => (
              <p key={j} className="tf-p">
                {p.start != null && <button className="tf-ts" onClick={() => onSeek?.(p.start)}>{fmtTime(p.start)}</button>}
                <Rich text={p.text} />
              </p>
            ))}
          </section>
        ))}

        {o?.key_terms?.length > 0 && <section className="tf-card">
          <h3>{L.terms}</h3>
          <dl className="tf-terms">{o.key_terms.map((t, i) => <div key={i}><dt>{t.term}</dt><dd>{t.meaning}</dd></div>)}</dl>
        </section>}

        {o?.quotes?.length > 0 && <section className="tf-card">
          <h3>{L.quotes}</h3>
          {o.quotes.map((q, i) => <blockquote key={i} className="tf-quote">{q.text}{q.time && <span className="tf-ts-static"> {q.time}</span>}</blockquote>)}
        </section>}

        {o?.action_points?.length > 0 && <section className="tf-card">
          <h3>{L.actions}</h3>
          <ul className="tf-list">{o.action_points.map((a, i) => <li key={i}>{a}</li>)}</ul>
        </section>}
      </article>}
    </div>
  );
}
