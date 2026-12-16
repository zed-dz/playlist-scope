import io
import zipfile

import sources


def test_paragraphs_split_long_text_at_sentences():
    text = ("هذه جملة أولى. " * 80).strip()
    paras = sources.paragraphs(text, max_len=300)
    assert len(paras) > 1 and all(len(p) <= 300 for p in paras)


def test_pdf_lines_join_into_paragraphs():
    text = "\n".join(["This is a long printed line that keeps going on and on"] * 3 + ["and it ends here."] +
                     ["Second paragraph starts here and goes on for a while longer", "then it ends."] * 12)
    paras = sources.paragraphs(text)
    assert paras[0].endswith("ends here.")


def test_split_parts_keeps_order_and_size():
    paras = [f"p{i} " + "x" * 1000 for i in range(100)]
    parts = sources.split_parts(paras)
    assert len(parts) >= 3 and parts[0][0].startswith("p0") and sum(len(p) for p in parts) == 100


def test_epub_text_reads_spine_in_order():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="OEBPS/c.opf"/></rootfiles></container>')
        z.writestr("OEBPS/c.opf", '<package><metadata><dc:title>كتاب</dc:title></metadata><manifest>'
                   '<item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest>'
                   '<spine><itemref idref="b"/><itemref idref="a"/></spine></package>')
        z.writestr("OEBPS/a.xhtml", "<html><body><p>الثاني</p></body></html>")
        z.writestr("OEBPS/b.xhtml", "<html><body><h1>الأول</h1><p>نص</p></body></html>")
    title, text = sources.epub_text(buf.getvalue())
    assert title == "كتاب" and text.index("الأول") < text.index("الثاني")


def test_html_text_drops_menus():
    html = ("<html><head><title>T</title></head><body><nav>Home About</nav><article><h1>Heading</h1>"
            + "<p>" + "Real content sentence. " * 60 + "</p></article><footer>copyright</footer></body></html>")
    title, text = sources.html_text(html)
    assert "Real content" in text and "copyright" not in text


def test_is_arabic():
    assert sources.is_arabic("بسم الله الرحمن الرحيم and a few words")
    assert not sources.is_arabic("Hello world, this is English")


def test_arabic_garbled_detects_visual_order_pdf_text():
    bad = ("املياه ابب " + "تعاىل لقوله النجس، ويزيل احلدث يرفع الذي وهو خلقته، على الباقي هو الطهور املاء " * 3
           + "قال اهلل تعاىل في كتابه احلكيم اجلنة " * 2)
    good = "باب المياه الماء الطهور هو الباقي على خلقته وهو الذي يرفع الحدث ويزيل النجس لقوله تعالى " * 3
    assert sources.arabic_garbled(bad)
    assert not sources.arabic_garbled(good)


def test_clean_title_drops_site_name():
    assert sources.clean_title("الطهارة في الإسلام: أهميتها وأقسامها | الموسوعة الفقهية") == "الطهارة في الإسلام: أهميتها وأقسامها"
    assert sources.clean_title("Home | Site") == "Home | Site"
