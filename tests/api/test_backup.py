from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from mise_api.backup import (
    RESTORE_MARKER,
    BackupConfig,
    BackupError,
    BackupManager,
    assert_writes_enabled,
    operation_lock,
)
from mise_api.storage import RecipeStore


def create_database(path: Path, value: str = "before") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(path) as connection:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS parent (id INTEGER PRIMARY KEY, value TEXT)"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id))"
        )
        connection.execute("INSERT INTO parent(value) VALUES (?)", (value,))
        connection.execute("INSERT INTO child(parent_id) VALUES (last_insert_rowid())")


def manager_for(root: Path, retention: int = 30) -> BackupManager:
    return BackupManager(
        BackupConfig(
            database_path=root / "db" / "mise.sqlite3",
            data_dir=root / "data",
            backup_dir=root / "backups",
            retention=retention,
        )
    )


def test_online_backup_manifest_and_clean_restore(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    data = tmp_path / "data"
    data.mkdir(parents=True)
    create_database(database)
    asset = data / "synthetic" / "sample.txt"
    asset.parent.mkdir()
    asset.write_text("synthetic asset before backup")

    manager = manager_for(tmp_path)
    snapshot = manager.create()
    manager.verify(snapshot.name)
    assert {path.name for path in snapshot.iterdir()} == {
        "database.sqlite3",
        "assets.json",
        "checksums.json",
    }
    manifest = json.loads((snapshot / "assets.json").read_text())
    assert manifest["mediaIncluded"] is False
    assert manifest["assets"][0]["path"] == "synthetic/sample.txt"
    assert (
        b"synthetic asset before backup"
        not in (snapshot / "database.sqlite3").read_bytes()
    )
    assert (snapshot / "database.sqlite3").stat().st_mode & 0o222 == 0
    assert (
        json.loads((tmp_path / "backups" / "backup-status.json").read_text())["status"]
        == "completed"
    )

    asset.write_text("synthetic asset after backup")
    with sqlite3.connect(database) as connection:
        connection.execute("INSERT INTO parent(value) VALUES ('after')")
    manager.restore(snapshot.name)

    with sqlite3.connect(database) as connection:
        values = connection.execute("SELECT value FROM parent ORDER BY id").fetchall()
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
    assert values == [("before",)]
    assert asset.read_text() == "synthetic asset after backup"
    assert not (database.parent / RESTORE_MARKER).exists()
    assert_writes_enabled(database)


def test_v2_recipe_payload_survives_backup_and_restore(tmp_path: Path) -> None:
    payload = json.loads(
        (
            Path(__file__).resolve().parents[2]
            / "contracts/fixture-v2-synthetic.json"
        ).read_text()
    )
    (tmp_path / "data").mkdir()
    store = RecipeStore(tmp_path / "db" / "mise.sqlite3")
    store.initialize()
    recipe_id = store.create(payload)
    manager = manager_for(tmp_path)
    snapshot = manager.create()
    store.update(
        recipe_id,
        1,
        {**payload, "recipe": {**payload["recipe"], "title": "Changed after backup"}},
    )
    manager.restore(snapshot.name)
    assert store.get(recipe_id)["payload"] == payload


def test_online_backup_reads_wal_without_copying_sidecars(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    tmp_path.joinpath("data").mkdir()
    create_database(database)
    connection = sqlite3.connect(database)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("INSERT INTO parent(value) VALUES ('in-wal')")
    connection.commit()
    assert Path(f"{database}-wal").exists()

    snapshot = manager_for(tmp_path).create()

    assert (
        "in-wal"
        in sqlite3.connect(snapshot / "database.sqlite3")
        .execute("SELECT value FROM parent")
        .fetchall()[-1][0]
    )
    assert all(
        "-wal" not in path.name and "-shm" not in path.name
        for path in snapshot.iterdir()
    )
    connection.close()


def test_restore_refuses_existing_sqlite_sidecars(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    tmp_path.joinpath("data").mkdir()
    create_database(database)
    manager = manager_for(tmp_path)
    snapshot = manager.create()
    with sqlite3.connect(database) as connection:
        connection.execute("INSERT INTO parent(value) VALUES ('keep')")
    sidecar = Path(f"{database}-wal")
    sidecar.write_bytes(b"stale wal")

    with pytest.raises(BackupError, match="sidecar exists"):
        manager.restore(snapshot.name)

    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT value FROM parent ORDER BY id").fetchall()[
            -1
        ] == ("keep",)
    assert not (database.parent / RESTORE_MARKER).exists()


def test_checksum_failure_does_not_restore_corrupt_database(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    tmp_path.joinpath("data").mkdir()
    create_database(database)
    manager = manager_for(tmp_path)
    snapshot = manager.create()
    original = database.read_bytes()
    damaged = snapshot / "database.sqlite3"
    damaged.chmod(0o644)
    damaged.write_bytes(damaged.read_bytes() + b"tampered")
    damaged.chmod(0o444)

    with pytest.raises(BackupError, match="checksum mismatch"):
        manager.restore(snapshot.name)

    assert database.read_bytes() == original


def test_failed_backup_records_status_and_publishes_nothing(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    database.parent.mkdir()
    tmp_path.joinpath("data").mkdir()
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE parent(id INTEGER PRIMARY KEY)")
        connection.execute(
            "CREATE TABLE child(parent_id INTEGER REFERENCES parent(id))"
        )
        connection.execute("INSERT INTO child(parent_id) VALUES (99)")

    with pytest.raises(BackupError, match="foreign key check failed"):
        manager_for(tmp_path).create()

    assert list((tmp_path / "backups").glob("snapshot-*")) == []
    assert (
        json.loads((tmp_path / "backups" / "backup-status.json").read_text())["status"]
        == "failed"
    )


def test_retention_removes_oldest_complete_snapshots(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    tmp_path.joinpath("data").mkdir()
    create_database(database)
    manager = manager_for(tmp_path, retention=2)

    snapshots = [manager.create() for _ in range(3)]

    assert not snapshots[0].exists()
    assert snapshots[1].is_dir()
    assert snapshots[2].is_dir()
    assert len(list((tmp_path / "backups").glob("snapshot-*"))) == 2


def test_restore_marker_blocks_importer_writes(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    database.parent.mkdir()
    marker = database.parent / RESTORE_MARKER
    marker.write_text("interrupted restore")

    with pytest.raises(BackupError, match="writes are paused"):
        assert_writes_enabled(database)


def test_operation_lock_rejects_symlink(tmp_path: Path) -> None:
    database = tmp_path / "db" / "mise.sqlite3"
    database.parent.mkdir()
    target = tmp_path / "unrelated"
    target.touch()
    (database.parent / ".mise-operation.lock").symlink_to(target)

    with (
        pytest.raises(BackupError, match="must not be a symbolic link"),
        operation_lock(database),
    ):
        raise AssertionError("symlink lock unexpectedly acquired")
