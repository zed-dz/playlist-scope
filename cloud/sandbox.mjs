// PC-side control of the cloud engine in a Vercel Sandbox.
//   node cloud/sandbox.mjs setup   < secrets.env   (create + install, store the engine secrets, snapshot)
//   node cloud/sandbox.mjs update | start | stop | status
// Auth: VERCEL_TOKEN + VERCEL_TEAM_ID + VERCEL_PROJECT_ID in the environment (cloud/run.py sets them).
import { getSandbox, install, update, start, stop, status, ENGINE_ENV } from '../api/_lib/sandbox-engine.js';

const log = (s) => s.trim() && console.log(s.trim().split('\n').slice(-3).join('\n'));
const token = process.env.PS_ACCESS_TOKEN;
const cmd = process.argv[2];

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks);
}

if (cmd === 'setup') {
  const secrets = await readStdin();
  const t = Date.now();
  const sbx = await getSandbox({ create: false }).catch(() => null) || await getSandbox({ create: true });
  await install(sbx, log);  // safe to run again: skips what is there
  await sbx.writeFiles([{ path: ENGINE_ENV.PS_SECRETS_FILE, content: secrets }]);
  console.log('installed in', Math.round((Date.now() - t) / 1000), 's');
  const r = await sbx.stop();
  console.log('stopped; snapshot', r?.snapshot?.id ? 'saved' : 'unknown');
} else if (cmd === 'update') {
  const sbx = await getSandbox();
  await update(sbx, log);
  console.log('updated');
} else if (cmd === 'start') {
  const r = await start({ token, minutes: Number(process.argv[3] || 60), waitSec: 240 });
  console.log(JSON.stringify(r));
} else if (cmd === 'stop') {
  console.log(JSON.stringify(await stop()));
} else if (cmd === 'status') {
  console.log(JSON.stringify(await status()));
} else {
  console.log('usage: node cloud/sandbox.mjs setup|update|start|stop|status');
}
