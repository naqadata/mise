from __future__ import annotations

import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REMOTE_RUNNER = ROOT / "scripts/private-release-remote.sh"


class HealthHandler(http.server.BaseHTTPRequestHandler):
    requests = 0

    def do_GET(self) -> None:
        type(self).requests += 1
        body = json.dumps({"status": "ok", "service": "mise-api"}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args: object) -> None:
        pass


class FailedHealthHandler(HealthHandler):
    def do_GET(self) -> None:
        self.send_response(503)
        self.end_headers()


def config(root: Path, port: int) -> Path:
    paths = {name: root / name for name in ("db", "assets", "snapshots", "secrets")}
    for path in paths.values():
        path.mkdir(parents=True, exist_ok=True)
    for name in ("siwc", "importer-token"):
        (paths["secrets"] / name).write_text("synthetic", encoding="utf-8")
    conf = root / "private.env"
    conf.write_text(
        "MISE_PROJECT_NAME=mise-test\nMISE_IMAGE=mise:previous\nMISE_UID=10001\nMISE_GID=10001\n"
        f"MISE_BIND_ADDRESS=127.0.0.1\nMISE_HTTP_PORT={port}\nMISE_RETIRED_LISTENER_PORTS=''\n"
        "MISE_TRUSTED_CIDR=127.0.0.0/8\nMISE_LAN_INTERFACE=lo\nMISE_HOSTNAME=localhost\n"
        f"MISE_ALLOWED_HOSTS=localhost\nMISE_ALLOWED_ORIGINS=http://localhost:{port}\n"
        "MISE_RELAY_ORIGIN=https://relay.example.invalid\nMISE_BACKUP_RETENTION=30\n"
        f"MISE_DB_HOST_DIR={paths['db']}\nMISE_DATA_HOST_DIR={paths['assets']}\n"
        f"MISE_BACKUP_HOST_DIR={paths['snapshots']}\nMISE_SECRET_HOST_DIR={paths['secrets']}\n",
        encoding="utf-8",
    )
    return conf


def fake_commands(root: Path, *, fail_build: bool = False, fail_update: bool = False) -> None:
    docker = root / "bin/docker"
    docker.parent.mkdir(parents=True, exist_ok=True)
    docker.write_text(
        "#!/bin/sh\nprintf 'env=%s docker %s\\n' \"${MISE_IMAGE:-}\" \"$*\" >> \"$MISE_TEST_LOG\"\n"
        + ("[ \"$1\" != build ] || exit 31\n" if fail_build else "")
        + ("case \"$*\" in *'up -d --no-build'*) exit 32;; esac\n" if fail_update else "")
        + "case \"$*\" in *'up -d --no-build'*) printf '%s' \"$MISE_IMAGE\" > \"$MISE_TEST_LOG.image\";; esac\n"
        + "if [ \"$1\" = inspect ] && [ \"$2\" = --format ]; then\n"
        + "  case \"$3\" in\n"
        + "    '{{.Config.Image}}') if [ -f \"$MISE_TEST_LOG.image\" ]; then cat \"$MISE_TEST_LOG.image\"; else printf 'mise:review-synthetic\\n'; fi;;\n"
        + "    '{{index .Config.Labels \"org.opencontainers.image.revision\"}}') image=$(cat \"$MISE_TEST_LOG.image\" 2>/dev/null || printf 'mise:review-synthetic'); printf '%s\\n' \"${image#mise:}\";;\n"
        + "  esac\n"
        + "  exit 0\nfi\n"
        + "if [ \"$1\" = run ]; then printf '3\\n'; exit 0; fi\n"
        + "case \"$*\" in *'exec -T importer python -m mise_api.importer status'*) "
        "printf '%s\\n' '{\"state\":{\"state\":\"ok\"}}';; esac\n"
        + "exit 0\n",
        encoding="utf-8",
    )
    docker.chmod(0o755)
    iptables = root / "bin/iptables"
    iptables.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    iptables.chmod(0o755)


