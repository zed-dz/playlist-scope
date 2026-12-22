// The full Fahm engine (same code, same Whisper turbo, same checks, same packs) in a Vercel
// Sandbox, for when the PC is off. No GPU there: Whisper runs on the owner's free Hugging Face
// GPU (engine/free_gpu.py), or here on the CPUs in float32 (same quality, slower). The sandbox is persistent: installed tools, models and
// lessons stay in its snapshot between runs.
import { Sandbox } from '@vercel/sandbox';

export const NAME = 'fahm-engine';
export const PORT = 8775;
const ROOT = '/vercel/sandbox';
const REPO = `${ROOT}/playlist-scope`;
const VENV = `${ROOT}/venv`;
const DATA = `${ROOT}/data`;

export const ENGINE_ENV = {
  PS_HOST: '0.0.0.0',
  PS_PORT: String(PORT),
  PS_DATA_DIR: DATA,
  PS_DOWNLOAD_DIR: `${DATA}/downloads`,
  PS_SECRETS_FILE: `${DATA}/secrets.env`,
  PS_PUBLIC_HOST: '*',
  PS_WHISPER_BACKEND: 'local',
  PS_CLOUD: 'sandbox',
  HF_HOME: `${ROOT}/cache/hf`,
  PLAYWRIGHT_BROWSERS_PATH: `${ROOT}/cache/pw`,
  PYTHONUNBUFFERED: '1',
  UV_CACHE_DIR: `${ROOT}/cache/uv`,
  PATH: `${ROOT}/bin:/vercel/runtimes/node22/bin:/home/vercel-sandbox/.global/npm/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin`,
};

// Money guard. The Vercel plan includes a $20 monthly credit; this engine stops far below it, so
// the owner never pays extra. Prices (iad1): vercel.com/docs/sandbox/pricing, read 2026-12-22.
export const CAP_USD = Number(process.env.FAHM_VERCEL_CAP_USD) || 5;
const CPU_HOUR = 0.128, GB_HOUR = 0.0212, H = 3600e3;
export function sessionCost(s, now = Date.now()) {
  if (!s.startedAt) return 0;
  const hours = Math.max(0, ((s.stoppedAt || s.abortedAt || now) - s.startedAt) / H);
  // a running session has no CPU figure yet: count the most it can be
  const cpu = s.activeCpuDurationMs != null ? s.activeCpuDurationMs / H : hours * (s.vcpus || 8);
  return cpu * CPU_HOUR + hours * ((s.memory || 0) / 1024) * GB_HOUR;
}
export async function spentThisMonth(sbx) {
  const now = new Date();
  const from = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  let usd = 0;
  for await (const s of await sbx.listSessions({ limit: 50, sortOrder: 'desc' })) {
    if ((s.stoppedAt || Date.now()) < from) break;
    usd += sessionCost(s);
  }
  return Math.round(usd * 100) / 100;
}

const auth = () => (process.env.VERCEL_TOKEN
  ? { token: process.env.VERCEL_TOKEN, teamId: process.env.VERCEL_TEAM_ID, projectId: process.env.VERCEL_PROJECT_ID }
  : {});

async function sh(sbx, script, { sudo = false, log } = {}) {
  const r = await sbx.runCommand({ cmd: 'bash', args: ['-lc', script], sudo, env: ENGINE_ENV });
  const out = (await r.stdout()) + (await r.stderr());
  if (log) log(out.slice(-1500));
  if (r.exitCode !== 0) throw new Error(`step failed (${r.exitCode}): ${script.slice(0, 80)}\n${out.slice(-1500)}`);
  return out;
}

