"""Telegram source: read a channel (or one message) as YOU, list every voice
note and audio file in Telegram's own order, download them, and hand them to
Whisper.

Built on Telethon (open source, MIT): https://github.com/LonamiWebs/Telethon
Telethon is asyncio; the engine is mostly threads. So one background thread
owns the Telethon client and its event loop, and the HTTP handlers call into
it with run(). The login session file lives in the engine's data folder on
this PC (never in the synced source folder, never sent anywhere).

Telegram needs an "app id" for any third-party client. The owner makes one
once at https://my.telegram.org (API development tools). It is read from
TELEGRAM_API_ID / TELEGRAM_API_HASH in the secrets, or saved from the app.
"""
from __future__ import annotations

import asyncio
import json
import re
import threading
import time
import uuid
from pathlib import Path

import config
from config import DATA_DIR, load_secrets

TG_DIR = DATA_DIR / "telegram"
TG_DIR.mkdir(parents=True, exist_ok=True)
SESSION = TG_DIR / "me"            # Telethon adds .session
APP_FILE = TG_DIR / "app.json"      # {api_id, api_hash} when entered in the app
CACHE_DIR = TG_DIR / "channels"
CACHE_DIR.mkdir(parents=True, exist_ok=True)


# ------------------------------------------------------------ Arabic text helpers
HARAKAT = re.compile(r"[ؐ-ًؚ-ٰٟۖ-ۭـ]")
AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
STOP = set("""شرح الشرح كتاب التعليق تعليق على علي من في عن الى إلى و ال ب ل درس الدرس دروس الدروس المجلس مجلس
باب فصل رسالة مع اول الاول الأول ثاني الثاني mp3 m4a ogg تابع""".split())


def norm(s: str) -> str:
    s = HARAKAT.sub("", s or "").translate(AR_DIGITS)
    s = re.sub("[إأآٱا]", "ا", s).replace("ى", "ي").replace("ة", "ه").replace("ؤ", "و").replace("ئ", "ي")
    s = re.sub(r"[^\w\s]|_", " ", s)
    return re.sub(r"\s+", " ", s).strip().lower()


def stem(w: str) -> str:
    """Light Arabic stem so 'وآدابه', 'آداب' and 'لأحكام' meet: drop a leading و/ل/ب, 'ال', and a trailing ه/ها."""
    if len(w) > 4 and w[0] in "ولب" and w[1:3] != "ال" and not w.startswith("ال"):
        w = w[1:] if len(w) > 5 or w[1] == "ا" else w
    if w.startswith("ال") and len(w) > 4:
        w = w[2:]
    elif w.startswith(("وال", "لل", "بال")) and len(w) > 5:
        w = w[3:] if not w.startswith("لل") else w[2:]
    if w.endswith("ها") and len(w) > 4:
        w = w[:-2]
    elif w.endswith("ه") and len(w) > 4:
        w = w[:-1]
    return w


def tokens(s: str) -> set[str]:
    out = set()
    for w in norm(s).split():
        w2 = stem(w)
        if w not in STOP and w2 not in STOP and len(w2) > 1 and not w2.isdigit():
            out.add(w2)
    return out


ORDINALS = {"الأول": 1, "الاول": 1, "الثاني": 2, "الثالث": 3, "الرابع": 4, "الخامس": 5, "السادس": 6, "السابع": 7,
            "الثامن": 8, "التاسع": 9, "العاشر": 10, "الحادي عشر": 11, "الثاني عشر": 12, "الثالث عشر": 13,
            "الرابع عشر": 14, "الخامس عشر": 15, "السادس عشر": 16, "السابع عشر": 17, "الثامن عشر": 18,
            "التاسع عشر": 19, "العشرون": 20}


def lesson_number(text: str) -> int | None:
    t = HARAKAT.sub("", text or "").translate(AR_DIGITS)
    m = re.search(r"(?:الدرس|الدّرس|درس|المجلس|مجلس|الحلقة|حلقة|المحاضرة|lesson|part)\s*(?:رقم)?\s*[\(\[]?\s*(\d{1,4})", t, re.I)
    if m:
        return int(m.group(1))
    m = re.search(r"[\(\[]\s*(\d{1,4})\s*[\)\]]", t)  # 'الفقه الميسر (5)/ ...'
    if m:
        return int(m.group(1))
    for word, n in sorted(ORDINALS.items(), key=lambda kv: -len(kv[0])):
        if re.search(rf"(?:الدرس|المجلس|الحلقة)\s+{word}", t):
            return n
    return None


