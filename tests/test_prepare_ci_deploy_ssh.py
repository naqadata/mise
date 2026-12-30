from __future__ import annotations

import base64
import os
import struct
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/prepare_ci_deploy_ssh.py"
PUBLIC_KEY = base64.b64encode(struct.pack(">I", len(b"ssh-ed25519")) + b"ssh-ed25519" + b"x" * 32).decode()
PRIVATE_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic\n-----END OPENSSH PRIVATE KEY-----"


def run_prepare(tmp_path: Path, **overrides: str) -> tuple[subprocess.CompletedProcess[str], dict[str, str]]:
    runner_temp = tmp_path / "runner-temp"
    runner_temp.mkdir(exist_ok=True)
    github_env = tmp_path / "github-env"
    environment = {
        **os.environ,
        "RUNNER_TEMP": str(runner_temp),
        "GITHUB_ENV": str(github_env),
        "MISE_DEPLOY_HOST": "management-host.lan",
        "MISE_DEPLOY_USER": "mise-deploy",
        "MISE_DEPLOY_PORT": "2205",
        "MISE_DEPLOY_HOST_KEY": f"ssh-ed25519 {PUBLIC_KEY}",
        "MISE_DEPLOY_SSH_KEY": PRIVATE_KEY,
        **overrides,
    }
    result = subprocess.run([sys.executable, str(SCRIPT)], env=environment, text=True, capture_output=True, check=False)
    return result, environment


def test_writes_ephemeral_pinned_ssh_config_and_private_key(tmp_path: Path) -> None:
    result, environment = run_prepare(tmp_path)
    assert result.returncode == 0, result.stderr
    config_line = next(line for line in Path(environment["GITHUB_ENV"]).read_text().splitlines()
                       if line.startswith("MISE_SSH_CONFIG="))
    config = Path(config_line.split("=", 1)[1])
    key = config.parent / "deploy_key"
    known_hosts = config.parent / "known_hosts"
    assert config.read_text() == (
        "Host mise-production\n"
        "  HostName management-host.lan\n"
        "  User mise-deploy\n"
        "  Port 2205\n"
        f"  IdentityFile {key}\n"
        "  HostKeyAlias mise-production\n"
        "  IdentitiesOnly yes\n"
        "  BatchMode yes\n"
        "  ForwardAgent no\n"
        "  StrictHostKeyChecking yes\n"
        f"  UserKnownHostsFile {known_hosts}\n"
        "  GlobalKnownHostsFile /dev/null\n"
    )
    assert known_hosts.read_text() == f"mise-production ssh-ed25519 {PUBLIC_KEY}\n"
    assert key.read_text() == PRIVATE_KEY + "\n"
    assert config.stat().st_mode & 0o777 == 0o600
    assert key.stat().st_mode & 0o777 == 0o600
    assert known_hosts.stat().st_mode & 0o777 == 0o600
    assert config.parent.stat().st_mode & 0o777 == 0o700


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("MISE_DEPLOY_HOST", "-oProxyCommand=evil"),
        ("MISE_DEPLOY_HOST", "management-host.lan\nUser attacker"),
        ("MISE_DEPLOY_USER", "deploy\nProxyCommand=evil"),
        ("MISE_DEPLOY_PORT", "65536"),
        ("MISE_DEPLOY_HOST_KEY", "ssh-ed25519 not-base64"),
        ("MISE_DEPLOY_SSH_KEY", "not a private key"),
    ],
)
def test_rejects_unsafe_or_invalid_inputs(tmp_path: Path, name: str, value: str) -> None:
    result, environment = run_prepare(tmp_path, **{name: value})
    assert result.returncode != 0
    assert "MISE_SSH_CONFIG=" not in Path(environment["GITHUB_ENV"]).read_text() if Path(environment["GITHUB_ENV"]).exists() else True
