// Vercel function: /api/share. Saves a transcript and returns its /v/<id> page.
import handle from './_lib/share.js';
import { guard } from './_lib/guard.js';

const run = (req) => guard(req, { bucket: 'share', limit: 10 }) || handle(req);
export const POST = run;
export const OPTIONS = run;
export const GET = run;
