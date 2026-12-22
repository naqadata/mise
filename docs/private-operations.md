# Private deployment operations

The operator runs these commands from a checked-out reviewed release. A trusted, absolute `MISE_CONFIG_FILE` outside the checkout supplies shell assignments for the variables in `compose.private.yaml`, `compose.importer.yaml` and `scripts/check-private-config.py`. Restrict this file to the operator; it is sourced as shell code. Store credentials only in separate restricted secret files. Configuration paths must be existing, absolute, non-overlapping paths, with an HTTPS relay origin and a specific private listener address. Configure exact host and HTTPS origin allowlists. Do not commit the host-local file, private keys, CA state, credentials or actual deployment values.

## Initial provisioning

1. Prepare dedicated host-local parent directories and a trusted configuration file. As root, run `sh scripts/private-deploy.sh init` with `MISE_CONFIG_FILE` set (or `just private-init` when Just is installed); it creates missing leaf directories and checks existing ownership and permissions without modifying existing directories. Copy `deploy/Caddyfile.example` to a host-local configuration file. Set its path and the remaining required values in the trusted configuration file. Install the platform service token as `siwc` and the independent importer token as `importer-token` in the secret directory, readable by the importer without group/other write permission.
2. Provision a separate owner-private Site and inject its site-scoped owner principal and importer token through the platform's runtime secret facility. Verify the principal comes from an authenticated owner request to that exact Site. Verify platform boundary enforcement, spoofing resistance, custom header forwarding, machine/owner separation and missing credential rejection before sending recipes. Stop if any control cannot be verified. Do not reuse the disposable research Site.
3. Build and review the API image on the host and set its explicit local image reference. Build `deploy/Caddy.Dockerfile` with `CADDY_BASE` set to a reviewed Caddy image; set the resulting image as the proxy image. This copy removes the base image's low-port file capability so the proxy can run with all capabilities dropped. Install its private CA root on each intended client through that client's trust settings. Check the actual desktop browser and Android app trust behavior; Android apps may not trust user-installed CAs. Protect and back up the CA private key and state.
4. Export `MISE_CONFIG_FILE` and run `just private-check`. Configure `MISE_TRUSTED_CIDR` and `MISE_LAN_INTERFACE` in the host-local file. Before publishing the port, run `scripts/private-firewall.sh` as root with that configuration; it idempotently inserts forwarding drops scoped to the selected original listener for traffic outside the approved IPv4 network or interface. Install a host-local oneshot systemd unit ordered after and bound to Docker to reapply it after Docker starts; ensure the firewall rule is installed before starting the proxy and after Docker restarts. Confirm IPv6 has no published listener. Then run `just private-update` and `just private-status`. Confirm the API has no published port, only the chosen private HTTPS listener is reachable, no database port exists, and IPv4 and IPv6 access match the approved boundary. Verify host and origin validation and the importer's outbound access. Do not rely solely on UFW input rules for Docker-published ports.
5. Schedule `just private-snapshot` before the existing backup job. Configure host-local rsnapshot filtering to exclude the live database directory and sidecars while including snapshots and assets. Confirm actual filter behavior with a dry run and restore drill. Snapshot files include asset inventory, not asset bytes. Send failures to the host's operator alerting and check the snapshot status regularly: a failed snapshot does not stop the existing backup job, which could otherwise copy an old snapshot. Preserve existing schedules and retention for other data.

The firewall service is host-local. Replace the placeholders with absolute paths and install it under the systemd unit directory; verify the unit with `systemd-analyze verify`, then enable it and confirm the two rules before starting the proxy. The `PartOf` and `WantedBy` relationships reapply the rules when Docker restarts; verify this behavior on the target host. Do not edit unrelated Docker forwarding rules.

```ini
[Unit]
Description=Private Mise Docker forwarding restrictions
Requires=docker.service
After=docker.service
PartOf=docker.service
Before=multi-user.target

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=MISE_CONFIG_FILE=<absolute-host-local-config>
ExecStart=/bin/sh <absolute-release-path>/scripts/private-firewall.sh

[Install]
WantedBy=docker.service
```

For rsnapshot, use its per-backup-point `+rsync_long_args` option to add an anchored exclusion for the live database directory under the existing application-data backup source; leave the snapshots and asset directories included. Validate the exact command with `rsnapshot configtest`, `rsnapshot -t` and an rsync dry run. Schedule the snapshot as a dedicated host-local cron entry with `MISE_CONFIG_FILE` and `sh <absolute-release-path>/scripts/private-deploy.sh snapshot`, ahead of the existing backup. A failure must be visible in protected operator logs and alerting. Never put host-specific paths in tracked configuration.

