import os
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

from mise_api.backup import BackupConfig, BackupManager
from mise_api.backup_bundle import create_bundle, set_bundle_state, verify_bundle

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/backup-transfer.sh"
SNAPSHOT = "snapshot-20261224T010203000000Z-123456abcdef"
PENDING = "snapshot-20261223T010203000000Z-abcdef123456"


def run_transfer(tmp_path: Path, *, fail_first_transfer: bool = False,
                 fail_ready_transfer: bool = False,
                 pending: str = "") -> tuple[subprocess.CompletedProcess[str], list[str]]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "calls"
    stage = tmp_path / "stage"
    stage.mkdir()
    scripts = {
        "docker": f"#!/bin/sh\nprintf 'docker %s\\n' \"$*\" >> \"$TEST_LOG\"\nprintf '%s\\n' '{SNAPSHOT}'\n",
        "python3": f'#!/bin/sh\ncase "$*" in *backup-transfer-lock.py*) exec "{sys.executable}" "$@";; esac\n'
        'printf "python %s\\n" "$*" >> "$TEST_LOG"\n'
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
        "MISE_BACKUP_STAGE": str(stage),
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
    assert f"backup_bundle retry-pending {tmp_path / 'stage'}" in calls[0]
    assert "backup_bundle create " in calls[2]
    assert f"backup_bundle verify {SNAPSHOT} {tmp_path / 'stage' / SNAPSHOT}" in calls[3]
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
    assert docker_index > calls.index(f"python -m mise_api.backup_bundle retry-pending {tmp_path / 'stage'}")


def test_failed_pending_retry_blocks_new_snapshot_until_recovered(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path, fail_first_transfer=True, pending=PENDING)
    assert result.returncode != 0
    assert not any(call.startswith("docker ") for call in calls)
    assert calls[-1].endswith(f"set-state {PENDING} {tmp_path / 'stage'} pending")


def test_sender_retries_real_bundle_with_real_python_verifier(tmp_path: Path) -> None:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    database_dir = tmp_path / "db"
    database_dir.mkdir()
    database = database_dir / "mise.sqlite3"
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE receipts (id TEXT)")
        connection.execute("INSERT INTO receipts VALUES ('synthetic-receipt')")
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    (data_dir / "synthetic-asset.txt").write_text("synthetic asset bytes")
    snapshots = tmp_path / "snapshots"
    stage = tmp_path / "stage"
    snapshots.mkdir()
    stage.mkdir()
    compose_dir = tmp_path / "compose"
    compose_dir.mkdir()
    config_path = tmp_path / "private.env"
    config_path.write_text(
        f"MISE_DB_HOST_DIR={database_dir}\n"
        f"MISE_DATA_HOST_DIR={data_dir}\n"
        f"MISE_BACKUP_HOST_DIR={snapshots}\n"
    )
    config = BackupConfig(database, data_dir, snapshots)
    pending_id = BackupManager(config).create().name
    pending_bundle = create_bundle(config, pending_id, stage)
    set_bundle_state(stage, pending_id, "pending")
    assert (pending_bundle / "assets/synthetic-asset.txt").read_text() == "synthetic asset bytes"

    rsync_log = tmp_path / "rsync-calls"
    docker = bin_dir / "docker"
    docker.write_text("#!/bin/sh\npython3 -m mise_api.backup create\n")
    docker.chmod(0o755)
    rsync = bin_dir / "rsync"
    rsync.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$RSYNC_LOG"\n')
    rsync.chmod(0o755)
    environment = {
        **os.environ,
        "PATH": f"{bin_dir}:{Path(sys.executable).parent}:/usr/bin:/bin",
        "PYTHONPATH": str(SCRIPT.parents[1] / "services/api"),
        "MISE_CONFIG_FILE": str(config_path),
        "MISE_BACKUP_TARGET": "mise-backup@10.0.1.218",
        "MISE_BACKUP_SSH_KEY": str(tmp_path / "backup-key"),
        "MISE_BACKUP_KNOWN_HOSTS": str(tmp_path / "known-hosts"),
        "MISE_BACKUP_STAGE": str(stage),
        "MISE_COMPOSE_DIR": str(compose_dir),
        "RSYNC_LOG": str(rsync_log),
    }
    result = subprocess.run(["sh", str(SCRIPT)], env=environment, text=True,
                            capture_output=True, check=False)
    assert result.returncode == 0, result.stderr

    assert (stage / ".bundle-state" / f"{pending_id}.state").read_text().strip() == "transferred"
    new_bundles = sorted(
        path for path in stage.iterdir()
        if path.is_dir() and path.name.startswith("snapshot-") and path.name != pending_id
    )
    assert len(new_bundles) == 1
    verify_bundle(config, new_bundles[0], new_bundles[0].name)
    assert (new_bundles[0] / "assets/synthetic-asset.txt").read_text() == "synthetic asset bytes"
    assert len(rsync_log.read_text().splitlines()) == 4


def test_overlapping_sender_processes_are_serialized_for_the_whole_cycle(tmp_path: Path) -> None:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    stage = tmp_path / "stage"
    stage.mkdir()
    config = tmp_path / "private.env"
    config.write_text(
        f"MISE_DB_HOST_DIR={tmp_path / 'db'}\n"
        f"MISE_DATA_HOST_DIR={tmp_path / 'data'}\n"
        f"MISE_BACKUP_HOST_DIR={tmp_path / 'snapshots'}\n"
    )
    event_log = tmp_path / "events"
    python = bin_dir / "python3"
    python.write_text(
        f'#!/bin/sh\ncase "$*" in *backup-transfer-lock.py*) exec "{sys.executable}" "$@";; esac\n'
        'printf "%s python %s\\n" "$RUN_ID" "$*" >> "$EVENT_LOG"\n'
        'case "$*" in *retry-pending*) exit 0;; esac\n'
    )
    python.chmod(0o755)
    docker = bin_dir / "docker"
    docker.write_text(
        '#!/bin/sh\nprintf "%s docker-start\\n" "$RUN_ID" >> "$EVENT_LOG"\n'
        'sleep 0.15\nprintf "%s\\n" "' + SNAPSHOT + '"\n'
        'printf "%s docker-end\\n" "$RUN_ID" >> "$EVENT_LOG"\n'
    )
    docker.chmod(0o755)
    rsync = bin_dir / "rsync"
    rsync.write_text(
        '#!/bin/sh\nprintf "%s rsync-start\\n" "$RUN_ID" >> "$EVENT_LOG"\n'
        'sleep 0.05\nprintf "%s rsync-end\\n" "$RUN_ID" >> "$EVENT_LOG"\n'
    )
    rsync.chmod(0o755)
    base_environment = {
        **os.environ,
        "PATH": f"{bin_dir}:/usr/bin:/bin",
        "MISE_CONFIG_FILE": str(config),
        "MISE_BACKUP_TARGET": "mise-backup@10.0.1.218",
        "MISE_BACKUP_SSH_KEY": str(tmp_path / "backup-key"),
        "MISE_BACKUP_KNOWN_HOSTS": str(tmp_path / "known-hosts"),
        "MISE_BACKUP_STAGE": str(stage),
        "MISE_COMPOSE_DIR": str(tmp_path / "release"),
        "EVENT_LOG": str(event_log),
    }

    first = subprocess.Popen(["sh", str(SCRIPT)], env={**base_environment, "RUN_ID": "first"},
                             text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if event_log.exists() and "first python" in event_log.read_text():
            break
        time.sleep(0.01)
    assert event_log.exists() and "first python" in event_log.read_text()
    second = subprocess.Popen(["sh", str(SCRIPT)], env={**base_environment, "RUN_ID": "second"},
                              text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    first_output, first_error = first.communicate(timeout=10)
    second_output, second_error = second.communicate(timeout=10)
    assert first.returncode == 0, first_error or first_output
    assert second.returncode == 0, second_error or second_output

    run_ids = [line.split(" ", 1)[0] for line in event_log.read_text().splitlines()]
    first_second = run_ids.index("second")
    assert all(run_id == "first" for run_id in run_ids[:first_second])
    assert all(run_id == "second" for run_id in run_ids[first_second:])
