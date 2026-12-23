from __future__ import annotations

import os
import subprocess
from pathlib import Path


def test_private_restore_stops_services_before_restore_and_restarts_after_success(tmp_path: Path) -> None:
    names = ("db", "assets", "snapshots", "secrets")
    paths = {name: tmp_path / name for name in names}
    for path in paths.values():
        path.mkdir()
    for name in ("siwc", "importer-token"):
        (paths["secrets"] / name).write_text("synthetic")
    conf = tmp_path / "private.env"
    conf.write_text(
        "MISE_PROJECT_NAME=mise-test\nMISE_IMAGE=mise:test\n"
        "MISE_UID=10001\nMISE_GID=10001\nMISE_BIND_ADDRESS=192.168.10.2\n"
        "MISE_HTTP_PORT=8080\nMISE_RETIRED_LISTENER_PORTS=''\n"
        "MISE_TRUSTED_CIDR=192.168.10.0/24\nMISE_LAN_INTERFACE=eth0\nMISE_HOSTNAME=mise.home.arpa\n"
        "MISE_ALLOWED_HOSTS=mise.home.arpa,192.168.10.2\n"
        "MISE_ALLOWED_ORIGINS=http://mise.home.arpa:8080\n"
        "MISE_RELAY_ORIGIN=https://relay.example.invalid\nMISE_BACKUP_RETENTION=30\n"
        f"MISE_DB_HOST_DIR={paths['db']}\nMISE_DATA_HOST_DIR={paths['assets']}\n"
        f"MISE_BACKUP_HOST_DIR={paths['snapshots']}\nMISE_SECRET_HOST_DIR={paths['secrets']}\n"
    )
    docker = tmp_path / "docker"
    log = tmp_path / "docker-calls"
    docker.write_text(
        '#!/bin/sh\nprintf "docker %s\\n" "$*" >> "$PRIVATE_TEST_LOG"\n'
        'if [ "${PRIVATE_TEST_FAIL:-0}" = 1 ]; then case "$*" in *restore*) exit 23;; esac; fi\n'
    )
    docker.chmod(0o755)
    iptables = tmp_path / "iptables"
    iptables.write_text(
        "#!/bin/sh\nprintf 'iptables %s\\n' \"$*\" >> \"$PRIVATE_TEST_LOG\"\n"
        "[ \"$1\" = '-nL' ] && exit 0\n"
        "[ \"$1\" = '-C' ] && [ \"${PRIVATE_FAIL_FIREWALL:-0}\" = '1' ] && exit 1\n"
        "exit 0\n"
    )
    iptables.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}",
           "MISE_CONFIG_FILE": str(conf), "PRIVATE_TEST_LOG": str(log)}
    subprocess.run(
        ["sh", "scripts/private-deploy.sh", "restore-snapshot", "snapshot-20261222T123456789012Z-12345678"],
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    calls = log.read_text().splitlines()
    docker_calls = [line for line in calls if line.startswith("docker ")]
    assert len(docker_calls) == 4
    assert "stop api importer" in docker_calls[0]
    assert "run --rm --no-deps api python -m mise_api.backup restore --confirm-stopped snapshot-20261222T123456789012Z-12345678" in docker_calls[1]
    assert "config --quiet" in docker_calls[2]
    assert "up -d --no-build --remove-orphans" in docker_calls[3]
    firewall_verifications = [index for index, line in enumerate(calls) if line.startswith("iptables -C DOCKER-USER")]
    assert len(firewall_verifications) == 4
    assert max(firewall_verifications) < calls.index(docker_calls[3])
    failed_log = tmp_path / "failed-restore-calls"
    env["PRIVATE_TEST_LOG"] = str(failed_log)
    env["PRIVATE_TEST_FAIL"] = "1"
    result = subprocess.run(
        ["sh", "scripts/private-deploy.sh", "restore-snapshot", "snapshot-20261222T123456789012Z-12345678"],
        env=env,
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 23
    failed_calls = failed_log.read_text().splitlines()
    failed_docker_calls = [line for line in failed_calls if line.startswith("docker ")]
    assert len(failed_docker_calls) == 2
    assert "stop api importer" in failed_docker_calls[0]
    assert "restore --confirm-stopped" in failed_docker_calls[1]

    blocked_log = tmp_path / "blocked-listener-calls"
    env["PRIVATE_TEST_LOG"] = str(blocked_log)
    env.pop("PRIVATE_TEST_FAIL")
    env["PRIVATE_FAIL_FIREWALL"] = "1"
    result = subprocess.run(
        ["sh", "scripts/private-deploy.sh", "restore-snapshot", "snapshot-20261222T123456789012Z-12345678"],
        env=env,
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0
    blocked_calls = blocked_log.read_text().splitlines()
    assert any(line.startswith("docker ") and "restore --confirm-stopped" in line for line in blocked_calls)
    assert any(line.startswith("iptables -C DOCKER-USER") for line in blocked_calls)
    assert not any(line.startswith("docker ") and " up -d " in line for line in blocked_calls)


def test_private_update_verifies_firewall_before_publishing_compose_listener(tmp_path: Path) -> None:
    paths = {name: tmp_path / name for name in ("db", "assets", "snapshots", "secrets")}
    for path in paths.values():
        path.mkdir()
    for name in ("siwc", "importer-token"):
        (paths["secrets"] / name).write_text("synthetic")
    conf = tmp_path / "private.env"
    conf.write_text(
        "MISE_PROJECT_NAME=mise-test\nMISE_IMAGE=mise:test\nMISE_UID=10001\nMISE_GID=10001\n"
        "MISE_BIND_ADDRESS=192.168.10.2\nMISE_HTTP_PORT=8080\nMISE_RETIRED_LISTENER_PORTS=''\n"
        "MISE_TRUSTED_CIDR=192.168.10.0/24\nMISE_LAN_INTERFACE=eth0\nMISE_HOSTNAME=mise.home.arpa\n"
        "MISE_ALLOWED_HOSTS=mise.home.arpa,192.168.10.2\n"
        "MISE_ALLOWED_ORIGINS=http://mise.home.arpa:8080\n"
        "MISE_RELAY_ORIGIN=https://relay.example.invalid\nMISE_BACKUP_RETENTION=30\n"
        f"MISE_DB_HOST_DIR={paths['db']}\nMISE_DATA_HOST_DIR={paths['assets']}\n"
        f"MISE_BACKUP_HOST_DIR={paths['snapshots']}\nMISE_SECRET_HOST_DIR={paths['secrets']}\n"
    )
    log = tmp_path / "ordered-calls"
    docker = tmp_path / "docker"
    docker.write_text("#!/bin/sh\nprintf 'docker %s\\n' \"$*\" >> \"$PRIVATE_TEST_LOG\"\n")
    docker.chmod(0o755)
    iptables = tmp_path / "iptables"
    iptables.write_text(
        "#!/bin/sh\nprintf 'iptables %s\\n' \"$*\" >> \"$PRIVATE_TEST_LOG\"\n"
        "[ \"$1\" = '-nL' ] && exit 0\n"
        "[ \"$1\" = '-C' ] && [ \"${PRIVATE_FAIL_FIREWALL:-0}\" = '1' ] && exit 1\n"
        "[ \"$1\" = '-C' ]\n"
    )
    iptables.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{tmp_path}:{os.environ['PATH']}",
        "MISE_CONFIG_FILE": str(conf),
        "PRIVATE_TEST_LOG": str(log),
    }
    result = subprocess.run(
        ["sh", "scripts/private-deploy.sh", "update"], env=env, check=False, capture_output=True, text=True
    )
    assert result.returncode == 0, result.stderr
    calls = log.read_text().splitlines()
    verified = [i for i, line in enumerate(calls) if line.startswith("iptables -C DOCKER-USER") and "--ctorigdstport 8080" in line]
    published = [i for i, line in enumerate(calls) if line.startswith("docker compose ") and " up -d " in line]
    assert len(verified) == 4
    assert len(published) == 1
    assert max(verified) < published[0]

    failed_log = tmp_path / "failed-firewall-calls"
    env["PRIVATE_TEST_LOG"] = str(failed_log)
    env["PRIVATE_FAIL_FIREWALL"] = "1"
    result = subprocess.run(
        ["sh", "scripts/private-deploy.sh", "update"], env=env, check=False, capture_output=True, text=True
    )
    assert result.returncode != 0
    failed_calls = failed_log.read_text().splitlines()
    assert any(line.startswith("iptables -C DOCKER-USER") for line in failed_calls)
    assert not any(line.startswith("docker compose ") and " up -d " in line for line in failed_calls)
