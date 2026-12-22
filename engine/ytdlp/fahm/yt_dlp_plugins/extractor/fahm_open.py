"""Public videos of four sites that yt-dlp alone asks a login for.

Each class first reads the page the site itself gives to everybody: the Vimeo player, the
Reddit embed, the Threads post page and the Snapchat share page. No account, no cookies.
Private videos stay private: then the normal yt-dlp reader runs and gives its own message.
The same file serves the PC, the cloud and the phone app (yt-dlp --plugin-dirs).
"""
import hashlib
import json
import re
from pathlib import Path

from yt_dlp.extractor.common import InfoExtractor
from yt_dlp.extractor.reddit import RedditIE
from yt_dlp.extractor.vimeo import VimeoIE
from yt_dlp.utils import ExtractorError, clean_html, float_or_none, int_or_none, unescapeHTML

PAGE = {'Accept': 'text/html,application/xhtml+xml', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': 'none'}

# Phone app only: some sites refuse the Python inside the app. The app then opens the page with
# Android's own web client, puts it in this folder and tries again (Grab.kt).
PAGES = Path(__file__).resolve().parents[3] / 'pages'


def read_page(ie, url, vid, note):
    f = PAGES / hashlib.sha1(url.encode()).hexdigest()
    if f.is_file():
        return f.read_text(encoding='utf-8')
    try:
        return ie._download_webpage(url, vid, note, headers=PAGE)
    except ExtractorError as e:
        if PAGES.is_dir():
            raise NeedPage(f'FAHM_PAGE {url} ', expected=True) from e
        raise


class NeedPage(ExtractorError):
    pass


class _VimeoFahmIE(VimeoIE, plugin_name='fahm'):
    def _real_extract(self, url):
        m = self._match_valid_url(url).groupdict()
        try:
            return self._open(m['id'], m.get('unlisted_hash') or (re.search(r'[?&]h=([\da-f]+)', url) or [None, None])[1])
        except NeedPage:
            raise
        except ExtractorError as e:
            self.to_screen(f'open player: {e.orig_msg}')
        return super()._real_extract(url)

    def _open(self, vid, unlisted):
        j = json.loads(read_page(self, f'https://player.vimeo.com/video/{vid}/config' + (f'?h={unlisted}' if unlisted else ''), vid, 'Reading the public player'))
        v, files = j.get('video') or {}, (j.get('request') or {}).get('files') or {}
        formats = [{'url': p['url'], 'format_id': f'http-{p.get("height")}', 'height': int_or_none(p.get('height')), 'width': int_or_none(p.get('width')), 'ext': 'mp4'}
                   for p in files.get('progressive') or [] if p.get('url')]
        for cdn in ((files.get('hls') or {}).get('cdns') or {}).values():
            u = cdn.get('avc_url') or cdn.get('url')
            if u:
                formats += [f for f in self._extract_m3u8_formats(u, vid, 'mp4', m3u8_id='hls', fatal=False) if not f.get('has_drm')]
            if formats:
                break
        if not formats:
            raise ExtractorError('no open file', expected=True)
        self._remove_duplicate_formats(formats)
        return {'id': vid, 'title': v.get('title') or f'Vimeo {vid}', 'uploader': (v.get('owner') or {}).get('name'),
                'duration': int_or_none(v.get('duration')), 'formats': formats, 'webpage_url': f'https://vimeo.com/{vid}'}


class _RedditFahmIE(RedditIE, plugin_name='fahm'):
    def _real_extract(self, url):
        slug, vid = self._match_valid_url(url).group('slug', 'id')
        try:
            return self._open(slug, vid)
        except NeedPage:
            raise
        except ExtractorError as e:
            self.to_screen(f'open embed: {e.orig_msg}')
        return super()._real_extract(url)

    def _open(self, slug, vid):
        page = unescapeHTML(read_page(self, f'https://embed.reddit.com/{slug}/', vid, 'Reading the public embed'))
        if re.search(r'"?(?:nsfw|over_?18)"?\s*[=:]\s*"?true', page, re.I):
            raise ExtractorError('age limit', expected=True)
        formats = []
        hls = re.search(r'https://v\.redd\.it/[\w-]+/HLSPlaylist\.m3u8[^\s"\'<>\\]*', page)
        if hls:
            formats = self._extract_m3u8_formats(hls[0], vid, 'mp4', m3u8_id='hls', fatal=False)
        if not formats:
            formats = [{'url': u, 'format_id': f'mp4-{i}', 'ext': 'mp4'}
                       for i, u in enumerate(dict.fromkeys(re.findall(r'https://packaged-media\.redd\.it/[^\s"\'<>\\]+\.mp4[^\s"\'<>\\]*', page)))]
        if not formats:
            raise ExtractorError('no open file', expected=True)
        title = (self._html_search_regex(r'(?s)<shreddit-post[^>]*\spost-title="([^"]+)"', page, 'title', default=None)
                 or self._html_search_regex(r'(?s)<h1[^>]*>(.+?)</h1>', page, 'title', default=None)
                 or self._html_extract_title(page, default=None) or f'Reddit {vid}')
        return {'id': vid, 'title': clean_html(title), 'formats': formats, 'webpage_url': f'https://www.reddit.com/{slug}/',
                'uploader': self._search_regex(r'\sauthor="([^"]+)"', page, 'uploader', default=None)}


class RedditLinkFahmIE(InfoExtractor):
    # the Share button of the Reddit app gives /s/ links; redd.it and v.redd.it are the short ones
    _VALID_URL = r'https?://(?:(?:\w+\.)?reddit\.com/r/[^/]+/s/(?P<share>\w+)|redd\.it/(?P<post>\w+)|v\.redd\.it/(?P<id>\w+))'

    def _real_extract(self, url):
        m = self._match_valid_url(url)
        if m['id']:
            formats = self._extract_m3u8_formats(f'https://v.redd.it/{m["id"]}/HLSPlaylist.m3u8', m['id'], 'mp4', m3u8_id='hls')
            return {'id': m['id'], 'title': 'Reddit video', 'formats': formats, 'webpage_url': url, 'extractor_key': 'Reddit'}
        vid = m['share'] or m['post']
        page = f'https://www.reddit.com/comments/{vid}' if m['post'] else url
        real = self._request_webpage(page, vid, 'Following the short link', headers=PAGE).url
        if '/comments/' not in real:
            raise ExtractorError('This Reddit link is gone or private', expected=True)
        return self.url_result(real, 'Reddit')


class SnapchatFahmIE(InfoExtractor):  # not an override: yt-dlp does not know the /@name/spotlight/ links
    _VALID_URL = r'https?://(?:www\.)?snapchat\.com/(?:@[\w.-]+/)?spotlight/(?P<id>[\w-]+)'

    def _real_extract(self, url):
        vid = self._match_id(url)
        page = read_page(self, url, vid, 'Reading the share page')
        src = self._og_search_video_url(page, default=None)
        if not src:
            raise ExtractorError('This Snap is private or gone', expected=True)
        ld = {}
        for raw in re.findall(r'(?s)<script[^>]+application/ld\+json[^>]*>(.+?)</script>', page):
            d = self._parse_json(raw, vid, fatal=False) or {}
            if isinstance(d, dict) and d.get('@type') == 'VideoObject':
                ld = d
        who = ld.get('creator') if isinstance(ld.get('creator'), dict) else {}
        return {'id': vid, 'url': src, 'ext': 'mp4', 'webpage_url': url, 'extractor_key': 'Snapchat',
                'title': ld.get('name') or self._og_search_title(page, default=None) or 'Snapchat video',
                'description': ld.get('description') or self._og_search_description(page, default=None),
                'uploader': who.get('alternateName') or who.get('name') or self._search_regex(r'snapchat\.com/@([\w.-]+)/', url, 'uploader', default=None)}


class ThreadsIE(InfoExtractor):
    _VALID_URL = r'https?://(?:www\.)?threads\.(?:net|com)/(?:@(?P<user>[\w.]+)/post|t)/(?P<id>[\w-]+)'

    def _real_extract(self, url):
        vid = self._match_id(url)
        page = read_page(self, url, vid, 'Reading the post')
        post = None
        for raw in re.findall(r'(?s)<script[^>]+application/json[^>]*>(.+?)</script>', page):
            if vid in raw and 'video_versions' in raw:
                post = self._find(json.loads(raw), vid)
                if post:
                    break
        if not post:
            raise ExtractorError('This post is private or wants a login', expected=True)
        formats, seen = [], set()
        for m in [post, *(post.get('carousel_media') or [])]:
            for v in m.get('video_versions') or []:
                if v.get('url') and v['url'] not in seen:
                    seen.add(v['url'])
                    formats.append({'url': v['url'], 'format_id': str(len(formats)), 'ext': 'mp4', 'height': int_or_none(v.get('height'))})
            if formats:
                break
        if not formats:
            raise ExtractorError('This post has no video in it', expected=True)
        text, who = ((post.get('caption') or {}).get('text') or '').strip(), (post.get('user') or {}).get('username')
        return {'id': vid, 'title': text.split('\n')[0][:100] or f'Threads post by {who or "?"}', 'description': text, 'uploader': who,
                'duration': float_or_none(post.get('video_duration')), 'formats': formats, 'webpage_url': url}

    def _find(self, node, code):
        stack = [node]
        while stack:
            n = stack.pop()
            if isinstance(n, dict):
                if n.get('code') == code and ('video_versions' in n or 'carousel_media' in n):
                    return n
                stack.extend(n.values())
            elif isinstance(n, list):
                stack.extend(n)
        return None
