// Polish and translate transcript lines without the PC: the cloud AI, with the same rules as engine/server.py.
import { callClaude, parseJsonLoose } from './api.js';

const POLISH = 'You fix speech-to-text transcripts. You get numbered lines. Fix ONLY clear recognition mistakes, spelling, punctuation, casing and wrongly split words. Never translate, never summarize, never add or drop content, never merge or split lines. Keep the language and script of each line exactly as spoken (Arabic stays Arabic, French stays French, mixed lines stay mixed). Return ONLY a JSON array of strings, one per input line, same order and same count.';
const NAMES = { ar: 'Arabic (Modern Standard Arabic)', en: 'English', fr: 'French', es: 'Spanish', de: 'German', pt: 'Portuguese' };
const ask = async (task, system, lines, title, maxTokens) => {
  const prompt = `${title ? `Video title: ${title}\n` : ''}Lines:\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`;
  const out = parseJsonLoose(await callClaude({ task, system, prompt, maxTokens }), 'array');
  return Array.isArray(out) && out.length === lines.length ? out.map(x => String(x ?? '').trim()) : null;
};
/** The original line stays wherever the answer cannot be trusted. */
export async function polishLines(lines, title) {
  let out = null; try { out = await ask('polish', POLISH, lines, title, 6000); } catch (e) { if (!/json|parse/i.test(e.message)) throw e; }
  const final = lines.map((l, i) => { const n = out?.[i], r = n ? n.length / Math.max(1, l.length) : 0; return r >= 0.6 && r <= 1.5 ? n : l; });
  return { lines: final, changed: final.filter((l, i) => l !== lines[i]).length };
}
export async function translateLines(lines, target, title) {
  const to = NAMES[target] || target || 'English';
  const sys = `You translate subtitle lines into ${to}. Translate each numbered line on its own, faithfully and naturally, keeping names, numbers and technical terms. Never merge, split, skip or add lines. Return ONLY a JSON array of strings: one translation per input line, same order, same count.`;
  for (let t = 0; t < 2; t++) { const out = await ask('translate', sys, lines, title, 8000).catch(e => { if (t || !/json|parse/i.test(e.message)) throw e; }); if (out) return { lines: out }; }
  throw new Error('The AI returned a different number of lines. Try again.');
}