def parse_index(text: str) -> list[dict]:
    """Turn a pinned 'index of lessons' post into series names.
    '🖊️ الفقه:' starts a subject. A line ending in ':' is a heading, not a
    series. '- part' lines under such a heading become 'heading — part'."""
    series, subject, parent = [], "", ""
    for raw in (text or "").splitlines():
        line = raw.strip().strip('"\'“”')
        if not line:
            continue
        is_dash = bool(re.match(r"^[\-–•]", line))
        clean = re.sub(r"^[^\w؀-ۿ]+", "", line)                     # emoji, bullets, dashes
        clean = re.sub(r"^\d+\s*[\-.)]?\s*(?:[أ-ي]\s+)?", "", clean)    # '1- ', '1.أ '
        clean = re.sub(r"^[أ-ي]\s*[\-:.]\s*", "", clean)              # 'أ- ', 'د: '
        clean = clean.strip(" :-–")
        if len(clean) < 3:
            continue
        if re.match(r"^[^\w؀-ۿ\-–•]", line) and not is_dash:        # emoji line = subject
            subject, parent = clean, ""
            continue
        if line.rstrip().endswith(":"):                               # heading inside a subject
            parent = clean
            continue
        name, tk = clean, tokens(clean)
        need = []
        if is_dash and parent:
            name, tk, need = f"{parent} — {clean}", tokens(parent) | tokens(clean), sorted(tokens(clean))
        if tk and not name.startswith(("فهرس", "فهرسة")):
            series.append({"name": name, "subject": subject, "tokens": sorted(tk), "need": need})
    return series


def match_series(caption: str, series: list[dict]) -> str:
    """Best series for a caption: share of the series' distinctive words found."""
    ct = tokens(caption)
    best, score = "", 0.0
    for s in series:
        st = set(s["tokens"])
        if not st or (s.get("need") and not set(s["need"]) & ct):
            continue
        hit = len(st & ct) / len(st)
        if hit > score or (hit == score and best and len(s["name"]) > len(best)):
            best, score = s["name"], hit
    return best if score >= 0.5 else ""


def assign_by_likeness(items: list[dict], series: list[dict]):
    """Second pass: an unmatched caption joins the series whose OTHER captions
    share most of its words (e.g. 'تيسير العلام ... المجلس 1' joins عمدة الأحكام
    because later posts say 'شرح عمدة الأحكام (التعليق على تيسير العلام)')."""
    words: dict[str, set[str]] = {}
    for it in items:
        if it["series"]:
            words.setdefault(it["series"], set()).update(tokens((it["caption"] or it["audio_title"] or it["file_name"] or "").splitlines()[0]))
    for it in items:
        if it["series"]:
            continue
        ct = tokens((it["caption"] or it["audio_title"] or it["file_name"] or "").splitlines()[0] if (it["caption"] or it["audio_title"] or it["file_name"]) else "")
        if len(ct) < 2:
            continue
        best, score = "", 0.0
        for name, ws in words.items():
            hit = len(ct & ws) / len(ct)
            if hit > score:
                best, score = name, hit
        if score >= 0.75:
            it["series"] = best


LESSON_WORDS = re.compile(r"(?:الدرس|الدّرس|درس|المجلس|مجلس|الحلقة|حلقة|المحاضرة|الشريط|رقم|lesson|part|ep)\b", re.I)


def caption_stem(label: str) -> str:
    """'الدرس (٣) من شرح الأربعين.mp3' -> 'شرح الأربعين'."""
    t = (label or "").splitlines()[0] if label else ""
    t = re.sub(r"\.(mp3|m4a|ogg|oga|opus|wav|aac|flac|mp4)$", "", t, flags=re.I).replace("_", " ")
    t = HARAKAT.sub("", t).translate(AR_DIGITS)
    t = re.sub(r"^[^\w؀-ۿ]+", "", t)  # emoji, bullets
    left = re.split(r"\s*/\s*", t)[0]
    if len(tokens(re.sub(r"[\(\[]?\s*\d+\s*[\)\]]?", " ", left))) >= 2:  # 'الفقه الميسر (5)/ كتاب ...' -> the series part
        t = left
    t = re.sub(r"[\(\[]?\s*\d+\s*[\)\]]?", " ", t)
    t = LESSON_WORDS.sub(" ", t)
    for w in sorted(ORDINALS, key=len, reverse=True):
        t = t.replace(w, " ")
    t = re.sub(r"^[\s\-–:/|،.من في]+", "", t)
    t = re.sub(r"[\s\-–:/|،.]+$", "", t)
    t = re.sub(r"^(?:من|في)\s+", "", t.strip())
    return re.sub(r"\s+", " ", t).strip(" -–/|:،.")


