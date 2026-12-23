from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .imports import router as imports_router
from .recipes import router as recipes_router
from .storage import RecipeStore
from .taxonomy import router as taxonomy_router


def _default_static_dir() -> Path:
    for parent in Path(__file__).resolve().parents:
        if (parent / "apps" / "web").is_dir():
            return parent / "apps" / "web" / "dist"
    return Path("/app/static")


UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _host_values(raw: str) -> list[str]:
    values = [value.strip().lower() for value in raw.split(",") if value.strip()]
    if not values or any("*" in value or "/" in value for value in values):
        raise RuntimeError("MISE_ALLOWED_HOSTS must be a nonempty exact host allowlist")
    for value in values:
        parsed = urlsplit(f"//{value}")
        if parsed.hostname is None or parsed.username or parsed.password or parsed.port is not None:
            raise RuntimeError("MISE_ALLOWED_HOSTS entries must be hostnames or IP literals without ports")
    return values


def _origin_values(raw: str, hosts: list[str]) -> set[str]:
    values: set[str] = set()
    for value in (part.strip() for part in raw.split(",")):
        if not value:
            continue
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.path
            or parsed.query
            or parsed.fragment
            or "*" in parsed.netloc
            or parsed.hostname is None
        ):
            raise RuntimeError("MISE_ALLOWED_ORIGINS must contain exact HTTP(S) origins")
        if parsed.hostname.lower() not in hosts:
            raise RuntimeError("each allowed origin host must also appear in MISE_ALLOWED_HOSTS")
        values.add(f"{parsed.scheme.lower()}://{parsed.netloc.lower()}")
    if not values:
        raise RuntimeError("MISE_ALLOWED_ORIGINS must be a nonempty exact origin allowlist")
    return values


def create_app(static_dir: Path | None = None, database_path: Path | None = None) -> FastAPI:
    hosts = _host_values(os.environ.get("MISE_ALLOWED_HOSTS", "localhost,127.0.0.1"))
    origins = _origin_values(
        os.environ.get(
            "MISE_ALLOWED_ORIGINS",
            "http://localhost:8000,http://127.0.0.1:8000",
        ),
        hosts,
    )
    assets = (static_dir or Path(os.environ.get("MISE_STATIC_DIR", _default_static_dir()))).resolve()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store = RecipeStore(database_path or Path(os.environ.get("MISE_DATABASE_PATH", ".local/db/mise.sqlite3")))
        store.initialize()
        app.state.recipe_store = store
        yield

    app = FastAPI(title="Mise", version="0.1.0", lifespan=lifespan)
    app.include_router(recipes_router)
    app.include_router(imports_router)
    app.include_router(taxonomy_router)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, error: Exception):
        return JSONResponse(
            {"detail": "internal server error"}, status_code=500,
            headers={"Cache-Control": "no-store"},
        )

    @app.middleware("http")
    async def enforce_same_origin_for_mutations(request: Request, call_next):
        if request.method in UNSAFE_METHODS:
            origin = request.headers.get("origin", "")
            parsed = urlsplit(origin)
            normalized = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}" if parsed.netloc else ""
            request_host = request.headers.get("host", "").lower()
            if (
                normalized not in origins
                or not request_host
                or parsed.netloc.lower() != request_host
                or parsed.path
                or parsed.query
                or parsed.fragment
            ):
                response = JSONResponse({"detail": "unsafe request origin is not allowed"}, status_code=403)
            else:
                response = await call_next(request)
        else:
            response = await call_next(request)
        if request.url.path.startswith(("/api/recipes", "/api/imports", "/api/taxonomy")):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/health", tags=["health"])
    def health() -> dict[str, str]:
        return {"status": "ok", "service": "mise-api"}

    @app.get("/", include_in_schema=False, response_model=None)
    def index() -> FileResponse | JSONResponse:
        index_file = assets / "index.html"
        if not index_file.is_file():
            return JSONResponse(
                {"detail": "compiled UI is not available; run just build"}, status_code=503
            )
        return FileResponse(index_file, media_type="text/html")

    app.mount("/assets", StaticFiles(directory=assets / "assets", check_dir=False), name="assets")
    return app


app = create_app()
