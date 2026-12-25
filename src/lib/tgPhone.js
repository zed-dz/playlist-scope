// Telegram on the phone, without the PC: a small wrapper over @mtcute/web.
// mtcute talks to Telegram's data centres over WebSocket (like web.telegram.org)
// and keeps the session in IndexedDB ('ps-telegram'), so a login survives app
// restarts. It is loaded with import() so it never grows the main bundle.
//
// api_id / api_hash are typed once by the user (my.telegram.org) and kept in
// localStorage on this device only. Nothing is prefilled.
import { native } from './native.js';

const LS_APP = 'ps_tgp_app';
const SS_LOGIN = 'ps_tgp_login'; // { phone, phoneCodeHash } while a code is pending
const STORAGE = 'ps-telegram';

let lib = null;
let client = null;
let clientFor = '';
const mediaCache = new Map(); // `${chatId}:${msgId}` -> mtcute media (for download)

const loadLib = () => (lib ||= import('@mtcute/web'));

// ------------------------------------------------------------------ app id
export function getApp() {
  try { const a = JSON.parse(localStorage.getItem(LS_APP) || 'null'); return a && a.apiId && a.apiHash ? a : null; } catch { return null; }
}
export function saveApp(apiId, apiHash) {
  const id = Number(String(apiId).trim());
  const hash = String(apiHash).trim();
  if (!Number.isInteger(id) || id <= 0) throw new Error('api_id is a number, like 1234567.');
  if (!/^[0-9a-f]{32}$/i.test(hash)) throw new Error('api_hash is 32 letters and numbers.');
  localStorage.setItem(LS_APP, JSON.stringify({ apiId: id, apiHash: hash }));
  return { apiId: id, apiHash: hash };
}
export async function forgetApp() {
  await disconnect();
  try { localStorage.removeItem(LS_APP); sessionStorage.removeItem(SS_LOGIN); } catch { /* ignore */ }
}

// ------------------------------------------------------------------ client
export async function connect(apiId = getApp()?.apiId, apiHash = getApp()?.apiHash) {
  if (!apiId || !apiHash) throw new Error('Add your Telegram api_id and api_hash first.');
  const key = `${apiId}:${apiHash}`;
  if (client && clientFor === key) return client;
  await disconnect();
  const { TelegramClient } = await loadLib();
  client = new TelegramClient({ apiId: Number(apiId), apiHash: String(apiHash), storage: STORAGE, disableUpdates: true });
  clientFor = key;
  await client.connect();
  return client;
}
export async function disconnect() {
  const c = client; client = null; clientFor = '';
  if (c) { try { await c.destroy(); } catch { /* ignore */ } }
}
// A quick "can we reach Telegram" check that needs no login.
export async function ping() {
  const c = await connect();
  const dc = await c.call({ _: 'help.getNearestDc' });
  return { country: dc.country, thisDc: dc.thisDc, nearestDc: dc.nearestDc };
}

const rpcText = (e) => String(e?.text || e?.message || '');
export function friendlyTg(e) {
  const t = rpcText(e);
  if (/PHONE_NUMBER_INVALID/.test(t)) return 'That phone number is not valid. Use the full number with + and the country code.';
  if (/PHONE_CODE_INVALID/.test(t)) return 'The code is wrong. Check it and try again.';
  if (/PHONE_CODE_EXPIRED/.test(t)) return 'The code expired. Ask for a new code.';
  if (/PASSWORD_HASH_INVALID/.test(t)) return 'The password is wrong.';
  if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/.test(t)) return 'Telegram did not accept this api_id / api_hash. Check them on my.telegram.org.';
  if (/FLOOD_WAIT|FLOOD_PREMIUM_WAIT/.test(t)) {
    const sec = Number(e?.seconds) || Number(t.match(/_(\d+)/)?.[1]) || 0;
    return sec ? `Telegram asks to wait ${sec >= 120 ? `${Math.ceil(sec / 60)} minutes` : `${sec} seconds`}, then try again.` : 'Telegram asks to wait a little, then try again.';
  }
  if (/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED/.test(t)) return 'You are logged out. Log in again.';
  if (/CHANNEL_PRIVATE|CHAT_FORBIDDEN/.test(t)) return 'You cannot open this channel (it is private or you left it).';
  if (/network|websocket|timeout|Failed to fetch/i.test(t)) return 'Could not reach Telegram. Check the internet.';
  return t || 'Telegram error.';
}

