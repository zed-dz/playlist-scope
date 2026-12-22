"""YouTube (and any yt-dlp site) metadata + captions, shaped for the app.

The browser app can't fetch YouTube captions (datacenter IPs are blocked and
CORS stops it). The engine runs on a home connection, so it asks yt-dlp
directly and gets real captions with real timestamps.
"""
from __future__ import annotations

import json
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Callable

import yt_dlp

from pathlib import Path

from config import FFMPEG, NODE, load_secrets

# Our own readers for Vimeo, Reddit, Threads and Snapchat (engine/ytdlp): the public pages, no login.
try:
    from yt_dlp.globals import plugin_dirs
    from yt_dlp.plugins import load_all_plugins
    plugin_dirs.value = [str(Path(__file__).parent / "ytdlp")]
    load_all_plugins()
except Exception as e:  # noqa: BLE001  another yt-dlp version: go on without them
    print(f"yt-dlp readers not loaded: {e}")

PREFERRED_LANGS = ("ar", "en", "fr")
URL_RE = re.compile(r"https?://[^\s<>\"')\]]+")


def base_opts(**extra) -> dict:
    opts = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "skip_download": True,
        "socket_timeout": 30,
        "retries": 5,
        "extractor_retries": 3,
        "windowsfilenames": True,
        "age_limit": 17,  # never open videos marked for adults only
    }
    if NODE:
        opts["js_runtimes"] = {"node": {"path": NODE}}
    if FFMPEG:
        opts["ffmpeg_location"] = FFMPEG
    # On a server YouTube often asks "are you a bot?". A cookies file from a
    # signed-in browser and/or a residential proxy gets past that.
    sec = load_secrets()
    if sec.get("YTDLP_PROXY"):
        opts["proxy"] = sec["YTDLP_PROXY"]
    if sec.get("YTDLP_COOKIES_FILE") and Path(sec["YTDLP_COOKIES_FILE"]).exists():
        opts["cookiefile"] = sec["YTDLP_COOKIES_FILE"]
    opts.update(extra)
    return opts


def extract(url: str, flat: bool = False, comments: int = 0) -> dict:
    extra = {}
    if flat:
        extra["extract_flat"] = "in_playlist"
    if comments:
        extra["getcomments"] = True
        extra["extractor_args"] = {"youtube": {"max_comments": [str(comments), str(comments), "0", "0"], "comment_sort": ["top"]}}
    with yt_dlp.YoutubeDL(base_opts(**extra)) as ydl:
        return ydl.extract_info(url, download=False)


# ------------------------------------------------------------ caption parsing
def _clean(text: str) -> str:
    text = re.sub(r"<[^>]+>", "", text)  # vtt inline tags
    text = text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&gt;", ">").replace("&lt;", "<").replace("&#39;", "'").replace("&quot;", '"')
    return re.sub(r"\s+", " ", text).strip()


def parse_json3(raw: str | bytes) -> list[dict]:
    """YouTube json3 captions -> [{start, end, text}] (seconds)."""
    data = json.loads(raw)
    out = []
    for ev in data.get("events", []):
        segs = ev.get("segs")
        if not segs:
            continue
        text = _clean("".join(s.get("utf8", "") for s in segs))
        if not text:
            continue
        start = ev.get("tStartMs", 0) / 1000.0
        dur = ev.get("dDurationMs", 0) / 1000.0
        out.append({"start": round(start, 2), "end": round(start + dur, 2), "text": text})
    # Auto-captions overlap (rolling two-line window): clip each end at the next start.
    for a, b in zip(out, out[1:]):
        if a["end"] > b["start"]:
            a["end"] = b["start"]
    return out


_VTT_TIME = re.compile(r"(\d+):(\d{2}):(\d{2})[.,](\d{3})|(\d{2}):(\d{2})[.,](\d{3})")


def _vtt_ts(s: str) -> float:
    m = _VTT_TIME.search(s)
    if not m:
        return 0.0
    if m.group(1) is not None:
        h, mi, se, ms = m.group(1, 2, 3, 4)
    else:
        h, (mi, se, ms) = "0", m.group(5, 6, 7)
    return int(h) * 3600 + int(mi) * 60 + int(se) + int(ms) / 1000


