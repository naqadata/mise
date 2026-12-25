"""Outbound-only importer for the owner-private relay. Never trust relay content."""
from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import os
import random
import re
import sqlite3
import stat
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import rfc8785

from .backup import BackupError
from .contract import (
    MAX_JSON_BYTES,
    MAX_JSON_DEPTH,
    ContractError,
    canonical_digest,
    parse_json,
    validate_envelope,
)
from .imports import find_duplicate
from .storage import ConflictError, RecipeStore, StorageError, _connect, _now, _save_metadata

MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_ITEMS = 10
MAX_WORKER_ITEMS = 30
MAX_REVIEW = 500
MAX_RELAY_ARGUMENT_BYTES = 16 * 1024
MAX_RELAY_RESULT_BYTES = 64 * 1024
DIGEST = re.compile(r"[0-9a-f]{64}\Z")
UUID_PATTERN = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z")


class TransientError(Exception):
    pass


class AuthError(TransientError):
    pass


class PermanentError(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _origin(url: str) -> str:
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or parsed.path not in ("", "/") or parsed.query
            or parsed.fragment or "\\" in url or any(ord(c) < 33 for c in url)):
        raise ValueError("relay must be an HTTPS origin without credentials or path")
    try:
        _ = parsed.port
    except ValueError as error:
        raise ValueError("invalid relay port") from error
    return url.rstrip("/")


def read_secret(path: Path) -> str:
    # Compose secrets may be 0444; disallow group/other write and symlinks.
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o022 or info.st_size > 4096:
            raise ValueError("invalid secret file permissions or size")
        with os.fdopen(fd, "r", encoding="utf-8", closefd=False) as file:
            value = file.read(4097).strip()
    finally:
        os.close(fd)
    if not value or len(value.encode("utf-8")) > 4096 or "\n" in value or "\r" in value:
        raise ValueError("invalid secret file")
    return value


class RelayClient:
    def __init__(self, origin: str, siwc: str, token: str):
        self.origin = _origin(origin)
        if not siwc or "\n" in siwc or "\r" in siwc or not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("invalid relay credentials")
        self.headers = {"OAI-Sites-Authorization": f"Bearer {siwc}",
                        "X-Mise-Importer-Token": token, "Accept": "application/json"}
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def _request(self, path: str, body: dict | None = None) -> dict:
        headers = dict(self.headers)
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, separators=(",", ":")).encode()
        request = urllib.request.Request(self.origin + path, data=data, headers=headers,
                                         method="POST" if body is not None else "GET")
        try:
            with self.opener.open(request, timeout=10) as response:
                length = response.headers.get("Content-Length")
                if length and (not length.isdigit() or int(length) > MAX_RESPONSE_BYTES):
                    raise TransientError("relay response too large")
                if response.headers.get_content_type() != "application/json":
                    raise TransientError("invalid relay content type")
                raw = response.read(MAX_RESPONSE_BYTES + 1)
                if len(raw) > MAX_RESPONSE_BYTES:
                    raise TransientError("relay response too large")
                result = parse_json(raw, MAX_RESPONSE_BYTES, MAX_JSON_DEPTH + 4)
                if not isinstance(result, dict):
                    raise TransientError("invalid relay response")
                return result
        except urllib.error.HTTPError as error:
            if error.code in (401, 403):
                raise AuthError("relay authorization failed") from None
            if data is not None and error.code in (400, 404, 409, 422):
                raise PermanentError("relay acknowledgement rejected") from None
            raise TransientError("relay request failed") from None
        except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException, ContractError) as error:
            raise TransientError("relay unavailable or invalid response") from error

    def poll(self, offset: int = 0) -> list:
        if not 0 <= offset <= 500:
            raise ValueError("invalid offset")
        result = self._request(f"/api/importer/pending?offset={offset}")
        items = result.get("items")
        if set(result) != {"items"} or not isinstance(items, list) or len(items) > MAX_ITEMS:
            raise TransientError("invalid relay page")
        return items

    def ack(self, submission_id: str, digest: str, outcome: str) -> None:
        result = self._request("/api/importer/ack", {"id": submission_id, "digest": digest,
                                                     "outcome": outcome})
        if result != {"state": outcome}:
            raise TransientError("invalid relay acknowledgement")

    def poll_requests(self) -> list[dict]:
        result = self._request("/api/worker/pending")
        items = result.get("items")
        if set(result) != {"items"} or not isinstance(items, list) or len(items) > MAX_WORKER_ITEMS:
            raise TransientError("invalid worker request page")
        return items

    def complete_request(self, identity: str, fingerprint: str, result: dict) -> None:
        if not isinstance(result, dict) or len(rfc8785.dumps(result)) > MAX_RELAY_RESULT_BYTES:
            raise PermanentError("invalid worker result")
        response = self._request("/api/worker/complete", {
            "id": identity, "fingerprint": fingerprint, "result": result
        })
        if response != {"state": "completed"}:
            raise TransientError("invalid worker completion")


