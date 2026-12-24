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

To reconstruct a missing `proxy-cortana` helper, use the existing `cortana` SSH alias and its existing management identity. The helper does not contain a key. It asks Windows PowerShell to read the current IPv4 address from the `mise-prod` Hyper-V network adapter, opens a Windows-side TCP connection to guest port 22, and copies stdin/stdout between that socket and the SSH proxy stream. Recreate the local executable with this command body:

```sh
cat > ~/.ssh/mise-prod/proxy-cortana <<'SH'
#!/bin/sh
set -eu
ps_command='$g=(Get-VMNetworkAdapter -VMName mise-prod -ErrorAction Stop).IPAddresses | Where-Object { $_ -match "^\d+\.\d+\.\d+\.\d+$" } | Select-Object -First 1; if (-not $g) { throw "mise-prod guest IPv4 unavailable" }; $c=[System.Net.Sockets.TcpClient]::new($g,22); $n=$c.GetStream(); $i=[Console]::OpenStandardInput(); $o=[Console]::OpenStandardOutput(); $a=$i.CopyToAsync($n); $b=$n.CopyToAsync($o); [Threading.Tasks.Task]::WaitAny($a,$b) | Out-Null; $c.Close()'
encoded=$(printf '%s' "$ps_command" | iconv -f UTF-8 -t UTF-16LE | base64 | tr -d '\n')
exec ssh -T -i ~/.ssh/id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes cortana \
  /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe \
  -NoProfile -NonInteractive -EncodedCommand "$encoded"
SH
chmod 0700 ~/.ssh/mise-prod/proxy-cortana
ssh -G mise-prod
ssh mise-prod hostname
```

Keep the separate `mise-prod` administrator identity, strict host-key pin, `HostKeyAlias`, and `ProxyCommand` stanza. Verify the pin against the recorded console fingerprint before relying on the route. Do not cache a Default Switch IP in the helper or replace the Windows-side TCP relay with a host listener.

## Recovery objective and evidence

The recovery targets are an RPO of 24 hours and an RTO of one hour. The sender runs daily at 03:00 UTC and Malcolm's receiver runs every five minutes, so the expected RPO is about 24 hours plus any transfer or receiver delay. A missed run can exceed that target: local logs and syslog are the only failure signals, and no external delivery route is configured. Malcolm's RAID is a separate physical host from the production guest, so it protects against guest or application-disk loss. It remains in the same home location and does not protect against a site-wide event.

## Asset-bearing transfer and RAID publication

`python -m mise_api.backup_bundle create SNAPSHOT_ID DESTINATION` builds a private staged bundle containing the immutable SQLite snapshot and copies the asset files named in its manifest. It rejects changed files, symlinks, special files, unexpected destination overlap and existing bundle names. `verify_bundle` checks the database, snapshot manifests, and every copied asset. The archive is ready only after all bytes match the inventory.

Before creating a staging directory, the guest estimates bundle bytes from the verified SQLite snapshot and asset manifest, checks free space with a 128 MiB reserve, and enforces the configured count and byte limits. State files mark local bundles pending, active or transferred. Retention never removes pending or active directories and always preserves the newest local bundle as the last recoverable copy. It prunes only older bundles whose transfer completed. If protected bundles occupy the configured limit, the next backup fails before staging and reports the limit instead of deleting a copy or filling the disk. The sender marks transfer active before rsync and returns it to pending on any failure; it marks transferred only after the remote READY marker succeeds.

The guest sender uses the dedicated backup account and pinned host key from root-owned files. It sends the complete bundle into Malcolm's write-only incoming directory, then sends a `READY` marker last. A failed transfer never sends the marker. Malcolm's receiver atomically claims marked incoming directories into a private processing directory, copies entries without following links, checks the marker and bundle, then atomically publishes an immutable read-only generation. A replay for an existing generation is accepted only when its verified bytes match exactly. Failed inputs remain in processing for operator inspection; successful incoming copies are removed after publication.

The sender holds a process-level lock under the staging directory for the complete cycle: pending recovery, transfer, new snapshot creation, transfer and retention. This prevents overlapping scheduled and manual cycles without holding SQLite's operation lock during network I/O. Before creating a new snapshot, the sender recovers bundles left in `active` state by an interrupted process, verifies all pending bundles, and retries them oldest first. A failed retry stops that run before another snapshot is created, so untransferred bundles cannot silently accumulate behind fresh work. If the receiver already published a generation but the sender lost the READY acknowledgement, the receiver verifies the replay against the immutable generation and acknowledges only an exact match; it never replaces or changes the published bytes. A damaged local pending bundle or a replay that differs from its generation fails closed for operator review.

