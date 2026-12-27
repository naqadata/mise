"""Local, versioned SQLite storage for validated v1 recipe documents."""

from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from .backup import assert_writes_enabled, operation_lock
from .contract import canonical_digest, validate_recipe

SCHEMA_VERSION = 4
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
    4: (
        "ALTER TABLE recipe_metadata ADD COLUMN category_label TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE recipe_metadata ADD COLUMN total_time_seconds INTEGER",
        "CREATE INDEX recipe_metadata_total_time ON recipe_metadata(total_time_seconds)",
        """CREATE TABLE recipe_search_terms (
            recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
            term TEXT NOT NULL,
            PRIMARY KEY (recipe_id, term)
        )""",
        "CREATE INDEX recipe_search_terms_lookup ON recipe_search_terms(term, recipe_id)",
    ),
}


def normalize_taxonomy_value(value: str) -> str:
    """Return the canonical identity used for category and tag metadata."""
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def _searchable_strings(recipe: dict) -> list[str]:
    values: list[str] = []
    for key in ("title", "description", "category", "cuisine", "tags", "equipment"):
        value = recipe.get(key)
        if isinstance(value, str):
            values.append(value)
        elif isinstance(value, list):
            values.extend(item for item in value if isinstance(item, str))
    yield_value = recipe.get("yield", {}).get("display")
    if isinstance(yield_value, str):
        values.append(yield_value)
    for name, duration in recipe.get("times", {}).items():
        if name == "other":
            for item in duration:
                values.extend((item.get("label", ""), item.get("duration", {}).get("display", "")))
        else:
            values.append(duration.get("display", ""))
    for group in recipe.get("ingredientGroups", []):
        values.append(group.get("name", ""))
        for item in group.get("items", []):
            values.extend(item.get(key, "") for key in ("name", "display", "preparation", "originalDisplay", "conversionNote"))
            for alternative in item.get("substitutions", []):
                values.extend(alternative.get(key, "") for key in ("name", "display", "note"))
    for group in recipe.get("instructionGroups", []):
        values.append(group.get("name", ""))
        for step in group.get("steps", []):
            values.append(step.get("text", ""))
            values.append(step.get("duration", {}).get("display", ""))
            values.extend(item.get("display", "") for item in step.get("temperatures", []))
    values.extend(note.get("text", "") for note in recipe.get("notes", []))
    values.extend(photo.get("caption", "") for photo in recipe.get("photos", []))
    return [value for value in values if value]


def _duration_seconds(duration: dict) -> int | None:
    if "maxSeconds" in duration:
        return duration["maxSeconds"]
    return duration.get("minSeconds")


def _total_time_seconds(recipe: dict) -> int | None:
    times = recipe.get("times", {})
    total = times.get("total")
    if total is not None:
        return _duration_seconds(total)
    components = [times[key] for key in ("prep", "cook", "rest") if key in times]
    components.extend(item["duration"] for item in times.get("other", []))
    if not components:
        return None
    seconds = [_duration_seconds(component) for component in components]
    if any(value is None for value in seconds):
        return None
    return sum(seconds)


