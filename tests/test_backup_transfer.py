import os
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/backup-transfer.sh"
SNAPSHOT = "snapshot-20261224T010203000000Z-123456abcdef"


def run_transfer(tmp_path: Path, *, fail_first_transfer: bool = False) -> tuple[subprocess.CompletedProcess[str], list[str]]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "calls"
    scripts = {
        "docker": f"#!/bin/sh\nprintf '%s\\n' '{SNAPSHOT}'\n",
        "python3": '#!/bin/sh\nprintf "bundle\\n" >> "$TEST_LOG"\n',
        "rsync": '#!/bin/sh\nprintf "rsync %s\\n" "$*" >> "$TEST_LOG"\n'
        'case "$*" in *READY) exit 0;; esac\n[ "${FAIL_TRANSFER:-0}" != 1 ]\n',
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
    }
    result = subprocess.run(["sh", str(SCRIPT)], env=environment, text=True, capture_output=True, check=False)
    return result, log.read_text().splitlines() if log.exists() else []


def test_marker_is_sent_only_after_bundle(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path)
    assert result.returncode == 0, result.stderr
    assert calls[0] == "bundle"
    assert len(calls) == 6
    assert f"/{SNAPSHOT}/" in calls[2]
    assert f":{SNAPSHOT}/READY" in calls[3]


def test_failed_transfer_never_sends_ready_marker(tmp_path: Path) -> None:
    result, calls = run_transfer(tmp_path, fail_first_transfer=True)
    assert result.returncode != 0
    assert len(calls) == 4
    assert all("READY" not in call for call in calls)
