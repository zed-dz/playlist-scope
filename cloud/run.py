"""Run cloud/sandbox.mjs with the Vercel token and the engine secrets, without printing them.

usage: python cloud/run.py <setup|update|start|stop|status> [minutes]
Reads: claude-secrets/dsh-lazy-proxy.json (Vercel token), claude-secrets/fahm-cloud-token.txt
(PS_ACCESS_TOKEN), claude-secrets/fahm-claude-token.txt or claude-oauth-token.txt
(the plan key, sk-ant-oat..., optional), and the
engine's own load_secrets() (AI keys), which are written into the sandbox once at setup.
"""
import json, os, re, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "engine"))
import config  # noqa: E402

SECRETS = config.WORK_ROOT / "claude-secrets"
BUILD = config.WORK_ROOT / "claude-temp" / "build" / "playlist-scope"


def claude_key() -> dict:
    """The owner's Claude plan key. A code from the sign-in page (no sk-ant-oat) is not a key: skip it."""
    for name in ("fahm-claude-token.txt", "claude-oauth-token.txt"):
        f = SECRETS / name
        m = re.search(r"sk-ant-oat[\w\-]+", f.read_text(encoding="utf-8")) if f.exists() else None
        if m:
            return {"CLAUDE_CODE_OAUTH_TOKEN": m.group()}
    return {}


def kv(f: Path) -> dict:
    return config._parse_env_file(f) if f.exists() else {}


def main():
    env = dict(os.environ)
    v = json.loads((SECRETS / "dsh-lazy-proxy.json").read_text(encoding="utf-8"))["mcpServers"]["vercel"]["headers"]
    env["VERCEL_TOKEN"] = (v.get("Authorization") or v.get("authorization")).split()[-1]
    env["VERCEL_TEAM_ID"] = "team_qEP3I1VEyWrIt3gbr9ryr5Je"
    env["VERCEL_PROJECT_ID"] = "prj_kU4sUT98A4ioOqvsfY7p6r1O62DJ"
    cloud = kv(SECRETS / "fahm-cloud-token.txt") | claude_key()
    env.update(cloud)
    stdin = None
    if sys.argv[1] == "setup":
        keys = config.load_secrets() | cloud
        stdin = "".join(f"{k}={val}\n" for k, val in keys.items() if val and "\n" not in val).encode()
    # run from the build folder so node finds @vercel/sandbox; the script itself is the repo copy
    script = BUILD / "cloud" / "sandbox.mjs"
    script.parent.mkdir(exist_ok=True)
    (BUILD / "api" / "_lib").mkdir(parents=True, exist_ok=True)
    for rel in ("cloud/sandbox.mjs", "api/_lib/sandbox-engine.js"):
        (BUILD / rel).write_bytes((HERE.parent / rel).read_bytes())
    r = subprocess.run(["node", str(script), *sys.argv[1:]], input=stdin, env=env, cwd=BUILD)
    sys.exit(r.returncode)


if __name__ == "__main__":
    main()
