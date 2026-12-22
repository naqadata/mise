"""Local, versioned SQLite storage for validated v1 recipe documents."""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from .backup import assert_writes_enabled, operation_lock
from .contract import canonical_digest, validate_recipe

SCHEMA_VERSION = 1
MIN_SQLITE_VERSION = (3, 50, 4)
BUSY_TIMEOUT_MS = 5000


class StorageError(RuntimeError):
    pass


class ConflictError(StorageError):
    pass


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _connect(path: Path) -> sqlite3.Connection:
    if sqlite3.sqlite_version_info < MIN_SQLITE_VERSION:
        raise StorageError(f"SQLite {MIN_SQLITE_VERSION} or newer is required")
    connection = sqlite3.connect(path, timeout=BUSY_TIMEOUT_MS / 1000, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    connection.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_MS}")
    return connection


# Every migration runs inside one explicit transaction; statements must not commit.
MIGRATIONS = {
    1: (
        """CREATE TABLE recipes (
            id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0),
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            payload TEXT NOT NULL CHECK(json_valid(payload)), fingerprint TEXT NOT NULL
        )""",
        "CREATE INDEX recipes_fingerprint ON recipes(fingerprint)",
        """CREATE TABLE import_receipts (
            submission_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
            recipe_id TEXT REFERENCES recipes(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL
        )""",
        "CREATE INDEX receipts_fingerprint ON import_receipts(fingerprint)",
    ),
}


class RecipeStore:
    def __init__(self, path: Path):
        self.path = Path(path)

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with operation_lock(self.path):
            assert_writes_enabled(self.path)
            connection = _connect(self.path)
            try:
                if connection.execute("PRAGMA journal_mode=WAL").fetchone()[0].lower() != "wal":
                    raise StorageError("could not enable WAL")
                connection.execute("BEGIN IMMEDIATE")
                version = connection.execute("PRAGMA user_version").fetchone()[0]
                if version > SCHEMA_VERSION:
                    raise StorageError("database schema is newer than this application")
                for target in range(version + 1, SCHEMA_VERSION + 1):
                    for statement in MIGRATIONS[target]:
                        connection.execute(statement)
                    connection.execute(f"PRAGMA user_version={target}")
                connection.commit()
            except BaseException:
                connection.rollback()
                raise
            finally:
                connection.close()

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        """Serialize against restore and execute an atomic, bounded SQLite write."""
        with operation_lock(self.path):
            assert_writes_enabled(self.path)
            connection = _connect(self.path)
            try:
                connection.execute("BEGIN IMMEDIATE")
                yield connection
                connection.commit()
            except BaseException:
                connection.rollback()
                raise
            finally:
                connection.close()

    def create(self, payload: dict, recipe_id: str | None = None) -> str:
        validate_recipe(payload)
        fingerprint = canonical_digest(payload)
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        recipe_id = recipe_id or str(uuid.uuid4())
        timestamp = _now()
        with self.write() as connection:
            connection.execute(
                "INSERT INTO recipes VALUES (?, 1, ?, ?, ?, ?)",
                (recipe_id, timestamp, timestamp, encoded, fingerprint),
            )
        return recipe_id

    def get(self, recipe_id: str) -> dict | None:
        connection = _connect(self.path)
        try:
            row = connection.execute("SELECT * FROM recipes WHERE id = ?", (recipe_id,)).fetchone()
            if row is None:
                return None
            result = dict(row)
            result["payload"] = json.loads(result["payload"])
            return result
        finally:
            connection.close()

    def update(self, recipe_id: str, revision: int, payload: dict) -> int:
        validate_recipe(payload)
        fingerprint = canonical_digest(payload)
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        with self.write() as connection:
            result = connection.execute(
                "UPDATE recipes SET payload=?, fingerprint=?, revision=revision+1, updated_at=? "
                "WHERE id=? AND revision=?",
                (encoded, fingerprint, _now(), recipe_id, revision),
            )
            if result.rowcount != 1:
                raise ConflictError("recipe is missing or revision has changed")
        return revision + 1
