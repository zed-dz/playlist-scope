"""Any source -> text -> study notes.

One entry point for everything the owner wants to learn from:
  * a YouTube video, playlist or channel link
  * any other link: a web page (article, fatwa, blog), a PDF on the web, or a
    video/audio page that yt-dlp can read
  * a file: audio/video (Whisper), PDF, EPUB, Word, text, or pictures (book
    pages, handwritten notes, slides)

Each source becomes a transcript record in the same cache Whisper writes
(transcripts/<id>.json), so the study queue (study.py) treats every source the
same way. Long texts (a whole book) are cut into parts; each part gets its own
study document and the parts form a series.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import re
import threading
import time
import uuid
import zipfile
from pathlib import Path
from typing import Callable

import httpx

import llm
import study
from study import load_cached


def cache_path(video_id: str) -> Path:
    from transcribe import cache_path as cp  # loads yt-dlp; only on the PC
    return cp(video_id)

AUDIO_VIDEO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".webm", ".mp4", ".mkv",
                   ".mov", ".avi"}
TEXT_EXT = {".pdf", ".epub", ".txt", ".md", ".docx", ".html", ".htm"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}
PART_CHARS = 40_000          # one AI pass per part (about 25 printed pages)
MAX_PARTS = 40               # a 1000-page book is cut at 40 parts; the rest waits for "next parts"
MAX_OCR_PAGES = 60
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/131.0 Safari/537.36"}
YT_RE = re.compile(r"(youtube\.com|youtu\.be)/", re.I)


class SourceError(Exception):
    pass


# ------------------------------------------------------------ text helpers
def is_arabic(text: str) -> bool:
    letters = re.findall(r"[A-Za-z؀-ۿ]", text[:20000])
    return bool(letters) and sum(1 for c in letters if "؀" <= c <= "ۿ") / len(letters) > 0.4


def paragraphs(text: str, max_len: int = 700) -> list[str]:
    """Split text into readable paragraphs; very long ones are cut at sentence ends."""
    text = text.replace("\r", "")
    text = re.sub(r"[ \t ]+", " ", text)
    blocks = [b.strip() for b in re.split(r"\n\s*\n", text) if b.strip()]
    if len(blocks) <= 2 and text.count("\n") > 20:  # one line per paragraph (PDF text)
        blocks = _join_pdf_lines(text)
    out: list[str] = []
    for b in blocks:
        b = re.sub(r"\s*\n\s*", " ", b).strip()
        while len(b) > max_len:
            cut = max((m.end() for m in re.finditer(r"[.!?؟۔:;؛]\s", b[:max_len])), default=0)
            if cut < max_len // 3:
                cut = b.rfind(" ", 0, max_len) + 1 or max_len
            out.append(b[:cut].strip())
            b = b[cut:].strip()
        if b:
            out.append(b)
    return out


def _join_pdf_lines(text: str) -> list[str]:
    """PDF text has a line break at every printed line. A paragraph ends where a
    line ends with a sentence mark, or before a short heading-like line."""
    blocks, cur = [], []
    for line in (l.strip() for l in text.split("\n")):
        if not line:
            continue
        cur.append(line)
        if re.search(r"[.!?؟۔:]$", line) or len(line) < 40:
            blocks.append(" ".join(cur))
            cur = []
    if cur:
        blocks.append(" ".join(cur))
    return blocks


def _id(prefix: str, data: bytes | str) -> str:
    raw = data.encode("utf-8") if isinstance(data, str) else data
    return f"{prefix}-{hashlib.sha1(raw).hexdigest()[:12]}"


def save_text(vid: str, title: str, paras: list[str], source: str, link: str = "") -> None:
    segs = [{"start": None, "end": None, "text": p} for p in paras]
    rec = {"text": "\n\n".join(paras), "segments": segs, "lang": "ar" if is_arabic(" ".join(paras[:50])) else "en",
           "title": title, "source": source, "link": link, "kind": "text"}
    cache_path(vid).write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")


def split_parts(paras: list[str]) -> list[list[str]]:
    parts, cur, size = [], [], 0
    for p in paras:
        if cur and size + len(p) > PART_CHARS:
            parts.append(cur)
            cur, size = [], 0
        cur.append(p)
        size += len(p)
    if cur:
        parts.append(cur)
    return parts[:MAX_PARTS]


# ------------------------------------------------------------ extractors
def pdf_text(data: bytes) -> tuple[str, list[str]]:
    """Return (title, page texts). Scanned pages give empty strings."""
    import pymupdf
    doc = pymupdf.open(stream=data, filetype="pdf")
    title = (doc.metadata or {}).get("title") or ""
    pages = [p.get_text("text", sort=True) for p in doc]
    return title, pages


BROKEN_AR = re.compile(r"(?<![\w])(امل|احل|اجل|اخل|اإل|اهلل|لل\s)")


def arabic_garbled(text: str) -> bool:
    """Some PDF makers (Chrome, many web-to-PDF tools) store Arabic in visual
    order with ligature glyphs: the text comes out as «املاء» for «الماء»
    and «اهلل» for «الله». Such pages must be read from their picture."""
    words = re.findall(r"[؀-ۿ]+", text)
    if len(words) < 20:
        return False
    al = sum(1 for w in words if w.startswith("ال"))
    bad = len(BROKEN_AR.findall(text))
    return bad >= 3 and bad > 0.08 * max(1, al)


def pdf_page_images(data: bytes, pages: list[int]) -> list[bytes]:
    import pymupdf
    doc = pymupdf.open(stream=data, filetype="pdf")
    return [doc[i].get_pixmap(dpi=150).tobytes("png") for i in pages]


def epub_text(data: bytes) -> tuple[str, str]:
    from bs4 import BeautifulSoup
    z = zipfile.ZipFile(io.BytesIO(data))
    container = z.read("META-INF/container.xml").decode("utf-8", "replace")
    opf_path = re.search(r'full-path="([^"]+)"', container).group(1)
    opf = z.read(opf_path).decode("utf-8", "replace")
    base = opf_path.rsplit("/", 1)[0] + "/" if "/" in opf_path else ""
    title = (re.search(r"<dc:title[^>]*>(.*?)</dc:title>", opf, re.S) or [None, ""])[1]
    manifest = dict(re.findall(r'<item\b[^>]*\bid="([^"]+)"[^>]*\bhref="([^"]+)"', opf))
    manifest.update({i: h for h, i in re.findall(r'<item\b[^>]*\bhref="([^"]+)"[^>]*\bid="([^"]+)"', opf)})
    spine = re.findall(r'<itemref\b[^>]*\bidref="([^"]+)"', opf)
    chunks = []
    for idref in spine:
        href = manifest.get(idref)
        if not href:
            continue
        try:
            html = z.read(base + href).decode("utf-8", "replace")
        except KeyError:
            continue
        soup = BeautifulSoup(html, "html.parser")
        blocks = [el.get_text(" ", strip=True) for el in soup.find_all(["h1", "h2", "h3", "h4", "p", "li", "blockquote"])]
        chunks.append("\n\n".join(b for b in blocks if b))
    return re.sub(r"<[^>]+>", "", title).strip(), "\n\n".join(c for c in chunks if c)


def docx_text(data: bytes) -> str:
    import docx
    d = docx.Document(io.BytesIO(data))
    return "\n\n".join(p.text for p in d.paragraphs if p.text.strip())


def html_text(html: str, url: str = "") -> tuple[str, str]:
    import trafilatura
    text = trafilatura.extract(html, url=url or None, include_comments=False, include_tables=True,
                               favor_recall=True) or ""
    meta = trafilatura.extract_metadata(html)
    title = (meta.title if meta else "") or ""
    if not text:
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(html, "html.parser")
        for t in soup(["script", "style", "nav", "header", "footer", "aside"]):
            t.decompose()
        text = soup.get_text("\n\n", strip=True)
        title = title or (soup.title.get_text(strip=True) if soup.title else "")
    return clean_title(title), text


def clean_title(t: str) -> str:
    """«Article name | Site name» -> «Article name» (when the first part is a real title)."""
    t = re.sub(r"\s+", " ", t or "").strip()
    for sep in (" | ", " – ", " — ", " - ", " :: "):
        if sep in t:
            head = t.split(sep)[0].strip()
            if len(head) >= 8:
                return head
    return t


OCR_PROMPT = ("Copy ALL the text in this picture exactly, letter for letter, in reading order. "
              "Keep the original language and script. Keep Arabic harakat (diacritics) where they are printed. "
              "Keep Quran verses exactly as written. Keep headings on their own lines and a blank line between "
              "paragraphs. Do not translate, explain, summarize or add anything. If there is no text, answer "
              "with nothing.")


def ocr_image(data: bytes, mime: str = "image/png") -> str:
    req = {"messages": [{"role": "user", "content": [
        {"type": "image", "source": {"type": "base64", "media_type": mime, "data": base64.b64encode(data).decode()}},
        {"type": "text", "text": OCR_PROMPT}]}], "max_tokens": 4000, "temperature": 0, "task": "ocr"}
    res = llm.complete(req)
    return res["content"][0]["text"].strip()


def _mime(name: str) -> str:
    ext = Path(name).suffix.lower()
    return {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
            ".bmp": "image/bmp"}.get(ext, "image/png")


# ------------------------------------------------------------ jobs
class Sources:
    """Background jobs that turn a link or files into study notes."""

    def __init__(self, transcriber, downloads, upload_dir: Callable[[], Path]):
        self.tr = transcriber
        self.dl = downloads
        self.upload_dir = upload_dir
        self.jobs: dict[str, dict] = {}
        self.lock = threading.Lock()

    # ---- public
    def from_link(self, url: str, language: str = "auto") -> dict:
        url = url.strip()
        if not re.match(r"https?://", url, re.I):
            url = "https://" + url
        if re.search(r"(^|//)(t\.me|telegram\.me)/", url, re.I):
            return {"telegram": True, "url": url}
        return self._start("link", url, lambda job: self._link(job, url, language))

    def from_files(self, files: list[tuple[str, bytes]], title: str = "", language: str = "auto") -> dict:
        if not files:
            raise SourceError("no file")
        name = title or Path(files[0][0]).stem
        return self._start("files", name, lambda job: self._files(job, files, title, language))

    def get(self, jid: str) -> dict | None:
        with self.lock:
            j = self.jobs.get(jid)
            return dict(j) if j else None

    def list(self) -> list[dict]:
        with self.lock:
            return sorted((dict(j) for j in self.jobs.values()), key=lambda j: -j["created"])

    # ---- runner
    def _start(self, kind: str, label: str, fn) -> dict:
        jid = uuid.uuid4().hex[:12]
        job = {"id": jid, "kind": kind, "label": label[:200], "status": "running", "stage": "Reading…",
               "items": [], "title": "", "error": None, "created": time.time()}
        with self.lock:
            self.jobs[jid] = job

        def run():
            try:
                fn(job)
                job.update(status="done", stage="Making notes")
            except SourceError as e:
                job.update(status="error", error=str(e))
            except Exception as e:  # noqa: BLE001
                job.update(status="error", error=f"{type(e).__name__}: {e}"[:300])

        threading.Thread(target=run, daemon=True, name=f"source-{jid}").start()
        return dict(job)

    def _queue_text(self, job: dict, base_id: str, title: str, paras: list[str], source: str, link: str = "",
                    channel: str = ""):
        paras = [p for p in paras if p.strip()]
        if sum(len(p) for p in paras) < 120:
            raise SourceError("Almost no text was found in this source.")
        parts = split_parts(paras)
        job["title"] = title
        for i, part in enumerate(parts, 1):
            vid = base_id if len(parts) == 1 else f"{base_id}-p{i}"
            save_text(vid, title, part, source, link)
            meta = {"title": title if len(parts) == 1 else f"{title} — الجزء {i}", "series": title if len(parts) > 1 else "",
                    "lesson": i if len(parts) > 1 else None, "channel": channel, "link": link, "source": source}
            study.queue.add(vid, meta)
            job["items"].append(vid)

    def _queue_media(self, job: dict, vid: str, meta: dict, url: str | None = None, file: str | None = None,
                     language: str = "auto"):
        if not load_cached(vid):
            self.tr.submit(vid, url=url, file=file, language=language, title=meta.get("title") or "")
        study.queue.add(vid, meta)
        job["items"].append(vid)

    # ---- links
    def _link(self, job: dict, url: str, language: str):
        import media
        site_error = None
        if media.is_video_site(url):
            try:
                return self._video(job, url, language)
            except SourceError:
                raise
            except Exception as e:  # noqa: BLE001  maybe a post with only text: read it as a page below
                site_error = media.why(e)
                if YT_RE.search(url) or "adults" in site_error:
                    raise SourceError(site_error)
        job["stage"] = "Opening the link…"
        try:
            r = httpx.get(url, headers=UA, follow_redirects=True, timeout=40)
        except httpx.HTTPError as e:
            raise SourceError(f"The link did not open ({type(e).__name__}). Check the internet and the address.")
        if r.status_code >= 400:
            raise SourceError(site_error or f"The site answered {r.status_code}.")
        ctype = r.headers.get("content-type", "").lower()
        name = Path(httpx.URL(str(r.url)).path).name or "page"
        if "pdf" in ctype or name.lower().endswith(".pdf"):
            return self._pdf(job, r.content, name, link=url)
        if "epub" in ctype or name.lower().endswith(".epub"):
            t, text = epub_text(r.content)
            return self._queue_text(job, _id("book", r.content), t or Path(name).stem, paragraphs(text), "book", url)
        if ctype.startswith(("audio/", "video/")):
            return self._queue_media(job, _id("url", url), {"title": Path(name).stem, "link": url, "source": "link"},
                                     url=url, language=language)
        title, text = html_text(r.text, str(r.url))
        if len(text) >= 600 and not site_error:
            return self._queue_text(job, _id("web", url), title or url, paragraphs(text), "web", url,
                                    channel=httpx.URL(str(r.url)).host)
        # little text: maybe a video/audio page (yt-dlp knows 1000+ sites)
        if site_error:
            raise SourceError(site_error)
        job["stage"] = "Looking for audio on the page…"
        try:
            info = media.extract(url, flat=True)
        except Exception:  # noqa: BLE001
            raise SourceError("No readable text and no audio were found on this page.")
        vid = _id("url", url)
        return self._queue_media(job, vid, {"title": info.get("title") or title or url, "link": url,
                                            "channel": info.get("uploader") or "", "source": "link"},
                                 url=url, language=language)

    def _video(self, job: dict, url: str, language: str):
        """A video, reel, short, playlist or profile from any site."""
        import media
        job["stage"] = "Reading the video link…"
        res = media.ingest(url, max_videos=200, comments=0,
                           on_progress=lambda p: job.update(stage=p.get("current") or job["stage"]))
        series = res.get("title") if res.get("kind") != "video" else ""
        job["title"] = res.get("title") or ""
        for v in res["videos"]:
            meta = {"title": v["title"], "series": series, "lesson": v["index"] if series else None,
                    "channel": v.get("uploader") or "", "link": v["url"], "date": v.get("upload_date") or "",
                    "source": "youtube" if YT_RE.search(v["url"]) else "link"}
            if v.get("_fetch_error") and len(res["videos"]) == 1:
                raise SourceError(media.why(Exception(v["_fetch_error"])))
            vid = v["id"]
            if not load_cached(vid) and v.get("transcript_source") == "youtube_manual" and v.get("segments"):
                # captions typed by the channel: exact already, no need to listen again
                cache_path(vid).write_text(json.dumps({
                    "text": v["transcript"], "segments": v["segments"], "lang": v["content_lang"],
                    "title": v["title"], "source": "captions"}, ensure_ascii=False), encoding="utf-8")
            self._queue_media(job, vid, meta, url=v["url"], language=language)

    # ---- files
    def _files(self, job: dict, files: list[tuple[str, bytes]], title: str, language: str):
        images = [(n, d) for n, d in files if Path(n).suffix.lower() in IMAGE_EXT]
        if images:
            return self._pictures(job, images, title or "صور", )
        for name, data in files:
            ext = Path(name).suffix.lower()
            t = title or Path(name).stem
            if ext in AUDIO_VIDEO_EXT:
                vid = _id("file", data)
                folder = self.upload_dir()
                folder.mkdir(parents=True, exist_ok=True)
                dest = folder / f"{vid}{ext}"
                if not dest.exists():
                    dest.write_bytes(data)
                self.dl.register_file(vid, str(dest), t, "audio" if ext not in {".mp4", ".mkv", ".mov", ".avi", ".webm"} else "video")
                self._queue_media(job, vid, {"title": t, "source": "file"}, file=str(dest), language=language)
            elif ext == ".pdf":
                self._pdf(job, data, name, title=title)
            elif ext == ".epub":
                bt, text = epub_text(data)
                self._queue_text(job, _id("book", data), title or bt or t, paragraphs(text), "book")
            elif ext == ".docx":
                self._queue_text(job, _id("doc", data), t, paragraphs(docx_text(data)), "file")
            elif ext in {".html", ".htm"}:
                ht, text = html_text(data.decode("utf-8", "replace"))
                self._queue_text(job, _id("doc", data), title or ht or t, paragraphs(text), "file")
            elif ext in {".txt", ".md"}:
                self._queue_text(job, _id("doc", data), t, paragraphs(data.decode("utf-8", "replace")), "file")
            else:
                raise SourceError(f"This file type is not supported yet: {ext or name}")

    def _pdf(self, job: dict, data: bytes, name: str, link: str = "", title: str = ""):
        job["stage"] = "Reading the PDF…"
        pt, pages = pdf_text(data)
        title = title or pt or Path(name).stem
        empty = [i for i, p in enumerate(pages) if len(p.strip()) < 30]
        garbled = arabic_garbled("\n".join(pages[:30]))
        if garbled:
            empty = list(range(len(pages)))
        if garbled or len(empty) > len(pages) / 2:  # scanned, or Arabic stored backwards: read the page pictures
            todo = empty[:MAX_OCR_PAGES]
            for k, i in enumerate(todo, 1):
                job["stage"] = f"Reading scanned page {k} of {len(todo)}…"
                pages[i] = ocr_image(pdf_page_images(data, [i])[0])
        self._queue_text(job, _id("book", data), title, paragraphs("\n\n".join(pages)), "book", link)

    def _pictures(self, job: dict, images: list[tuple[str, bytes]], title: str):
        texts = []
        for k, (name, data) in enumerate(images, 1):
            job["stage"] = f"Reading picture {k} of {len(images)}…"
            texts.append(ocr_image(data, _mime(name)))
        h = hashlib.sha1(b"".join(d[:4096] for _, d in images)).hexdigest()[:12]
        self._queue_text(job, f"pics-{h}", title, paragraphs("\n\n".join(texts)), "pictures")
