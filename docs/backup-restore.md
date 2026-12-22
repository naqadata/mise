# Database backup and restore

This describes the portable local backup format and operator commands. Production snapshot and rsnapshot paths remain host-local and outside the repository. Snapshots contain SQLite and an asset inventory, not asset bytes.

## Snapshot contents and consistency

The backup command uses Python's SQLite online backup API to capture a transactionally consistent database while SQLite is open. It does not copy the live database, `-wal`, or `-shm` files. The snapshot database is normalized to rollback-journal mode, checked with `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, and stored with an asset inventory and a SHA-256 checksum list.

Each snapshot is first built in a private staging directory on the backup target. After the database and manifest pass validation, their files and directory become read-only and the directory is atomically renamed into place. Snapshot directories are immutable after publication. A separate mode-0600 `backup-status.json` records the last result; failures also go to stderr and the service log. Retention prunes old published snapshots only after a new snapshot is published and verified.

The versioned asset manifest records each relative path, size, and SHA-256 digest under `MISE_DATA_DIR`. It does not copy media bytes. This lets a later media store check an immutable backup inventory against the original files without putting large media blobs in the database backup. Missing media remains a restore limitation until media storage is separately designed.

Backup, restore, and importer writes share an OS-level operation lock next to the SQLite database. Importers acquire `operation_lock(database_path)` and call `assert_writes_enabled(database_path)` before changing SQLite or asset files. Recipe storage uses this lock for migrations and writes. Restore also leaves a durable marker if interrupted so the importer fails closed until an operator has inspected the database and explicitly cleared the marker.

## Operator commands

For local development, use the isolated Compose paths from [local Compose](local-compose.md). The private host operator uses the `just private-*` commands in [private operations](private-operations.md), with host-local backup paths and retention. Always verify a snapshot before restore. The restore command stops the API and importer first and leaves them stopped if restore fails.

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

## Recovery objective and evidence

The accepted M1 targets are RPO 24 hours and RTO 1 hour, subject to recovery validation. A recent receipt-bearing synthetic snapshot was created and verified, then restored through `just private-restore-snapshot`. The command stopped the API and importer, restored the snapshot and restarted them. SQLite integrity and foreign-key checks passed, and importer status returned to `ok`; the snapshot contained no recipes and one synthetic receipt. An earlier empty snapshot was copied from the same-host RAID and restored into isolated writable staging. These drills do not prove asset restoration, scheduled rsnapshot execution, clean-host recovery or measured RPO/RTO. The RAID remains on the same host and is vulnerable to complete host loss.