def _identity(item: object) -> tuple[str, str]:
    if not isinstance(item, dict) or not isinstance(item.get("id"), str):
        raise PermanentError("invalid identity")
    try:
        identity = str(uuid.UUID(item["id"]))
    except ValueError as error:
        raise PermanentError("invalid identity") from error
    digest = item.get("digest")
    if (identity != item["id"] or not UUID_PATTERN.fullmatch(identity)
            or not isinstance(digest, str) or not DIGEST.fullmatch(digest)):
        raise PermanentError("invalid identity")
    return identity, digest


def process(store: RecipeStore, item: object) -> tuple[str, str, str]:
    """Atomically commit a terminal receipt and recipe or local review before ack."""
    identity, digest = _identity(item)
    try:
        if set(item) != {"id", "digest", "duplicatePolicy", "envelope", "created"}:
            raise ContractError("invalid item")
        if type(item["created"]) is not int or item["created"] < 0:
            raise ContractError("invalid timestamp")
        envelope = item["envelope"]
        if not isinstance(envelope, dict):
            raise ContractError("invalid envelope")
        envelope_id = envelope.get("submissionId")
        envelope_policy = envelope.get("duplicatePolicy")
        payload = envelope.get("payload")
        # Relay metadata disagreement is not evidence that the recipe is invalid.
        if envelope_id != identity or item["duplicatePolicy"] != envelope_policy:
            raise PermanentError("relay metadata mismatch")
        if not isinstance(payload, dict):
            raise PermanentError("relay payload cannot be authenticated")
        try:
            observed_digest = hashlib.sha256(rfc8785.dumps(payload)).hexdigest()
        except (ValueError, TypeError, rfc8785.CanonicalizationError) as error:
            raise PermanentError("relay payload cannot be authenticated") from error
        if observed_digest != digest:
            raise PermanentError("relay digest mismatch")
        try:
            envelope = validate_envelope(envelope)
        except ContractError:
            valid = False
            policy = envelope_policy if envelope_policy in {"review", "allow_identical"} else None
            encoded = None
        else:
            valid = True
            policy = envelope_policy
            encoded = json.dumps(envelope, ensure_ascii=False, separators=(",", ":"))
        if valid and envelope["duplicatePolicy"] != item["duplicatePolicy"]:
            raise PermanentError("relay policy mismatch")
        if valid and len(encoded.encode()) > MAX_JSON_BYTES:
            raise PermanentError("relay envelope exceeds contract bound")
    except PermanentError:
        raise
    except (ContractError, TypeError, ValueError, KeyError):
        raise PermanentError("relay metadata cannot be authenticated") from None

    with store.write() as connection:
        old = connection.execute("SELECT digest, policy, outcome FROM relay_receipts WHERE submission_id=?",
                                 (identity,)).fetchone()
        if old:
            if (old["digest"] != digest or (valid and old["policy"] != policy)
                    or (not valid and old["outcome"] != "rejected")):
                raise ConflictError("submission ID conflict")
            return identity, digest, old["outcome"]
        # Do not let a remote submission alias an existing manual receipt.
        if connection.execute("SELECT 1 FROM import_receipts WHERE submission_id=?", (identity,)).fetchone():
            raise ConflictError("submission ID already exists")
        recipe_id = None
        outcome = "rejected"
        review = None
        if valid:
            payload = envelope["payload"]
            duplicate = find_duplicate(connection, digest)
            if duplicate and policy == "review":
                if connection.execute("SELECT COUNT(*) FROM relay_receipts WHERE review_envelope IS NOT NULL").fetchone()[0] >= MAX_REVIEW:
                    raise TransientError("review queue full")
                outcome, review = "review", encoded
            else:
                recipe_id = str(uuid.uuid4())
                timestamp = _now()
                connection.execute("INSERT INTO recipes VALUES (?, 1, ?, ?, ?, ?)",
                                   (recipe_id, timestamp, timestamp, json.dumps(payload, ensure_ascii=False, separators=(",", ":")), digest))
                _save_metadata(connection, recipe_id, payload)
                outcome = "imported"
        connection.execute("INSERT INTO relay_receipts VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)",
                           (identity, digest, policy, outcome, recipe_id, review,
                            "invalid_submission" if not valid else None, _now()))
    return identity, digest, outcome


