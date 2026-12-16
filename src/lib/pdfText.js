// Read a PDF on the phone (works offline). Text PDFs give their text directly.
// Scanned PDFs, and Arabic PDFs whose text layer is scrambled (common with
// Chrome-made PDFs: «املاء» for «الماء»), are turned into page pictures for OCR.

const BROKEN_AR = /(امل|احل|اجل|اخل|اإل|اهلل|لل\s)/g;

export function arabicGarbled(text) {
  const ar = (text.match(/[؀-ۿ]/g) || []).length;
  if (ar < 200) return false;
  const words = text.split(/\s+/).filter(w => /[؀-ۿ]/.test(w)).length || 1;
  return (text.match(BROKEN_AR) || []).length / words > 0.04;
}

async function pdfjs() {
  const lib = await import('pdfjs-dist');
  if (!lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
  }
  return lib;
}

// -> { text, pages, needsOcr, doc }
export async function readPdf(blob) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  const parts = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let line = '', out = [], lastY = null;
    for (const it of tc.items) {
      const y = it.transform ? Math.round(it.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) { out.push(line.trim()); line = ''; }
      line += (it.str || '') + (it.hasEOL ? '\n' : ' ');
      lastY = y;
    }
    if (line.trim()) out.push(line.trim());
    parts.push(out.join('\n'));
    page.cleanup();
  }
  const text = parts.join('\n\n').replace(/[ \t]+/g, ' ').trim();
  const thin = text.replace(/\s/g, '').length < doc.numPages * 80;
  return { text, pages: doc.numPages, needsOcr: thin || arabicGarbled(text), doc };
}

// Render page i (1-based) to a JPEG Blob for OCR.
export async function pageImage(doc, i, scale = 2) {
  const page = await doc.getPage(i);
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  page.cleanup();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  c.width = c.height = 0;
  return blob;
}
