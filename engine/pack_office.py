"""Lesson pack files: PDF (headless Chrome), Word twin, page checks, contact sheet.

* HTML -> PDF with Playwright (the PC's Chrome or Edge; Playwright's own Chromium
  as a fallback), like reference-pdf.py.
* Word twin: one page picture per PDF page (170 dpi JPEG, A4, zero margins) with
  python-docx, so Word shows exactly the PDF.
* Page count check: the PDF is counted with PyMuPDF; the Word file is counted by
  Word itself (COM, installed on this PC). The brief names LibreOffice + pdfinfo;
  neither is installed here, Word is the same check done by the program people
  will open the file in. Without Word the count falls back to the file's own
  page sections (one picture per section).
* Visual check: thumbnails on a contact sheet, plus flags for overflow, a verse
  box alone at the bottom of a page, and a heading alone at the bottom.
"""
from __future__ import annotations

import io
import re
from pathlib import Path


def _browser(pw):
    for kw in ({"channel": "chrome"}, {"channel": "msedge"}, {}):
        try:
            return pw.chromium.launch(**kw)
        except Exception:  # noqa: BLE001 - try the next browser
            continue
    raise RuntimeError("No Chrome, Edge or Chromium could be started to make the PDF.")


def guide_pdf(html_file: Path, pdf_file: Path) -> dict:
    """Print the guide; also report boxes wider than the page (overflow)."""
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b = _browser(pw)
        pg = b.new_page()
        pg.goto(html_file.as_uri())
        pg.wait_for_timeout(1500)
        pg.evaluate("document.fonts.ready")
        over = pg.evaluate("""() => {
          const W = document.body.clientWidth + 2, out = [];
          for (const el of document.querySelectorAll('.pg p, .pg table, .vb, .qb, .tch, .matn, .rq')) {
            const r = el.getBoundingClientRect();
            if (el.scrollWidth > el.clientWidth + 2 || r.right > W || r.left < -2)
              out.push((el.className || el.tagName) + ': ' + (el.textContent || '').trim().slice(0, 60));
          }
          return out.slice(0, 20);
        }""")
        pg.pdf(path=str(pdf_file), prefer_css_page_size=True, print_background=True)
        b.close()
    return {"overflow": over}


def deck_pdf(html_file: Path, pdf_file: Path) -> dict:
    """One slide per page (1920x1080). Slides whose content runs past the footer are
    retried with smaller type; any still too full are reported."""
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b = _browser(pw)
        pg = b.new_page(viewport={"width": 1920, "height": 1080})
        pg.goto(html_file.as_uri() + "?print")
        pg.wait_for_timeout(1200)
        pg.evaluate("document.fonts.ready")
        check = """() => [...document.querySelectorAll('section')].map((s, i) => {
            const lim = s.getBoundingClientRect().top + 1080 - 140; let worst = 0;
            for (const el of s.querySelectorAll('.head,.cards,.card,.ayah,.had,.poem,.list,.lead,.chips,.note'))
              worst = Math.max(worst, el.getBoundingClientRect().bottom - lim);
            return worst > 2 ? i : -1 }).filter(i => i >= 0)"""
        full = pg.evaluate(check)
        if full:
            pg.evaluate("ids => ids.forEach(i => document.querySelectorAll('section')[i].classList.add('small'))", full)
            full = pg.evaluate(check)
        if full:  # shrink the poem further
            pg.evaluate("ids => ids.forEach(i => document.querySelectorAll('section')[i].querySelectorAll('.poem').forEach(p => p.classList.add('tight','tighter')))", full)
            full = pg.evaluate(check)
        for k in (0.92, 0.85, 0.78, 0.72):  # last step: scale the slide's content, never under 72%
            if not full:
                break
            pg.evaluate("""([ids, k]) => ids.forEach(i => [...document.querySelectorAll('section')[i].children]
                .filter(c => !c.matches('.frame, footer, .foot, .brand'))
                .forEach(c => { c.style.zoom = k; }))""", [full, k])
            full = pg.evaluate(check)
        # Still too full at 72%: drop the word chips (the glossary has those words),
        # then the lead line (the cards say the same). Never the ayat, hadith or verses.
        for extra in (".chips", ".lead"):
            if not full:
                break
            pg.evaluate("""([ids, sel]) => ids.forEach(i => document.querySelectorAll('section')[i]
                .querySelectorAll(sel).forEach(e => e.remove()))""", [full, extra])
            full = pg.evaluate(check)
        html_fixed = pg.content()
        pg.pdf(path=str(pdf_file), width="1920px", height="1080px", print_background=True,
               margin={"top": "0", "bottom": "0", "left": "0", "right": "0"})
        b.close()
    return {"too_full": [i + 1 for i in full], "html": html_fixed}