Do not make the writable incoming area an rsnapshot source. Include only the immutable published generations directory in the existing RAID snapshot. Verify the exact rsnapshot dry-run destination before the first cycle. A receiver failure exits nonzero and writes to its protected log and syslog; this is useful local evidence but does not prove delivery to an operator.

The sender plus local and remote verification code passed 20 focused tests. An earlier live synthetic drill on 2026-12-24 transferred a SQLite receipt and asset through the dedicated guest SSH key, published it in an isolated directory on Malcolm's RAID, verified checksums and read-only modes, restored both into temporary directories, checked SQLite integrity, foreign keys, receipt and asset content, and removed the synthetic incoming and validation generation. That drill alone did not establish a scheduled backup, asset-bearing production restore, clean-guest restore, or RPO/RTO; the later evidence is recorded below.

## Scheduled transfer and RAID capture

Keep the sender environment in the production guest's root-only host configuration. Set its target to the dedicated `mise-backup` account and provide the existing restricted key, pinned Malcolm host-key file, guest staging directory, and active reviewed release directory. Keep the key and all host-specific values outside Git. The backup key must remain limited to writing incoming bundles; it must not read or alter published generations.

Use the existing cron daemon for the guest sender. The host-local entry follows this form; keep the actual config and release paths in the host installation record:

```cron
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 3 * * * root umask 077; set -eu; set -a; . /path/to/private.env; set +a; export MISE_CONFIG_FILE=/path/to/private.env; /path/to/release/scripts/backup-transfer.sh >> /var/log/mise-backup-transfer.log 2>&1 || { /usr/bin/logger -p user.err -t mise-backup-transfer 'scheduled sender failed; inspect protected log'; exit 1; }
```

The entry runs once daily at 03:00 UTC after sourcing the trusted host configuration and exporting `MISE_CONFIG_FILE`. Keep the cron file root-owned mode 0644, the log root-only mode 0600, and configuration and keys root-only. The sender's process lock serializes cron and manual runs. Each run retries pending bundles first, creates a consistent SQLite online snapshot with its asset bytes, verifies it, sends the bundle and READY marker last, and applies bounded guest retention.

On Malcolm, install the receiver's standard-library Python modules under a root-owned, versioned path and point a stable `current` symlink at that release. A root cron entry runs `python -m mise_api.backup_receive` every five minutes with the existing incoming, processing, and generations directories:

```cron
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/5 * * * * root umask 077; /usr/bin/env PYTHONPATH=/path/to/receiver/current /usr/bin/python3 -m mise_api.backup_receive /path/to/incoming /path/to/generations --processing /path/to/processing >> /var/log/mise-backup-receiver.log 2>&1 || /usr/bin/logger -p user.err -t mise-backup-receiver 'receiver failed; inspect protected log'
```

Keep the cron file root-owned mode 0644 and its log root-only mode 0600. The receiver claims only complete READY bundles, verifies their database and assets, atomically publishes immutable read-only generations, and removes successful incoming copies. Failed entries remain available for inspection.

The existing `/etc/rsnapshot.conf` has one active source for `/backups/mise-production/generations/`, with `/backups` as the snapshot root. No active global exclusion matches this path; the existing `/app_data` per-source exclusion only omits the live Mise SQLite directory. `rsnapshot configtest` passed and the daily dry run showed the generation source below the existing daily tree. The owner accepts Malcolm's historical successful rsnapshot runs as evidence that the existing RAID backup infrastructure works. A MISE-specific full RAID capture is deferred as an operational confirmation and is not an implementation blocker. Do not start another full cycle for this issue or alter Malcolm's other sources, retention, or schedule.

## Isolated restore and clean guest recovery

To restore a published generation, first run the bundle verifier against the immutable generation. Copy its inner snapshot directory into the new guest's configured snapshot directory under the same snapshot ID. Copy the generation's `assets/` contents into the new guest's configured data directory and verify the asset manifest against those bytes. Then use the documented `just private-restore-snapshot SNAPSHOT_ID` operation on the clean guest. This stops the recovery Compose services before database replacement, runs SQLite integrity and foreign-key checks, reapplies the scoped listener firewall, and starts the services only after those checks pass. Restore the private environment and secrets through the operator's secure recovery process; no production relay token or credential belongs in the repository.

