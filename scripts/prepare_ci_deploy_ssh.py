"""Write an ephemeral, pinned SSH client config for a GitHub Actions deployment."""

from __future__ import annotations

import base64
import ipaddress
import os
import re
import secrets
import struct
import sys
from pathlib import Path


class ConfigError(ValueError):
    pass


def _required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise ConfigError(f"{name} is required")
    return value


def _host(value: str) -> str:
    if value.startswith("-") or any(char.isspace() for char in value):
        raise ConfigError("MISE_DEPLOY_HOST must be a hostname or IP address")
    try:
        ipaddress.ip_address(value)
        return value
    except ValueError:
        pass
    if len(value) > 253 or not re.fullmatch(r"[A-Za-z0-9.-]+", value):
        raise ConfigError("MISE_DEPLOY_HOST must be a hostname or IP address")
    labels = value.rstrip(".").split(".")
    if any(not label or len(label) > 63 or label.startswith("-") or label.endswith("-") for label in labels):
        raise ConfigError("MISE_DEPLOY_HOST must be a hostname or IP address")
    return value


def _host_key(value: str) -> tuple[str, str]:
    parts = value.split()
    if len(parts) != 2 or parts[0] not in {"ssh-ed25519", "ssh-rsa", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521"}:
        raise ConfigError("MISE_DEPLOY_HOST_KEY must contain one SSH host-key algorithm and public key")
    try:
        decoded = base64.b64decode(parts[1], validate=True)
    except ValueError as error:
        raise ConfigError("MISE_DEPLOY_HOST_KEY is not valid base64") from error
    if len(decoded) < 8:
        raise ConfigError("MISE_DEPLOY_HOST_KEY is too short")
    algorithm_length = struct.unpack(">I", decoded[:4])[0]
    if algorithm_length > len(decoded) - 4 or decoded[4 : 4 + algorithm_length].decode("ascii", "ignore") != parts[0]:
        raise ConfigError("MISE_DEPLOY_HOST_KEY algorithm does not match its public key")
    return parts[0], parts[1]


def prepare() -> Path:
    host = _host(_required("MISE_DEPLOY_HOST"))
    user = _required("MISE_DEPLOY_USER")
    if user.startswith("-") or not re.fullmatch(r"[A-Za-z0-9._-]+", user):
        raise ConfigError("MISE_DEPLOY_USER contains unsupported characters")
    port_text = os.environ.get("MISE_DEPLOY_PORT", "22").strip() or "22"
    if not port_text.isdecimal() or not 1 <= int(port_text) <= 65535:
        raise ConfigError("MISE_DEPLOY_PORT must be between 1 and 65535")
    host_key = _host_key(_required("MISE_DEPLOY_HOST_KEY"))
    private_key = _required("MISE_DEPLOY_SSH_KEY")
    if "-----BEGIN " not in private_key or " PRIVATE KEY-----" not in private_key:
        raise ConfigError("MISE_DEPLOY_SSH_KEY does not look like an OpenSSH private key")

    runner_temp = Path(_required("RUNNER_TEMP"))
    if not runner_temp.is_absolute() or not runner_temp.is_dir():
        raise ConfigError("RUNNER_TEMP must be an existing absolute directory")
    github_env = Path(_required("GITHUB_ENV"))
    if not github_env.is_absolute():
        raise ConfigError("GITHUB_ENV must be an absolute path")
    directory = runner_temp / f"mise-production-ssh-{secrets.token_hex(8)}"
    directory.mkdir(mode=0o700)
    key_file = directory / "deploy_key"
    descriptor = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        output.write(private_key.rstrip() + "\n")
    known_hosts = directory / "known_hosts"
    known_hosts.write_text(f"mise-production {host_key[0]} {host_key[1]}\n", encoding="ascii")
    known_hosts.chmod(0o600)
    config = directory / "ssh_config"
    config.write_text(
        "\n".join(
            (
                "Host mise-production",
                f"  HostName {host}",
                f"  User {user}",
                f"  Port {port_text}",
                f"  IdentityFile {key_file}",
                "  HostKeyAlias mise-production",
                "  IdentitiesOnly yes",
                "  BatchMode yes",
                "  ForwardAgent no",
                "  StrictHostKeyChecking yes",
                f"  UserKnownHostsFile {known_hosts}",
                "  GlobalKnownHostsFile /dev/null",
                "",
            )
        ),
        encoding="utf-8",
    )
    config.chmod(0o600)
    with github_env.open("a", encoding="utf-8") as output:
        output.write(f"MISE_SSH_CONFIG={config}\n")
    return config


def main() -> int:
    try:
        prepare()
    except (ConfigError, OSError) as error:
        print(f"ci-deploy-ssh: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
