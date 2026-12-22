from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import stat
import tempfile
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

LOGGER = logging.getLogger("mise.backup")
SNAPSHOT_PATTERN = re.compile(r"snapshot-[0-9]{8}T[0-9]{12}Z-[0-9a-f]{12}\Z")
DATABASE_FILE = "database.sqlite3"
ASSET_MANIFEST_FILE = "assets.json"
CHECKSUMS_FILE = "checksums.json"
STATUS_FILE = "backup-status.json"
RESTORE_MARKER = ".mise-restore-in-progress"
OPERATION_LOCK = ".mise-operation.lock"


class BackupError(RuntimeError):
    pass


@dataclass(frozen=True)
class BackupConfig:
    database_path: Path
    data_dir: Path
    backup_dir: Path
    retention: int = 30

    @classmethod
    def from_environment(cls) -> BackupConfig:
        try:
            retention = int(os.environ.get("MISE_BACKUP_RETENTION", "30"))
        except ValueError as error:
            raise BackupError("MISE_BACKUP_RETENTION must be an integer") from error
        return cls(
            database_path=Path(os.environ.get("MISE_DATABASE_PATH", ".local/db/mise.sqlite3")),
            data_dir=Path(os.environ.get("MISE_DATA_DIR", ".local/data")),
            backup_dir=Path(os.environ.get("MISE_BACKUP_DIR", ".local/backups")),
            retention=retention,
        )


@contextlib.contextmanager
def operation_lock(database_path: Path, timeout: float = 5.0) -> Iterator[None]:
    """Serialize backup, restore, and future importer writes across local processes."""
    lock_path = database_path.parent / OPERATION_LOCK
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    if lock_path.is_symlink():
        raise BackupError("operation lock must not be a symbolic link")
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    try:
        descriptor = os.open(lock_path, flags, 0o600)
    except OSError as error:
        if lock_path.is_symlink():
            raise BackupError("operation lock must not be a symbolic link") from error
        raise
    try:
        deadline = time.monotonic() + timeout
        while True:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError as error:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise BackupError("timed out waiting for database operation lock") from error
                time.sleep(min(0.05, remaining))
        yield
    finally:
        fcntl.flock(descriptor, fcntl.LOCK_UN)
        os.close(descriptor)