def parse_vtt(raw: str) -> list[dict]:
    out, prev = [], None
    for block in re.split(r"\n\s*\n", raw.replace("\r", "")):
        lines = [l for l in block.split("\n") if l.strip()]
        idx = next((i for i, l in enumerate(lines) if "-->" in l), None)
        if idx is None:
            continue
        a, b = lines[idx].split("-->", 1)
        text = _clean(" ".join(lines[idx + 1:]))
        if not text or text == prev:
            continue
        prev = text
        out.append({"start": round(_vtt_ts(a), 2), "end": round(_vtt_ts(b), 2), "text": text})
    return out


def merge_segments(segs: list[dict], max_chars: int = 220, max_gap: float = 1.2) -> list[dict]:
    """Join tiny caption fragments into readable lines, ending at sentence marks."""
    merged: list[dict] = []
    for s in segs:
        if merged:
            last = merged[-1]
            ends_sentence = re.search(r"[.!?؟۔…]$", last["text"]) is not None
            if (not ends_sentence and len(last["text"]) + len(s["text"]) < max_chars
                    and s["start"] - last["end"] <= max_gap):
                last["text"] = f'{last["text"]} {s["text"]}'
                last["end"] = s["end"]
                continue
        merged.append(dict(s))
    return merged


def segments_text(segs: list[dict]) -> str:
    return " ".join(s["text"] for s in segs).strip()


def _lang_matches(key: str, lang: str) -> bool:
    return key == lang or key.split("-")[0] == lang


def pick_caption_track(info: dict) -> tuple[str, str, dict] | None:
    """Choose the best caption track. Returns (source, lang, track_formats).

    Order: human captions in the video's own language, then human captions in
    ar/en/fr, then YouTube's auto captions in the original language. We never
    pick an auto-*translated* track: those are machine translations.
    """
    manual = info.get("subtitles") or {}
    auto = info.get("automatic_captions") or {}
    vlang = (info.get("language") or "").split("-")[0] or None
    manual = {k: v for k, v in manual.items() if k != "live_chat"}

    order = [vlang] if vlang else []
    order += [l for l in PREFERRED_LANGS if l not in order]
    for lang in order:
        for key, fmts in manual.items():
            if _lang_matches(key, lang):
                return "youtube_manual", key, fmts
    if manual and not vlang:
        key = next(iter(manual))
        return "youtube_manual", key, manual[key]

    # Auto captions: YouTube marks the original-language track as "<lang>-orig".
    orig = [k for k in auto if k.endswith("-orig")]
    if orig:
        return "youtube_auto", orig[0].replace("-orig", ""), auto[orig[0]]
    if vlang:
        for key, fmts in auto.items():
            if key == vlang:
                return "youtube_auto", key, fmts
    return None


def fetch_captions(info: dict, ydl: yt_dlp.YoutubeDL | None = None) -> dict:
    picked = pick_caption_track(info)
    if not picked:
        return {"source": "none", "lang": (info.get("language") or "en"), "segments": []}
    source, lang, fmts = picked
    by_ext = {f.get("ext"): f for f in fmts if f.get("url")}
    fmt = by_ext.get("json3") or by_ext.get("vtt") or next(iter(by_ext.values()), None)
    if not fmt:
        return {"source": "none", "lang": lang, "segments": []}
    own = ydl is None
    ydl = ydl or yt_dlp.YoutubeDL(base_opts())
    try:
        raw = ydl.urlopen(fmt["url"]).read().decode("utf-8", errors="replace")
    finally:
        if own:
            ydl.close()
    segs = parse_json3(raw) if fmt.get("ext") == "json3" else parse_vtt(raw)
    return {"source": source, "lang": lang.split("-")[0], "segments": merge_segments(segs)}


# ------------------------------------------------------------ bundle shaping
def hms(sec: float | int | None) -> str:
    sec = int(sec or 0)
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


# Sites whose links are a video or a sound, not a page to read (same list as src/lib/links.js).
VIDEO_SITES = re.compile(
    r"(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|fb\.com|x\.com|"
    r"twitter\.com|vimeo\.com|dailymotion\.com|dai\.ly|reddit\.com|redd\.it|snapchat\.com|threads\.(net|com)|linkedin\.com|lnkd\.in|"
    r"pinterest\.[a-z.]+|pin\.it|twitch\.tv|rumble\.com|bilibili\.(com|tv)|b23\.tv|soundcloud\.com|streamable\.com|odysee\.com|"
    r"bitchute\.com|vk\.com|vkvideo\.ru|ok\.ru|rutube\.ru|likee\.video|kwai\.com|bsky\.app|tumblr\.com|9gag\.com|kick\.com|"
    r"ted\.com|archive\.org|loom\.com|mixcloud\.com|podcasts\.apple\.com|douyin\.com|triller\.co)$", re.I)


