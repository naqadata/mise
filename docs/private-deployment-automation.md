# Manual private deployment

Run deployment commands from a clean Mise checkout on the management workstation. Pass the SSH host
alias directly or set `MISE_DEPLOY_HOST` in the local shell. The host must
already be configured in SSH, and the configured Git remote is used.
Set `MISE_DEPLOY_REMOTE` in the operator's local shell to the exact trusted
`origin` URL before deploying. The client rejects a missing or mismatched
value before fetching. Keep this operator setting out of tracked files.
The remote keeps its host-local `/opt/mise/private.env`, secrets, SQLite database, recipe assets
and snapshots outside every release archive.

## Commands

- `just prod-deploy HOST` fetches `origin/main` and deploys its resolved commit.
- `just prod-deploy HOST VERSION` selects a reviewed Git tag, branch or commit.
- Set `MISE_DEPLOY_HOST` and run `just prod-deploy` to use a default host.
- `just prod-status HOST` reports the managed revision, previous revision, running
  image, API health and importer status from the host.
- `just prod-rollback HOST` restores the previous immutable image if the
  current database schema remains compatible.

Deploy is explicit. GitHub credentials and registry access are not installed on
the host. Local changes, untracked files, credentials and ignored local data are
never included: the client packages the resolved commit with `git archive`.
The archive contains only the Docker build inputs, Compose files and private
operator scripts needed for this release.

## Host setup and release layout

The client requires an explicitly configured trusted origin, clean Git status,
working SSH access and the guest deployment privileges needed to write under
`/opt/mise` and use Docker. If deployment SSH or strict host-key
verification is unavailable, deployment stops before changing the
installation.

The client transfers a tracked tar archive to a temporary path and installs it
as `/opt/mise/releases/<commit-sha>`. It also installs the committed deployment
operator as a versioned script under `/opt/mise/deploy-tools`; this lets an
already-reviewed application revision be deployed while the new operator is
still under review. Docker builds `mise:<commit-sha>` on the host using its
existing cache. The remote runner reads only
`/opt/mise/private.env`; that file and the separate secrets directory are never
copied into a release. Releases use the existing Compose definitions, private
preflight, and firewall-before-publication update. A lock file prevents
simultaneous deploy or rollback operations.

Before activation the runner creates a consistent SQLite snapshot with the
existing backup command. It then updates the API and importer to the immutable
image, checks `/api/health` and importer status, and records the current and
previous revisions. The current-release symlink changes only after those checks
pass. A failed transfer or image build does not change the running services.
A failed update or health check returns a nonzero status and attempts to restore
the previous image if its schema is compatible.

The runner keeps managed current and previous source trees and images, plus at
most one older release. The first rollback target is the preexisting image tag.
Cleanup only removes release directories with full commit SHA names and their
matching `mise:<sha>` tags. It does not prune Docker globally or touch persistent
data, backups, secrets or other services.

## Rollback and recovery

Rollback checks the current SQLite `user_version` against the previous release's
`SCHEMA_VERSION`. It refuses to start an older application when the database
schema is newer. It never restores a database automatically. For an incompatible
schema change, keep services stopped as needed, follow
[backup and restore](backup-restore.md), select and verify a snapshot from before
the migration, and use the existing `just private-restore-snapshot ID` guarded
operator command. Confirm API health, importer status, recipe count and asset
availability after recovery.

If build fails, the active release remains unchanged. If transfer or staging
fails, remove any leftover `/tmp/mise-release-<sha>.tar` or
`/opt/mise/releases/.incoming-<sha>` after confirming no deployment is using
it. If update or health validation fails, inspect `just prod-status` and
container logs before retrying. Do not interrupt rsnapshot or unrelated host
services while diagnosing a deployment.

Status and rollback become available after the first managed release establishes
the `/opt/mise/current` link and deployment state file.

## Deployment policy

GitHub Actions does not deploy or access the private host. Deploy and sign Android
releases on the owner's workstation with the local commands above and `just apk`.
Keep SSH configuration, signing keys and other operator settings outside Git.

## Production command names

Use `just prod-deploy [HOST] [VERSION]`, `just prod-status [HOST]`, and `just prod-rollback [HOST]` for production operations. The existing `deploy`, `deploy-status`, and `deploy-rollback` commands remain compatible and retain their defaults and safeguards. These commands are separate from Android APK deployment.