def pdf_pages(pdf_file: Path) -> int:
    import pymupdf
    with pymupdf.open(pdf_file) as d:
        return d.page_count


def word_twin(pdf_file: Path, docx_file: Path, dpi: int = 170) -> int:
    """One JPEG per PDF page, A4, zero margins. Returns the number of pages written."""
    import pymupdf
    from docx import Document
    from docx.enum.section import WD_SECTION
    from docx.shared import Mm, Pt
    doc = Document()
    with pymupdf.open(pdf_file) as d:
        n = d.page_count
        for i, page in enumerate(d):
            img = page.get_pixmap(dpi=dpi).tobytes("jpg", jpg_quality=88)
            sec = doc.sections[0] if i == 0 else doc.add_section(WD_SECTION.NEW_PAGE)
            sec.page_width, sec.page_height = Mm(210), Mm(297)
            for side in ("left_margin", "right_margin", "top_margin", "bottom_margin", "header_distance", "footer_distance"):
                setattr(sec, side, Mm(0))
            par = doc.paragraphs[0] if i == 0 and doc.paragraphs else doc.add_paragraph()
            pf = par.paragraph_format
            pf.space_before = pf.space_after = Pt(0)
            pf.line_spacing = 1.0
            # a hair under the page height, so Word never pushes the picture to a new page
            par.add_run().add_picture(io.BytesIO(img), width=Mm(210), height=Mm(296.3))
    doc.save(str(docx_file))
    return n


def word_pages(docx_file: Path) -> tuple[int | None, str]:
    """(pages, how it was counted)."""
    try:
        import pythoncom
        import win32com.client
        pythoncom.CoInitialize()
        word = win32com.client.DispatchEx("Word.Application")
        word.Visible = False
        word.DisplayAlerts = 0
        try:
            d = word.Documents.Open(str(docx_file), ReadOnly=True, AddToRecentFiles=False)
            d.Repaginate()
            n = int(d.ComputeStatistics(2))  # wdStatisticPages
            d.Close(False)
            return n, "Microsoft Word"
        finally:
            word.Quit()
    except Exception:  # noqa: BLE001 - no Word: count the sections in the file
        from docx import Document
        return len(Document(str(docx_file)).sections), "page sections in the file (Word not available)"


def _norm(s: str) -> str:
    import research
    return research.norm(s)


def visual_check(pdf_file: Path, sheet_file: Path, headings: list[str], verses: list[str]) -> dict:
    """Contact sheet + flags: a heading or a verse box as the last thing on a page."""
    import pymupdf
    from PIL import Image
    flags = []
    thumbs = []
    hs = [_norm(h) for h in headings if h and len(_norm(h)) > 3]
    vs = [_norm(v) for v in verses if v and len(_norm(v)) > 3]
    with pymupdf.open(pdf_file) as d:
        for i, page in enumerate(d):
            pix = page.get_pixmap(dpi=40)
            thumbs.append(Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGB"))
            if i == 0 or i == d.page_count - 1:
                continue
            h = page.rect.height
            blocks = [b for b in page.get_text("blocks") if b[3] < h - 50 and b[1] > 55 and b[4].strip()]
            if not blocks:
                continue
            last = max(blocks, key=lambda b: b[3])
            t = _norm(last[4])
            if last[3] > h * 0.72:
                if any(x and (x in t or t in x) for x in hs) and len(t) < 90:
                    flags.append(f"page {i + 1}: a heading is alone at the bottom («{last[4].strip()[:40]}»)")
                elif any(x and x in t for x in vs) and len(t) < 120:
                    flags.append(f"page {i + 1}: a verse box is alone at the bottom («{last[4].strip()[:40]}»)")
    if thumbs:
        w, hh = thumbs[0].size
        cols = 6
        rows = (len(thumbs) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * (w + 12) + 12, rows * (hh + 12) + 12), "#E4ECDF")
        for k, im in enumerate(thumbs):
            sheet.paste(im.resize((w, hh)), (12 + (k % cols) * (w + 12), 12 + (k // cols) * (hh + 12)))
        sheet.save(sheet_file, quality=85)
    return {"flags": flags, "pages": len(thumbs)}


def safe_name(title: str) -> str:
    t = re.sub(r"[\\/:*?\"<>|\n\r\t]+", " ", title or "درس").strip()
    return re.sub(r"\s+", "-", t)[:80] or "درس"