def is_video_site(url: str) -> bool:
    m = re.match(r"https?://([^/:?#]+)", url.strip(), re.I)
    return bool(m and VIDEO_SITES.search(m.group(1)))


def is_youtube(info: dict) -> bool:
    return str(info.get("extractor_key") or info.get("ie_key") or "Youtube").lower().startswith("youtube")


def video_id(info: dict) -> str:
    """YouTube keeps its own id. Other sites get vid-<site>-<id>: an Instagram id looks just like a YouTube id."""
    vid = str(info.get("id") or "")
    if is_youtube(info):
        return vid
    return "vid-" + re.sub(r"[^A-Za-z0-9_-]+", "_", f'{info.get("extractor_key") or info.get("ie_key")}-{vid}'.lower())[:90]


def nice_title(info: dict) -> str:
    """Social sites name a clip 'Video by someone', '12 reactions | …' or only hashtags: find real words."""
    def words(t):
        t = re.sub(r"^[\d.,]+[KMkm]?\s+(reactions|views|likes|comments)\b.{0,40}?\|\s*", "", t.strip())
        return t if re.search(r"\w{2}", re.sub(r"#\S+", "", t)) else ""
    t = (info.get("title") or "").strip()
    if is_youtube(info):
        return t or str(info.get("id") or "")
    if not re.match(r"(Video|Reel|Post) by |^TikTok video", t, re.I) and words(t):
        return words(t)
    first = next((x for x in map(words, (info.get("description") or "").splitlines()) if len(x) >= 8), "")
    who = info.get("uploader") or info.get("channel") or ""
    return first[:100] or " · ".join(x for x in (info.get("extractor_key") or "Video", who) if x)


# TikTok's own "audio" file is the music behind the clip, without the voice: never take it first.
SOUND = "ba[ext=m4a][format_id!=audio]/ba[format_id!=audio]/b[height<=480]/w/b/ba"


def no_sound(info: dict) -> bool:
    return info.get("acodec") == "none" and info.get("vcodec") != "none"


def why(e: Exception) -> str:
    """yt-dlp's long error -> one sentence the owner can act on."""
    s = str(e)
    if re.search(r"no sound", s, re.I):
        return "This video has no sound, so there are no words to write."
    if re.search(r"age.?(limit|restrict)|confirm your age", s, re.I):
        return "This video is for adults only. Fahm does not open it."
    if re.search(r"log.?in|logged.?in|sign.?in|empty media|cookies|authentication|private|IP address is blocked|403|Unsupported URL", s, re.I):
        return "The site did not give this video (private, or it wants a login). Save the video, then add the file here."
    return "The video did not open: " + re.sub(r"^ERROR:\s*", "", s)[:200]


def shape_video(info: dict, index: int, captions: dict, comments: list | None = None) -> dict:
    vid = video_id(info)
    desc = info.get("description") or ""
    links = []
    for u in URL_RE.findall(desc):
        u = u.rstrip(".,;")
        if u not in links:
            links.append(u)
    lang = captions.get("lang") or (info.get("language") or "en")
    text = segments_text(captions.get("segments", []))
    return {
        "index": index,
        "id": vid,
        "url": info.get("webpage_url") or f"https://www.youtube.com/watch?v={vid}",
        "title": nice_title(info) or vid,
        "uploader": info.get("uploader") or info.get("channel") or "Unknown",
        "channel_url": info.get("channel_url") or info.get("uploader_url") or "",
        "duration_hms": hms(info.get("duration")),
        "duration_sec": int(info.get("duration") or 0),
        "view_count": info.get("view_count") or 0,
        "like_count": info.get("like_count"),
        "comment_count": info.get("comment_count") or 0,
        "upload_date": info.get("upload_date") or "",
        "description": desc,
        "thumbnail": info.get("thumbnail") or "",
        "transcript": text,
        "transcript_lang": lang,
        "transcript_chars": len(text),
        "transcript_source": captions.get("source", "none"),
        "segments": captions.get("segments", []),
        "content_lang": lang.split("-")[0],
        "description_links": links,
        "transcript_links": [],
        "transcript_links_clean": [],
        "tools_mentioned": [],
        "tags": (info.get("tags") or [])[:15],
        "bullets": [],
        "chapters": [{"start": c.get("start_time", 0), "title": c.get("title", "")} for c in (info.get("chapters") or [])],
        "comments": comments or [],
        "comment_analysis": {"count": len(comments or []), "highlights": [], "links": [], "themes": []},
    }


