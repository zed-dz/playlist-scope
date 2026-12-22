// The full Fahm engine (same code, same Whisper turbo, same checks, same packs) in a Vercel
// Sandbox, for when the PC is off. No GPU there, so Whisper runs on 8 CPUs in float32
// (same quality as the PC, slower). The sandbox is persistent: installed tools, models and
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
export async function start({ minutes = 60, token, waitSec = 90 } = {}) {
  const sbx = await getSandbox();
  const url = sbx.domain(PORT);
  if (token && await health(url, token)) return { url, already: true };
  await sbx.update({ timeout: minutes * 60 * 1000 }).catch(() => {});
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
  await sbx.extendTimeout(minutes * 60 * 1000);
  return { ok: true };
}

export async function stop() {
  const sbx = await getSandbox();
  const r = await sbx.stop();
  return { ok: true, cpuMs: r?.activeCpuUsageMs ?? null };
}

export async function status() {
  try {
    const sbx = await getSandbox();
    const s = sbx.currentSession?.();
    return { exists: true, status: s?.status || sbx.status || 'unknown', url: sbx.domain(PORT) };
  } catch (e) {
    return { exists: false, error: String(e.message || e).slice(0, 200) };
  }
}