// Everything the engine needs, installed once (then kept by the snapshot).
// The sandbox is Amazon Linux 2023 (dnf, Python 3.9), so Python 3.13 comes from uv and
// ffmpeg is the static Linux build.
export async function install(sbx, log) {
  await sh(sbx, 'dnf install -y -q git tar xz nss atk at-spi2-atk cups-libs libdrm libxkbcommon libXcomposite libXdamage libXrandr libXfixes mesa-libgbm pango alsa-lib libxshmfence google-noto-sans-fonts >/dev/null', { sudo: true, log });
  await sh(sbx, `mkdir -p ${DATA} ${ROOT}/cache ${ROOT}/bin && (test -d ${REPO} || git clone -q --depth 1 https://github.com/zed-dz/playlist-scope.git ${REPO})`, { log });
  await sh(sbx, `test -x ${ROOT}/bin/ffmpeg || (cd ${ROOT}/cache && curl -sSL -o ff.tar.xz https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz && tar -xJf ff.tar.xz && cp ffmpeg-*-static/ffmpeg ffmpeg-*-static/ffprobe ${ROOT}/bin/ && rm -rf ff.tar.xz ffmpeg-*-static)`, { log });
  await sh(sbx, `test -x ${ROOT}/bin/uv || (curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=${ROOT}/bin UV_NO_MODIFY_PATH=1 sh)`, { log });
  await sh(sbx, `test -x ${VENV}/bin/python || ${ROOT}/bin/uv venv -q --python 3.13 ${VENV}`, { log });
  await sh(sbx, `${ROOT}/bin/uv pip install -q --python ${VENV}/bin/python -r ${REPO}/engine/requirements.txt`, { log });
  await sh(sbx, `${VENV}/bin/python -m playwright install chromium`, { log });
  await sh(sbx, 'command -v claude || npm install -g -s @anthropic-ai/claude-code', { log });
}

export async function update(sbx, log) {
  await sh(sbx, `cd ${REPO} && git fetch -q --depth 1 origin main && git reset -q --hard origin/main && ${ROOT}/bin/uv pip install -q --python ${VENV}/bin/python -r engine/requirements.txt`, { log });
}

export async function getSandbox({ create = false } = {}) {
  const opts = {
    name: NAME, ...auth(),
    resources: { vcpus: 8 }, ports: [PORT], timeout: 45 * 60 * 1000,
    persistent: true, keepLastSnapshots: { count: 1 }, snapshotExpiration: 0,
  };
  if (create) return Sandbox.getOrCreate({ ...opts, onCreate: (s) => install(s) });
  return Sandbox.get({ name: NAME, ...auth() });
}

export async function health(url, token) {
  try {
    const r = await fetch(`${url}/api/engine/health`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// Resume the sandbox, start the engine if it is not running, wait until it answers.
// cpus: 8 when it must listen by itself, 4 when the free GPU listens (half the price).
export async function start({ minutes = 60, token, waitSec = 90, cpus = 8 } = {}) {
  const sbx = await getSandbox();
  const url = sbx.domain(PORT);
  if (token && await health(url, token)) return { url, already: true };
  const spent = await spentThisMonth(sbx);
  if (spent >= CAP_USD) {
    throw Object.assign(new Error(`The cloud engine reached its monthly limit ($${CAP_USD}), so you never pay extra. Use "This phone only" until the 1st.`), { status: 402 });
  }
  await sbx.update({ timeout: minutes * 60 * 1000, resources: { vcpus: cpus } });
  await sbx.runCommand({
    cmd: 'bash', args: ['-lc', `cd ${REPO} && exec ${VENV}/bin/python engine/server.py >> ${DATA}/engine.log 2>&1`],
    env: ENGINE_ENV, detached: true,
  });
  const until = Date.now() + waitSec * 1000;
  while (Date.now() < until) {
    if (!token || await health(url, token)) return { url, already: false };
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { url, already: false, waiting: true };
}

export async function keepAlive(minutes = 30) {
  const sbx = await getSandbox();
  if (await spentThisMonth(sbx) >= CAP_USD) return { ok: false, cap: true };
  // top up to `minutes` from now; extendTimeout adds, so never add more than what is missing
  const s = sbx.currentSession();
  // it stopped itself (nobody used it): a page left open must not wake it or bill it
  if (s.status && s.status !== 'running') return { ok: false, stopped: true };
  const left = s.startedAt ? +s.startedAt + s.timeout - Date.now() : 0;
  const add = minutes * 60 * 1000 - left;
  if (add > 60e3) await sbx.extendTimeout(Math.round(add));
  return { ok: true };
}

export async function stop() {
  const sbx = await getSandbox();
  const st = sbx.currentSession?.()?.status;
  if (st && !['running', 'pending'].includes(st)) return { ok: true, already: true };
  const r = await sbx.stop();
  return { ok: true, cpuMs: r?.activeCpuUsageMs ?? null };
}

export async function status() {
  try {
    const sbx = await getSandbox();
    const s = sbx.currentSession?.();
    return { exists: true, status: s?.status || sbx.status || 'unknown', url: sbx.domain(PORT), spent: await spentThisMonth(sbx).catch(() => null), cap: CAP_USD };
  } catch (e) {
    return { exists: false, error: String(e.message || e).slice(0, 200) };
  }
}
