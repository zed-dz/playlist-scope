// Vercel function: /api/youtube. Free YouTube details, captions and playlist lists (no key).
import handle from './_lib/youtube-free.js';

export const POST = (req) => handle(req);
export const OPTIONS = (req) => handle(req);
export const GET = (req) => handle(req);