def assert_writes_enabled(database_path: Path) -> None:
    """Future importers must call this while holding operation_lock."""
    marker = database_path.parent / RESTORE_MARKER
    if marker.exists() or marker.is_symlink():
        raise BackupError("restore is in progress; importer writes are paused")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _write_json(path: Path, value: object, mode: int = 0o600) -> None:
    data = (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _sync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _verify_database(path: Path) -> None:
    connection = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    try:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()
        if integrity != ("ok",):
            raise BackupError(f"SQLite integrity check failed: {integrity}")
        foreign_key_errors = connection.execute("PRAGMA foreign_key_check").fetchall()
        if foreign_key_errors:
            raise BackupError(f"SQLite foreign key check failed: {foreign_key_errors[:5]}")
    finally:
        connection.close()


def _backup_database(source: Path, destination: Path) -> None:
    source_connection = sqlite3.connect(f"{source.resolve().as_uri()}?mode=ro", uri=True)
    target_connection = sqlite3.connect(destination)
    try:
        source_connection.backup(target_connection)
        target_connection.commit()
    finally:
        target_connection.close()
        source_connection.close()
    normalization = sqlite3.connect(destination)
    try:
        mode = normalization.execute("PRAGMA journal_mode=DELETE").fetchone()
        if mode != ("delete",):
            raise BackupError(f"could not normalize snapshot journal mode: {mode}")
        normalization.commit()
    finally:
        normalization.close()
    _verify_database(destination)


def _asset_manifest(data_dir: Path, excluded: Path) -> dict[str, object]:
    assets: list[dict[str, object]] = []
    for path in sorted(data_dir.rglob("*")):
        if path == excluded:
            continue
        if path.is_symlink():
            raise BackupError(f"symbolic links are not allowed in the asset tree: {path}")
        if path.is_dir():
            continue
        if not path.is_file():
            raise BackupError(f"asset is not a regular file: {path}")
        before = path.stat()
        digest = _sha256(path)
        after = path.stat()
        if (before.st_ino, before.st_size, before.st_mtime_ns) != (
            after.st_ino,
            after.st_size,
            after.st_mtime_ns,
        ):
            raise BackupError(f"asset changed while its manifest was being created: {path}")
        assets.append(
            {
                "path": path.relative_to(data_dir).as_posix(),
                "size": after.st_size,
                "sha256": digest,
            }
        )
    return {
        "schemaVersion": 1,
        "generatedAt": datetime.now(UTC).isoformat(),
        "mediaIncluded": False,
        "assets": assets,
    }


def _load_json(path: Path) -> dict[str, object]:
    try:
        value = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise BackupError(f"cannot read snapshot metadata {path.name}: {error}") from error
    if not isinstance(value, dict):
        raise BackupError(f"snapshot metadata is not an object: {path.name}")
    return value


class BackupManager:
    def __init__(self, config: BackupConfig):
        self.config = config
        if config.retention < 1:
            raise BackupError("retention must be at least one snapshot")
        for path, label in (
            (config.database_path, "database"),
            (config.data_dir, "data directory"),
            (config.backup_dir, "backup directory"),
        ):
            if path.is_symlink():
                raise BackupError(f"{label} must not be a symbolic link: {path}")
        if config.database_path.resolve() == config.backup_dir.resolve():
            raise BackupError("database and backup paths must be separate")
        data = config.data_dir.resolve()
        backups = config.backup_dir.resolve()
        if data == backups or data in backups.parents or backups in data.parents:
            raise BackupError("asset and backup paths must be separate and non-overlapping")
        database_parent = config.database_path.resolve().parent
        if (
            database_parent == data
            or database_parent in data.parents
            or data in database_parent.parents
            or database_parent == backups
            or database_parent in backups.parents
            or backups in database_parent.parents
        ):
            raise BackupError(
                "database, asset, and backup paths must be separate and non-overlapping"
            )

    def create(self) -> Path:
        database = self.config.database_path
        data_dir = self.config.data_dir
        backup_dir = self.config.backup_dir
        if not database.is_file():
            raise BackupError(f"database does not exist: {database}")
        if not data_dir.is_dir():
            raise BackupError(f"asset data directory does not exist: {data_dir}")
        backup_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        if backup_dir.is_symlink():
            raise BackupError(f"backup directory must not be a symbolic link: {backup_dir}")
        backup_dir.chmod(0o700)

        with operation_lock(database):
            assert_writes_enabled(database)
            stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
            snapshot_id = f"snapshot-{stamp}-{uuid.uuid4().hex[:12]}"
            staging = Path(tempfile.mkdtemp(prefix=".staging-", dir=backup_dir))
            published = backup_dir / snapshot_id
            try:
                database_snapshot = staging / DATABASE_FILE
                _backup_database(database, database_snapshot)
                _write_json(
                    staging / ASSET_MANIFEST_FILE,
                    _asset_manifest(data_dir, database.parent / OPERATION_LOCK),
                )
                checksums = {
                    DATABASE_FILE: {
                        "size": database_snapshot.stat().st_size,
                        "sha256": _sha256(database_snapshot),
                    },
                    ASSET_MANIFEST_FILE: {
                        "size": (staging / ASSET_MANIFEST_FILE).stat().st_size,
                        "sha256": _sha256(staging / ASSET_MANIFEST_FILE),
                    },
                }
                _write_json(staging / CHECKSUMS_FILE, {"schemaVersion": 1, "files": checksums})
                _sync_directory(staging)
                for path in staging.iterdir():
                    path.chmod(0o444)
                staging.chmod(0o555)
                os.rename(staging, published)
                _sync_directory(backup_dir)
                self.verify(snapshot_id)
            except Exception as error:
                if staging.exists():
                    shutil.rmtree(staging)
                elif published.exists() and not published.is_symlink():
                    for child in published.iterdir():
                        if child.is_file() and not child.is_symlink():
                            child.chmod(0o600)
                    published.chmod(0o700)
                    shutil.rmtree(published)
                self._record_status("failed", error=str(error))
                LOGGER.exception("backup failed")
                if isinstance(error, BackupError):
                    raise
                raise BackupError(f"backup failed: {error}") from error

            try:
                removed = self._prune()
            except Exception as error:
                self._record_status(
                    "completed_with_retention_error", snapshot=snapshot_id, error=str(error)
                )
                LOGGER.exception("backup published but retention cleanup failed")
                raise BackupError(
                    f"backup was published but retention cleanup failed: {error}"
                ) from error
            self._record_status("completed", snapshot=snapshot_id, removed=removed)
            LOGGER.info("backup completed snapshot=%s removed=%d", snapshot_id, len(removed))
            return published

    def verify(self, snapshot_id: str) -> Path:
        snapshot = self._snapshot_path(snapshot_id)
        if not snapshot.is_dir() or snapshot.is_symlink():
            raise BackupError(f"snapshot does not exist or is not a directory: {snapshot_id}")
        checksum_path = snapshot / CHECKSUMS_FILE
        if checksum_path.is_symlink() or not checksum_path.is_file():
            raise BackupError("snapshot checksum manifest is missing or unsafe")
        checksums = _load_json(checksum_path)
        files = checksums.get("files")
        expected = {DATABASE_FILE, ASSET_MANIFEST_FILE}
        if (
            checksums.get("schemaVersion") != 1
            or not isinstance(files, dict)
            or set(files) != expected
        ):
            raise BackupError("snapshot checksum manifest has an unsupported shape")
        if {path.name for path in snapshot.iterdir()} != expected | {CHECKSUMS_FILE}:
            raise BackupError("snapshot contains unexpected files or SQLite sidecars")
        for name in expected:
            path = snapshot / name
            if path.is_symlink() or not path.is_file():
                raise BackupError(f"snapshot file is missing or unsafe: {name}")
            entry = files[name]
            if not isinstance(entry, dict):
                raise BackupError(f"invalid checksum entry: {name}")
            if entry.get("size") != path.stat().st_size or entry.get("sha256") != _sha256(path):
                raise BackupError(f"snapshot checksum mismatch: {name}")
        assets = _load_json(snapshot / ASSET_MANIFEST_FILE)
        if assets.get("schemaVersion") != 1 or assets.get("mediaIncluded") is not False:
            raise BackupError("asset manifest schema is unsupported")
        entries = assets.get("assets")
        if not isinstance(entries, list):
            raise BackupError("asset manifest is missing its inventory")
        seen: set[str] = set()
        for entry in entries:
            if not isinstance(entry, dict):
                raise BackupError("asset manifest contains an invalid entry")
            name, size, digest = entry.get("path"), entry.get("size"), entry.get("sha256")
            if (
                not isinstance(name, str)
                or not name
                or Path(name).is_absolute()
                or "\\" in name
                or ".." in Path(name).parts
                or name in seen
                or not isinstance(size, int)
                or size < 0
                or not isinstance(digest, str)
                or not re.fullmatch(r"[0-9a-f]{64}", digest)
            ):
                raise BackupError("asset manifest contains an invalid or duplicate entry")
            seen.add(name)
        _verify_database(snapshot / DATABASE_FILE)
        return snapshot

    def restore(self, snapshot_id: str) -> None:
        snapshot = self.verify(snapshot_id)
        database = self.config.database_path
        database.parent.mkdir(parents=True, exist_ok=True)
        if database.is_symlink():
            raise BackupError(f"database target must not be a symbolic link: {database}")

        with operation_lock(database):
            snapshot = self.verify(snapshot_id)
            sidecars = (
                Path(f"{database}-wal"),
                Path(f"{database}-shm"),
                Path(f"{database}-journal"),
            )
            if any(path.exists() for path in sidecars):
                raise BackupError(
                    "SQLite sidecar exists; stop and cleanly close the API before restore"
                )
            marker = database.parent / RESTORE_MARKER
            try:
                descriptor = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError as error:
                raise BackupError(
                    "a restore marker already exists; inspect the interrupted restore before clearing it"
                ) from error
            with os.fdopen(descriptor, "w") as stream:
                stream.write(f"{snapshot_id}\n")
                stream.flush()
                os.fsync(stream.fileno())
            staged = database.parent / f".{database.name}.restore-{uuid.uuid4().hex}.tmp"
            try:
                _backup_database(snapshot / DATABASE_FILE, staged)
                staged.chmod(0o600)
                os.replace(staged, database)
                _sync_directory(database.parent)
                marker.unlink()
                _sync_directory(database.parent)
            except Exception as error:
                staged.unlink(missing_ok=True)
                self._record_status("restore_failed", snapshot=snapshot_id, error=str(error))
                LOGGER.exception("restore failed snapshot=%s", snapshot_id)
                if isinstance(error, BackupError):
                    raise
                raise BackupError(f"restore failed: {error}") from error
            self._record_status("restored", snapshot=snapshot_id)
            LOGGER.info("restore completed snapshot=%s", snapshot_id)

    def _snapshot_path(self, snapshot_id: str) -> Path:
        if not SNAPSHOT_PATTERN.fullmatch(snapshot_id):
            raise BackupError("snapshot identifier has an invalid format")
        return self.config.backup_dir / snapshot_id

    def _prune(self) -> list[str]:
        snapshots = sorted(
            (
                path
                for path in self.config.backup_dir.iterdir()
                if SNAPSHOT_PATTERN.fullmatch(path.name) and path.is_dir() and not path.is_symlink()
            ),
            key=lambda path: path.name,
            reverse=True,
        )
        removed: list[str] = []
        for path in snapshots[self.config.retention :]:
            if any(child.is_symlink() or not child.is_file() for child in path.iterdir()):
                raise BackupError(
                    f"refusing to prune a snapshot with unexpected files: {path.name}"
                )
            path.chmod(stat.S_IRUSR | stat.S_IWUSR | stat.S_IXUSR)
            shutil.rmtree(path)
            removed.append(path.name)
        if removed:
            _sync_directory(self.config.backup_dir)
            LOGGER.info("backup retention removed snapshots=%s", ",".join(removed))
        return removed

    def _record_status(self, status: str, **details: object) -> None:
        record = {"status": status, "at": datetime.now(UTC).isoformat(), **details}
        self.config.backup_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        descriptor, temporary = tempfile.mkstemp(prefix=".status-", dir=self.config.backup_dir)
        try:
            with os.fdopen(descriptor, "w") as stream:
                json.dump(record, stream, sort_keys=True)
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.chmod(temporary, 0o600)
            os.replace(temporary, self.config.backup_dir / STATUS_FILE)
            _sync_directory(self.config.backup_dir)
        except OSError:
            LOGGER.exception("could not persist backup status")
            Path(temporary).unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Create, verify, and restore local Mise backups")
    parser.add_argument("command", choices=("create", "verify", "restore"))
    parser.add_argument("snapshot", nargs="?", help="snapshot identifier for verify or restore")
    parser.add_argument(
        "--confirm-stopped",
        action="store_true",
        help="confirm that the API and importer are stopped before restore",
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    manager: BackupManager | None = None
    try:
        manager = BackupManager(BackupConfig.from_environment())
        if args.command == "create":
            if args.snapshot:
                parser.error("create does not accept a snapshot identifier")
            print(manager.create().name)
        elif not args.snapshot:
            parser.error(f"{args.command} requires a snapshot identifier")
        elif args.command == "verify":
            print(f"verified {manager.verify(args.snapshot).name}")
        else:
            if not args.confirm_stopped:
                parser.error(
                    "restore requires --confirm-stopped after stopping the API and importer"
                )
            manager.restore(args.snapshot)
            print(f"restored {args.snapshot}")
    except (BackupError, OSError) as error:
        if manager is not None:
            manager._record_status(
                f"{args.command}_failed", snapshot=args.snapshot, error=str(error)
            )
        LOGGER.error("%s failed: %s", args.command, error)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