// ------------------------------------------------------------------ login
export function cancelLogin() { try { sessionStorage.removeItem(SS_LOGIN); } catch { /* ignore */ } }
export function pendingLogin() {
  try { return JSON.parse(sessionStorage.getItem(SS_LOGIN) || 'null'); } catch { return null; }
}
const userInfo = (u) => u && ({
  id: u.id, name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username || 'Telegram',
  username: u.username || null, phone: u.phoneNumber || null,
});

export async function me() {
  const c = await connect();
  try { return userInfo(await c.getMe()); }
  catch (e) { if (/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED|401/.test(rpcText(e)) || e?.code === 401) return null; throw e; }
}

export async function sendCode(phone) {
  const c = await connect();
  const p = String(phone).replace(/[^\d+]/g, '');
  const sent = await c.sendCode({ phone: p });
  if (sent && !sent.phoneCodeHash) return { done: true, user: userInfo(sent) };
  sessionStorage.setItem(SS_LOGIN, JSON.stringify({ phone: p, phoneCodeHash: sent.phoneCodeHash }));
  return { done: false, type: sent.type, length: sent.length || 5, timeout: sent.timeout || 0 };
}

export async function signIn(code) {
  const c = await connect();
  const pend = pendingLogin();
  if (!pend) throw new Error('Ask for a code first.');
  try {
    const u = await c.signIn({ phone: pend.phone, phoneCodeHash: pend.phoneCodeHash, phoneCode: String(code).replace(/\D/g, '') });
    sessionStorage.removeItem(SS_LOGIN);
    return { done: true, user: userInfo(u) };
  } catch (e) {
    if (/SESSION_PASSWORD_NEEDED/.test(rpcText(e))) {
      sessionStorage.removeItem(SS_LOGIN);
      let hint = '';
      try { hint = (await c.call({ _: 'account.getPassword' })).hint || ''; } catch { /* ignore */ }
      return { done: false, needPassword: true, hint };
    }
    throw e;
  }
}

export async function checkPassword(pw) {
  const c = await connect();
  return { done: true, user: userInfo(await c.checkPassword(String(pw))) };
}

// Log this phone in with the PC's Telegram account, with no code: the phone asks
// Telegram for a login token (the same as a "scan this QR" login) and the paired
// PC approves it (engine /api/telegram/accept-login). The phone gets its OWN
// session, so it keeps working when the PC is off. Needs the phone app + pairing.
export async function linkFromPc({ askPassword, onStage = () => {} } = {}) {
  onStage('Asking your PC…');
  const app = await native.pcRequest('GET', '/api/telegram/phone-app');
  saveApp(app.api_id, app.api_hash);
  const c = await connect();
  const already = await me();
  if (already) return already;
  const creds = { _: 'auth.exportLoginToken', apiId: Number(app.api_id), apiHash: String(app.api_hash), exceptIds: [] };
  const b64url = (bytes) => {
    let s = ''; for (const x of bytes) s += String.fromCharCode(x);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const finish = async () => {
    const [self] = await c.call({ _: 'users.getUsers', id: [{ _: 'inputUserSelf' }] });
    await c.notifyLoggedIn(self);
    return me();
  };
  const withPassword = async () => {
    onStage('Your Telegram has a two-step password.');
    const pw = await askPassword();
    onStage('Checking the password…');
    return userInfo(await c.checkPassword(String(pw)));
  };
  // Polls instead of waiting for a push update (updates are off in this client).
  for (let round = 0; round < 3; round++) {
    let res;
    try { res = await c.call(creds); } catch (e) { if (/SESSION_PASSWORD_NEEDED/.test(rpcText(e))) return withPassword(); throw e; }
    if (res._ === 'auth.loginTokenSuccess') return finish();
    if (res._ !== 'auth.loginToken') throw new Error('Telegram gave an unexpected answer. Try again.');
    onStage('Your PC is approving this phone…');
    await native.pcRequest('POST', '/api/telegram/accept-login', { token: b64url(res.token) });
    onStage('Approved. Finishing the login…');
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, i ? 1500 : 500));
      let r2;
      try { r2 = await c.call(creds); } catch (e) { if (/SESSION_PASSWORD_NEEDED/.test(rpcText(e))) return withPassword(); throw e; }
      if (r2._ === 'auth.loginTokenSuccess') return finish();
      if (r2._ === 'auth.loginTokenMigrateTo') {
        await c.changePrimaryDc(r2.dcId);
        try { await c.call({ _: 'auth.importLoginToken', token: r2.token }); }
        catch (e) { if (/SESSION_PASSWORD_NEEDED/.test(rpcText(e))) return withPassword(); throw e; }
        return finish();
      }
      // still auth.loginToken: not accepted yet, or a new token (the old one expired) -> outer round
      if (b64url(r2.token) !== b64url(res.token)) break;
    }
  }
  throw new Error('The PC approved, but Telegram did not finish the login. Try again.');
}

