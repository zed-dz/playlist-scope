// Vercel function: /api/claude. The logic lives in _lib/claude-proxy.js (web Request -> Response).
import handle from './_lib/claude-proxy.js';

export const POST = (req) => handle(req);
export const OPTIONS = (req) => handle(req);
export const GET = (req) => handle(req);
