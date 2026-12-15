// Vercel function: /api/transcript. Supadata fallback (paid after the free quota), so it is guarded.
import handle from './_lib/transcript-proxy.js';
import { guard } from './_lib/guard.js';

const run = (req) => guard(req, { bucket: 'supadata', limit: 40 }) || handle(req);
export const POST = run;
export const OPTIONS = run;
export const GET = run;