def set_status(store: RecipeStore, state: str, success: bool = False) -> None:
    with store.write() as connection:
        connection.execute("""INSERT INTO importer_status VALUES (1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET state=excluded.state,
            last_success=COALESCE(excluded.last_success, importer_status.last_success),
            updated_at=excluded.updated_at""", (state, _now() if success else None, _now()))


def sync_once(store: RecipeStore, client: RelayClient) -> int:
    completed = 0
    failures = False
    offset = 0
    for _ in range(51):
        items = client.poll(offset)
        blocked = 0
        for item in items:
            try:
                identity, digest, outcome = process(store, item)
                client.ack(identity, digest, outcome)
                completed += 1
                if outcome in ("review", "rejected"):
                    failures = True
            except (PermanentError, ConflictError):
                failures = True
                blocked += 1
        offset += blocked
        if len(items) < MAX_ITEMS or offset >= 500:
            break
    else:
        raise TransientError("relay pagination limit exceeded")
    set_status(store, "attention" if failures else "ok", not failures)
    return completed


def process_worker_request(
    item: object, store: RecipeStore | None = None, recipe_retrieval_enabled: bool = False
) -> tuple[str, str, dict]:
    """Dispatch only the registered local operations; never interpret relay data as a URL or command."""
    if not isinstance(item, dict) or set(item) != {
        "id", "operation", "arguments", "fingerprint", "created", "expiresAt"
    }:
        raise PermanentError("invalid worker request")
    try:
        identity = str(uuid.UUID(item["id"]))
    except (ValueError, TypeError, AttributeError) as error:
        raise PermanentError("invalid worker request") from error
    operation, arguments = item["operation"], item["arguments"]
    fingerprint, created, expires_at = item["fingerprint"], item["created"], item["expiresAt"]
    if (identity != item["id"] or not UUID_PATTERN.fullmatch(identity)
            or not isinstance(operation, str) or not isinstance(arguments, dict)
            or not isinstance(fingerprint, str) or not DIGEST.fullmatch(fingerprint)
            or type(created) is not int or type(expires_at) is not int
            or created < 0 or expires_at <= created or expires_at-created > 180
            or created > int(time.time()) + 30):
        raise PermanentError("invalid worker request")
    component = arguments.get("component")
    try:
        arguments_json=rfc8785.dumps(arguments)
        if len(arguments_json)>MAX_RELAY_ARGUMENT_BYTES:
            raise PermanentError("worker request arguments too large")
        observed = hashlib.sha256(rfc8785.dumps({"operation": operation, "arguments": arguments})).hexdigest()
    except (ValueError, TypeError, rfc8785.CanonicalizationError) as error:
        raise PermanentError("invalid worker request") from error
    if observed != fingerprint:
        raise PermanentError("invalid worker request")
    if expires_at <= int(time.time()):
        raise PermanentError("expired worker request")
    if (operation == "relay.health" and set(arguments) == {"component"}
            and isinstance(component, str) and component in {"relay", "worker"}):
        return identity, fingerprint, {"ok": True, "result": {"component": component, "status": "available"}}
    if operation in {"recipe.search", "recipe.get"}:
        if not recipe_retrieval_enabled or store is None:
            return identity, fingerprint, {"ok": False, "error": "operation_disabled"}
        if operation == "recipe.search":
            query = arguments.get("query")
            terms = re.findall(r"\w+", query, flags=re.UNICODE) if isinstance(query, str) else []
            if (set(arguments) != {"query"} or not isinstance(query, str) or not query.strip()
                    or len(query) > 200 or not terms or len(terms) > 20):
                raise PermanentError("invalid recipe search request")
            found = store.search(query=query, category=None, tag=None, max_total_seconds=None,
                                 sort="relevance", favorite_ids=[], favorites_only=False,
                                 limit=10, offset=0)
            matches = []
            for row in found["items"]:
                recipe = row["payload"].get("recipe", {})
                matches.append({"id": row["id"], "revision": row["revision"],
                                "title": recipe.get("title", "Untitled recipe"),
                                "category": found["categoryIdentities"].get(row["id"]) or None})
            result = {"ok": True, "result": {"matches": matches, "total": found["total"],
                                              "hasMore": found["total"] > len(matches),
                                              "selectionRequired": found["total"] > 1}}
        else:
            recipe_id = arguments.get("recipeId")
            if set(arguments) != {"recipeId"} or not isinstance(recipe_id, str):
                raise PermanentError("invalid recipe retrieval request")
            try:
                canonical_id = str(uuid.UUID(recipe_id))
            except (ValueError, TypeError, AttributeError) as error:
                raise PermanentError("invalid recipe retrieval request") from error
            if canonical_id != recipe_id or not UUID_PATTERN.fullmatch(canonical_id):
                raise PermanentError("invalid recipe retrieval request")
            row = store.get(canonical_id)
            result = ({"ok": False, "error": "not_found"} if row is None else
                      {"ok": True, "result": {"id": canonical_id, "revision": row["revision"],
                                               "updatedAt": row["updated_at"], "recipe": row["payload"]}})
        if len(rfc8785.dumps(result)) > MAX_RELAY_RESULT_BYTES:
            return identity, fingerprint, {"ok": False, "error": "result_too_large"}
        return identity, fingerprint, result
    return identity, fingerprint, {"ok": False, "error": "unsupported_operation"}