## Routine update and recovery

For an update, obtain the reviewed release, build and tag its local image, update the host-local image reference, run `just private-check`, then `just private-update` and `just private-status`. Check health and importer status. Keep the previous image tag and release available for rollback; restore its reference and run the same update command. A schema migration may not be reversible: confirm compatibility or restore a verified snapshot with the API and importer stopped.

Run `just private-snapshot` to create a consistent snapshot and `just private-verify-snapshot SNAPSHOT_ID` to verify it. For restore, stop the API and importer, verify the selected backup, and use the existing backup CLI's `restore --confirm-stopped` procedure from a one-off container with the same configuration. The CLI writes a status file in its configured snapshot directory: when recovering from read-only backup media, first copy the selected snapshot to a writable isolated staging directory and point the CLI there. A read-only mount caused a restore drill to report failure when it attempted that status write. Follow [backup and restore](backup-restore.md); do not replace a live SQLite database. Verify recipes, assets, receipt ledger and importer behavior before resuming.

To recover on a clean host, install Docker Compose and the checked-out reviewed release, restore the private configuration and secrets through the operator's secure process, recreate the isolated paths, restore proxy CA state and the database and assets from verified backups, and repeat the initial validation. Reinstall client CA trust if the CA changes. A backup on the same host is not a copy protected from complete host loss. Measure recovery time and data age during the drill rather than assuming the target is met.

## Machine credential rotation

Pause the importer, generate a new independent application token and set it as the Site runtime secret. Redeploy the unchanged relay so the setting takes effect; verify that the old application token is rejected and the new token succeeds with the current platform credential. Atomically replace the host-local importer token file with the new restricted file. Rotate the platform service credential using the Site's supported control, then redeploy the unchanged relay; the verified initial rotation did not take effect at the boundary until redeployment. Confirm the old platform credential is rejected and the new one succeeds, atomically replace the host-local service credential, and restart the importer. Verify a successful sync without printing credentials. If any transition fails, keep the importer paused and reconcile the Site's actual state before retrying; do not silently fall back to an old credential.

## Owner identity bootstrap

When the platform does not otherwise expose the Site-scoped owner principal, and the owner has approved a temporary bootstrap, publish a separate temporary Worker version on that same confirmed owner-private Site. Its sole route accepts GET and returns only `oai-authenticated-user-id` as JSON, or HTTP 403 when the header is absent; all other requests return 404. It must not bind a database, read machine credentials or include recipe operations. Send no recipe content to this version. Verify an anonymous request is rejected and a service-token request, including one with a spoofed identity header, cannot obtain an identity. Open the route in the owner's normal signed-in browser session and record the returned ID privately in the Site's runtime settings; never substitute the management account ID. Replace the temporary version immediately with the production relay, verify the route is absent, and keep owner submission disabled until live security checks pass. Preserve sanitized results without recording the identifier.

The initial approved bootstrap was verified in a normal signed-in owner session. Anonymous and anonymous spoof attempts returned 401; service-token requests with and without a spoofed identity returned 403. The replacement relay returned 404 for the bootstrap route to a machine-authenticated request. Owner operations were briefly enabled before the production authorization checks had passed; they were disabled immediately, and were enabled again only for the later authorized synthetic acceptance window. No recipe content was submitted during the premature window. Keep owner operations disabled outside controlled synthetic acceptance until the production authorization, D1 and spoofing checks pass.

## Client and acceptance status

On the owner's Mac, Safari accepted the trusted private CA and loaded the service over verified TLS. Chrome initially could not resolve the unqualified LAN hostname while using a public Secure DNS provider; changing Chrome's DNS mode to the operating-system default resolved the hostname and made the service load. This confirms the owner's current Chrome setup, not resolution through every DNS provider. Do not instruct clients to bypass certificate warnings or edit hosts files. Android CA trust and end-to-end acceptance remain outstanding and require physical-device interaction.

The owner-private plugin carries the workflow in `plugin/EXTRACTION_INSTRUCTIONS.md`. When updating a Site-backed plugin, use its existing private account release and preserve the App binding, audience and presentation. A source read-back confirmed the MISE-28 skill is present in the existing plugin release; the owner still needs to connect it in ChatGPT before the live synthetic preview, cancellation, submission and receipt checks can run.
