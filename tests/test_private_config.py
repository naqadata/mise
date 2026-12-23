from __future__ import annotations

import os
import subprocess
from pathlib import Path


def valid_env(root: Path) -> dict[str, str]:
    dirs = {name: root / name for name in ("db", "assets", "snapshots", "secrets")}
    for path in dirs.values():
        path.mkdir()
    for name in ("siwc", "importer-token"):
        (dirs["secrets"] / name).write_text("synthetic")
    return {
        **os.environ,
        "MISE_PROJECT_NAME": "mise-private-test",
        "MISE_IMAGE": "mise:test",
        "MISE_UID": "10001",
        "MISE_GID": "10001",
        "MISE_BIND_ADDRESS": "192.168.10.2",
        "MISE_HTTP_PORT": "8080",
        "MISE_HOSTNAME": "mise.home.arpa",
        "MISE_ALLOWED_HOSTS": "mise.home.arpa,192.168.10.2",
        "MISE_ALLOWED_ORIGINS": "http://mise.home.arpa:8080,http://192.168.10.2:8080",
        "MISE_RELAY_ORIGIN": "https://relay.example.invalid",
        "MISE_BACKUP_RETENTION": "30",
        "MISE_DB_HOST_DIR": str(dirs["db"]),
        "MISE_DATA_HOST_DIR": str(dirs["assets"]),
        "MISE_BACKUP_HOST_DIR": str(dirs["snapshots"]),
        "MISE_SECRET_HOST_DIR": str(dirs["secrets"]),
    }


def check(env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["python3", "scripts/check-private-config.py"],
        env=env,
        check=False,
        capture_output=True,
        text=True,
    )


def test_private_config_accepts_exact_http_host_and_origins(tmp_path: Path) -> None:
    result = check(valid_env(tmp_path))
    assert result.returncode == 0, result.stderr


def test_private_config_accepts_empty_retired_ports_and_rejects_active_listener(tmp_path: Path) -> None:
    env = valid_env(tmp_path)
    assert check(env).returncode == 0
    env["MISE_RETIRED_LISTENER_PORTS"] = "8080"
    result = check(env)
    assert result.returncode != 0
    assert "different from MISE_HTTP_PORT" in result.stderr


def test_private_config_rejects_https_or_wildcard_origin(tmp_path: Path) -> None:
    env = valid_env(tmp_path)
    env["MISE_ALLOWED_ORIGINS"] = "https://mise.home.arpa:8080"
    result = check(env)
    assert result.returncode != 0
    assert "exact HTTP origins" in result.stderr


def test_private_config_rejects_unspecified_listener(tmp_path: Path) -> None:
    env = valid_env(tmp_path)
    env["MISE_BIND_ADDRESS"] = "0.0.0.0"
    result = check(env)
    assert result.returncode != 0
    assert "specific private or loopback address" in result.stderr