def sync_requests_once(
    client: RelayClient, store: RecipeStore | None = None, recipe_retrieval_enabled: bool = False
) -> tuple[int, bool, bool]:
    completed = 0
    transient_failure = False
    permanent_failure = False
    for item in client.poll_requests():
        try:
            identity, fingerprint, result = process_worker_request(
                item, store, recipe_retrieval_enabled
            )
        except PermanentError:
            permanent_failure = True
            continue
        try:
            client.complete_request(identity, fingerprint, result)
        except AuthError:
            raise
        except PermanentError:
            permanent_failure = True
            continue
        except TransientError:
            transient_failure = True
            continue
        completed += 1
    return completed, permanent_failure, transient_failure


def sync_channels_once(
    store: RecipeStore, client: RelayClient, recipe_retrieval_enabled: bool = False
) -> tuple[int, bool, bool]:
    """Give each channel a bounded turn; authorization failures stop the whole cycle."""
    completed = 0
    attention = False
    recoverable_failure = False
    try:
        worker_completed, worker_attention, worker_recoverable = sync_requests_once(
            client, store, recipe_retrieval_enabled
        )
        completed += worker_completed
        attention = attention or worker_attention
        recoverable_failure = recoverable_failure or worker_recoverable
    except AuthError:
        raise
    except (TransientError, sqlite3.Error, StorageError, BackupError, OSError):
        recoverable_failure = True
    try:
        completed += sync_once(store, client)
        attention = attention or status(store)["state"]["state"] == "attention"
    except AuthError:
        raise
    except (TransientError, sqlite3.Error, StorageError, BackupError, OSError):
        recoverable_failure = True
    if attention:
        print("one or more worker requests were invalid or conflicted", file=sys.stderr)
    return completed, attention, recoverable_failure


def persist_cycle_status(store: RecipeStore, attention: bool, recoverable_failure: bool) -> None:
    if recoverable_failure:
        set_status(store, "unavailable")
    else:
        set_status(store, "attention" if attention else "ok", not attention)


def status(store: RecipeStore) -> dict:
    connection = _connect(store.path)
    try:
        row = connection.execute("SELECT state,last_success,updated_at FROM importer_status WHERE id=1").fetchone()
        reviews = connection.execute("SELECT submission_id,created_at FROM relay_receipts WHERE review_envelope IS NOT NULL ORDER BY created_at,submission_id LIMIT 500").fetchall()
        rejected = connection.execute("SELECT COUNT(*) FROM relay_receipts WHERE outcome='rejected'").fetchone()[0]
        return {"state": dict(row) if row else {"state": "never", "last_success": None},
                "reviews": [dict(item) for item in reviews], "rejected_count": rejected}
    finally:
        connection.close()


