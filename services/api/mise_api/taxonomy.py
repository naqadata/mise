"""Used recipe category and tag suggestions for editors and filters."""

from __future__ import annotations

import sqlite3

from fastapi import APIRouter, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool

from .backup import BackupError
from .storage import RecipeStore, StorageError

router = APIRouter(prefix="/api", tags=["taxonomy"])


@router.get("/taxonomy")
async def get_taxonomy(
    request: Request,
    query: str = Query("", max_length=100),
    limit: int = Query(20, ge=1, le=100),
):
    store: RecipeStore = request.app.state.recipe_store
    try:
        return await run_in_threadpool(store.taxonomy, query, limit)
    except (BackupError, StorageError, sqlite3.Error) as error:
        raise HTTPException(503, "recipe storage is unavailable") from error
