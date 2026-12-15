// Vercel function: /api/claude. The logic lives in _lib/claude-proxy.js (web Request -> Response).
import handle from './_lib/claude-proxy.js';
import { guard } from './_lib/guard.js';

const run = (req) => guard(req, { bucket: 'ai', limit: 90 }) || handle(req);
export const POST = run;
export const OPTIONS = run;
export const GET = run;