export async function logout() {
  try { const c = await connect(); await c.logOut(); } catch { /* already out */ }
  await disconnect();
  try { sessionStorage.removeItem(SS_LOGIN); } catch { /* ignore */ }
}

// ------------------------------------------------------------------ channels
// Broadcast channels and groups the user is in (not private chats or bots).
export async function listChannels({ limit = 400 } = {}) {
  const c = await connect();
  const out = [];
  for await (const d of c.iterDialogs({ limit, archived: 'keep' })) {
    const p = d.peer;
    if (p?.type !== 'chat') continue;
    const kind = p.chatType;
    if (!['channel', 'supergroup', 'group', 'gigagroup'].includes(kind)) continue;
    out.push({ id: p.id, title: p.title || 'Untitled', username: p.username || null, kind, pinned: d.isPinned, unread: d.unreadCount || 0 });
  }
  return out;
}

// ------------------------------------------------------------------ posts
const KIND = { audio: 'audio', voice: 'voice', video: 'video' };
const EXT = { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'audio/wav': 'wav',
  'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/opus': 'opus', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
  'video/x-matroska': 'mkv', 'application/pdf': 'pdf' };

function firstLine(t) { return String(t || '').split('\n').map(s => s.trim()).find(Boolean) || ''; }

function postOf(chatId, chatTitle, msg) {
  const m = msg.media;
  if (!m) return null;
  let kind = KIND[m.type];
  if (!kind && m.type === 'document') {
    const mime = m.mimeType || '';
    if (mime === 'application/pdf' || /\.pdf$/i.test(m.fileName || '')) kind = 'pdf';
    else if (/^audio\//.test(mime)) kind = 'audio';
    else if (/^video\//.test(mime)) kind = 'video';
  }
  if (!kind) return null;
  if (kind === 'video' && (m.isRound || m.isAnimation || m.isLegacyGif)) return null;
  const mime = m.mimeType || (kind === 'voice' ? 'audio/ogg' : kind === 'pdf' ? 'application/pdf' : '');
  const caption = msg.text || '';
  const date = Math.floor(+msg.date / 1000);
  const fileName = m.fileName || '';
  const title = (kind === 'audio' && m.title) || firstLine(caption) || fileName.replace(/\.[a-z0-9]{2,5}$/i, '')
    || `${kind === 'voice' ? 'Voice note' : kind === 'video' ? 'Video' : kind === 'pdf' ? 'Document' : 'Audio'} ${new Date(date * 1000).toISOString().slice(0, 10)}`;
  const ext = EXT[mime] || (fileName.match(/\.([a-z0-9]{2,5})$/i)?.[1]) || (kind === 'video' ? 'mp4' : kind === 'pdf' ? 'pdf' : 'ogg');
  let link = '';
  try { link = msg.link; } catch { /* private group: no link */ }
  const post = {
    key: `${chatId}:${msg.id}`, id: msg.id, chatId, chatTitle, kind, title: title.slice(0, 200), caption,
    date, size: m.fileSize || 0, duration: m.duration || 0, mime, name: safeName(fileName || `${title.slice(0, 60)}.${ext}`, ext), link,
  };
  mediaCache.set(post.key, m);
  return post;
}

function safeName(n, ext) {
  let s = String(n).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'file';
  if (!/\.[a-z0-9]{2,5}$/i.test(s)) s += `.${ext}`;
  return s;
}

// Newest first. Pass the returned `next` back as `offset` to load older posts.
// Reads up to `scan` messages per call and returns at most ~`want` lessons.
export async function listMedia(chatId, { offset, want = 40, scan = 400, chatTitle = '' } = {}) {
  const c = await connect();
  const posts = [];
  let next = offset || undefined;
  let read = 0;
  while (read < scan && posts.length < want) {
    const page = await c.getHistory(chatId, { limit: 100, offset: next });
    read += page.length;
    for (const msg of page) { const p = postOf(chatId, chatTitle, msg); if (p) posts.push(p); }
    next = page.next;
    if (!next || !page.length) { next = null; break; }
  }
  return { posts, next: next || null };
}

// Re-read one post (after a reload the cached media handle is gone).
async function mediaFor(post) {
  const hit = mediaCache.get(post.key);
  if (hit) return hit;
  const c = await connect();
  const [msg] = await c.getMessages(post.chatId, [post.id]);
  if (!msg?.media) throw new Error('This post is gone from the channel.');
  postOf(post.chatId, post.chatTitle, msg);
  return mediaCache.get(post.key);
}

// One post by its address: a lesson of the PC is `tg-<chat>-<message>`. chat: -100… or a public name.
export async function postAt(chat, id) {
  const c = await connect();
  const read = async () => (await c.getMessages(chat, [id]))[0];
  let msg;
  try { msg = await read(); }
  catch (e) {
    if (typeof chat !== 'number' || !/peer|CHANNEL_INVALID/i.test(`${e?.name} ${rpcText(e)}`)) throw e;
    await listChannels({ limit: Infinity });       // this phone does not know the channel yet: the list of chats tells it
    msg = await read();
  }
  const post = msg?.media && postOf(chat, msg.chat?.title || '', msg);
  if (!post) throw new Error('This post is gone from the channel.');
  return post;
}

function bytesToB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

// Download a post's file. In the phone app (bridge v2) chunks go straight to a
// file in app storage (never one big Blob in JS memory) -> { path }. In a normal
// browser -> { blob }. onProgress(fraction 0..1, bytes, total).
export async function download(post, onProgress, { signal } = {}) {
  const c = await connect();
  const media = await mediaFor(post);
  const total = post.size || media.fileSize || 0;
  const report = (got) => onProgress?.(total ? Math.min(1, got / total) : 0, got, total);
  const it = c.downloadAsIterable(media, { abortSignal: signal, fileSize: total || undefined });
  if (native.ok) {
    const h = window.PSNative.fileOpen(post.name);
    let buf = [];
    let bufLen = 0;
    let got = 0;
    const flush = () => {
      if (!bufLen) return;
      const one = new Uint8Array(bufLen);
      let at = 0;
      for (const b of buf) { one.set(b, at); at += b.length; }
      window.PSNative.fileAppend(h, bytesToB64(one));
      buf = []; bufLen = 0;
    };
    try {
      for await (const chunk of it) {
        buf.push(chunk); bufLen += chunk.length; got += chunk.length;
        if (bufLen >= 512 * 1024) flush();
        report(got);
      }
      flush();
    } catch (e) {
      try { const p = window.PSNative.fileClose(h); native.deleteFile(p); } catch { /* ignore */ }
      throw e;
    }
    const path = window.PSNative.fileClose(h);
    native.playing(path);                        // Telegram gives it again: it may go when nobody uses it
    onProgress?.(1, got, got);
    return { path, name: post.name, mime: post.mime, size: got };
  }
  const parts = [];
  let got = 0;
  for await (const chunk of it) { parts.push(chunk); got += chunk.length; report(got); }
  const blob = new Blob(parts, { type: post.mime || 'application/octet-stream' });
  onProgress?.(1, got, got);
  return { blob, name: post.name, mime: post.mime, size: got };
}
