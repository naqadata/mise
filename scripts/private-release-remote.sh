#!/bin/sh
# Root-owned remote release activation for the existing private installation.
set -eu
umask 077
DEPLOY_ROOT=${MISE_DEPLOY_ROOT:-/opt/mise}
CONFIG_FILE=${MISE_CONFIG_FILE:-/opt/mise/private.env}
STATE="$DEPLOY_ROOT/deployment-state"
OPS_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
REVISION=${2:-}
case "${1:-}" in
  deploy|rollback|refresh) ;;
  status) action=status ;;
  *) echo 'usage: private-release-remote.sh deploy SHA|status|rollback' >&2; exit 2 ;;
esac
action=${action:-$1}
case "$action" in
  deploy) printf '%s' "$REVISION" | grep -Eq '^[0-9a-f]{40,64}$' || { echo 'invalid release SHA' >&2; exit 2; } ;;
esac

read_state() {
  current= previous= current_image= previous_image= current_schema= previous_schema=
  if [ -f "$STATE" ]; then
    current=$(sed -n 's/^current=//p' "$STATE")
    previous=$(sed -n 's/^previous=//p' "$STATE")
    current_image=$(sed -n 's/^current_image=//p' "$STATE")
    previous_image=$(sed -n 's/^previous_image=//p' "$STATE")
    current_schema=$(sed -n 's/^current_schema=//p' "$STATE")
    previous_schema=$(sed -n 's/^previous_schema=//p' "$STATE")
  fi
}
write_state() {
  next="$STATE.next"
  printf 'current=%s\nprevious=%s\ncurrent_image=%s\nprevious_image=%s\ncurrent_schema=%s\nprevious_schema=%s\n' \
    "$1" "$2" "$3" "$4" "$5" "$6" > "$next"
  chmod 0600 "$next"
  mv -f "$next" "$STATE"
}
set_current_link() {
  ln -sfn "releases/$1" "$DEPLOY_ROOT/current.next"
  python3 - "$DEPLOY_ROOT/current.next" "$DEPLOY_ROOT/current" <<'PY'
import os
import sys
os.replace(sys.argv[1], sys.argv[2])
PY
}
schema_version() {
  sed -n 's/^SCHEMA_VERSION = \([0-9][0-9]*\)$/\1/p' "$DEPLOY_ROOT/releases/$1/services/api/mise_api/storage.py" | head -n 1
}
image_schema_version() {
  docker run --rm --network none --entrypoint python "$1" -c 'from mise_api.storage import SCHEMA_VERSION; print(SCHEMA_VERSION)'
}
run_operator() {
  compose_root=$1
  shift
  MISE_CONFIG_FILE="$CONFIG_FILE" MISE_COMPOSE_DIR="$compose_root" \
    sh "$OPS_ROOT/scripts/private-deploy.sh" "$@"
}
database_version() {
  python3 - "$MISE_DB_HOST_DIR/mise.sqlite3" <<'PY'
import sqlite3
import sys
from pathlib import Path
path = Path(sys.argv[1])
if not path.is_file():
    print(0)
else:
    connection = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        print(connection.execute("PRAGMA user_version").fetchone()[0])
    finally:
        connection.close()
PY
}
ensure_rollback_compatible() {
  target_schema=$1
  db_schema=$(database_version)
  case "$target_schema:$db_schema" in *[!0-9:]*|:*) echo 'Unable to determine database compatibility; refusing rollback' >&2; exit 1;; esac
  if [ "$db_schema" -gt "$target_schema" ]; then
    echo "Rollback refused: database schema $db_schema is newer than release schema $target_schema. Follow the documented snapshot recovery procedure." >&2
    exit 1
  fi
}
health_check() {
  attempts=${MISE_HEALTH_ATTEMPTS:-30}
  attempt=0
  while [ "$attempt" -lt "$attempts" ]; do
    if python3 - <<'PY' >/dev/null 2>&1
import json
import os
import urllib.request
url = f"http://{os.environ['MISE_BIND_ADDRESS']}:{os.environ['MISE_HTTP_PORT']}/api/health"
request = urllib.request.Request(url, headers={"Host": os.environ["MISE_HOSTNAME"]})
with urllib.request.urlopen(request, timeout=8) as response:
    body = json.load(response)
if response.status != 200 or body.get("status") != "ok":
    raise SystemExit("API health check failed")
PY
    then
      importer_status=$(docker compose -f "$DEPLOY_ROOT/releases/$1/compose.private.yaml" -f "$DEPLOY_ROOT/releases/$1/compose.importer.yaml" --profile importer exec -T importer python -m mise_api.importer status 2>/dev/null || true)
      if printf '%s\n' "$importer_status" | python3 -c 'import json,sys; value=json.load(sys.stdin).get("state",{}).get("state"); raise SystemExit(0 if value in {"never","ok"} else 1)' 2>/dev/null; then
        return 0
      fi
    fi
    attempt=$((attempt + 1))
    if [ "$attempt" -lt "$attempts" ]; then sleep 2; fi
  done
  echo 'API health or importer status did not become healthy' >&2
  return 1
}
compose_update() {
  if ! run_operator "$DEPLOY_ROOT/releases/$1" update "$2"; then
    return 1
  fi
  for service in api importer; do
    actual=$(docker inspect --format '{{.Config.Image}}' "${MISE_PROJECT_NAME}-${service}-1") || return 1
    if [ "$actual" != "$2" ]; then echo "$service is running unexpected image $actual" >&2; return 1; fi
  done
  if ! health_check "$1"; then return 1; fi
  set_current_link "$1"
}
verify_running_release() {
  expected_revision=$1
  expected_image="mise:$expected_revision"
  for service in api importer; do
    actual=$(docker inspect --format '{{.Config.Image}}' "${MISE_PROJECT_NAME}-${service}-1") || return 1
    if [ "$actual" != "$expected_image" ]; then
      echo "$service is running unexpected image $actual" >&2
      return 1
    fi
  done
  running_revision=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "${MISE_PROJECT_NAME}-api-1") || return 1
  if [ "$running_revision" != "$expected_revision" ]; then
    echo "API is running revision ${running_revision:-unknown}, expected $expected_revision" >&2
    return 1
  fi
}
cleanup_releases() {
  find "$DEPLOY_ROOT/releases" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/[0-9a-f]{40,64}' -printf '%T@ %f\n' |
    sort -rn | awk -v current="$1" -v previous="$2" '
      $2 == current || $2 == previous { next }
      count++ < 1 { next }
      { print $2 }
    ' | while IFS= read -r old; do
      [ -n "$old" ] || continue
      rm -rf -- "$DEPLOY_ROOT/releases/$old"
      docker image rm "mise:$old" >/dev/null 2>&1 || true
    done
}

