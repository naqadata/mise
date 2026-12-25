#!/bin/sh
set -eu

# The configuration is trusted shell syntax and must be maintained outside the checkout.
: "${MISE_CONFIG_FILE:?Set MISE_CONFIG_FILE to an absolute host-local configuration file}"
case "$MISE_CONFIG_FILE" in /*) ;; *) echo 'MISE_CONFIG_FILE must be absolute' >&2; exit 1;; esac
test -f "$MISE_CONFIG_FILE" || { echo 'Configuration file not found' >&2; exit 1; }
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
COMPOSE_ROOT=${MISE_COMPOSE_DIR:-$ROOT}
set -a
. "$MISE_CONFIG_FILE"
set +a
if [ "${1:-}" = init ]; then
  exec python3 "$ROOT/scripts/init-private-dirs.py"
fi
python3 "$ROOT/scripts/check-private-config.py"
compose() { docker compose -f "$COMPOSE_ROOT/compose.private.yaml" -f "$COMPOSE_ROOT/compose.importer.yaml" --profile importer "$@"; }
publish_services() {
  image=${1:-}
  if [ -n "$image" ]; then MISE_IMAGE="$image" compose config --quiet; else compose config --quiet; fi
  sh "$ROOT/scripts/private-firewall.sh"
  if [ -n "$image" ]; then MISE_IMAGE="$image" compose up -d --no-build --remove-orphans; else compose up -d --no-build --remove-orphans; fi
}
case "${1:-}" in
  validate) compose config --quiet ;;
  update)
    test "$#" -le 2 || { echo 'usage: private-deploy.sh update [immutable image tag]' >&2; exit 1; }
    publish_services "${2:-}"
    ;;
  status) compose ps ;;
  snapshot)
    test "$#" -le 2 || { echo 'usage: private-deploy.sh snapshot [immutable image tag]' >&2; exit 1; }
    MISE_IMAGE="${2:-$MISE_IMAGE}" compose run --rm --no-deps api python -m mise_api.backup create
    ;;
  verify-snapshot) test "$#" -eq 2 || { echo 'snapshot ID required' >&2; exit 1; }; compose run --rm --no-deps api python -m mise_api.backup verify "$2" ;;
  restore-snapshot)
    test "$#" -eq 2 || { echo 'snapshot ID required' >&2; exit 1; }
    compose stop api importer
    compose run --rm --no-deps api python -m mise_api.backup restore --confirm-stopped "$2"
    publish_services
    ;;
  *) echo 'usage: private-deploy.sh init|validate|update|status|snapshot|verify-snapshot ID|restore-snapshot ID' >&2; exit 1 ;;
esac
