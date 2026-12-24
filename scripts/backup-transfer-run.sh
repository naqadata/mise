#!/bin/sh
# Run on the guest as root. All settings are trusted, host-local configuration.
set -eu
umask 077
: "${MISE_CONFIG_FILE:?Set MISE_CONFIG_FILE}"
: "${MISE_BACKUP_TARGET:?Set the dedicated rsync target}"
: "${MISE_BACKUP_SSH_KEY:?Set the dedicated backup key path}"
: "${MISE_BACKUP_KNOWN_HOSTS:?Set the pinned host-key file}"
: "${MISE_BACKUP_STAGE:?Set the guest-local bundle directory}"
: "${MISE_COMPOSE_DIR:?Set the current reviewed Compose directory}"
case "$MISE_CONFIG_FILE:$MISE_BACKUP_SSH_KEY:$MISE_BACKUP_KNOWN_HOSTS:$MISE_BACKUP_STAGE:$MISE_COMPOSE_DIR" in
  *[!a-zA-Z0-9_./:-]*) echo 'Invalid configuration path' >&2; exit 1 ;;
esac
case "$MISE_BACKUP_TARGET" in *[!a-zA-Z0-9_.@-]*|''|-*|*@-*) echo 'Invalid backup target' >&2; exit 1;; esac
printf '%s\n' "$MISE_BACKUP_TARGET" | grep -Eq '^[a-z_][a-z0-9_-]*@[A-Za-z0-9][A-Za-z0-9.-]*$' || {
  echo 'Backup target must be a user and hostname' >&2; exit 1;
}
for path in "$MISE_CONFIG_FILE" "$MISE_BACKUP_SSH_KEY" "$MISE_BACKUP_KNOWN_HOSTS" "$MISE_BACKUP_STAGE" "$MISE_COMPOSE_DIR"; do
  case "$path" in /*) ;; *) echo 'Backup paths must be absolute' >&2; exit 1;; esac
done
set -a
. "$MISE_CONFIG_FILE"
set +a
: "${MISE_DB_HOST_DIR:?}" "${MISE_DATA_HOST_DIR:?}" "${MISE_BACKUP_HOST_DIR:?}"
export MISE_DATABASE_PATH="$MISE_DB_HOST_DIR/mise.sqlite3"
export MISE_DATA_DIR="$MISE_DATA_HOST_DIR"
export MISE_BACKUP_DIR="$MISE_BACKUP_HOST_DIR"
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
bundle_state() { PYTHONPATH="$root/services/api" python3 -m mise_api.backup_bundle set-state "$snapshot" "$MISE_BACKUP_STAGE" "$1"; }

send_bundle() (
  snapshot=$1
  PYTHONPATH="$root/services/api" python3 -m mise_api.backup_bundle verify "$snapshot" "$MISE_BACKUP_STAGE/$snapshot"
  bundle_state active
  completed=0
  marker=
  finish_transfer() {
    result=$?
    trap - EXIT HUP INT TERM
    if [ -n "$marker" ]; then rm -f "$marker" || true; fi
    if [ "$completed" -eq 0 ]; then bundle_state pending || true; fi
    exit "$result"
  }
  trap finish_transfer EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  ssh_command="ssh -i $MISE_BACKUP_SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$MISE_BACKUP_KNOWN_HOSTS -o ConnectTimeout=15"
  rsync -r -e "$ssh_command" "$MISE_BACKUP_STAGE/$snapshot/" "$MISE_BACKUP_TARGET:$snapshot/"
  marker=$(mktemp "${TMPDIR:-/tmp}/mise-backup-ready.XXXXXXXX")
  printf '%s\n' "$snapshot" > "$marker"
  rsync -e "$ssh_command" "$marker" "$MISE_BACKUP_TARGET:$snapshot/READY"
  bundle_state transferred
  completed=1
  echo "Transferred snapshot $snapshot; remote publication and verification are still required"
)

# Retry pending bundles and recover active state left by a process or host crash
# before creating another snapshot.
pending=$(PYTHONPATH="$root/services/api" python3 -m mise_api.backup_bundle retry-pending "$MISE_BACKUP_STAGE")
if [ -n "$pending" ]; then
  for retry_snapshot in $pending; do
    snapshot=$retry_snapshot
    send_bundle "$snapshot"
  done
fi

snapshot=$(docker compose -f "$MISE_COMPOSE_DIR/compose.private.yaml" -f "$MISE_COMPOSE_DIR/compose.importer.yaml" \
  run --rm --no-deps -T api python -m mise_api.backup create)
printf '%s\n' "$snapshot" | grep -Eq '^snapshot-[0-9]{8}T[0-9]{12}Z-[0-9a-f]{12}$' || {
  echo 'Snapshot command did not return a valid snapshot identifier' >&2; exit 1;
}
PYTHONPATH="$root/services/api" python3 -m mise_api.backup_bundle create "$snapshot" "$MISE_BACKUP_STAGE"
send_bundle "$snapshot"
PYTHONPATH="$root/services/api" python3 -m mise_api.backup_bundle prune "$snapshot" "$MISE_BACKUP_STAGE"
