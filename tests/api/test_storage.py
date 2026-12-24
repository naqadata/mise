from __future__ import annotations

import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from mise_api.backup import (
    RESTORE_MARKER,
    BackupConfig,
    BackupError,
    BackupManager,
    operation_lock,
)
from mise_api.storage import SCHEMA_VERSION, ConflictError, RecipeStore, StorageError

ROOT = Path(__file__).resolve().parents[2]


def fixture(name: str = "a") -> dict:
    return json.loads((ROOT / f"contracts/fixture-synthetic-{name}.json").read_text())


def test_fresh_and_upgrade_are_idempotent_and_round_trip(tmp_path: Path) -> None:
    path = tmp_path / "db.sqlite3"
    store = RecipeStore(path)
    store.initialize()
    store.initialize()
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (SCHEMA_VERSION,)
        assert db.execute("PRAGMA journal_mode").fetchone() == ("wal",)
    for name in ("a", "b", "c"):
        payload = fixture(name)
        identity = store.create(payload)
        row = store.get(identity)
        assert row is not None and row["payload"] == payload
        assert row["revision"] == 1 and row["created_at"] == row["updated_at"]


def test_migration_rollback_and_future_version(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from mise_api import storage

    path = tmp_path / "db.sqlite3"
    monkeypatch.setitem(storage.MIGRATIONS, 1, ("CREATE TABLE partial (id INTEGER)", "INVALID SQL"))
    with pytest.raises(sqlite3.OperationalError):
        RecipeStore(path).initialize()
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (0,)
        assert db.execute("SELECT name FROM sqlite_master WHERE name='partial'").fetchone() is None
        db.execute("PRAGMA user_version=99")
    with pytest.raises(StorageError, match="newer"):
        RecipeStore(path).initialize()


def test_upgrade_existing_version_zero_preserves_data(tmp_path: Path) -> None:
    path = tmp_path / "db.sqlite3"
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE existing (value TEXT NOT NULL)")
        db.execute("INSERT INTO existing VALUES ('synthetic')")
    RecipeStore(path).initialize()
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT value FROM existing").fetchone() == ("synthetic",)
        assert db.execute("PRAGMA user_version").fetchone() == (SCHEMA_VERSION,)


def test_migration_four_backfills_search_terms_for_existing_recipes(tmp_path: Path) -> None:
    path = tmp_path / "db.sqlite3"
    store = RecipeStore(path)
    store.initialize()
    payload = fixture()
    payload["recipe"]["title"] = "MigrationBackfillToken Soup"
    payload["recipe"]["category"] = "Dinner"
    identity = store.create(payload)

    with sqlite3.connect(path) as db:
        db.execute("DROP INDEX recipe_metadata_total_time")
        db.execute("DROP TABLE recipe_search_terms")
        db.execute("ALTER TABLE recipe_metadata DROP COLUMN category_label")
        db.execute("ALTER TABLE recipe_metadata DROP COLUMN total_time_seconds")
        db.execute("PRAGMA user_version=3")

    store.initialize()
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT category_label FROM recipe_metadata WHERE recipe_id=?", (identity,)).fetchone()[0] == "Dinner"
        terms = {row[0] for row in db.execute("SELECT term FROM recipe_search_terms WHERE recipe_id=?", (identity,))}
        assert {"migrationbackfilltoken", "soup"} <= terms


def test_operation_lock_wait_is_bounded(tmp_path: Path) -> None:
    path = tmp_path / "db.sqlite3"
    with operation_lock(path), pytest.raises(BackupError, match="timed out"), operation_lock(path, timeout=0.01):
        pytest.fail("contended lock was acquired")


def test_atomic_writes_foreign_keys_and_revision_conflict(tmp_path: Path) -> None:
    store = RecipeStore(tmp_path / "db.sqlite3")
    store.initialize()
    recipe_id = store.create(fixture())
    with pytest.raises(sqlite3.IntegrityError), store.write() as db:
        db.execute("UPDATE recipes SET revision=2 WHERE id=?", (recipe_id,))
        db.execute("INSERT INTO import_receipts VALUES ('x', 'f', 'missing', 'now')")
    assert store.get(recipe_id)["revision"] == 1
    def update() -> str:
        try:
            store.update(recipe_id, 1, fixture("b"))
            return "ok"
        except ConflictError:
            return "conflict"
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _: update(), range(2))) == ["conflict", "ok"]
    with store.write() as db:
        db.execute("INSERT INTO import_receipts VALUES ('x', 'f', ?, 'now')", (recipe_id,))
        db.execute("DELETE FROM recipes WHERE id=?", (recipe_id,))
        assert db.execute("SELECT recipe_id FROM import_receipts").fetchone()[0] is None


def test_backup_restore_actual_schema_and_restore_marker(tmp_path: Path) -> None:
    path = tmp_path / "db" / "mise.sqlite3"
    store = RecipeStore(path)
    store.initialize()
    identity = store.create(fixture())
    (tmp_path / "data").mkdir()
    manager = BackupManager(BackupConfig(path, tmp_path / "data", tmp_path / "backups"))
    snapshot = manager.create()
    store.update(identity, 1, fixture("b"))
    manager.restore(snapshot.name)
    assert store.get(identity)["payload"] == fixture()
    (path.parent / RESTORE_MARKER).touch()
    with pytest.raises(BackupError):
        store.create(fixture())
