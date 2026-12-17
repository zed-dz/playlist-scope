// Vercel function: /api/stt — cloud speech-to-text for the phone when the PC is off.
// The logic lives in _lib/stt-core.js (web Request -> Response).
import handle from './_lib/stt-core.js';
import { guard } from './_lib/guard.js';

// A 2-hour lecture is ~12 transcribe calls + start + delete: 40 a minute is plenty.
const run = (req) => guard(req, { bucket: 'stt', limit: 40 }) || handle(req);
export const POST = run;
export const OPTIONS = run;