set -a
. "$CONFIG_FILE"
set +a
if [ "$action" != status ]; then
  if ! mkdir "$DEPLOY_ROOT/deploy.lock" 2>/dev/null; then
    echo 'Another Mise deployment is in progress (or a stale deploy.lock needs operator inspection)' >&2
    exit 1
  fi
  trap 'rmdir "$DEPLOY_ROOT/deploy.lock" 2>/dev/null || true' EXIT
fi
read_state

if [ "$action" = refresh ]; then
  [ -L "$DEPLOY_ROOT/current" ] && [ -d "$DEPLOY_ROOT/current" ] || {
    echo 'No managed release is installed; cannot safely refresh listener' >&2; exit 1;
  }
  image=$(docker inspect --format '{{.Config.Image}}' "${MISE_PROJECT_NAME}-api-1")
  printf '%s' "$image" | grep -Eq '^mise:[0-9a-f]{40,64}$' || {
    echo 'Running API image is not an immutable Mise revision; refusing refresh' >&2; exit 1;
  }
  MISE_CONFIG_FILE="$CONFIG_FILE" python3 "$OPS_ROOT/scripts/refresh-prod-address.py" --apply
  set -a
  . "$CONFIG_FILE"
  set +a
  release=$(basename "$(readlink "$DEPLOY_ROOT/current")")
  run_operator "$DEPLOY_ROOT/current" update "$image"
  health_check "$release" || { echo 'listener refresh health check failed' >&2; exit 1; }
  printf 'refreshed_revision=%s\nimage=%s\n' "$release" "$image"
  exit 0
fi

