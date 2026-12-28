set dotenv-load := false

[private]
default:
    @just --list --unsorted

# Install pinned runtimes and project dependencies.
[group("Setup")]
bootstrap:
    mise install
    mise exec -- pnpm install --frozen-lockfile
    mise exec -- python -m venv .venv
    .venv/bin/pip install -r requirements.lock -r requirements-dev.lock

# Run the API at loopback only (build the web assets first).
[private]
api: build
    PYTHONPATH=services/api .venv/bin/uvicorn mise_api.main:app --host 127.0.0.1 --port 8000 --reload

# Run the Vite development server at loopback only.
[private]
web:
    mise exec -- pnpm --filter @mise/web dev

# Run the Expo development client for Android.
[private]
mobile:
    mise exec -- pnpm --filter @mise/mobile start

# Build and install the Android development client on an attached ADB device.
[private]
mobile-android device='':
    mise exec -- pnpm --filter @mise/mobile exec expo run:android {{if device == '' { '' } else { '--device ' + quote(device) }}}

# Run deterministic local checks.
[private]
test:
    mise exec -- pnpm test:contract
    PYTHONPATH=services/api .venv/bin/pytest

# Lint Python source and tests.
[private]
lint:
    .venv/bin/ruff check services/api tests scripts

# Typecheck the web workspace without emitting build assets.
[private]
typecheck:
    mise exec -- pnpm --filter @mise/web typecheck

# Typecheck the Android Expo app without building an APK.
[private]
mobile-typecheck:
    mise exec -- pnpm --filter @mise/mobile exec tsc --noEmit

# Run focused native settings and navigation tests.
[private]
mobile-test:
    mise exec -- pnpm --filter @mise/mobile test

# Build the web workspace.
[private]
build:
    mise exec -- pnpm build

# Create ignored private local Compose paths and a mode-0600 .env.
[private]
compose-init:
    mise exec -- python scripts/compose-init.py

# Validate the development Compose configuration.
[private]
compose-check: compose-init
    mise exec -- python scripts/check-compose.py dev

# Validate production configuration without building, pulling, or deploying.
[private]
compose-prod-check: compose-init
    mise exec -- python scripts/check-compose.py prod

# Build and start the isolated local Compose project.
[private]
compose-up: compose-check
    docker compose -f compose.yaml -f compose.dev.yaml up --build --detach

# Smoke the compiled UI and API served by the Compose container.
[private]
compose-smoke: compose-up
    mise exec -- python scripts/compose-smoke.py

# Stop the isolated local Compose project.
[private]
compose-down:
    docker compose -f compose.yaml -f compose.dev.yaml down

# Validate the optional importer isolation without starting it.
[private]
importer-compose-check:
    mise exec -- python scripts/check-importer-compose.py

# Validate the host-local private deployment configuration.
[private]
private-check:
    sh scripts/private-deploy.sh validate

# Create missing private deployment leaf directories and check existing ones.
[private]
private-init:
    sh scripts/private-deploy.sh init

# Apply an already-built, reviewed image to the private deployment.
[private]
private-update:
    sh scripts/private-deploy.sh update

# Show private deployment service status.
[private]
private-status:
    sh scripts/private-deploy.sh status

# Create a consistent local database snapshot.
[private]
private-snapshot:
    sh scripts/private-deploy.sh snapshot

# Verify a previously created snapshot.
[private]
private-verify-snapshot id:
    sh scripts/private-deploy.sh verify-snapshot {{quote(id)}}

# Stop the API and importer, restore a verified snapshot, then restart them.
[private]
private-restore-snapshot id:
    sh scripts/private-deploy.sh restore-snapshot {{quote(id)}}

# Deploy latest reviewed origin/main or an explicit reviewed VERSION to HOST.
[private]
deploy host='' version='':
    mise exec -- python scripts/deploy.py deploy {{quote(host)}} {{quote(version)}}

# Report the actual running release, API health and importer state on HOST.
[private]
deploy-status host='':
    mise exec -- python scripts/deploy.py status {{quote(host)}}

# Restore the previous compatible immutable image on HOST.
[private]
deploy-rollback host='':
    mise exec -- python scripts/deploy.py rollback {{quote(host)}}

# Build and verify the signed release APK.
[group("Android")]
apk:
    mise exec -- bash apps/mobile/scripts/android-release-build.sh

# Verify and install the existing release APK on selected devices.
[group("Android")]
apk-install target='':
    mise exec -- python scripts/android-apk.py install {{quote(target)}}

# Build once and install the signed release APK on selected devices.
[group("Android")]
apk-deploy target='':
    mise exec -- python scripts/android-apk.py deploy {{quote(target)}}

# List connected Android devices and their status.
[group("Android")]
devices:
    adb devices -l

[private]
prod-deploy host='' version='':
    mise exec -- python scripts/deploy.py deploy {{quote(host)}} {{quote(version)}}

[private]
prod-status host='':
    mise exec -- python scripts/deploy.py status {{quote(host)}}

[private]
prod-rollback host='':
    mise exec -- python scripts/deploy.py rollback {{quote(host)}}
