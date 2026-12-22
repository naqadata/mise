# Local database backup and restore baseline

This baseline is local and synthetic. It does not provision a remote backup target or copy media. Confirm the destination and its data-loss risk with Paul before any deployment or scheduled backup is enabled.

## Snapshot contents and consistency

The backup command uses Python's SQLite online backup API to capture a transactionally consistent database while SQLite is open. It does not copy the live database, `-wal`, or `-shm` files. The snapshot database is normalized to rollback-journal mode, checked with `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, and stored with an asset inventory and a SHA-256 checksum list.

Each snapshot is first built in a private staging directory on the backup target. After the database and manifest pass validation, their files and directory become read-only and the directory is atomically renamed into place. Snapshot directories are immutable after publication. A separate mode-0600 `backup-status.json` records the last result; failures also go to stderr and the service log. Retention prunes old published snapshots only after a new snapshot is published and verified.

The versioned asset manifest records each relative path, size, and SHA-256 digest under `MISE_DATA_DIR`. It does not copy media bytes. This lets a later media store check an immutable backup inventory against the original files without putting large media blobs in the database backup. Missing media remains a restore limitation until media storage is separately designed.

Backup, restore, and importer writes share an OS-level operation lock next to the SQLite database. Importers must acquire `operation_lock(database_path)` and call `assert_writes_enabled(database_path)` before changing SQLite or asset files. Recipe storage uses this lock for migrations and writes; no importer currently exists. Restore also leaves a durable marker if interrupted so a future importer fails closed until an operator has inspected the database and explicitly cleared the marker.

## Local commands

Use the isolated Compose paths from [local Compose](local-compose.md). The backup root defaults to `.local/backups`; retention defaults to 30 snapshots and can be set with `MISE_BACKUP_RETENTION`. The current default local `.local/db/mise.sqlite3` is not created by the scaffold, so a backup command reports a failure until a database exists. No command below has been run against a real database or deployment target.

With the Compose image built (`just compose-up`), create and verify a snapshot:

```sh
docker compose -f compose.yaml -f compose.dev.yaml run --rm --no-deps api python -m mise_api.backup create
docker compose -f compose.yaml -f compose.dev.yaml run --rm --no-deps api python -m mise_api.backup verify SNAPSHOT_ID
```

Before restoring, stop the API and importer cleanly, confirm no other process can open the database, then restore by snapshot identifier. The command requires an explicit stopped-process acknowledgement and refuses to replace a database while SQLite sidecar files remain:

```sh
docker compose -f compose.yaml -f compose.dev.yaml stop api
docker compose -f compose.yaml -f compose.dev.yaml run --rm --no-deps api python -m mise_api.backup restore --confirm-stopped SNAPSHOT_ID
docker compose -f compose.yaml -f compose.dev.yaml start api
```

The CLI verifies snapshot checksums and both SQLite checks before replacement. It creates a restored SQLite file with the online backup API and atomically replaces the configured database path. The asset manifest is retained in the snapshot; the command does not recreate missing or changed media.

## Recovery objective and open deployment decision

Proposed M1 objectives are RPO 24 hours and RTO 1 hour. They remain proposals until a backup target, backup frequency, retention risk, and operator access are confirmed. The real restore drill is deferred to final M1 acceptance; the current automated restore test uses a temporary synthetic database and a temporary asset file. Before deployment, confirm the target path, filesystem durability, available capacity, retention, and how the target is protected from host loss. A local directory on the same device does not protect against device failure.