if [ "$action" = status ]; then
  [ -n "$current" ] || { echo 'No managed release has been deployed yet' >&2; exit 1; }
  runner=$(basename "$(readlink "$DEPLOY_ROOT/current")")
  image=$(docker inspect --format '{{.Config.Image}}' "${MISE_PROJECT_NAME}-api-1")
  running_revision=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "${MISE_PROJECT_NAME}-api-1")
  printf 'managed_revision=%s\nprevious_revision=%s\ncurrent_image=%s\nprevious_image=%s\nrunning_image=%s\nrunning_revision=%s\n' \
    "$current" "${previous:-none}" "$current_image" "${previous_image:-none}" "$image" "${running_revision:-unknown}"
  health_check "$runner" || { echo 'deployment health check failed' >&2; exit 1; }
  echo 'api_health=ok'
  run_operator "$DEPLOY_ROOT/current" status
  docker compose -f "$DEPLOY_ROOT/current/compose.private.yaml" -f "$DEPLOY_ROOT/current/compose.importer.yaml" --profile importer exec -T importer python -m mise_api.importer status |
    python3 -c 'import json,sys; value=json.load(sys.stdin).get("state",{}).get("state","unknown"); print("importer_state=" + value)'
  exit 0
fi

mkdir -p "$DEPLOY_ROOT/releases"
if [ "$action" = deploy ]; then
  test -d "$DEPLOY_ROOT/releases/$REVISION" || { echo 'staged release not found' >&2; exit 1; }
  release=$REVISION
  image="mise:$release"
  if [ "$current" = "$release" ] && [ "$current_image" = "$image" ] && verify_running_release "$release"; then
    if health_check "$release"; then
      printf 'deployed_revision=%s\nprevious_revision=%s\nimage=%s\ndeployment=no-op\n' \
        "$release" "${previous:-none}" "$image"
      exit 0
    fi
    echo 'Current release failed no-op health validation; continuing with guarded deployment' >&2
  fi
  old_image=$(docker inspect --format '{{.Config.Image}}' "${MISE_PROJECT_NAME}-api-1")
  if [ -n "$current" ] && [ "$old_image" = "$current_image" ]; then
    old_id=$current
    old_schema=$current_schema
  else
    old_id=${old_image#mise:}
    old_schema=$(image_schema_version "$old_image")
  fi
  docker build --file "$DEPLOY_ROOT/releases/$release/deploy/Dockerfile" \
    --label "org.opencontainers.image.revision=$release" --tag "$image" "$DEPLOY_ROOT/releases/$release"
  if [ -e "$DEPLOY_ROOT/current" ]; then snapshot_root="$DEPLOY_ROOT/current"; else snapshot_root="$DEPLOY_ROOT/releases/$release"; fi
  MISE_IMAGE="$old_image" run_operator "$snapshot_root" snapshot
else
  [ -n "$previous" ] && [ -n "$previous_image" ] && [ -n "$previous_schema" ] || { echo 'No previous image is recorded' >&2; exit 1; }
  release=$(basename "$(readlink "$DEPLOY_ROOT/current")")
  old_id=$current
  old_image=$current_image
  old_schema=$current_schema
  image=$previous_image
  ensure_rollback_compatible "$previous_schema"
  docker image inspect "$image" >/dev/null
fi

if [ "$action" = deploy ]; then target_schema=$(schema_version "$release"); else target_schema=$previous_schema; fi
if ! compose_update "$release" "$image"; then
  if [ -n "$old_image" ]; then
    echo 'Release health check failed; attempting to restore the previous compatible image' >&2
    ensure_rollback_compatible "$old_schema"
    compose_update "$release" "$old_image" || true
  fi
  exit 1
fi
if [ "$action" = rollback ]; then
  write_state "$previous" "$current" "$image" "$old_image" "$previous_schema" "$current_schema"
elif [ "$current" = "$release" ]; then
  write_state "$release" "$previous" "$image" "$previous_image" "$target_schema" "$previous_schema"
  cleanup_releases "$release" "$previous"
else
  write_state "$release" "$old_id" "$image" "$old_image" "$target_schema" "$old_schema"
  cleanup_releases "$release" "$old_id"
fi
printf 'deployed_revision=%s\nprevious_revision=%s\nimage=%s\n' \
  "$(if [ "$action" = rollback ]; then printf '%s' "$previous"; else printf '%s' "$release"; fi)" "$old_id" "$image"
