// One place that understands links. Used by every "paste a link" box and the share sheet.

// The link inside a pasted text ("Look at this! https://…"), with https:// added when it is missing.
export function firstLink(text) {
  const t = String(text || '').trim();
  const m = t.match(/https?:\/\/[^\s<>"']+/i)?.[0];
  if (m) return m.replace(/[).,;!؟،]+$/, '');
  return /^(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?$/i.test(t) ? `https://${t}` : '';
}

const YT_HOST = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;
const YT_ID = /^[\w-]{11}$/;

const hostOf = (url) => { try { return new URL(firstLink(url)).hostname; } catch { return ''; } };
export const isYouTubeLink = (url) => YT_HOST.test(hostOf(url));

// watch?v=, youtu.be/, /shorts/, /live/, /embed/, m. and music. links, and playlists.
export function parseYouTubeUrl(url) {
  let u;
  try { u = new URL(firstLink(url)); } catch { return null; }
  if (!YT_HOST.test(u.hostname)) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  let id = u.searchParams.get('v') || '';
  if (!id && /youtu\.be$/i.test(u.hostname)) id = parts[0] || '';
  if (!id && /^(shorts|live|embed|v|e|reel|reels)$/i.test(parts[0] || '')) id = parts[1] || '';
  if (!YT_ID.test(id)) id = '';
  const list = u.searchParams.get('list');
  if (list) return { type: id ? 'playlist_with_video' : 'playlist', list, id: id || null };
  return id ? { type: 'video', id } : null;
}

// Sites whose links are a video or a sound, not a page to read.
const VIDEO_SITES = /(^|\.)(tiktok\.com|instagram\.com|facebook\.com|fb\.watch|fb\.com|x\.com|twitter\.com|vimeo\.com|dailymotion\.com|dai\.ly|reddit\.com|redd\.it|snapchat\.com|threads\.(net|com)|linkedin\.com|lnkd\.in|pinterest\.[a-z.]+|pin\.it|twitch\.tv|rumble\.com|bilibili\.(com|tv)|b23\.tv|soundcloud\.com|streamable\.com|odysee\.com|bitchute\.com|vk\.com|vkvideo\.ru|ok\.ru|rutube\.ru|likee\.video|kwai\.com|bsky\.app|tumblr\.com|9gag\.com|kick\.com|ted\.com|archive\.org|loom\.com|mixcloud\.com|podcasts\.apple\.com|douyin\.com|triller\.co)$/i;
export const isVideoLink = (url) => isYouTubeLink(url) || VIDEO_SITES.test(hostOf(url));

const NAMES = { 'youtu.be': 'YouTube', youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', 'fb.watch': 'Facebook', x: 'X', twitter: 'X', linkedin: 'LinkedIn', soundcloud: 'SoundCloud', reddit: 'Reddit', vimeo: 'Vimeo', snapchat: 'Snapchat', threads: 'Threads' };
export function siteName(url) {
  const h = hostOf(url).replace(/^(www|m|vm|vt|web|mobile)\./i, '');
  return NAMES[h] || NAMES[h.split('.').at(-2)] || h || 'this site';
}

// Why a video did not come, in plain words.
const LOGIN = /log.?in|logged.?in|empty media|sign.?in|cookies|authentication|private|not available|unsupported url|\b403\b|blocked/i;
export function grabError(url, msg) {
  const site = siteName(url);
  if (/age|confirm your age/i.test(msg) && !/page/i.test(msg)) return new Error('This video is for adults only. Fahm does not open it.');
  if (/no sound/i.test(msg)) return new Error(`This ${site} video has no sound, so there are no words to write.`);
  if (LOGIN.test(msg)) return new Error(`${site} did not give this video (private, or it wants a login). Save the video on the phone, then share the file to Fahm.`);
  return new Error(`This ${site} link did not give a video. ${String(msg).replace(/^ERROR:\s*/, '').slice(0, 140)}`);
}
