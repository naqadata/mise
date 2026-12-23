# Automated private deployment

Run deployment commands from a clean Mise checkout on Dax. Pass the SSH host
alias directly or set `MISE_DEPLOY_HOST` in the local shell. The host must
already be configured in SSH, and the existing personal Git remote is used.
The remote keeps its host-local `/opt/mise/private.env`, secrets, SQLite database, recipe assets
and snapshots outside every release archive.

## Commands

- `just deploy HOST` fetches `origin/main` and deploys its resolved commit.
- `just deploy HOST VERSION` selects a reviewed Git tag, branch or commit.
- Set `MISE_DEPLOY_HOST` and run `just deploy` to use a default host.
- `just deploy-status HOST` reports the managed revision, previous revision, running
  image, API health and importer status from the host.
- `just deploy-rollback HOST` restores the previous immutable image if the
  current database schema remains compatible.

Deploy is explicit. GitHub credentials and registry access are not installed on
the host. Local changes, untracked files, credentials and ignored local data are
never included: the client packages the resolved commit with `git archive`.
The archive contains only the Docker build inputs, Compose files and private
operator scripts needed for this release.

## Host setup and release layout

The client requires the personal `naqadata/mise` origin, clean Git status,
working SSH access and the existing operator privileges needed to write under
`/opt/mise` and use Docker. This workflow adds no sudo rule. If
those privileges or SSH host verification are unavailable, deployment stops
before changing the installation.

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
it. If update or health validation fails, inspect `just deploy-status` and
container logs before retrying. Do not interrupt rsnapshot or unrelated host
services while diagnosing a deployment.

Status and rollback become available after the first managed release establishes
the `/opt/mise/current` link and deployment state file.
