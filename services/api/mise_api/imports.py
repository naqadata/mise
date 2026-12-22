"""Preview and atomically resolve manual or worker recipe submissions."""

from __future__ import annotations

import json
import uuid

from fastapi import APIRouter, HTTPException, Request

from .contract import (
    MAX_JSON_BYTES,
    ContractError,
    canonical_digest,
    parse_json,
    validate_envelope,
    validate_recipe,
)
from .recipes import _execute
from .storage import ConflictError, RecipeStore, _connect, _now, _save_metadata

router = APIRouter(prefix="/api/imports", tags=["imports"])


async def _json(request: Request):
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "Content-Type must be application/json")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_JSON_BYTES:
            raise HTTPException(413, "JSON exceeds 100 KiB")
        raw.extend(chunk)
    try:
        return parse_json(bytes(raw))
    except ContractError as error:
        raise HTTPException(422, str(error)) from error


def find_duplicate(connection, fingerprint: str) -> dict | None:
    """Return a matching current recipe; titles alone never determine duplicates."""
    row = connection.execute(
        "SELECT id, payload FROM recipes WHERE fingerprint=? ORDER BY created_at, id LIMIT 1",
        (fingerprint,),
    ).fetchone()
    if row is None:
        return None
    return {"id": row["id"], "title": json.loads(row["payload"])["recipe"]["title"]}


def preview(store: RecipeStore, payload: dict) -> dict:
    validate_recipe(payload)
    fingerprint = canonical_digest(payload)
    connection = _connect(store.path)
    try:
        duplicate = find_duplicate(connection, fingerprint)
    finally:
        connection.close()
    return {"submissionId": str(uuid.uuid4()), "payload": payload, "duplicate": duplicate}


def resolve_submission(store: RecipeStore, envelope: dict) -> dict:
    """Resolve one approved submission atomically; usable by the future worker."""
    validate_envelope(envelope)
    payload = envelope["payload"]
    fingerprint = canonical_digest(payload)
    submission_id = str(uuid.UUID(envelope["submissionId"]))
    with store.write() as connection:
        if connection.execute("SELECT 1 FROM relay_receipts WHERE submission_id=?", (submission_id,)).fetchone():
            raise ConflictError("submission ID already used by relay import")
        receipt = connection.execute(
            "SELECT fingerprint, recipe_id FROM import_receipts WHERE submission_id=?",
            (submission_id,),
        ).fetchone()
        if receipt is not None:
            if receipt["fingerprint"] != fingerprint:
                raise ConflictError("submission ID was already used for different content")
            return {"status": "replayed", "recipeId": receipt["recipe_id"]}
        duplicate = find_duplicate(connection, fingerprint)
        if duplicate is not None and envelope["duplicatePolicy"] == "review":
            return {"status": "duplicate", "duplicate": duplicate}
        recipe_id = str(uuid.uuid4())
        timestamp = _now()
        connection.execute(
            "INSERT INTO recipes VALUES (?, 1, ?, ?, ?, ?)",
            (recipe_id, timestamp, timestamp, json.dumps(payload, ensure_ascii=False, separators=(",", ":")), fingerprint),
        )
        _save_metadata(connection, recipe_id, payload)
        connection.execute(
            "INSERT INTO import_receipts VALUES (?, ?, ?, ?)",
            (submission_id, fingerprint, recipe_id, timestamp),
        )
        return {"status": "imported", "recipeId": recipe_id}


@router.post("/preview")
async def preview_import(request: Request):
    payload = await _json(request)
    try:
        validate_recipe(payload)
    except ContractError as error:
        raise HTTPException(422, str(error)) from error
    # The confirmed submission has envelope fields in addition to the recipe.
    candidate = {"confirmed": True, "submission": {"submissionId": str(uuid.UUID(int=0)),
                 "duplicatePolicy": "allow_identical", "payload": payload}}
    if len(json.dumps(candidate, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > MAX_JSON_BYTES:
        raise HTTPException(413, "recipe is too large to submit; reduce its size and preview again")
    return await _execute(preview, request.app.state.recipe_store, payload)


@router.post("/confirm")
async def confirm_import(request: Request):
    data = await _json(request)
    if not isinstance(data, dict) or set(data) != {"confirmed", "submission"} or data["confirmed"] is not True:
        raise HTTPException(422, "explicit confirmation and submission are required")
    try:
        validate_envelope(data["submission"])
    except ContractError as error:
        raise HTTPException(422, str(error)) from error
    return await _execute(resolve_submission, request.app.state.recipe_store, data["submission"])
