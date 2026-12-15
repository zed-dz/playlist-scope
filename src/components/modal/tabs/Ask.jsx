import { useEffect, useRef, useState } from 'react';
import Icon from '../../Icon.jsx';
import { renderMarkdown, handleTimestampClick } from '../../../lib/markdown.jsx';
import { langKey, isRTL } from '../../../lib/i18n.js';
import { callChat } from '../../../lib/api.js';
import { Storage } from '../../../lib/storage.js';
import { timestampedText, transcriptText } from '../../../lib/transcript.js';

// "Ask" — like YouTube's Ask (Gemini), but: it has the full transcript, cites
// exact moments you can click, remembers the conversation, and answers in the
// language you write in (Arabic, English, French…).

const QUICK = {
  en: [
    ['Summary', 'Summarize this video in 5 clear bullet points, each with its timestamp.'],
    ['Key moments', 'List the key moments of this video as a timeline: [time] — what happens and why it matters.'],
    ['Explain simply', 'Explain the main idea of this video as if I were 12 years old.'],
    ['Quiz me', 'Quiz me with 5 multiple-choice questions on this video. Put the answers (with timestamps) at the end.'],
    ['Action steps', 'What concrete steps does the video tell me to take? Numbered list with timestamps.'],
    ['Fact check', 'Which claims in this video are doubtful, one-sided or need a source? Be specific, cite timestamps.'],
    ['Cornell notes', 'Make Cornell notes of this video: a table with a Cue column (question) and a Notes column (answer with timestamp), then a 4-sentence summary.'],
    ['Outline', 'Give me a numbered outline of this video in the order it is taught, with the timestamp of each main section.'],
    ['Key terms', 'List the key terms used in this video. For each: a one-line definition as the video uses it, and the timestamp where it comes up.'],
    ['Other side', 'What would a well-informed critic say against the main points of this video? Give the strongest counter-arguments, each tied to the timestamp of the point it answers.'],
  ],
  ar: [
    ['ملخص', 'لخّص هذا الفيديو في 5 نقاط واضحة، مع الوقت لكل نقطة.'],
    ['أهم اللحظات', 'اذكر أهم لحظات الفيديو كخط زمني: [الوقت] — ماذا يحدث ولماذا هو مهم.'],
    ['اشرح ببساطة', 'اشرح الفكرة الرئيسية لهذا الفيديو كأنني طفل عمره 12 سنة.'],
    ['اختبرني', 'اختبرني بخمسة أسئلة اختيار من متعدد عن هذا الفيديو، وضع الأجوبة مع الأوقات في النهاية.'],
    ['خطوات عملية', 'ما الخطوات العملية التي يطلبها الفيديو؟ قائمة مرقمة مع الأوقات.'],
    ['ملاحظات كورنيل', 'اكتب ملاحظات كورنيل لهذا الفيديو: جدول فيه عمود للسؤال وعمود للجواب مع الوقت، ثم ملخص في أربع جمل.'],
    ['مخطط', 'أعطني مخططا مرقما لهذا الفيديو بترتيب عرضه، مع وقت كل قسم رئيسي.'],
    ['المصطلحات', 'اذكر المصطلحات المهمة في هذا الفيديو، مع تعريف قصير لكل مصطلح كما ورد، ووقت وروده.'],
  ],
  fr: [
    ['Résumé', 'Résume cette vidéo en 5 points clairs, chacun avec son horodatage.'],
    ['Moments clés', 'Liste les moments clés de la vidéo sous forme de chronologie : [temps] — ce qui se passe et pourquoi c\'est important.'],
    ['Explique simplement', 'Explique l\'idée principale de cette vidéo comme si j\'avais 12 ans.'],
    ['Quiz', 'Pose-moi 5 questions à choix multiples sur cette vidéo. Mets les réponses (avec horodatages) à la fin.'],
    ['Étapes', 'Quelles étapes concrètes la vidéo me demande-t-elle de suivre ? Liste numérotée avec horodatages.'],
    ['Notes Cornell', 'Fais des notes Cornell de cette vidéo : un tableau avec une colonne Indice (question) et une colonne Notes (réponse avec horodatage), puis un résumé en 4 phrases.'],
    ['Plan', 'Donne-moi un plan numéroté de la vidéo dans l\'ordre où elle est présentée, avec l\'horodatage de chaque section.'],
    ['Termes clés', 'Liste les termes clés de la vidéo, avec une définition courte comme la vidéo l\'emploie, et l\'horodatage.'],
  ],
};

const PLACEHOLDER = {
  en: 'Ask anything about this video…', ar: 'اسأل أي شيء عن هذا الفيديو…', fr: 'Pose une question sur cette vidéo…',
};

function systemPrompt(video, hasTimes) {
  return `You are an expert assistant who has watched this video closely and answers questions about it.

Video: "${video.title}" — ${video.uploader || 'unknown channel'}${video.duration_hms ? `, ${video.duration_hms}` : ''}

Rules:
- Base every answer on the transcript. If the transcript does not cover something, say so plainly, then (clearly marked) add general knowledge only if it helps.
${hasTimes ? '- Cite the moments you use as [m:ss] or [h:mm:ss], copied from the transcript line markers. Put a citation after each key point.\n' : ''}- Answer in the same language the user writes in (Arabic → clear Modern Standard Arabic, French → French with accents, English → English). Keep names, tools and URLs in their original form.
- Be direct and concrete. Use short paragraphs, bullet points and **bold** for key terms. No filler.`;
}

