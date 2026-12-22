"""Deploy the GPU engine to Modal and tell the website where it is. Prints no secret.

usage: python cloud/modal_deploy.py
Needs once: `python -m pip install modal` and `python -m modal setup` (Modal login, owner only).
"""
import json, os, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "engine"))
import config  # noqa: E402

SECRETS = config.WORK_ROOT / "claude-secrets"
TEAM, PROJECT = "team_qEP3I1VEyWrIt3gbr9ryr5Je", "prj_kU4sUT98A4ioOqvsfY7p6r1O62DJ"


def kv(f: Path) -> dict:
    return config._parse_env_file(f) if f.exists() else {}


def vercel_env(key: str, value: str) -> int:
    h = json.loads((SECRETS / "dsh-lazy-proxy.json").read_text(encoding="utf-8"))["mcpServers"]["vercel"]["headers"]
    body = json.dumps({"key": key, "value": value, "type": "encrypted", "target": ["production", "preview"]}).encode()
    req = urllib.request.Request(f"https://api.vercel.com/v10/projects/{PROJECT}/env?teamId={TEAM}&upsert=true", data=body, method="POST",
                                 headers={"Authorization": h.get("Authorization") or h.get("authorization"), "Content-Type": "application/json"})
    return urllib.request.urlopen(req, timeout=30).status


def main():
    keys = config.load_secrets() | kv(SECRETS / "fahm-cloud-token.txt") | kv(SECRETS / "fahm-claude-token.txt")
    with tempfile.TemporaryDirectory() as tmp:
        f = Path(tmp) / "fahm.env"
        f.write_text("".join(f"{k}={v}\n" for k, v in keys.items() if v and "\n" not in v), encoding="utf-8")
        r = subprocess.run([sys.executable, "-m", "modal", "secret", "create", "fahm-engine", "--from-dotenv", str(f), "--force"],
                           capture_output=True, text=True)
        if r.returncode:
            sys.exit("Modal secret failed (is Modal set up? run: python -m modal setup)\n" + r.stderr[-500:])
    print("secret fahm-engine saved on Modal")
    r = subprocess.run([sys.executable, "-m", "modal", "deploy", str(HERE / "modal_app.py")], capture_output=True, text=True)
    print(r.stdout[-1500:], r.stderr[-1500:])
    if r.returncode:
        sys.exit("deploy failed")
    m = re.search(r"https://[\w.-]+\.modal\.run", r.stdout + r.stderr)
    if not m:
        sys.exit("deployed, but no URL found in the output")
    url = m.group(0)
    print("GPU engine:", url)
    print("website env FAHM_GPU_URL:", vercel_env("FAHM_GPU_URL", url))


if __name__ == "__main__":
    main()