For a non-destructive rehearsal while production stays online, use a temporary isolated container or equivalent separate Compose project, separate database/data/snapshot directories, and no production relay credentials. Restore a verified generation into those directories and check API health, SQLite integrity, foreign keys, durable receipts, and asset checksums before deleting the temporary environment. The recovery rehearsal below measured 70 seconds from start to isolated API health; this is not a clean-guest rebuild measurement. Treat one hour as an estimated RTO for guest loss when the Hyper-V host and Cortana management route remain available, based on that rehearsal and the documented restore steps. RTO after Cortana loss is not measured or guaranteed. The daily schedule gives an expected RPO near 24 hours plus transfer delay; if a job fails or is missed, the RPO can exceed the target.

## Loss of the production guest or Cortana

If the production guest is lost while the Hyper-V host and Cortana remain available, provision a clean Ubuntu guest using the reviewed release's private deployment procedure. Keep the existing `mise-prod` VM name when possible so the persistent relay can discover its new Default Switch address through Hyper-V KVP. Recreate only host-local private configuration and secrets through the operator's secure process, then copy and verify a published generation from Malcolm's RAID, restore its snapshot and assets, and validate API health before resuming use. The restore procedure uses separate guest paths and does not require changing Malcolm's backup sources.

If Cortana is lost, the documented relay helper cannot run there. Reconstruct the helper on a replacement Windows management host with Hyper-V access, or restore Cortana from its own host recovery process, using the owner's existing administrator identity and pinned guest host key from secure storage. The helper source in this runbook contains no credentials and discovers the guest IP at connection time. Do not relax host-key checking. If both Cortana and the guest are lost, first restore a trusted Hyper-V management host and the guest, then use the same RAID snapshot restore procedure. This route is documented but has not been rehearsed end to end; Cortana-loss RTO and site-wide recovery remain unverified.

## Live MISE-47 checkpoint, 2026-12-24

The durable `mise-prod` SSH alias was verified through the existing Cortana Windows TCP relay after the guest's Default Switch address changed. The proxy discovers the guest IPv4 address from Hyper-V KVP for each connection, and the stable ED25519 pin matches the VM-console fingerprint above.

The guarded manual deployment installed main revision `f1f04faf165ea987e3aef0dca0eae826eae8296e`. It preserved schema version 3, created snapshot `snapshot-20261224T050538641016Z-7e80e6bb895c` before activation, and that snapshot passed verification. The deployment status check reports API health `ok` and importer state `ok`.

A cron-triggered production sender run at `2026-12-24T05:35:02Z` created and verified bundle `snapshot-20261224T053502236581Z-450b868623af`. Malcolm's five-minute receiver cron published it at `2026-12-23T21:40` local; receiver-side bundle verification passed. The generation and database are root-owned and read-only. Its asset inventory is empty. The earlier manual bundle `snapshot-20261224T051328775120Z-db385f5bd94a` also remains verified. No live database or WAL files were copied.

The guest has a daily 03:00 UTC sender cron and Malcolm has a five-minute receiver cron. The cron-triggered sender run and receiver publication succeeded. Malcolm's rsnapshot configuration includes the immutable generations source; `configtest` passed, the dry run includes the path under the daily tree, and no active exclusion matches it. The owner accepts the existing rsnapshot infrastructure's historical successful backups. Confirmation that a full scheduled cycle copied this specific Mise generation is deferred as an operational check; no additional full cycle is required for this issue.

The actual transferred production generation was independently bundle-verified and its database passed SQLite integrity and foreign-key checks. It contains one recipe and an empty asset inventory. At `2026-12-24T05:59:21Z`, an isolated recovery container on the production guest copied that immutable generation from Malcolm's `/backups` RAID, restored the SQLite snapshot into separate temporary database/data directories, and passed snapshot verification. The same release image started as a network-isolated API container and returned health `200` at `06:00:31Z`. Production API and importer remained running. The measured snapshot age at recovery start was 24 minutes 19 seconds. Measured container restore-to-health time was 70 seconds; this does not measure a fresh Hyper-V guest bootstrap.

Synthetic asset-bearing bundle `snapshot-20261224T060139825878Z-dd688a908319` was sent through the existing restricted key, moved into a separate temporary receiver validation root on the RAID, published by the real receiver module, and verified. Its isolated restore passed SQLite integrity and foreign-key checks, recovered one synthetic durable receipt and event, and matched the asset SHA-256. The test generation and all temporary restore paths were removed; production incoming and generation directories were unchanged. The actual production generation separately verified one recipe but contained no asset bytes, so production asset recovery remains unproven; the synthetic bundle validates the asset-bearing transfer and restore path.

The cron jobs write protected logs and send sanitized local syslog failures. No external delivery mechanism exists on either host; the owner accepted this limitation, so failure delivery to Paul is not claimed. Local failure evidence must be checked during routine operations. The separate RAID protects against guest loss but not loss of the shared home location.
