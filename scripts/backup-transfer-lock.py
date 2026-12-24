"""Run one complete backup transfer cycle at a time."""

from __future__ import annotations

import fcntl
import os
import subprocess
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: backup-transfer-lock.py STAGE SCRIPT", file=sys.stderr)
        return 2
    stage = Path(sys.argv[1])
    script = Path(sys.argv[2])
    if not stage.is_absolute() or stage.is_symlink() or not stage.is_dir():
        print("backup transfer stage must be an existing regular directory", file=sys.stderr)
        return 2
    if not script.is_absolute() or script.is_symlink() or not script.is_file():
        print("backup transfer runner must be an existing regular file", file=sys.stderr)
        return 2
    try:
        descriptor = os.open(stage / ".transfer-operation.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "rb") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            return subprocess.run(["sh", str(script)], check=False).returncode
    except OSError as error:
        print(f"backup transfer lock failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