def shape_comments(info: dict) -> list:
    out = []
    for c in (info.get("comments") or [])[:30]:
        if c.get("parent") not in (None, "root"):
            continue
        out.append({
            "author": c.get("author") or "",
            "text": c.get("text") or "",
            "likes": c.get("like_count") or 0,
            "time": c.get("_time_text") or "",
        })
    return out


def ingest_video(url: str, index: int = 1, comments: int = 25) -> dict:
    with yt_dlp.YoutubeDL(base_opts(**({"getcomments": True, "extractor_args": {"youtube": {"max_comments": [str(comments), str(comments), "0", "0"], "comment_sort": ["top"]}}} if comments else {}))) as ydl:
        info = ydl.extract_info(url, download=False)
        if not info:  # yt-dlp skips a video over the age limit without an error
            raise ValueError("age limit")
        if info.get("entries"):  # a post with several clips: the first one
            info = next((e for e in info["entries"] if e), info)
        caps = fetch_captions(info, ydl)
    return shape_video(info, index, caps, shape_comments(info) if comments else [])


def ingest(url: str, max_videos: int = 50, comments: int = 25,
           on_progress: Callable[[dict], None] | None = None,
           cancel: threading.Event | None = None) -> dict:
    """Return {meta, videos[]} for a video, a playlist or a channel tab."""
    progress = on_progress or (lambda p: None)
    progress({"stage": "enumerate", "done": 0, "total": 0, "current": "Reading the link…"})
    flat = extract(url, flat=True)
    entries = flat.get("entries")
    if entries is None:  # single video
        progress({"stage": "fetch", "done": 0, "total": 1, "current": flat.get("title") or url})
        v = ingest_video(flat.get("webpage_url") or url, 1, comments)
        progress({"stage": "done", "done": 1, "total": 1, "current": "Done"})
        return {"kind": "video", "title": v["title"], "uploader": v["uploader"], "url": v["url"], "id": v["id"], "videos": [v]}

    entries = [e for e in entries if e and e.get("id")][:max_videos]
    total = len(entries)
    results: list[dict | None] = [None] * total
    done = 0
    lock = threading.Lock()

    def work(i: int, e: dict):
        nonlocal done
        if cancel is not None and cancel.is_set():
            return
        vurl = e.get("url") or f"https://www.youtube.com/watch?v={e['id']}"
        if not vurl.startswith("http"):
            vurl = f"https://www.youtube.com/watch?v={e['id']}"
        try:
            # Comments are slow; skip them for big playlists.
            results[i] = ingest_video(vurl, i + 1, comments if total <= 10 else 0)
        except Exception as ex:  # keep the playlist going
            results[i] = {
                **shape_video({"id": e["id"], "ie_key": e.get("ie_key") or flat.get("extractor_key"), "title": e.get("title"), "duration": e.get("duration"),
                               "uploader": e.get("uploader") or e.get("channel")}, i + 1, {"segments": []}),
                "_fetch_error": str(ex)[:300],
            }
        with lock:
            done += 1
            progress({"stage": "fetch", "done": done, "total": total, "current": (e.get("title") or e["id"])[:80]})

    progress({"stage": "fetch", "done": 0, "total": total, "current": f"Found {total} videos"})
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda p: work(*p), enumerate(entries)))
    videos = [v for v in results if v]
    progress({"stage": "done", "done": total, "total": total, "current": "Done"})
    return {
        "kind": "playlist",
        "title": flat.get("title") or "Playlist",
        "uploader": flat.get("uploader") or flat.get("channel") or "",
        "url": flat.get("webpage_url") or url,
        "id": flat.get("id") or "",
        "videos": videos,
    }
