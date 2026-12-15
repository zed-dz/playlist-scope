// Vercel function: /api/youtube. Free YouTube details, captions and playlist lists (no key).
import handle from './_lib/youtube-free.js';
import { guard } from './_lib/guard.js';

// A 200-video playlist makes ~200 calls in a minute or two.
const run = (req) => guard(req, { bucket: 'youtube', limit: 300 }) || handle(req);
export const POST = run;
export const OPTIONS = run;
export const GET = run;
