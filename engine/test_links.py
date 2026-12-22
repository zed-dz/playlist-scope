"""Video links from every site, and the free GPU helpers. No internet needed."""
import free_gpu
import media
import pytest


@pytest.mark.parametrize("url,ok", [
    ("https://www.youtube.com/shorts/lhRq-Y1Edf4", True), ("https://vm.tiktok.com/ZMabc/", True),
    ("https://www.instagram.com/reel/CDUMkliABpa/?igsh=1", True), ("https://fb.watch/abc/", True),
    ("https://x.com/a/status/1", True), ("https://binbaz.org.sa/fatwas/1", False),
    ("https://netflix.com/watch/1", False), ("https://evil.com/?u=https://youtube.com/", False), ("youtube.com", False)])
def test_video_sites(url, ok):
    assert media.is_video_site(url) is ok


def test_ids_never_look_like_youtube():
    assert media.video_id({"id": "lhRq-Y1Edf4", "extractor_key": "Youtube"}) == "lhRq-Y1Edf4"
    assert media.video_id({"id": "Chunk8-jurw", "extractor_key": "Instagram"}) == "vid-instagram-chunk8-jurw"
    assert "/" not in media.video_id({"id": "a/b:c", "extractor_key": "X"})


@pytest.mark.parametrize("title,desc,want", [
    ("11 reactions | معنى حسبي الله", "", "معنى حسبي الله"), ("#a #b", "#c\nحكم أكل السمك", "حكم أكل السمك"),
    ("Video by someone", "A real first line", "A real first line"), ("#a", "", "TikTok · me")])
def test_titles(title, desc, want):
    assert media.nice_title({"extractor_key": "TikTok", "title": title, "description": desc, "uploader": "me"}) == want


def test_errors_are_plain():
    assert "adults" in media.why(Exception("age limit"))
    assert "login" in media.why(Exception("[Reddit] Account authentication is required. Use --cookies"))
    assert "login" in media.why(Exception("Instagram sent an empty media response"))
    assert "no sound" in media.why(Exception("no sound"))
    assert media.no_sound({"acodec": "none", "vcodec": None}) and not media.no_sound({"acodec": None, "vcodec": None})


def test_free_gpu_cuts_at_silence():
    parts = free_gpu.cuts(3000, [(1190, 1194), (1300, 1301), (2410, 2412)], 1200)
    assert parts[0] == (0.0, 1192.0) and parts[-1][1] == 3000
    assert all(a[1] == b[0] for a, b in zip(parts, parts[1:]))
    assert free_gpu.cuts(1400, [], 1200) == [(0.0, 1400)]


def test_free_gpu_waits_as_told():
    assert free_gpu.quota_wait("Try again in 5:12:33") == 5 * 3600 + 12 * 60 + 33
    assert free_gpu.quota_wait("in 1 day, 0:00:10") == 86410
    assert free_gpu.quota_wait("no time given") == 3600


@pytest.mark.parametrize("url,key", [
    ("https://vimeo.com/76979871", "Vimeo"), ("https://www.reddit.com/r/videos/comments/6rrwyj/x/", "Reddit"),
    ("https://www.reddit.com/r/videos/s/AbC123", "RedditLinkFahm"), ("https://redd.it/6rrwyj", "RedditLinkFahm"),
    ("https://www.threads.com/@natgeo/post/DhN-hMXnbMw", "Threads"), ("https://www.threads.net/t/DhN-hMXnbMw", "Threads"),
    ("https://www.snapchat.com/@a.b/spotlight/W7_ab-c", "SnapchatFahm"), ("https://www.snapchat.com/spotlight/W7_ab-c", "SnapchatFahm")])
def test_our_readers_are_used(url, key):
    import yt_dlp
    with yt_dlp.YoutubeDL({"quiet": True}) as y:
        ie = next(i for i in y._ies.values() if i.suitable(url))
        got = y.get_info_extractor(ie.ie_key())
    assert ie.ie_key() == key and "fahm_open" in type(got).__module__