export default function AskTab({ video, transcriptObj, lang, onSeek }) {
  const uiLang = ['ar', 'fr'].includes(langKey(lang)) ? langKey(lang) : 'en';
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const endRef = useRef(null);
  const abortRef = useRef(null);
  const storeKey = `chat:${video.id}`;

  const segments = transcriptObj?.segments || [];
  const hasTimes = segments.length > 0;
  const context = hasTimes ? timestampedText(segments, 20, 150000) : transcriptText(transcriptObj).slice(0, 150000);

  useEffect(() => {
    let alive = true;
    Storage.get(storeKey).then(m => { if (alive && Array.isArray(m)) setMessages(m); });
    return () => { alive = false; abortRef.current?.abort(); };
  }, [storeKey]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages, loading]);

  const ask = async (q) => {
    const question = (q ?? input).trim();
    if (!question || loading) return;
    if (!context) { setError('This video has no transcript yet. Open the Transcript tab and transcribe it first.'); return; }
    setInput('');
    setError(null);
    const next = [...messages, { role: 'user', content: question }];
    setMessages(next);
    setLoading(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      // The transcript rides along with the first user turn only.
      const apiMessages = next.map((m, i) => i === 0
        ? { role: 'user', content: `TRANSCRIPT${hasTimes ? ' (each line starts with its [time])' : ''}:\n${context}\n\n---\nQUESTION: ${m.content}` }
        : { role: m.role, content: m.content });
      // Keep long chats within limits: first turn + the last 8 turns.
      const trimmed = apiMessages.length > 9 ? [apiMessages[0], ...apiMessages.slice(-8)] : apiMessages;
      if (trimmed[1]?.role === 'assistant') trimmed.splice(1, 1);
      const answer = await callChat({ system: systemPrompt(video, hasTimes), messages: trimmed, maxTokens: 2000, signal: ctrl.signal });
      const done = [...next, { role: 'assistant', content: answer }];
      setMessages(done);
      Storage.set(storeKey, done.slice(-30));
    } catch (e) {
      if (e.name !== 'AbortError') setError(e.message);
      setMessages(messages);
      setInput(question);
    }
    setLoading(false);
  };

  const clear = () => { setMessages([]); Storage.delete(storeKey); };

  return (
    <div className="animate-in flex flex-col" style={{ minHeight: 360 }}>
      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <div>
          <div className="display text-2xl"><span className="display-italic">Ask</span> this video</div>
          <div className="text-xs" style={{ color: 'var(--text-2)' }}>
            {hasTimes ? 'Answers cite moments — click a time to jump there.' : 'Answers come from the transcript.'} Write in any language.
          </div>
        </div>
        {messages.length > 0 && <button className="btn-ghost text-xs" onClick={clear}><Icon name="trash" size={12} /> New chat</button>}
      </div>

      <div className="flex flex-wrap gap-2 mb-3">
        {(QUICK[uiLang] || QUICK.en).map(([label, prompt]) => (
          <button key={label} className="chip chip-clickable" onClick={() => ask(prompt)} disabled={loading}>{label}</button>
        ))}
      </div>

      <div className="chat-log" onClick={handleTimestampClick(onSeek)}>
        {messages.length === 0 && !loading && (
          <div className="text-sm" style={{ color: 'var(--text-3)' }}>
            {uiLang === 'ar' ? 'ابدأ بسؤال، أو اختر أحد الأزرار أعلاه.' : uiLang === 'fr' ? 'Commence par une question, ou choisis un bouton ci-dessus.' : 'Start with a question, or pick a button above.'}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`chat-msg chat-${m.role} ${isRTL(/[؀-ۿ]/.test(m.content.slice(0, 200)) ? 'ar' : 'en') ? 'rtl-content' : ''}`}>
            {m.role === 'assistant' ? <div className="md">{renderMarkdown(m.content)}</div> : <div>{m.content}</div>}
            {m.role === 'assistant' && (
              <button className="chat-copy" title="Copy" onClick={() => navigator.clipboard.writeText(m.content)}><Icon name="copy" size={11} /></button>
            )}
          </div>
        ))}
        {loading && (
          <div className="chat-msg chat-assistant"><span className="spinner" /> <span className="text-sm pulse-soft" style={{ color: 'var(--text-2)' }}>Reading the transcript…</span></div>
        )}
        {error && <div className="chat-msg" style={{ color: 'var(--danger)' }}>{error}</div>}
        <div ref={endRef} />
      </div>

      <div className="flex gap-2 mt-3">
        <textarea value={input} onChange={e => setInput(e.target.value)} rows={2}
                  dir="auto"
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }}
                  placeholder={PLACEHOLDER[uiLang]} className="input-base flex-1" style={{ resize: 'vertical' }} />
        {loading
          ? <button className="btn-ghost" onClick={() => abortRef.current?.abort()}><Icon name="x" size={12} /> Stop</button>
          : <button className="btn-primary" disabled={!input.trim()} onClick={() => ask()}><Icon name="sparkles" size={12} /> Ask</button>}
      </div>
    </div>
  );
}
