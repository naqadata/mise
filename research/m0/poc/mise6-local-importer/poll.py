"""Opt-in, disposable MISE-6 polling and local replay evidence harness."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import stat
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote, urlparse

from jsonschema import Draft202012Validator, FormatChecker

BASE = Path(__file__).resolve().parent
REPOSITORY_ROOT = BASE.parents[3]
ALLOWED_HOST = "mise-recipe-poc.acutequail1024.chatgpt.site"
RECEIPT_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
SCHEMA = json.loads((BASE / "recipe.schema.json").read_text())
VALIDATOR = Draft202012Validator(SCHEMA, format_checker=FormatChecker())


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def configured_runtime() -> tuple[str, dict[str, str], Path]:
    site_url = os.environ.get("MISE_POC_SITE_URL", "").rstrip("/")
    parsed = urlparse(site_url)
    if (
        parsed.scheme != "https"
        or parsed.netloc != ALLOWED_HOST
        or parsed.hostname != ALLOWED_HOST
        or parsed.path
        or parsed.query
        or parsed.fragment
    ):
        raise SystemExit(f"MISE_POC_SITE_URL must be an HTTPS URL on {ALLOWED_HOST}")

    siwc_token = os.environ.get("MISE_POC_SIWC_TOKEN", "")
    importer_token = os.environ.get("MISE_POC_IMPORTER_TOKEN", "")
    state_value = os.environ.get("MISE_POC_STATE_DB", "")
    if not siwc_token or not importer_token or not state_value:
        raise SystemExit(
            "Set MISE_POC_SIWC_TOKEN, MISE_POC_IMPORTER_TOKEN, and "
            "MISE_POC_STATE_DB for an explicitly approved disposable run"
        )

    state_db = Path(state_value).expanduser().resolve()
    if REPOSITORY_ROOT == state_db or REPOSITORY_ROOT in state_db.parents:
        raise SystemExit("MISE_POC_STATE_DB must be outside this repository")
    if not state_db.parent.is_dir():
        raise SystemExit("MISE_POC_STATE_DB parent directory must already exist")
    if stat.S_IMODE(state_db.parent.stat().st_mode) & 0o077:
        raise SystemExit("MISE_POC_STATE_DB parent directory must be private (mode 0700)")

    headers = {
        "OAI-Sites-Authorization": f"Bearer {siwc_token}",
        "X-Mise-Importer-Token": f"Bearer {importer_token}",
        "Content-Type": "application/json",
    }
    return site_url, headers, state_db


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt_id", help="receipt identifier from the disposable test inbox")
    parser.add_argument(
        "--allow-disposable-site",
        action="store_true",
        help="explicitly permit requests to the allowlisted M0 disposable Site",
    )
    args = parser.parse_args()
    if not args.allow_disposable_site:
        parser.error("network access is disabled; pass --allow-disposable-site for approved PoC use")
    if not RECEIPT_ID.fullmatch(args.receipt_id):
        parser.error("receipt_id must contain only letters, digits, underscores, or hyphens")

    site_url, headers, state_db = configured_runtime()
    opener = urllib.request.build_opener(NoRedirect())

    def call(path: str, body: dict[str, str] | None = None) -> dict:
        request = urllib.request.Request(
            site_url + path,
            headers=headers,
            data=json.dumps(body).encode() if body is not None else None,
            method="POST" if body is not None else "GET",
        )
        with opener.open(request, timeout=20) as response:
            return json.load(response)

    def pending() -> list[dict]:
        return call("/api/inbox/pending")["items"]

    def digest(envelope: dict) -> str:
        canonicalizer = (
            "import {canonical} from './canonical.mjs';"
            "let value='';for await(const chunk of process.stdin)value+=chunk;"
            "process.stdout.write(canonical(JSON.parse(value)))"
        )
        result = subprocess.run(
            ["node", "--input-type=module", "-e", canonicalizer],
            input=json.dumps(envelope, ensure_ascii=False),
            cwd=BASE,
            encoding="utf-8",
            capture_output=True,
            check=True,
        )
        return hashlib.sha256(result.stdout.encode()).hexdigest()

    def connect() -> sqlite3.Connection:
        database = sqlite3.connect(state_db)
        database.execute("PRAGMA synchronous=FULL")
        database.execute(
            "CREATE TABLE IF NOT EXISTS recipes "
            "(receipt_id TEXT PRIMARY KEY, submission_id TEXT UNIQUE NOT NULL, "
            "digest TEXT NOT NULL, envelope TEXT NOT NULL)"
        )
        database.commit()
        return database

    def ingest(row: dict) -> None:
        envelope = row["payload"]
        VALIDATOR.validate(envelope["payload"])
        if envelope["submissionId"] != row["submission_id"]:
            raise ValueError("submission identifier did not match receipt")
        if digest(envelope) != row["digest"] or row["status"] != "queued":
            raise ValueError("receipt digest or queued state did not match")
        with connect() as database:
            database.execute(
                "INSERT INTO recipes VALUES(?,?,?,?) ON CONFLICT(receipt_id) DO NOTHING",
                (
                    row["receipt_id"],
                    row["submission_id"],
                    row["digest"],
                    json.dumps(envelope, ensure_ascii=False),
                ),
            )
            saved = database.execute(
                "SELECT digest FROM recipes WHERE receipt_id=?", (row["receipt_id"],)
            ).fetchone()
            if saved != (row["digest"],):
                raise ValueError("local receipt conflict")

    rows = [row for row in pending() if row["receipt_id"] == args.receipt_id]
    if len(rows) != 1:
        raise SystemExit("receipt is absent, not queued, or not unique")
    row = rows[0]
    ingest(row)
    print("validated and committed one local receipt", flush=True)

    if not any(item["receipt_id"] == args.receipt_id for item in pending()):
        raise SystemExit("receipt disappeared before acknowledgment")
    replay = next(item for item in pending() if item["receipt_id"] == args.receipt_id)
    ingest(replay)
    with connect() as database:
        count = database.execute(
            "SELECT COUNT(*) FROM recipes WHERE receipt_id=?", (args.receipt_id,)
        ).fetchone()
    if count != (1,):
        raise SystemExit("replay did not remain idempotent")
    print("restart/replay retained exactly one local row", flush=True)

    try:
        call(f"/api/inbox/{quote(args.receipt_id, safe='')}/ack", {"digest": "0" * 64})
    except urllib.error.HTTPError as error:
        if error.code != 409:
            raise
        print("incorrect acknowledgment digest rejected with 409", flush=True)
    else:
        raise SystemExit("incorrect acknowledgment digest was accepted")

    for _ in range(2):
        acknowledgment = call(
            f"/api/inbox/{quote(args.receipt_id, safe='')}/ack", {"digest": row["digest"]}
        )
        if acknowledgment != {"receiptId": args.receipt_id, "status": "imported"}:
            raise SystemExit("unexpected acknowledgment response")
    if any(item["receipt_id"] == args.receipt_id for item in pending()):
        raise SystemExit("acknowledged receipt remains pending")
    print("acknowledgment replay passed; no pending receipt remains", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
