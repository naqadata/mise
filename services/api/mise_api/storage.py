"""Local, versioned SQLite storage for validated v1 recipe documents."""

from __future__ import annotations

import json
import sqlite3
import unicodedata
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from .backup import assert_writes_enabled, operation_lock
from .contract import canonical_digest, validate_recipe

SCHEMA_VERSION = 3
MIN_SQLITE_VERSION = (3, 50, 4)
BUSY_TIMEOUT_MS = 5000


class StorageError(RuntimeError):
    pass


class ConflictError(StorageError):
    pass


class NotFoundError(StorageError):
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
    2: (
        """CREATE TABLE recipe_metadata (
            recipe_id TEXT PRIMARY KEY REFERENCES recipes(id) ON DELETE CASCADE,
            title TEXT NOT NULL, category TEXT, cuisine TEXT, tags TEXT NOT NULL
        )""",
        "CREATE INDEX recipe_metadata_title ON recipe_metadata(title)",
        "CREATE INDEX recipe_metadata_category ON recipe_metadata(category)",
        "CREATE INDEX recipe_metadata_cuisine ON recipe_metadata(cuisine)",
    ),

    3: (
        """CREATE TABLE relay_receipts (
            submission_id TEXT PRIMARY KEY, digest TEXT NOT NULL, policy TEXT,
            outcome TEXT NOT NULL, recipe_id TEXT REFERENCES recipes(id) ON DELETE SET NULL,
            review_envelope TEXT, review_decision TEXT, failure_code TEXT, created_at TEXT NOT NULL
        )""",
        ("CREATE INDEX relay_review_pending ON relay_receipts(created_at, submission_id) "
         "WHERE review_envelope IS NOT NULL"),
        "CREATE INDEX relay_receipt_outcome ON relay_receipts(outcome)",
        """CREATE TABLE importer_status (
            id INTEGER PRIMARY KEY CHECK(id = 1), state TEXT NOT NULL,
            last_success TEXT, updated_at TEXT NOT NULL
        )""",
    ),
}


def normalize_taxonomy_value(value: str) -> str:
    """Return the canonical identity used for category and tag metadata."""
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def _save_metadata(connection: sqlite3.Connection, recipe_id: str, payload: dict) -> None:
    recipe = payload["recipe"]
    connection.execute(
        "INSERT OR REPLACE INTO recipe_metadata (recipe_id, title, category, cuisine, tags) "
        "VALUES (?, ?, ?, ?, ?)",
        (recipe_id, normalize_taxonomy_value(recipe["title"]),
         normalize_taxonomy_value(recipe["category"]) if "category" in recipe else None,
         normalize_taxonomy_value(recipe["cuisine"]) if "cuisine" in recipe else None,
         json.dumps(sorted({normalize_taxonomy_value(tag) for tag in recipe.get("tags", [])}), ensure_ascii=False)),
    )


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
                    if target == 2:
                        for row in connection.execute("SELECT id, payload FROM recipes"):
                            _save_metadata(connection, row["id"], json.loads(row["payload"]))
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
            _save_metadata(connection, recipe_id, payload)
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
                self._raise_missing_or_conflict(connection, recipe_id)
            _save_metadata(connection, recipe_id, payload)
        return revision + 1

    @staticmethod
    def _raise_missing_or_conflict(connection: sqlite3.Connection, recipe_id: str) -> None:
        if connection.execute("SELECT 1 FROM recipes WHERE id=?", (recipe_id,)).fetchone() is None:
            raise NotFoundError("recipe not found")
        raise ConflictError("recipe revision has changed")

    def delete(self, recipe_id: str, revision: int) -> None:
        with self.write() as connection:
            result = connection.execute(
                "DELETE FROM recipes WHERE id=? AND revision=?", (recipe_id, revision)
            )
            if result.rowcount != 1:
                self._raise_missing_or_conflict(connection, recipe_id)

    def list(self, limit: int, offset: int) -> list[dict]:
        connection = _connect(self.path)
        try:
            rows = connection.execute(
                "SELECT id, revision, created_at, updated_at, payload FROM recipes "
                "ORDER BY created_at, id LIMIT ? OFFSET ?", (limit, offset)
            ).fetchall()
            return [{**dict(row), "payload": json.loads(row["payload"])} for row in rows]
        finally:
            connection.close()

    def taxonomy(self, query: str, limit: int) -> dict[str, list[str]]:
        """Return only currently used, normalized category and tag suggestions."""
        needle = normalize_taxonomy_value(query)
        connection = _connect(self.path)
        try:
            categories = connection.execute(
                "SELECT DISTINCT category FROM recipe_metadata "
                "WHERE category IS NOT NULL AND category <> '' "
                "AND substr(category, 1, length(?)) = ? "
                "ORDER BY category LIMIT ?",
                (needle, needle, limit),
            ).fetchall()
            tags = connection.execute(
                "SELECT DISTINCT value FROM recipe_metadata, json_each(recipe_metadata.tags) "
                "WHERE value <> '' AND substr(value, 1, length(?)) = ? ORDER BY value LIMIT ?",
                (needle, needle, limit),
            ).fetchall()
            return {"categories": [row[0] for row in categories], "tags": [row[0] for row in tags]}
        finally:
            connection.close()
