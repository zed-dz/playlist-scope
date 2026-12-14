// Vercel function: /api/transcript. The logic lives in _lib/transcript-proxy.js (web Request -> Response).
import handle from './_lib/transcript-proxy.js';

export const POST = (req) => handle(req);
export const OPTIONS = (req) => handle(req);
export const GET = (req) => handle(req);
