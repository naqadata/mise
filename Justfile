set dotenv-load := false

# List the available Mise command families.
default:
    @just --list --unsorted

# Install pinned runtimes and project dependencies.
bootstrap:
    mise install
    mise exec -- pnpm install --frozen-lockfile
    mise exec -- python -m venv .venv
    .venv/bin/pip install -r requirements.lock

# Run the API at loopback only.
api:
    PYTHONPATH=services/api .venv/bin/uvicorn mise_api.main:app --host 127.0.0.1 --port 8000 --reload

# Run the Vite development server at loopback only.
web:
    mise exec -- pnpm --filter @mise/web dev

# Run deterministic local checks.
test:
    PYTHONPATH=services/api .venv/bin/pytest

# Build the minimal web workspace.
build:
    mise exec -- pnpm build