def _save_metadata(connection: sqlite3.Connection, recipe_id: str, payload: dict, *, extended: bool = True) -> None:
    recipe = payload["recipe"]
    category = recipe.get("category")
    connection.execute(
        "INSERT OR REPLACE INTO recipe_metadata (recipe_id, title, category, cuisine, tags) "
        "VALUES (?, ?, ?, ?, ?)",
        (recipe_id, normalize_taxonomy_value(recipe["title"]),
         normalize_taxonomy_value(recipe["category"]) if "category" in recipe else None,
         normalize_taxonomy_value(recipe["cuisine"]) if "cuisine" in recipe else None,
         json.dumps(sorted({normalize_taxonomy_value(tag) for tag in recipe.get("tags", [])}), ensure_ascii=False)),
    )
    if extended:
        category_label = " ".join(unicodedata.normalize("NFKC", category).split()) if category else ""
        search_text = normalize_taxonomy_value(" ".join(_searchable_strings(recipe)))
        terms = set(re.findall(r"\w+", search_text, flags=re.UNICODE))
        connection.execute(
            "UPDATE recipe_metadata SET category_label=?, total_time_seconds=? WHERE recipe_id=?",
            (category_label, _total_time_seconds(recipe), recipe_id),
        )
        connection.execute("DELETE FROM recipe_search_terms WHERE recipe_id=?", (recipe_id,))
        connection.executemany(
            "INSERT INTO recipe_search_terms (recipe_id, term) VALUES (?, ?)",
            ((recipe_id, term) for term in terms),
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
                            _save_metadata(connection, row["id"], json.loads(row["payload"]), extended=False)
                    if target == 4:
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
        with self.write() as connection:
            return self.update_in_transaction(connection, recipe_id, revision, payload)

    def update_in_transaction(
        self, connection: sqlite3.Connection, recipe_id: str, revision: int, payload: dict
    ) -> int:
        """Update one recipe inside the caller's transaction, including derived metadata."""
        validate_recipe(payload)
        fingerprint = canonical_digest(payload)
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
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

    def search(
        self,
        *,
        query: str,
        category: str | None,
        tag: str | None,
        max_total_seconds: int | None,
        sort: str,
        favorite_ids: list[str],
        favorites_only: bool,
        limit: int,
        offset: int,
    ) -> dict:
        """Search indexed recipe content and apply bounded library filters."""
        terms = list(dict.fromkeys(re.findall(r"\w+", normalize_taxonomy_value(query), flags=re.UNICODE)))
        clauses: list[str] = []
        parameters: list[object] = []
        for term in terms:
            clauses.append("EXISTS (SELECT 1 FROM recipe_search_terms st WHERE st.recipe_id=r.id AND st.term=?)")
            parameters.append(term)
        if category:
            clauses.append("m.category=?")
            parameters.append(normalize_taxonomy_value(category))
        if tag:
            clauses.append("EXISTS (SELECT 1 FROM json_each(m.tags) jt WHERE jt.value=?)")
            parameters.append(normalize_taxonomy_value(tag))
        if max_total_seconds is not None:
            clauses.append("m.total_time_seconds IS NOT NULL AND m.total_time_seconds<=?")
            parameters.append(max_total_seconds)
        if favorites_only:
            if not favorite_ids:
                clauses.append("0")
            else:
                placeholders = ",".join("?" for _ in favorite_ids)
                clauses.append(f"r.id IN ({placeholders})")
                parameters.extend(favorite_ids)
        where = " AND ".join(clauses) or "1=1"
        connection = _connect(self.path)
        try:
            total = connection.execute(
                f"SELECT COUNT(*) FROM recipes r JOIN recipe_metadata m ON m.recipe_id=r.id WHERE {where}",
                parameters,
            ).fetchone()[0]
            all_total = connection.execute("SELECT COUNT(*) FROM recipes").fetchone()[0]
            order_by = {
                "name": "m.title ASC, r.id ASC",
                "added": "r.created_at DESC, m.title ASC, r.id ASC",
                "modified": "r.updated_at DESC, m.title ASC, r.id ASC",
                "time": "CASE WHEN m.total_time_seconds IS NULL THEN 1 ELSE 0 END ASC, m.total_time_seconds ASC, m.title ASC, r.id ASC",
                "relevance": "m.title ASC, r.id ASC",
            }[sort]
            order_parameters: list[object] = []
            if sort == "relevance" and terms:
                title_hits = " + ".join("CASE WHEN instr(m.title, ?) > 0 THEN 1 ELSE 0 END" for _ in terms)
                order_by = f"CASE WHEN m.title=? THEN 3 WHEN instr(m.title, ?) > 0 THEN 2 ELSE 1 END DESC, ({title_hits}) DESC, m.title ASC, r.id ASC"
                order_parameters = [normalize_taxonomy_value(query), normalize_taxonomy_value(query), *terms]
            rows = connection.execute(
                f"SELECT r.id, r.revision, r.created_at, r.updated_at, r.payload, m.category "
                f"FROM recipes r JOIN recipe_metadata m ON m.recipe_id=r.id WHERE {where} "
                f"ORDER BY {order_by} LIMIT ? OFFSET ?",
                [*parameters, *order_parameters, limit, offset],
            ).fetchall()

            category_rows = connection.execute(
                "SELECT category, category_label, COUNT(*) AS amount FROM recipe_metadata "
                "WHERE category IS NOT NULL AND category<>'' GROUP BY category, category_label"
            ).fetchall()
            grouped_categories: dict[str, dict[str, object]] = {}
            for row in category_rows:
                entry = grouped_categories.setdefault(row["category"], {"count": 0, "labels": {}})
                entry["count"] = int(entry["count"]) + row["amount"]
                labels = entry["labels"]
                labels[row["category_label"]] = labels.get(row["category_label"], 0) + row["amount"]
            categories = []
            for identity, entry in grouped_categories.items():
                labels = entry["labels"]
                label = min(labels, key=lambda value: (-labels[value], value.isupper(), value.casefold(), value))
                categories.append({"identity": identity, "label": label, "count": entry["count"]})
            categories.sort(key=lambda entry: entry["label"].casefold())
            tags = connection.execute(
                "SELECT j.value AS identity, COUNT(DISTINCT m.recipe_id) AS count "
                "FROM recipe_metadata m, json_each(m.tags) j WHERE j.value<>'' "
                "GROUP BY j.value ORDER BY j.value"
            ).fetchall()
            items = []
            category_identities = {}
            for row in rows:
                payload = json.loads(row["payload"])
                category_identities[row["id"]] = row["category"] or ""
                items.append({key: row[key] for key in ("id", "revision", "created_at", "updated_at")} | {"payload": payload})
            return {
                "items": items,
                "categoryIdentities": category_identities,
                "total": total,
                "allTotal": all_total,
                "categories": categories,
                "tags": [{"identity": row["identity"], "label": row["identity"], "count": row["count"]} for row in tags],
            }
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
