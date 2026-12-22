from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest


def test_init_is_idempotent_and_refuses_to_change_existing_permissions(tmp_path: Path) -> None:
    if os.getuid() == 0 or os.getgid() == 0:
        pytest.skip("test requires a non-root user")
    root = tmp_path.resolve()
    names = ["DB_HOST", "DATA_HOST", "BACKUP_HOST", "SECRET_HOST", "CADDY_DATA", "CADDY_CONFIG"]
    env = {**os.environ, "MISE_UID": str(os.getuid()), "MISE_GID": str(os.getgid())}
    for name in names:
        env[f"MISE_{name}_DIR"] = str(root / name)
    command = ["python3", "scripts/init-private-dirs.py"]
    subprocess.run(command, env=env, check=True, capture_output=True)
    subprocess.run(command, env=env, check=True, capture_output=True)
    target = root / names[0]
    target.chmod(0o777)
    result = subprocess.run(command, env=env, capture_output=True, text=True, check=False)
    assert result.returncode != 0
    assert "unexpected ownership or permissions" in result.stderr
    assert target.stat().st_mode & 0o777 == 0o777
