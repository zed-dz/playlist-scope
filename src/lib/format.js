// Pure formatters - no React, no hooks.
export const formatNum = (n) => {
  if (n == null) return '—';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
};

export const formatChars = (n) => {
  if (!n) return '—';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + 'K';
  return String(n);
};

export const formatDuration = (sec) => {
  if (!sec) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
};

export const formatDateAgo = (iso) => {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const days = Math.floor(diff / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  return d.toLocaleDateString();
};

export const slugify = (s) =>
  (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 40);

export { parseYouTubeUrl } from './links.js';

// Only YouTube videos have a YouTube picture. Files and other sites (id "file-…", "vid-…") get a plain wave picture.
const FILE_THUMB = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#1c1815"/><g fill="#d4a373">' + [30, 60, 90, 50, 110, 70, 40, 95, 65, 35].map((h, i) => `<rect x="${70 + i * 18}" y="${90 - h / 2}" width="8" height="${h}" rx="4"/>`).join('') + '</g></svg>');
export const thumb = (id, q = 'hq') => !/^(?!vid-|file-)[\w-]{11}$/.test(String(id || '')) ? FILE_THUMB : `https://i.ytimg.com/vi/${id}/${q}default.jpg`;
