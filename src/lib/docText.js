// The words of a Word file or an EPUB book, read on the device (same rules as engine/sources.py). No library.
const u16 = (d, o) => d.getUint16(o, true), u32 = (d, o) => d.getUint32(o, true);

/** name -> () => Promise<Uint8Array> for every file in a zip */
async function unzip(blob) {
  const buf = await blob.arrayBuffer(), d = new DataView(buf), out = new Map();
  let e = buf.byteLength - 22;
  while (e >= 0 && u32(d, e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('This file is damaged: it could not be opened.');
  let p = u32(d, e + 16);
  for (let i = u16(d, e + 10); i > 0 && u32(d, p) === 0x02014b50; i--) {
    const how = u16(d, p + 10), size = u32(d, p + 20), nl = u16(d, p + 28), at = u32(d, p + 42);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nl));
    out.set(name, async () => {
      const from = at + 30 + u16(d, at + 26) + u16(d, at + 28), raw = new Uint8Array(buf, from, size);
      if (how === 0) return raw;
      return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    });
    p += 46 + nl + u16(d, p + 30) + u16(d, p + 32);
  }
  return out;
}
const text = async (z, name) => { const f = z.get(name); return f ? new TextDecoder().decode(await f()) : ''; };
const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');

export async function docxText(blob) {
  const z = await unzip(blob), s = await text(z, 'word/document.xml');
  if (!s) throw new Error('This is not a Word file (.docx).');
  return [...xml(s).getElementsByTagName('w:p')].map(p => [...p.getElementsByTagName('*')]
    .map(n => (n.nodeName === 'w:t' ? n.textContent : ['w:tab', 'w:br'].includes(n.nodeName) && n.parentNode.nodeName === 'w:r' ? ' ' : '')).join('')).filter(t => t.trim()).join('\n\n');
}

/** -> {title, text} */
export async function epubText(blob) {
  const z = await unzip(blob);
  const path = xml(await text(z, 'META-INF/container.xml')).getElementsByTagName('rootfile')[0]?.getAttribute('full-path');
  if (!path) throw new Error('This is not an EPUB book.');
  const opf = xml(await text(z, path)), base = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const tag = (n) => [...opf.getElementsByTagName(n), ...opf.getElementsByTagName(`opf:${n}`)];
  const files = new Map(tag('item').map(i => [i.getAttribute('id'), i.getAttribute('href')]));
  const parts = [];
  for (const r of tag('itemref')) {
    const href = files.get(r.getAttribute('idref')); if (!href) continue;
    const html = await text(z, new URL(decodeURIComponent(href), `http://x/${base}`).pathname.slice(1).split('/').map(decodeURIComponent).join('/')); if (!html) continue;
    const blocks = [...new DOMParser().parseFromString(html, 'text/html').body.querySelectorAll('h1,h2,h3,h4,p,li,blockquote')];
    parts.push(blocks.filter(b => !b.querySelector('p,li,h1,h2,h3,h4,blockquote')).map(b => b.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n'));
  }
  return { title: (opf.getElementsByTagName('dc:title')[0]?.textContent || '').trim(), text: parts.filter(Boolean).join('\n\n') };
}
