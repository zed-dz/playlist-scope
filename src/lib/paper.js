// A page made ready for the phone's own PDF printer.
// Older Android browser parts lay every page out as wide as the first one: with a full-size cover and
// @page margins the guidebook lost its right edge. So the margins, the line at the top and the page
// numbers are part of the page here, and @page has no margin at all. The app fills <!--PAGES n--> with
// the numbers (from page n on), after it knows how many pages there are.
const RULE = /@page[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g;
const COVER = /^\s*<section class="cover">[\s\S]*?<\/section>/;

export function forPaper(html) {
  const at = html.search(/<body[^>]*>/), end = html.lastIndexOf('</body>');
  if (at < 0 || end < 0) return html;
  const open = html.slice(at).match(/^<body[^>]*>/)[0];
  const line = (side) => (html.match(new RegExp(`@top-${side}\\{content:"([^"]*)"`)) || [])[1] || '';
  const right = line('right'), left = line('left');
  const cover = (html.slice(at + open.length, end).match(COVER) || [''])[0];
  const rest = html.slice(at + open.length + cover.length, end);
  const css = `<style>@page{size:A4;margin:0}html{margin:0!important;padding:0!important}body{margin:0!important;padding:0!important;max-width:none!important;position:relative}
.cover{height:296mm!important;overflow:hidden}
.ppr{width:100%;border-collapse:collapse;border:0;margin:0;table-layout:fixed}.ppr>*>tr>td{padding:0 18mm;border:0;background:none;vertical-align:top;text-align:inherit}
.ppr>thead{display:table-header-group}.ppr>tfoot{display:table-footer-group}.ppr>tbody>tr{break-inside:auto}
.ppr>tbody>tr>td>.pg:first-child{page-break-before:auto;break-before:auto}
.ppr-h{height:22mm;box-sizing:border-box;padding-top:10mm}.ppr-h div{display:flex;justify-content:space-between;font:8.5pt/1.6 Alexandria,sans-serif;color:#2E5446;border-bottom:.6pt solid #A8844A;padding-bottom:1.5mm}.ppr-h span+span{color:#A8844A}
.ppr-f{height:20mm}.ppr-n{position:absolute;left:0;right:0;text-align:center;font:9pt/1 Alexandria,sans-serif;color:#2E5446}</style>`;
  const head = `<div class="ppr-h">${right || left ? `<div><span>${right}</span><span>${left}</span></div>` : ''}</div>`;
  return html.slice(0, at).replace(RULE, '').replace(/<\/head>/, () => `${css}</head>`) + open + cover
    + `<table class="ppr"><thead><tr><td>${head}</td></tr></thead><tfoot><tr><td><div class="ppr-f"></div></td></tr></tfoot><tbody><tr><td>${rest}</td></tr></tbody></table><!--PAGES ${cover ? 2 : 1}-->` + html.slice(end);
}
