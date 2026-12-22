from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / ".local"
DIRECTORIES = ("db", "data", "backups", "secrets")


def main() -> int:
    if os.getuid() == 0:
        raise SystemExit("run compose-init as your normal account, not root")
    env_file = ROOT / ".env"
    if env_file.is_symlink():
        raise SystemExit(".env must not be a symlink")
    if env_file.exists():
        print(".env already exists; left all local settings unchanged.")
        return 0
    if LOCAL.is_symlink():
        raise SystemExit(".local must not be a symlink")

    LOCAL.mkdir(mode=0o700, exist_ok=True)
    LOCAL.chmod(0o700)
    for name in DIRECTORIES:
        directory = LOCAL / name
        if directory.is_symlink():
            raise SystemExit(f".local/{name} must not be a symlink")
        directory.mkdir(mode=0o700, exist_ok=True)
        directory.chmod(0o700)

    template = (ROOT / ".env.example").read_text()
    content = template.replace("MISE_UID=10001", f"MISE_UID={os.getuid()}")
    content = content.replace("MISE_GID=10001", f"MISE_GID={os.getgid()}")
    descriptor = os.open(env_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as stream:
        stream.write(content)
    print("Created private local Compose paths and .env (mode 0600). No secret file was created.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