def release(root: Path, sha: str, schema: int) -> Path:
    path = root / "releases" / sha
    (path / "scripts").mkdir(parents=True, exist_ok=True)
    (path / "services/api/mise_api").mkdir(parents=True, exist_ok=True)
    for filename in ("private-deploy.sh", "private-firewall.sh", "check-private-config.py"):
        shutil.copy(ROOT / "scripts" / filename, path / "scripts" / filename)
    shutil.copy(ROOT / "compose.private.yaml", path / "compose.private.yaml")
    shutil.copy(ROOT / "compose.importer.yaml", path / "compose.importer.yaml")
    (path / "services/api/mise_api/storage.py").write_text(
        f"SCHEMA_VERSION = {schema}\n", encoding="utf-8"
    )
    return path


def env(root: Path, config_file: Path, log: Path) -> dict[str, str]:
    return {
        **os.environ,
        "PATH": f"{root / 'bin'}:{os.environ['PATH']}",
        "MISE_DEPLOY_ROOT": str(root),
        "MISE_CONFIG_FILE": str(config_file),
        "MISE_TEST_LOG": str(log),
        "MISE_HEALTH_ATTEMPTS": "1",
    }


def test_first_managed_deploy_builds_snapshots_checks_health_and_records_release(tmp_path: Path) -> None:
    sha = "a" * 40
    port = _free_port()
    conf = config(tmp_path, port)
    fake_commands(tmp_path)
    release(tmp_path, sha, 3)
    (tmp_path / "scripts").mkdir()
    for filename in ("private-deploy.sh", "private-firewall.sh", "check-private-config.py"):
        shutil.copy(ROOT / "scripts" / filename, tmp_path / "scripts" / filename)
    shutil.copy(ROOT / "compose.private.yaml", tmp_path / "compose.private.yaml")
    shutil.copy(ROOT / "compose.importer.yaml", tmp_path / "compose.importer.yaml")
    (tmp_path / "scripts/private-firewall.sh").write_text("exit 0\n", encoding="utf-8")
    server = http.server.HTTPServer(("127.0.0.1", port), HealthHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    log = tmp_path / "commands.log"
    try:
        result = subprocess.run(
            ["sh", str(REMOTE_RUNNER), "deploy", sha],
            env=env(tmp_path, conf, log),
            text=True,
            capture_output=True,
            check=False,
        )
    finally:
        server.shutdown()
        thread.join(timeout=2)
    assert result.returncode == 0, result.stderr
    assert f"deployed_revision={sha}" in result.stdout
    state = (tmp_path / "deployment-state").read_text()
    assert f"current={sha}\nprevious=review-synthetic\n" in state
    assert "current_image=mise:" + sha in state
    assert "previous_image=mise:review-synthetic" in state
    assert (tmp_path / "current").resolve() == tmp_path / "releases" / sha
    calls = log.read_text()
    assert "docker inspect --format {{.Config.Image}} mise-test-api-1" in calls
    assert "docker build" in calls
    assert "run --rm --no-deps api python -m mise_api.backup create" in calls
    assert f"-f {tmp_path / 'releases' / sha}/compose.private.yaml" in calls
    assert "docker compose" in calls and " up -d --no-build" in calls
    assert "exec -T importer python -m mise_api.importer status" in calls


def test_deploying_current_sha_again_is_a_healthy_noop_and_keeps_distinct_rollback(tmp_path: Path) -> None:
    first, second = "a" * 40, "b" * 40
    port = _free_port()
    conf = config(tmp_path, port)
    fake_commands(tmp_path)
    release(tmp_path, first, 3)
    release(tmp_path, second, 3)
    (tmp_path / "scripts").mkdir()
    for filename in ("private-deploy.sh", "private-firewall.sh", "check-private-config.py"):
        shutil.copy(ROOT / "scripts" / filename, tmp_path / "scripts" / filename)
    shutil.copy(ROOT / "compose.private.yaml", tmp_path / "compose.private.yaml")
    shutil.copy(ROOT / "compose.importer.yaml", tmp_path / "compose.importer.yaml")
    (tmp_path / "scripts/private-firewall.sh").write_text("exit 0\n", encoding="utf-8")
    server = http.server.HTTPServer(("127.0.0.1", port), HealthHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    log = tmp_path / "commands.log"
    test_env = env(tmp_path, conf, log)
    test_env["MISE_HEALTH_ATTEMPTS"] = "1"
    HealthHandler.requests = 0
    try:
        first_result = subprocess.run(["sh", str(REMOTE_RUNNER), "deploy", first], env=test_env,
                                      text=True, capture_output=True, check=False)
        second_result = subprocess.run(["sh", str(REMOTE_RUNNER), "deploy", second], env=test_env,
                                       text=True, capture_output=True, check=False)
        before_repeat = log.read_text()
        repeated_result = subprocess.run(["sh", str(REMOTE_RUNNER), "deploy", second], env=test_env,
                                         text=True, capture_output=True, check=False)
    finally:
        server.shutdown()
        thread.join(timeout=2)

    assert first_result.returncode == 0, first_result.stderr
    assert second_result.returncode == 0, second_result.stderr
    assert repeated_result.returncode == 0, repeated_result.stderr
    assert "deployment=no-op" in repeated_result.stdout
    assert f"previous_revision={first}" in repeated_result.stdout
    state = (tmp_path / "deployment-state").read_text()
    assert state.startswith(f"current={second}\nprevious={first}\n")
    assert (tmp_path / "current").resolve() == tmp_path / "releases" / second
    after_repeat = log.read_text()
    repeated_calls = after_repeat[len(before_repeat):]
    assert "docker build" not in repeated_calls
    assert "run --rm --no-deps api python -m mise_api.backup create" not in repeated_calls
    assert " up -d --no-build" not in repeated_calls
    assert "org.opencontainers.image.revision" in repeated_calls
    assert "exec -T importer python -m mise_api.importer status" in repeated_calls
    assert HealthHandler.requests == 3


def test_redeploy_current_sha_refuses_noop_when_health_fails(tmp_path: Path) -> None:
    first, current = "a" * 40, "b" * 40
    port = _free_port()
    conf = config(tmp_path, port)
    fake_commands(tmp_path)
    release(tmp_path, first, 3)
    release(tmp_path, current, 3)
    (tmp_path / "deployment-state").write_text(
        f"current={current}\nprevious={first}\ncurrent_image=mise:{current}\n"
        f"previous_image=mise:{first}\ncurrent_schema=3\nprevious_schema=3\n",
        encoding="utf-8",
    )
    (tmp_path / "current").symlink_to(f"releases/{current}")
    (tmp_path / "commands.log.image").write_text(f"mise:{current}\n", encoding="utf-8")
    server = http.server.HTTPServer(("127.0.0.1", port), FailedHealthHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    log = tmp_path / "commands.log"
    test_env = env(tmp_path, conf, log)
    test_env["MISE_HEALTH_ATTEMPTS"] = "1"
    try:
        result = subprocess.run(["sh", str(REMOTE_RUNNER), "deploy", current], env=test_env,
                                text=True, capture_output=True, check=False)
    finally:
        server.shutdown()
        thread.join(timeout=2)

    assert result.returncode != 0
    assert "continuing with guarded deployment" in result.stderr
    assert (tmp_path / "deployment-state").read_text().startswith(f"current={current}\nprevious={first}\n")
    assert "deployment=no-op" not in result.stdout
    assert "docker build" in log.read_text()
    assert " up -d --no-build" in log.read_text()


def test_refresh_reapplies_listener_with_runtime_image_under_deployment_lock(tmp_path: Path) -> None:
    sha = "c" * 40
    port = _free_port()
    conf = config(tmp_path, port)
    fake_commands(tmp_path)
    release(tmp_path, sha, 3)
    (tmp_path / "scripts").mkdir()
    for filename in ("private-deploy.sh", "private-firewall.sh", "check-private-config.py", "refresh-prod-address.py"):
        shutil.copy(ROOT / "scripts" / filename, tmp_path / "scripts" / filename)
    shutil.copy(ROOT / "compose.private.yaml", tmp_path / "compose.private.yaml")
    shutil.copy(ROOT / "compose.importer.yaml", tmp_path / "compose.importer.yaml")
    (tmp_path / "scripts/private-firewall.sh").write_text("exit 0\n", encoding="utf-8")
    python = tmp_path / "bin/python3"
    python.write_text(
        "#!/bin/sh\n"
        'case "$1" in\n'
        '  */refresh-prod-address.py)\n'
        '    test -d "$MISE_DEPLOY_ROOT/deploy.lock" || exit 40\n'
        '    sed "s/^MISE_BIND_ADDRESS=.*/MISE_BIND_ADDRESS=127.0.0.2/" "$MISE_CONFIG_FILE" > "$MISE_CONFIG_FILE.next"\n'
        '    mv "$MISE_CONFIG_FILE.next" "$MISE_CONFIG_FILE"\n'
        '    printf "locked\\n" > "$MISE_DEPLOY_ROOT/refresh-lock-check"\n'
        '    exit 0;;\n'
        '  -)\n'
        '    test "$MISE_BIND_ADDRESS" = "127.0.0.2" || exit 41\n'
        '    printf "127.0.0.2\\n" > "$MISE_DEPLOY_ROOT/health-bind-address"\n'
        '    exit 0;;\n'
        f'esac\nexec "{sys.executable}" "$@"\n',
        encoding="utf-8",
    )
    python.chmod(0o755)
    (tmp_path / "current").symlink_to(f"releases/{sha}")
    (tmp_path / "deployment-state").write_text(
        f"current={sha}\nprevious=\ncurrent_image=mise:{sha}\nprevious_image=\ncurrent_schema=3\nprevious_schema=\n"
    )
    (tmp_path / "commands.log.image").write_text(f"mise:{sha}\n")
    log = tmp_path / "commands.log"
    result = subprocess.run(["sh", str(REMOTE_RUNNER), "refresh"], env=env(tmp_path, conf, log),
                            text=True, capture_output=True, check=False)
    assert result.returncode == 0, result.stderr
    assert f"refreshed_revision={sha}" in result.stdout
    calls = log.read_text()
    assert "docker inspect --format {{.Config.Image}} mise-test-api-1" in calls
    assert (tmp_path / "deployment-state").read_text().startswith(f"current={sha}\n")
    assert f"env=mise:{sha} docker compose" in calls
    assert "docker build" not in calls
    assert " up -d --no-build" in calls
    assert not (tmp_path / "deploy.lock").exists()
    assert (tmp_path / "refresh-lock-check").read_text() == "locked\n"
    assert "MISE_BIND_ADDRESS=127.0.0.2\n" in conf.read_text()
    assert (tmp_path / "health-bind-address").read_text() == "127.0.0.2\n"


def test_refresh_respects_an_active_deployment_lock(tmp_path: Path) -> None:
    conf = config(tmp_path, _free_port())
    fake_commands(tmp_path)
    (tmp_path / "deploy.lock").mkdir()
    log = tmp_path / "commands.log"
    result = subprocess.run(["sh", str(REMOTE_RUNNER), "refresh"], env=env(tmp_path, conf, log),
                            text=True, capture_output=True, check=False)
    assert result.returncode != 0
    assert "Another Mise deployment is in progress" in result.stderr
    assert not log.exists()


def test_build_failure_leaves_running_release_and_state_untouched(tmp_path: Path) -> None:
    current, candidate = "a" * 40, "b" * 40
    port = _free_port()
    conf = config(tmp_path, port)
    fake_commands(tmp_path, fail_build=True)
    release(tmp_path, current, 3)
    release(tmp_path, candidate, 3)
    (tmp_path / "deployment-state").write_text(
        f"current={current}\nprevious=\ncurrent_image=mise:{current}\nprevious_image=\ncurrent_schema=3\nprevious_schema=\n",
        encoding="utf-8",
    )
    (tmp_path / "current").symlink_to(f"releases/{current}")
    log = tmp_path / "commands.log"
    result = subprocess.run(
        ["sh", str(REMOTE_RUNNER), "deploy", candidate],
        env=env(tmp_path, conf, log),
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert (tmp_path / "deployment-state").read_text().startswith(f"current={current}\nprevious=\n")
    assert (tmp_path / "current").resolve() == tmp_path / "releases" / current
    assert "docker build" in log.read_text()
    assert "docker compose" not in log.read_text()


def test_failed_update_returns_nonzero_and_keeps_state_and_current_link(tmp_path: Path) -> None:
    current, candidate = "a" * 40, "b" * 40
    conf = config(tmp_path, _free_port())
    fake_commands(tmp_path, fail_update=True)
    release(tmp_path, current, 3)
    release(tmp_path, candidate, 3)
    (tmp_path / "deployment-state").write_text(
        f"current={current}\nprevious=\ncurrent_image=mise:{current}\nprevious_image=\ncurrent_schema=3\nprevious_schema=\n",
        encoding="utf-8",
    )
    (tmp_path / "current").symlink_to(f"releases/{current}")
    log = tmp_path / "commands.log"
    result = subprocess.run(
        ["sh", str(REMOTE_RUNNER), "deploy", candidate],
        env=env(tmp_path, conf, log),
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert (tmp_path / "deployment-state").read_text().startswith(f"current={current}\n")
    assert (tmp_path / "current").resolve() == tmp_path / "releases" / current
    assert "up -d --no-build" in log.read_text()


def test_failed_health_check_exits_nonzero_without_marking_release_active(tmp_path: Path) -> None:
    sha = "a" * 40
    port = _free_port()
    conf = config(tmp_path, port)
    fake_commands(tmp_path)
    release(tmp_path, sha, 3)
    (tmp_path / "scripts").mkdir()
    for filename in ("private-deploy.sh", "private-firewall.sh", "check-private-config.py"):
        shutil.copy(ROOT / "scripts" / filename, tmp_path / "scripts" / filename)
    shutil.copy(ROOT / "compose.private.yaml", tmp_path / "compose.private.yaml")
    shutil.copy(ROOT / "compose.importer.yaml", tmp_path / "compose.importer.yaml")
    (tmp_path / "scripts/private-firewall.sh").write_text("exit 0\n", encoding="utf-8")
    server = http.server.HTTPServer(("127.0.0.1", port), FailedHealthHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    log = tmp_path / "commands.log"
    test_env = env(tmp_path, conf, log)
    test_env["MISE_HEALTH_ATTEMPTS"] = "1"
    try:
        result = subprocess.run(
            ["sh", str(REMOTE_RUNNER), "deploy", sha],
            env=test_env,
            text=True,
            capture_output=True,
            check=False,
        )
    finally:
        server.shutdown()
        thread.join(timeout=2)
    assert result.returncode != 0
    assert "did not become healthy" in result.stderr
    assert not (tmp_path / "deployment-state").exists()
    assert not (tmp_path / "current").exists()


def test_rollback_refuses_to_start_release_older_than_database_schema(tmp_path: Path) -> None:
    current, previous = "a" * 40, "b" * 40
    conf = config(tmp_path, _free_port())
    fake_commands(tmp_path)
    release(tmp_path, current, 3)
    release(tmp_path, previous, 2)
    (tmp_path / "current").symlink_to(f"releases/{current}")
    (tmp_path / "deployment-state").write_text(
        f"current={current}\nprevious={previous}\ncurrent_image=mise:{current}\n"
        f"previous_image=mise:{previous}\ncurrent_schema=3\nprevious_schema=2\n",
        encoding="utf-8",
    )
    import sqlite3

    database = tmp_path / "db/mise.sqlite3"
    connection = sqlite3.connect(database)
    connection.execute("PRAGMA user_version=3")
    connection.close()
    result = subprocess.run(
        ["sh", str(REMOTE_RUNNER), "rollback"],
        env=env(tmp_path, conf, tmp_path / "commands.log"),
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert "Rollback refused" in result.stderr
    command_log = tmp_path / "commands.log"
    assert not command_log.exists() or "compose" not in command_log.read_text()


def test_deployment_lock_rejects_a_second_remote_operation(tmp_path: Path) -> None:
    sha = "a" * 40
    conf = config(tmp_path, _free_port())
    fake_commands(tmp_path)
    release(tmp_path, sha, 3)
    (tmp_path / "deploy.lock").mkdir()
    result = subprocess.run(
        ["sh", str(REMOTE_RUNNER), "deploy", sha],
        env=env(tmp_path, conf, tmp_path / "commands.log"),
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert "Another Mise deployment is in progress" in result.stderr
    assert not (tmp_path / "deployment-state").exists()


def test_deployment_state_is_read_after_acquiring_guest_lock(tmp_path: Path) -> None:
    current, candidate = "a" * 40, "b" * 40
    conf = config(tmp_path, _free_port())
    fake_commands(tmp_path, fail_build=True)
    release(tmp_path, current, 3)
    release(tmp_path, candidate, 3)
    state = tmp_path / "deployment-state"
    state.write_text(
        f"current={current}\nprevious=\ncurrent_image=mise:{current}\nprevious_image=\n"
        "current_schema=3\nprevious_schema=\n",
        encoding="utf-8",
    )
    sed = tmp_path / "bin/sed"
    sed.write_text(
        "#!/bin/sh\n"
        f"case \"$*\" in *'{state}')\n"
        "  if [ -d \"$MISE_DEPLOY_ROOT/deploy.lock\" ]; then\n"
        "    printf 'locked\\n' >> \"$MISE_TEST_LOG.state-read\"\n"
        "  else\n"
        "    printf 'unlocked\\n' >> \"$MISE_TEST_LOG.state-read\"\n"
        "    exit 45\n"
        "  fi;;\n"
        "esac\n"
        "exec /usr/bin/sed \"$@\"\n",
        encoding="utf-8",
    )
    sed.chmod(0o755)
    result = subprocess.run(
        ["sh", str(REMOTE_RUNNER), "deploy", candidate],
        env=env(tmp_path, conf, tmp_path / "commands.log"),
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert (tmp_path / "commands.log.state-read").read_text().splitlines() == ["locked"] * 6
    assert "docker build" in (tmp_path / "commands.log").read_text()


def _free_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]

def test_rollback_uses_previous_image_when_schema_is_compatible(tmp_path: Path) -> None:
    current, previous = "a" * 40, "review-synthetic"
    port = _free_port()
    conf = config(tmp_path, port)
    fake_commands(tmp_path)
    release(tmp_path, current, 3)
    (tmp_path / "current").symlink_to(f"releases/{current}")
    (tmp_path / "deployment-state").write_text(
        f"current={current}\nprevious={previous}\ncurrent_image=mise:{current}\n"
        f"previous_image=mise:{previous}\ncurrent_schema=3\nprevious_schema=3\n",
        encoding="utf-8",
    )
    database = tmp_path / "db/mise.sqlite3"
    import sqlite3

    connection = sqlite3.connect(database)
    connection.execute("PRAGMA user_version=3")
    connection.close()
    server = http.server.HTTPServer(("127.0.0.1", port), HealthHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    log = tmp_path / "commands.log"
    test_env = env(tmp_path, conf, log)
    test_env["MISE_HEALTH_ATTEMPTS"] = "1"
    try:
        result = subprocess.run(
            ["sh", str(REMOTE_RUNNER), "rollback"],
            env=test_env,
            text=True,
            capture_output=True,
            check=False,
        )
        status = subprocess.run(
            ["sh", str(REMOTE_RUNNER), "status"],
            env=test_env,
            text=True,
            capture_output=True,
            check=False,
        )
    finally:
        server.shutdown()
        thread.join(timeout=2)
    assert result.returncode == 0, result.stderr
    state = (tmp_path / "deployment-state").read_text()
    assert state.startswith(f"current={previous}\nprevious={current}\n")
    assert f"current_image=mise:{previous}" in state
    assert f"previous_image=mise:{current}" in state
    assert (tmp_path / "current").resolve() == tmp_path / "releases" / current
    assert "up -d --no-build --remove-orphans" in log.read_text()
    assert status.returncode == 0, status.stderr
    assert "api_health=ok" in status.stdout
    assert "importer_state=ok" in status.stdout
