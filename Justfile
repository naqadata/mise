set dotenv-load := false

# List available Mise command families.
default:
    @just --list --unsorted

# Install pinned runtimes and project dependencies.
bootstrap:
    mise install
    mise exec -- pnpm install --frozen-lockfile
    mise exec -- python -m venv .venv
    .venv/bin/pip install -r requirements.lock -r requirements-dev.lock

# Run the API at loopback only (build the web assets first).
api: build
    PYTHONPATH=services/api .venv/bin/uvicorn mise_api.main:app --host 127.0.0.1 --port 8000 --reload

# Run the Vite development server at loopback only.
web:
    mise exec -- pnpm --filter @mise/web dev

# Run the Expo development client for Android.
mobile:
    mise exec -- pnpm --filter @mise/mobile start

# Build and install the Android development client on an attached ADB device.
mobile-android device='':
    mise exec -- pnpm --filter @mise/mobile exec expo run:android {{if device == '' { '' } else { '--device ' + quote(device) }}}

# Run deterministic local checks.
test:
    mise exec -- pnpm test:contract
    PYTHONPATH=services/api .venv/bin/pytest

# Lint Python source and tests.
lint:
    .venv/bin/ruff check services/api tests scripts

# Typecheck the web workspace without emitting build assets.
typecheck:
    mise exec -- pnpm --filter @mise/web typecheck

# Typecheck the Android Expo app without building an APK.
mobile-typecheck:
    mise exec -- pnpm --filter @mise/mobile exec tsc --noEmit

# Run focused native settings and navigation tests.
mobile-test:
    mise exec -- pnpm --filter @mise/mobile test

# Build the web workspace.
build:
    mise exec -- pnpm build

# Create ignored private local Compose paths and a mode-0600 .env.
compose-init:
    mise exec -- python scripts/compose-init.py

# Validate the development Compose configuration.
compose-check: compose-init
    mise exec -- python scripts/check-compose.py dev

# Validate production configuration without building, pulling, or deploying.
compose-prod-check: compose-init
    mise exec -- python scripts/check-compose.py prod

# Build and start the isolated local Compose project.
compose-up: compose-check
    docker compose -f compose.yaml -f compose.dev.yaml up --build --detach

# Smoke the compiled UI and API served by the Compose container.
compose-smoke: compose-up
    mise exec -- python scripts/compose-smoke.py

# Stop the isolated local Compose project.
compose-down:
    docker compose -f compose.yaml -f compose.dev.yaml down

# Validate the optional importer isolation without starting it.
importer-compose-check:
    mise exec -- python scripts/check-importer-compose.py

# Validate the host-local private deployment configuration.
private-check:
    sh scripts/private-deploy.sh validate

# Create missing private deployment leaf directories and check existing ones.
private-init:
    sh scripts/private-deploy.sh init

# Apply an already-built, reviewed image to the private deployment.
private-update:
    sh scripts/private-deploy.sh update

# Show private deployment service status.
private-status:
    sh scripts/private-deploy.sh status

# Create a consistent local database snapshot.
private-snapshot:
    sh scripts/private-deploy.sh snapshot

# Verify a previously created snapshot.
private-verify-snapshot id:
    sh scripts/private-deploy.sh verify-snapshot {{quote(id)}}

# Stop the API and importer, restore a verified snapshot, then restart them.
private-restore-snapshot id:
    sh scripts/private-deploy.sh restore-snapshot {{quote(id)}}

# Deploy latest reviewed origin/main or an explicit reviewed VERSION to HOST.
deploy host='' version='':
    mise exec -- python scripts/deploy.py deploy {{quote(host)}} {{quote(version)}}

# Report the actual running release, API health and importer state on HOST.
deploy-status host='':
    mise exec -- python scripts/deploy.py status {{quote(host)}}

# Restore the previous compatible immutable image on HOST.
deploy-rollback host='':
    mise exec -- python scripts/deploy.py rollback {{quote(host)}}