def group_by_caption(items: list[dict]) -> list[dict]:
    """Channels with no index: lessons whose captions share most words form a series."""
    groups: list[dict] = []
    for it in items:
        label = it["caption"] or it["audio_title"] or it["file_name"] or ""
        stem = caption_stem(label)
        tk = tokens(stem)
        if not tk:
            continue
        best, score = None, 0.0
        for g in groups:
            j = len(tk & g["tokens"]) / max(1, len(tk | g["tokens"]))
            if j > score:
                best, score = g, j
        if best and score >= 0.6:
            best["items"].append(it)
        else:
            groups.append({"name": stem, "tokens": tk, "items": [it]})
    out = []
    for g in groups:
        if len(g["items"]) < 2:
            continue
        for it in g["items"]:
            it["series"] = g["name"]
        out.append({"name": g["name"], "subject": "", "tokens": sorted(g["tokens"]), "need": []})
    return out


def safe(s: str, n: int = 90) -> str:
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", s or "")
    s = re.sub(r"\s+", " ", s).strip(" .")
    return s[:n].strip() or "untitled"


# ------------------------------------------------------------ client thread
class TG:
    def __init__(self):
        self.loop = asyncio.new_event_loop()
        self.client = None
        self.phone = None
        self.phone_hash = None
        self.need_password = False
        self.qr = None          # Telethon QRLogin while waiting for a scan
        self.qr_state = ""      # "", "waiting", "done", "need_password", "expired"
        self.jobs: dict[str, dict] = {}
        self.lock = threading.Lock()
        threading.Thread(target=self.loop.run_forever, daemon=True, name="telegram").start()

    def run(self, coro, timeout=120):
        return asyncio.run_coroutine_threadsafe(coro, self.loop).result(timeout)

    # ---- app id
    def app_creds(self) -> tuple[int | None, str | None]:
        k = load_secrets()
        api_id, api_hash = k.get("TELEGRAM_API_ID"), k.get("TELEGRAM_API_HASH")
        if not (api_id and api_hash):
            try:
                d = json.loads(APP_FILE.read_text(encoding="utf-8"))
                api_id, api_hash = d.get("api_id"), d.get("api_hash")
            except (OSError, ValueError):
                pass
        try:
            return (int(api_id), str(api_hash)) if api_id and api_hash else (None, None)
        except ValueError:
            return None, None

    def save_app(self, api_id: str, api_hash: str):
        if not re.fullmatch(r"\d{3,12}", str(api_id).strip()) or not re.fullmatch(r"[0-9a-f]{32}", str(api_hash).strip()):
            raise ValueError("The app id is a number and the app hash has 32 letters/numbers. Copy both from my.telegram.org.")
        APP_FILE.write_text(json.dumps({"api_id": str(api_id).strip(), "api_hash": str(api_hash).strip()}), encoding="utf-8")
        self.client = None  # rebuild with the new id

    async def _client(self):
        from telethon import TelegramClient
        if self.client is None:
            api_id, api_hash = self.app_creds()
            if not api_id:
                raise RuntimeError("no_app")
            self.client = TelegramClient(str(SESSION), api_id, api_hash, device_model="Playlist Scope", app_version="4")
        if not self.client.is_connected():
            await self.client.connect()
        return self.client

    # ---- login
    def status(self) -> dict:
        api_id, _ = self.app_creds()
        if not api_id:
            return {"app": False, "authorized": False}

        async def go():
            c = await self._client()
            if await c.is_user_authorized():
                me = await c.get_me()
                return {"app": True, "authorized": True, "name": " ".join(filter(None, [me.first_name, me.last_name])) or me.username or ""}
            return {"app": True, "authorized": False, "code_sent": bool(self.phone_hash),
                    "need_password": self.need_password, "qr": self.qr_state,
                    "qr_url": self.qr.url if self.qr is not None and self.qr_state == "waiting" else None}
        try:
            return self.run(go(), 30)
        except Exception as e:  # noqa: BLE001
            return {"app": True, "authorized": False, "error": str(e)[:200]}

    def phone_app(self) -> dict:
        """The app id for the paired phone, so it can make its own Telegram login."""
        api_id, api_hash = self.app_creds()
        if not api_id:
            raise RuntimeError("no_app")
        return {"api_id": api_id, "api_hash": api_hash}

    def accept_login(self, token: str) -> dict:
        """Approve a login request from the phone with the PC's Telegram account
        (the same as scanning a QR code in Telegram > Devices). The phone gets its own session."""
        import base64
        from telethon import functions
        t = token.strip().replace("-", "+").replace("_", "/")
        raw = base64.b64decode(t + "=" * (-len(t) % 4))

        async def go():
            c = await self._client()
            if not await c.is_user_authorized():
                raise RuntimeError("The PC is not logged in to Telegram.")
            a = await c(functions.auth.AcceptLoginTokenRequest(token=raw))
            return {"ok": True, "device": getattr(a, "device_model", "") or ""}
        return self.run(go(), 60)

    def send_code(self, phone: str) -> dict:
        async def go():
            c = await self._client()
            r = await c.send_code_request(phone)
            self.phone, self.phone_hash, self.need_password = phone, r.phone_code_hash, False
            return {"ok": True}
        return self.run(go(), 60)

    def sign_in(self, code: str | None = None, password: str | None = None) -> dict:
        from telethon.errors import SessionPasswordNeededError

        async def go():
            c = await self._client()
            try:
                if password:
                    await c.sign_in(password=password)
                else:
                    await c.sign_in(self.phone, code, phone_code_hash=self.phone_hash)
            except SessionPasswordNeededError:
                self.need_password = True
                return {"ok": False, "need_password": True}
            self.phone_hash, self.need_password = None, False
            return {"ok": True}
        return self.run(go(), 60)

    def qr_start(self) -> dict:
        """Log in by scanning a code with Telegram on the phone
        (Settings > Devices > Link Desktop Device). No phone number needed."""
        from telethon.errors import SessionPasswordNeededError

        async def go():
            c = await self._client()
            self.qr = await c.qr_login()
            self.qr_state = "waiting"

            async def wait():
                # A login code lives ~30 s, so make a fresh one until it is scanned (up to 5 minutes).
                for _ in range(12):
                    try:
                        await self.qr.wait(timeout=25)
                        self.qr_state = "done"
                        return
                    except SessionPasswordNeededError:
                        self.need_password = True
                        self.qr_state = "need_password"
                        return
                    except asyncio.TimeoutError:
                        if self.qr_state != "waiting":
                            return
                        await self.qr.recreate()
                    except Exception:  # noqa: BLE001
                        break
                if self.qr_state == "waiting":
                    self.qr_state = "expired"
            asyncio.ensure_future(wait())
            return {"url": self.qr.url, "expires": self.qr.expires.timestamp()}
        return self.run(go(), 60)

    def logout(self):
        async def go():
            c = await self._client()
            await c.log_out()
        try:
            self.run(go(), 30)
        finally:
            self.client = None

    # ---- read a channel
    @staticmethod
    def parse_link(link: str) -> tuple[str | int, int | None]:
        """'https://t.me/name', 't.me/name/123', '@name', 't.me/c/123456/78' -> (entity, msg_id)."""
        s = (link or "").strip()
        m = re.search(r"t\.me/c/(\d+)(?:/(\d+))?", s)
        if m:
            return int("-100" + m.group(1)), int(m.group(2)) if m.group(2) else None
        m = re.search(r"(?:t\.me/|telegram\.me/|^@)(?:s/)?([A-Za-z0-9_]{4,})(?:/(\d+))?", s)
        if m:
            return m.group(1), int(m.group(2)) if m.group(2) else None
        if re.fullmatch(r"[A-Za-z0-9_]{4,}", s):
            return s, None
        raise ValueError("Paste a Telegram link like https://t.me/channel or https://t.me/channel/123")

    @staticmethod
    def _media(msg) -> dict | None:
        """Voice notes and audio files only (not photos, not video)."""
        from telethon.tl.types import DocumentAttributeAudio, DocumentAttributeFilename
        doc = getattr(msg, "document", None) or getattr(getattr(msg, "media", None), "document", None)
        if not doc:
            return None
        audio = next((a for a in doc.attributes if isinstance(a, DocumentAttributeAudio)), None)
        fname = next((a.file_name for a in doc.attributes if isinstance(a, DocumentAttributeFilename)), "")
        mime = doc.mime_type or ""
        if not audio and not mime.startswith("audio/"):
            return None
        voice = bool(audio and audio.voice)
        return {
            "kind": "voice" if voice else "audio",
            "duration": int(getattr(audio, "duration", 0) or 0),
            "file_name": fname, "mime": mime, "size": doc.size,
            "audio_title": (getattr(audio, "title", "") or "") if audio else "",
            "performer": (getattr(audio, "performer", "") or "") if audio else "",
        }

    def scan(self, link: str, on_progress=None) -> dict:
        entity, only_id = self.parse_link(link)

        async def go():
            from telethon.tl.types import InputMessagesFilterPinned
            c = await self._client()
            if not await c.is_user_authorized():
                raise RuntimeError("not_logged_in")
            ch = await c.get_entity(entity)
            title = getattr(ch, "title", "") or getattr(ch, "first_name", "") or str(entity)
            uname = getattr(ch, "username", "") or ""
            items, pinned = [], []
            if only_id:
                msgs = [await c.get_messages(ch, ids=only_id)]
            else:
                msgs = c.iter_messages(ch, reverse=True)  # oldest first = Telegram order
                async for p in c.iter_messages(ch, filter=InputMessagesFilterPinned, limit=20):
                    if p.message:
                        pinned.append({"id": p.id, "text": p.message})
            n = 0
            if isinstance(msgs, list):
                msgs_iter = msgs
            else:
                msgs_iter = None
            async def each():
                if msgs_iter is not None:
                    for m in msgs_iter:
                        yield m
                else:
                    async for m in msgs:
                        yield m
            async for m in each():
                n += 1
                if on_progress and n % 50 == 0:
                    on_progress(n)
                if not m:
                    continue
                med = self._media(m)
                if not med:
                    continue
                cap = (m.message or "").strip()
                items.append({
                    "msg_id": m.id, "date": m.date.isoformat() if m.date else "",
                    "caption": cap, **med,
                    "link": f"https://t.me/{uname}/{m.id}" if uname else f"https://t.me/c/{str(ch.id).removeprefix('-100')}/{m.id}",
                })
            return {"channel": {"id": ch.id, "title": title, "username": uname}, "pinned": pinned, "items": items,
                    "scanned": n, "at": time.time()}
        data = self.run(go(), 900)
        # Series from the pinned index (the longest pinned post that looks like a list).
        lists = [p for p in data["pinned"] if p["text"].count("\n") >= 4]
        named = [p for p in lists if "فهرس" in norm(p["text"][:200])]  # the post called 'index' wins
        idx = max(named or lists, key=lambda p: len(p["text"]), default=None)
        series = parse_index(idx["text"]) if idx else []
        for it in data["items"]:
            label = it["caption"] or it["audio_title"] or it["file_name"]
            it["series"] = match_series(label, series) if series else ""
        assign_by_likeness(data["items"], series)
        if not series:  # no pinned list: group lessons by how their captions look
            series = group_by_caption(data["items"])
        for it in data["items"]:
            label = it["caption"] or it["audio_title"] or it["file_name"]
            it["lesson"] = lesson_number(label)
            it["title"] = (label.splitlines()[0] if label else f"Audio {it['msg_id']}")[:200]
        data["index"] = {"msg_id": idx["id"], "text": idx["text"]} if idx else None
        data["series"] = [{"name": s["name"], "subject": s["subject"],
                           "count": sum(1 for it in data["items"] if it["series"] == s["name"])} for s in series]
        if not only_id:
            (CACHE_DIR / f"{safe(str(data['channel']['id']))}.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return data

    # ---- download + transcribe
    def submit(self, channel: dict, items: list[dict], language: str, transcriber, downloads) -> list[dict]:
        jobs = []
        for it in items:
            vid = self.video_id(channel["id"], it["msg_id"])
            jid = uuid.uuid4().hex[:12]
            job = {"id": jid, "video_id": vid, "msg_id": it["msg_id"], "title": it.get("title") or "",
                   "series": it.get("series") or "", "status": "queued", "stage": "waiting", "progress": 0.0,
                   "error": None, "file": None, "transcribe_job": None, "created": time.time()}
            with self.lock:
                self.jobs[jid] = job
            jobs.append(job)
        threading.Thread(target=self._worker, args=(channel, items, jobs, language, transcriber, downloads), daemon=True).start()
        return jobs

    def _worker(self, channel, items, jobs, language, transcriber, downloads):
        for it, job in zip(items, jobs):
            while job["status"] == "paused":
                time.sleep(0.5)
            if job["status"] == "canceled":
                continue
            try:
                dest = self._dest(channel, it)
                dest.parent.mkdir(parents=True, exist_ok=True)
                if not (dest.exists() and dest.stat().st_size == (it.get("size") or -1)):
                    job.update(status="running" if job["status"] != "paused" else "paused", stage="downloading")
                    while True:
                        try:
                            self._download(channel, it["msg_id"], dest, job)
                            break
                        except RuntimeError as e:
                            if str(e) != "paused":
                                raise
                            while job["status"] == "paused":
                                time.sleep(0.5)
                            if job["status"] == "canceled":  # stopped while paused: drop the half file
                                dest.with_suffix(dest.suffix + ".part").unlink(missing_ok=True)
                                raise
                job.update(file=str(dest), stage="transcribing", progress=0.0)
                downloads.register_file(job["video_id"], str(dest), it.get("title") or dest.stem, "audio")
                tj = transcriber.submit(job["video_id"], file=str(dest), language=language or "auto", title="")
                job["transcribe_job"] = tj["id"]
                job.update(status="done", stage="handed to Whisper", progress=1.0)
            except Exception as e:  # noqa: BLE001
                if job["status"] != "canceled":
                    job.update(status="error", error=str(e)[:300])

    def _download(self, channel, msg_id, dest: Path, job: dict):
        """Download to dest.part. A pause keeps the part file, so resume goes on from where it
        stopped instead of from zero (2026-12-20: a resumed 175 MB lesson restarted at 0%)."""
        part = dest.with_suffix(dest.suffix + ".part")
        chunk = 512 * 1024  # Telegram reads whole 512 KB blocks; the resume point is one of them

        async def go():
            c = await self._client()
            ent = await c.get_entity(channel.get("username") or int(channel["id"]))
            m = await c.get_messages(ent, ids=int(msg_id))
            if not m or not m.media:
                raise RuntimeError("message has no file")
            total = (m.file.size if m.file else 0) or 0
            have = part.stat().st_size if part.exists() else 0
            have -= have % chunk
            if total and have >= total:
                have = 0
            with open(part, "ab") as f:
                f.truncate(have)
                f.seek(have)
                async for block in c.iter_download(m.media, offset=have, request_size=chunk, file_size=total or None):
                    if job["status"] == "paused":  # let go of the Telegram connection; go on from here on resume
                        raise RuntimeError("paused")
                    if job["status"] == "canceled":
                        raise RuntimeError("stopped")
                    f.write(block)
                    have += len(block)
                    if total:
                        job.update(progress=round(have / total, 3))
            if total and part.stat().st_size != total:
                raise RuntimeError(f"download incomplete ({part.stat().st_size} of {total} bytes)")

        keep = False
        try:
            self.run(go(), 3600)
            part.replace(dest)
        except RuntimeError as e:
            keep = str(e) == "paused"
            raise
        finally:
            if not keep:
                part.unlink(missing_ok=True)

    @staticmethod
    def _dest(channel: dict, it: dict) -> Path:
        folder = Path(config.load_settings()["download_dir"]) / "Telegram" / safe(channel.get("title") or str(channel["id"]), 60) / safe(it.get("series") or "Other", 60)
        ext = Path(it.get("file_name") or "").suffix or (".ogg" if it.get("kind") == "voice" else ".mp3")
        return folder / f"{int(it['msg_id']):05d} - {safe(it.get('title') or '', 80)}{ext}"

    def still_there(self, video_ids: list[str]) -> dict[str, int]:
        """video id -> size of the file Telegram has now. An id that is not in the answer is gone."""
        by: dict[str, list[int]] = {}
        for v in video_ids:
            _, ch, msg = v.split("-")
            by.setdefault(ch, []).append(int(msg))
        out, asked = {}, False

        async def go(ch, channel, ids):
            c = await self._client()
            ent = await c.get_entity(channel.get("username") or int(channel["id"]))
            for i in range(0, len(ids), 100):
                for m in await c.get_messages(ent, ids=ids[i:i + 100]):
                    if m and m.media and m.file:
                        out[f"tg-{ch}-{m.id}"] = m.file.size or 0
        for ch, ids in by.items():
            data = self.cached(ch)
            if not data:             # a lesson added by its own link: this channel was never read, so its files stay
                continue
            asked = True
            self.run(go(ch, data["channel"], ids), 180)
        if not asked:
            raise ValueError("Read this Telegram channel again first.")
        return out

    def sound_again(self, video_id: str, downloads) -> dict:
        """The sound was cleaned to save space: get it again, only the file (the words are here)."""
        if j := next((j for j in self.list_jobs() if j["video_id"] == video_id and j["status"] in ("queued", "running", "paused")), None):
            return j
        _, ch, msg = video_id.split("-")
        data = self.cached(ch) or {}
        it = next((x for x in data.get("items") or [] if str(x["msg_id"]) == msg), None)
        if not it:
            raise ValueError("Read this Telegram channel again first.")
        job = {"id": uuid.uuid4().hex[:12], "video_id": video_id, "msg_id": it["msg_id"], "title": it.get("title") or "", "series": it.get("series") or "",
               "status": "running", "stage": "downloading", "progress": 0.0, "error": None, "file": None, "transcribe_job": None, "sound_only": True, "created": time.time()}
        with self.lock:
            self.jobs[job["id"]] = job

        def go():
            try:
                dest = self._dest(data["channel"], it)
                dest.parent.mkdir(parents=True, exist_ok=True)
                while True:
                    try:
                        self._download(data["channel"], it["msg_id"], dest, job)
                        break
                    except RuntimeError as e:
                        if str(e) != "paused":
                            raise
                        while job["status"] == "paused":
                            time.sleep(0.5)
                        if job["status"] == "canceled":
                            dest.with_suffix(dest.suffix + ".part").unlink(missing_ok=True)
                            raise
                downloads.register_file(video_id, str(dest), it.get("title") or dest.stem, "audio")
                job.update(status="done", stage="done", progress=1.0, file=str(dest))
            except Exception as e:  # noqa: BLE001
                if job["status"] != "canceled":
                    job.update(status="error", error=str(e)[:300])
        threading.Thread(target=go, daemon=True).start()
        return job

    def channels(self) -> list[dict]:
        """Channels read before (cached scans), newest first, without the item lists."""
        out = []
        for f in CACHE_DIR.glob("*.json"):
            try:
                d = json.loads(f.read_text(encoding="utf-8"))
                out.append({**d["channel"], "items": len(d["items"]), "at": d.get("at", 0)})
            except (OSError, ValueError, KeyError):
                continue
        return sorted(out, key=lambda c: -c["at"])

    def cached(self, channel_id) -> dict | None:
        try:
            return json.loads((CACHE_DIR / f"{safe(str(channel_id))}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    @staticmethod
    def video_id(channel_id, msg_id) -> str:
        return f"tg-{abs(int(channel_id))}-{int(msg_id)}"

    def list_jobs(self) -> list[dict]:
        with self.lock:
            return sorted(self.jobs.values(), key=lambda j: j["created"])

    def cancel(self, jid: str):
        with self.lock:
            j = self.jobs.get(jid)
            if j and j["status"] in ("queued", "running", "paused"):
                j["status"] = "canceled"

    def pause(self, jid: str):
        with self.lock:
            j = self.jobs.get(jid)
            if j and j["status"] in ("queued", "running"):
                j["was"], j["status"] = j["status"], "paused"

    def resume(self, jid: str):
        with self.lock:
            j = self.jobs.get(jid)
            if j and j["status"] == "paused":
                j["status"] = j.get("was") or "queued"


tg = TG()
