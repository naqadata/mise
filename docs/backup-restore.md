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

## Persistent production guest SSH access

On the owner management station, connect with the stable alias `ssh mise-prod`. The host-local SSH stanza uses the existing administrator identity at `~/.ssh/mise-prod/id_ed25519`, strict host-key checking, and `HostKeyAlias mise-prod` with the pin in `~/.ssh/mise-prod/known_hosts`. The verified ED25519 fingerprint is `SHA256:0eOgCyGrEIAua46OJKysF2E58gCkYYYjnbKat03i470`.

The stanza's `ProxyCommand` runs the existing `~/.ssh/mise-prod/proxy-cortana` helper. That helper connects to Cortana through the existing authenticated SSH endpoint, reads the current `mise-prod` IPv4 address from Hyper-V KVP through Windows PowerShell, and relays TCP port 22 through Cortana's Windows network stack. It discovers the address for each connection, so a Default Switch address change does not require editing SSH configuration or the host-key pin. The relay uses no Windows portproxy, Hyper-V network change, public listener, or new credential.

Check the effective alias and connection with:

```sh
ssh -G mise-prod | grep -E '^(hostname|user|identityfile|hostkeyalias|userknownhostsfile|proxycommand) '
ssh mise-prod hostname
```

Keep the administrator private key and this workstation's relay helper outside the repository. If the alias fails, inspect the guest KVP address through the existing Cortana PowerShell route and check the named key and pin files; do not replace strict host-key checking with trust-on-first-use or disable it.

## Recovery objective and evidence

The accepted M1 targets are RPO 24 hours and RTO 1 hour, subject to recovery validation. A recent receipt-bearing synthetic snapshot was created and verified, then restored through `just private-restore-snapshot`. The command stopped the API and importer, restored the snapshot and restarted them. SQLite integrity and foreign-key checks passed, and importer status returned to `ok`; the snapshot contained no recipes and one synthetic receipt. An earlier empty snapshot was copied from the same-host RAID and restored into isolated writable staging. These drills do not prove asset restoration, scheduled rsnapshot execution, clean-host recovery or measured RPO/RTO. The RAID remains on the same host and is vulnerable to complete host loss.

## Asset-bearing transfer and RAID publication

`python -m mise_api.backup_bundle create SNAPSHOT_ID DESTINATION` builds a private staged bundle containing the immutable SQLite snapshot and copies the asset files named in its manifest. It rejects changed files, symlinks, special files, unexpected destination overlap and existing bundle names. `verify_bundle` checks the database, snapshot manifests, and every copied asset. The archive is ready only after all bytes match the inventory.

Before creating a staging directory, the guest estimates bundle bytes from the verified SQLite snapshot and asset manifest, checks free space with a 128 MiB reserve, and enforces the configured count and byte limits. State files mark local bundles pending, active or transferred. Retention never removes pending or active directories and always preserves the newest local bundle as the last recoverable copy. It prunes only older bundles whose transfer completed. If protected bundles occupy the configured limit, the next backup fails before staging and reports the limit instead of deleting a copy or filling the disk. The sender marks transfer active before rsync and returns it to pending on any failure; it marks transferred only after the remote READY marker succeeds.

The guest sender uses the dedicated backup account and pinned host key from root-owned files. It sends the complete bundle into Malcolm's write-only incoming directory, then sends a `READY` marker last. A failed transfer never sends the marker. Malcolm's receiver atomically claims marked incoming directories into a private processing directory, copies entries without following links, checks the marker and bundle, then atomically publishes an immutable read-only generation. A replay for an existing generation is accepted only when its verified bytes match exactly. Failed inputs remain in processing for operator inspection; successful incoming copies are removed after publication.

The sender holds a process-level lock under the staging directory for the complete cycle: pending recovery, transfer, new snapshot creation, transfer and retention. This prevents overlapping scheduled and manual cycles without holding SQLite's operation lock during network I/O. Before creating a new snapshot, the sender recovers bundles left in `active` state by an interrupted process, verifies all pending bundles, and retries them oldest first. A failed retry stops that run before another snapshot is created, so untransferred bundles cannot silently accumulate behind fresh work. If the receiver already published a generation but the sender lost the READY acknowledgement, the receiver verifies the replay against the immutable generation and acknowledges only an exact match; it never replaces or changes the published bytes. A damaged local pending bundle or a replay that differs from its generation fails closed for operator review.

Do not make the writable incoming area an rsnapshot source. Include only `/backups/mise-production/generations` in the existing RAID snapshot. Verify the exact rsnapshot dry-run destination before enabling the receiver schedule. A receiver failure currently exits nonzero and writes to the scheduled command's log; no delivered alert channel is configured. Until an existing operator alert destination is identified and tested, the alert-delivery acceptance criterion remains open.

The sender plus local and remote verification code passed 20 focused tests. A live synthetic drill on 2026-12-24 transferred a SQLite receipt and asset through the dedicated guest SSH key, published it in an isolated directory on Malcolm's RAID, verified checksums and read-only modes, restored both into temporary directories, checked SQLite integrity, foreign keys, receipt and asset content, and removed the synthetic incoming and validation generation. This does not establish a scheduled backup, asset-bearing production restore, clean-guest restore, or RPO/RTO.

## Live MISE-47 checkpoint, 2026-12-24

The durable `mise-prod` SSH alias was verified through the existing Cortana Windows TCP relay at the guest's current Default Switch address. Its guest-address discovery runs for each connection, and its stable ED25519 pin matches the VM-console fingerprint above.

The guarded manual deployment installed main revision `f1f04faf165ea987e3aef0dca0eae826eae8296e`. It preserved schema version 3, created snapshot `snapshot-20261224T050538641016Z-7e80e6bb895c` before activation, and that snapshot passed verification. The deployment status check reports API health `ok` and importer state `ok`.

A one-off production sender run created and verified bundle `snapshot-20261224T051328775120Z-db385f5bd94a`, transferred it to Malcolm's incoming directory, then the receiver verified and atomically published it. A second receiver-side bundle verification passed; the generation is root-owned and read-only. Its asset inventory is empty. The failed first staging attempt created local snapshot `snapshot-20261224T051245931304Z-511deb7658d3`; that snapshot also passed verification and remains in guest retention. No live database or WAL files were copied.

The sender and receiver were run manually. The guest has no backup transfer timer or persistent transfer environment; `/opt/mise/backup-transfer` is a root-owned stage created for this run. Malcolm has no MISE receiver timer or service. The sender programs were installed into the current release for this one-off drill; `scripts/deploy.py` now includes those programs in future release archives. Malcolm's rsnapshot configuration still has no source for `/backups/mise-production/generations`, so no RAID capture is claimed. No active Postfix, Exim, or Nullmailer service or delivered MISE operator alert path was found. The production generation has no asset bytes, so production asset restore is unverified. Scheduled backup, delivered alerts, clean-guest recovery, measured RPO/RTO, and recovery from complete Cortana host loss remain open; the same-host RAID does not cover that loss.
