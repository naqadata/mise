import os
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/backup-transfer.sh"
SNAPSHOT = "snapshot-20261224T010203000000Z-123456abcdef"
PENDING = "snapshot-20261223T010203000000Z-abcdef123456"


def run_transfer(tmp_path: Path, *, fail_first_transfer: bool = False,
                 fail_ready_transfer: bool = False,
                 pending: str = "") -> tuple[subprocess.CompletedProcess[str], list[str]]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "calls"
    scripts = {
        "docker": f"#!/bin/sh\nprintf 'docker %s\\n' \"$*\" >> \"$TEST_LOG\"\nprintf '%s\\n' '{SNAPSHOT}'\n",
        "python3": '#!/bin/sh\nprintf "python %s\\n" "$*" >> "$TEST_LOG"\n'
        'case "$*" in *retry-pending*) [ -z "${PENDING_BUNDLES:-}" ] || printf "%s\\n" "$PENDING_BUNDLES";; esac\n',
        "rsync": '#!/bin/sh\nprintf "rsync %s\\n" "$*" >> "$TEST_LOG"\n'
        'case "$*" in *READY) [ "${FAIL_READY_TRANSFER:-0}" != 1 ]; exit $?;; esac\n'
        '[ "${FAIL_TRANSFER:-0}" != 1 ]\n',
    }
    for name, contents in scripts.items():
        executable = bin_dir / name
        executable.write_text(contents)
        executable.chmod(0o755)
    config = tmp_path / "private.env"
    config.write_text("MISE_DB_HOST_DIR=/private/db\nMISE_DATA_HOST_DIR=/private/data\nMISE_BACKUP_HOST_DIR=/private/snapshots\n")
    environment = {
        **os.environ,
        "PATH": f"{bin_dir}:/usr/bin:/bin",
        "MISE_CONFIG_FILE": str(config),
        "MISE_BACKUP_TARGET": "mise-backup@10.0.1.218",
        "MISE_BACKUP_SSH_KEY": "/private/key",
        "MISE_BACKUP_KNOWN_HOSTS": "/private/known-hosts",
        "MISE_BACKUP_STAGE": "/private/stage",
        "MISE_COMPOSE_DIR": "/private/release",
        "TEST_LOG": str(log),
        "FAIL_TRANSFER": "1" if fail_first_transfer else "0",
        "FAIL_READY_TRANSFER": "1" if fail_ready_transfer else "0",
        "PENDING_BUNDLES": pending,
    }
    result = subprocess.run(["sh", str(SCRIPT)], env=environment, text=True, capture_output=True, check=False)
    return result, log.read_text().splitlines() if log.exists() else []


def test_marker_is_sent_only_after_bundle(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path)
    assert result.returncode == 0, result.stderr
    assert "backup_bundle retry-pending /private/stage" in calls[0]
    assert "backup_bundle create " in calls[2]
    assert "backup_bundle verify " in calls[3]
    assert len(calls) == 9
    assert f"/{SNAPSHOT}/" in calls[5]
    assert f":{SNAPSHOT}/READY" in calls[6]


def test_failed_transfer_never_sends_ready_marker(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path, fail_first_transfer=True)
    assert result.returncode != 0
    assert len(calls) == 7
    assert all("READY" not in call for call in calls)
    assert "set-state" in calls[-1] and calls[-1].endswith(" pending")


def test_failed_ready_marker_transfer_returns_bundle_to_pending(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path, fail_ready_transfer=True)
    assert result.returncode != 0
    assert any(f":{SNAPSHOT}/READY" in call for call in calls)
    assert calls[-1].startswith("python ") and "set-state" in calls[-1]
    assert calls[-1].endswith(" pending")


def test_pending_bundle_is_retried_before_creating_a_new_snapshot(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path, pending=PENDING)
    assert result.returncode == 0, result.stderr
    rsync_calls = [call for call in calls if call.startswith("rsync ")]
    assert f"/{PENDING}/" in rsync_calls[0]
    assert f":{PENDING}/READY" in rsync_calls[1]
    assert f"/{SNAPSHOT}/" in rsync_calls[2]
    docker_index = next(index for index, call in enumerate(calls) if call.startswith("docker compose"))
    assert docker_index > calls.index("python -m mise_api.backup_bundle retry-pending /private/stage")


def test_failed_pending_retry_blocks_new_snapshot_until_recovered(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path, fail_first_transfer=True, pending=PENDING)
    assert result.returncode != 0
    assert not any(call.startswith("docker ") for call in calls)
    assert calls[-1].endswith("set-state " + PENDING + " /private/stage pending")
