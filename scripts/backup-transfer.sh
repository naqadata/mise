#!/bin/sh
# Serialize the full sender cycle without holding SQLite's writer coordination lock.
set -eu
umask 077
: "${MISE_BACKUP_STAGE:?Set MISE_BACKUP_STAGE}"
case "$MISE_BACKUP_STAGE" in /*) ;; *) echo 'MISE_BACKUP_STAGE must be absolute' >&2; exit 1;; esac
case "$MISE_BACKUP_STAGE" in *[!a-zA-Z0-9_./:-]*) echo 'Invalid staging path' >&2; exit 1;; esac
test -d "$MISE_BACKUP_STAGE" && test ! -L "$MISE_BACKUP_STAGE" || {
  echo 'MISE_BACKUP_STAGE must be an existing regular directory' >&2; exit 1;
}
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
exec python3 "$root/scripts/backup-transfer-lock.py" \
  "$MISE_BACKUP_STAGE" "$root/scripts/backup-transfer-run.sh"
