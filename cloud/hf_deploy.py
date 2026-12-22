"""Put cloud/hf_space on the owner's Hugging Face account as a private ZeroGPU Space (free, no card).

usage: python cloud/hf_deploy.py [status]
Reads claude-secrets/fahm-hf-token.txt (HF_TOKEN=...). The first run also writes
FAHM_HF_SPACE and FAHM_EAR_KEY there (the Space answers only to that key).
"""
import secrets
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "engine"))
import config  # noqa: E402
from huggingface_hub import CommitOperationAdd, HfApi  # noqa: E402

F = config.WORK_ROOT / "claude-secrets" / "fahm-hf-token.txt"


def main():
    kv = dict(ln.strip().split("=", 1) for ln in F.read_text(encoding="utf-8").splitlines() if "=" in ln)
    api = HfApi(token=kv["HF_TOKEN"])
    repo = kv.get("FAHM_HF_SPACE") or f"{api.whoami()['name']}/fahm-ear"
    key = kv.get("FAHM_EAR_KEY") or secrets.token_urlsafe(32)
    if sys.argv[1:] != ["status"]:
        api.create_repo(repo, repo_type="space", space_sdk="gradio", space_hardware="zero-a10g",  # ZeroGPU
                        private=True, exist_ok=True)
        api.add_space_secret(repo, "FAHM_KEY", key)
        files = [*(HERE / "hf_space").glob("*.*"), HERE.parent / "engine" / "gaps.py", HERE.parent / "engine" / "lines.py"]
        api.create_commit(repo, repo_type="space", commit_message="Fahm Ear", operations=[
            CommitOperationAdd(path_in_repo=f.name, path_or_fileobj=f.read_bytes()) for f in files])
        with F.open("a", encoding="utf-8", newline="\n") as f:
            for k, v in (("FAHM_HF_SPACE", repo), ("FAHM_EAR_KEY", key)):
                if k not in kv:
                    f.write(f"{k}={v}\n")
    for _ in range(60):
        r = api.get_space_runtime(repo)
        print(repo, r.stage, r.hardware, r.requested_hardware, flush=True)
        if r.stage in ("RUNNING", "BUILD_ERROR", "RUNTIME_ERROR", "CONFIG_ERROR", "PAUSED", "SLEEPING") or sys.argv[1:] == ["status"]:
            break
        time.sleep(10)


if __name__ == "__main__":
    main()