def review(store: RecipeStore, identity: str, decision: str) -> None:
    if decision not in {"discard", "save-copy"}:
        raise ValueError("invalid review decision")
    with store.write() as connection:
        row = connection.execute("SELECT review_envelope,digest FROM relay_receipts WHERE submission_id=?", (identity,)).fetchone()
        if row is None or row["review_envelope"] is None:
            raise ValueError("review not found")
        recipe_id = None
        if decision == "save-copy":
            envelope = validate_envelope(parse_json(row["review_envelope"]))
            if canonical_digest(envelope["payload"]) != row["digest"]:
                raise ValueError("review data mismatch")
            recipe_id = str(uuid.uuid4())
            timestamp = _now()
            connection.execute("INSERT INTO recipes VALUES (?, 1, ?, ?, ?, ?)", (recipe_id, timestamp, timestamp,
                json.dumps(envelope["payload"], ensure_ascii=False, separators=(",", ":")), row["digest"]))
            _save_metadata(connection, recipe_id, envelope["payload"])
        connection.execute("UPDATE relay_receipts SET review_envelope=NULL,review_decision=?,recipe_id=? WHERE submission_id=?",
                           (decision, recipe_id, identity))


def next_backoff(current: float) -> float:
    return min(current * 2, 900)


def jittered_delay(current: float) -> float:
    return min(random.uniform(current * 0.8, current * 1.2), 900)


def main() -> None:
    parser = argparse.ArgumentParser(description="Mise outbound relay importer")
    parser.add_argument("command", choices=["run", "sync", "status", "review-show", "review-discard", "review-save-copy"])
    parser.add_argument("submission_id", nargs="?")
    args = parser.parse_args()
    store = RecipeStore(Path(os.environ.get("MISE_DATABASE_PATH", ".local/db/mise.sqlite3")))
    store.initialize()
    if args.command == "status":
        print(json.dumps(status(store))); return
    if args.command.startswith("review-"):
        if not args.submission_id:
            parser.error("submission_id is required")
        identity = str(uuid.UUID(args.submission_id))
        if args.command == "review-show":
            connection = _connect(store.path)
            try:
                row = connection.execute("SELECT review_envelope FROM relay_receipts WHERE submission_id=?", (identity,)).fetchone()
                if row is None or row[0] is None:
                    raise ValueError("review not found")
                print(row[0])
            finally:
                connection.close()
        else:
            review(store, identity, "discard" if args.command == "review-discard" else "save-copy")
        return
    client = RelayClient(os.environ["MISE_RELAY_ORIGIN"], read_secret(Path(os.environ["MISE_SIWC_FILE"])),
                         read_secret(Path(os.environ["MISE_IMPORTER_TOKEN_FILE"])))
    delay = 30
    while True:
        try:
            count, attention, recoverable_failure = sync_channels_once(
                store, client, os.environ.get("MISE_ENABLE_RECIPE_RETRIEVAL", "false").lower() == "true"
            )
            if recoverable_failure:
                delay = next_backoff(delay)
                print("one or more importer channels are unavailable; retrying with backoff", file=sys.stderr)
            else:
                delay = 30
            persist_cycle_status(store, attention, recoverable_failure)
            if args.command == "sync":
                if recoverable_failure:
                    raise SystemExit("sync failed; inspect importer status")
                print(json.dumps({"processed": count, **status(store)})); return
        except AuthError:
            set_status(store, "authorization_failed")
            if args.command == "sync":
                raise SystemExit("relay authorization failed; correct credentials before restarting") from None
            print("relay authorization failed; correct credentials before restarting", file=sys.stderr)
            return
        except (TransientError, sqlite3.Error, StorageError, BackupError, OSError):
            try:
                set_status(store, "unavailable")
            except (sqlite3.Error, StorageError, BackupError, OSError):
                print("importer status unavailable", file=sys.stderr)
            if args.command == "sync":
                raise SystemExit("sync failed; inspect importer status") from None
            delay = next_backoff(delay)
        time.sleep(jittered_delay(delay))


if __name__ == "__main__":
    main()
