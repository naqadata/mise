"""Versioned recipe API; payloads use the portable v1 contract."""

from __future__ import annotations

import re
import sqlite3
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from starlette.concurrency import run_in_threadpool

from .backup import BackupError
from .contract import MAX_JSON_BYTES, ContractError, parse_json, validate_recipe
from .storage import (
    ConflictError,
    NotFoundError,
    RecipeStore,
    StorageError,
    normalize_taxonomy_value,
)

router = APIRouter(prefix="/api/recipes", tags=["recipes"])


class RecipeSearch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(default="", max_length=200)
    category: str | None = Field(default=None, max_length=100)
    tag: str | None = Field(default=None, max_length=80)
    max_total_seconds: int | None = Field(default=None, ge=0, le=31_536_000)
    sort: Literal["relevance", "name", "added", "modified", "time"] = "name"
    favorite_ids: list[UUID] = Field(default_factory=list, max_length=2000)
    favorites_only: bool = False
    limit: int = Field(default=100, ge=1, le=100)
    offset: int = Field(default=0, ge=0, le=1_000_000)

    @field_validator("query")
    @classmethod
    def bound_query_terms(cls, value: str) -> str:
        if len(value.split()) > 20:
            raise ValueError("search supports at most 20 terms")
        return value


def _store(request: Request) -> RecipeStore:
    return request.app.state.recipe_store


async def _body(request: Request) -> dict:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "Content-Type must be application/json")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_JSON_BYTES:
            raise HTTPException(413, "recipe exceeds 100 KiB")
        raw.extend(chunk)
    try:
        return validate_recipe(parse_json(bytes(raw)))
    except ContractError as error:
        raise HTTPException(422, str(error)) from error


def _revision(request: Request) -> int:
    value = request.headers.get("if-match")
    if value is None:
        raise HTTPException(428, "If-Match revision is required")
    if not re.fullmatch(r'"[1-9][0-9]{0,14}"', value):
        raise HTTPException(400, 'If-Match must be a quoted positive revision, e.g. "1"')
    return int(value[1:-1])


def _public(row: dict) -> dict:
    return {key: row[key] for key in ("id", "revision", "created_at", "updated_at", "payload")}


async def _execute(function, *args, **kwargs):
    try:
        return await run_in_threadpool(function, *args, **kwargs)
    except NotFoundError as error:
        raise HTTPException(404, str(error)) from error
    except ConflictError as error:
        raise HTTPException(409, str(error)) from error
    except (BackupError, StorageError, sqlite3.Error) as error:
        raise HTTPException(503, "recipe storage is unavailable") from error


@router.post("", status_code=201)
async def create_recipe(request: Request):
    payload = await _body(request)
    store = _store(request)
    identity = await _execute(store.create, payload)
    return JSONResponse({"id": identity, "revision": 1}, status_code=201, headers={"ETag": '"1"', "Location": f"/api/recipes/{identity}"})


async def _search_body(request: Request) -> RecipeSearch:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "Content-Type must be application/json")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_JSON_BYTES:
            raise HTTPException(413, "search request exceeds 100 KiB")
        raw.extend(chunk)
    try:
        document = parse_json(bytes(raw))
        return RecipeSearch.model_validate(document)
    except (ContractError, ValidationError, ValueError) as error:
        raise HTTPException(422, "invalid recipe search criteria") from error


@router.post("/search")
async def search_recipes(request: Request):
    criteria = await _search_body(request)
    return await _execute(
        _store(request).search,
        query=criteria.query,
        category=criteria.category,
        tag=criteria.tag,
        max_total_seconds=criteria.max_total_seconds,
        sort=criteria.sort,
        favorite_ids=[str(recipe_id) for recipe_id in criteria.favorite_ids],
        favorites_only=criteria.favorites_only,
        limit=criteria.limit,
        offset=criteria.offset,
    )


@router.get("")
async def list_recipes(request: Request, limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0, le=10000)):
    rows = await _execute(_store(request).list, limit, offset)
    return {
        "items": [_public(row) for row in rows],
        "categoryIdentities": {
            row["id"]: normalize_taxonomy_value(row["payload"]["recipe"].get("category", ""))
            for row in rows
        },
        "limit": limit,
        "offset": offset,
    }


@router.get("/{recipe_id}")
async def read_recipe(request: Request, recipe_id: UUID):
    row = await _execute(_store(request).get, str(recipe_id))
    if row is None:
        raise HTTPException(404, "recipe not found")
    return JSONResponse(_public(row), headers={"ETag": f'"{row["revision"]}"'})


@router.get("/{recipe_id}/export")
async def export_recipe(request: Request, recipe_id: UUID):
    row = await _execute(_store(request).get, str(recipe_id))
    if row is None:
        raise HTTPException(404, "recipe not found")
    return JSONResponse(row["payload"], headers={"Content-Disposition": f'attachment; filename="recipe-{recipe_id}.json"'})


@router.put("/{recipe_id}")
async def update_recipe(request: Request, recipe_id: UUID):
    revision = _revision(request)
    payload = await _body(request)
    updated = await _execute(_store(request).update, str(recipe_id), revision, payload)
    return Response(status_code=204, headers={"ETag": f'"{updated}"'})


@router.delete("/{recipe_id}")
async def delete_recipe(request: Request, recipe_id: UUID):
    await _execute(_store(request).delete, str(recipe_id), _revision(request))
    return Response(status_code=204)
