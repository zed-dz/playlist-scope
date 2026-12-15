// Vercel function: /api/usage. Limits left (Supadata credits, AI keys, YouTube status).
import handle from './_lib/usage.js';
import { guard } from './_lib/guard.js';

const run = (req) => guard(req, { bucket: 'usage', limit: 30 }) || handle(req);
export const GET = run;
export const OPTIONS = run;
