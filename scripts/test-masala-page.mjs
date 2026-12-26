// node scripts/test-masala-page.mjs: where the page says the way ends. The count is code, so it is tested here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { masalaPage } = await import(`data:text/javascript;base64,${fs.readFileSync(new URL('../src/lib/masalaPage.js', import.meta.url)).toString('base64')}`);
const page = (sides, views = 2, extra = {}, o = {}) => {
  const quotes = {}, tarjih = sides.map((s, i) => { const id = `Q${i + 1}`; quotes[id] = { id, role: 'tarjih', side: s.length === 1 ? s[0] : 0, text: `اختياره ${i}`, scholar: `عالم ${i}`, scholar_id: i, book: 'كتاب', url: 'https://x', show: 'show' }; return { scholar: `عالم ${i}`, scholar_id: i, death: 700, sides: s, quotes: [id], early: true }; });
  return masalaPage({ title: 'مسألة', question: 'سؤال؟', views: Array.from({ length: views }, (_, i) => ({ n: i + 1, label: `قول ${i + 1}` })), quotes, tarjih, evidence: [], ahadith: [], ayat: [], asked: [], schools: {}, counts: {}, read: { passages: 9, books: 9, dropped: 0 }, checked_at: '', ...extra }, o);
};
const MOST = /الذي اختاره أكثر من وقفنا/, SPLIT = /لم يجتمع من وقفنا/, NONE = /لم نقف فيما قرأنا على ترجيح صريح/;
assert.match(page([[1], [1], [1], [1], [2]]), MOST);
assert.match(page([[1], [1], [1], [1], [2], [2], [2, 1]]), SPLIT);          // those who are under no one view count against it
assert.match(page([[1], [1], [1], [1], [], [], []]), SPLIT);
assert.match(page([[1], [2]]), /ترجيح قليل/);
assert.match(page([]), NONE);
assert.match(page([[1]], 1), /الذي وقفنا عليه/);
assert.match(page([[1]]), /data-new=/);                                      // made before the summary: one tap makes it again
const p = page([[1], [1], [1]], 2, { path: { soura: { t: 'شرح', q: ['Q1'] }, views: [], proofs: [{ side: 1, about: 'دليل', kind: 'aql', t: 'وجهه <b>', q: ['Q1'], reply: null }], weigh: [{ side: 1, t: 'سبب', q: ['Q2'] }], best: { 1: ['Q3'] } } });
assert.ok(!p.includes('data-new=') && p.includes('وجهه &lt;b&gt;') && p.includes('لماذا اختاروه؟'));
const order = ['id="soura"', 'id="agree"', 'id="views"', 'id="dalil"', 'id="end"', 'id="all-tarjih"'].map(x => p.indexOf(x));
assert.deepEqual(order, [...order].sort((a, b) => a - b));
assert.ok(order.every(x => x > 0));
// the PDF: every text once under its number, and every number leads to its text
const inPdf = (h) => new Set([...h.matchAll(/id="(t\d+)"/g)].map(x => x[1]));
const paper = page([[1], [1], [1]], 2, { path: { soura: { t: 'شرح', q: ['Q1'] }, views: [], proofs: [], weigh: [], best: {} } }, { print: true });
assert.ok(inPdf(paper).size >= 3 && !paper.includes('id="all-tarjih"'));
assert.ok([...paper.matchAll(/href="#(t\d+)"/g)].every(x => inPdf(paper).has(x[1])));
console.log('ok the page of a مسألة');
