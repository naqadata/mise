# Automated private deployment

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
`/opt/mise` and use Docker. The GitHub runner uses the dedicated `mise-deploy`
guest account. Its `authorized_keys` entry uses OpenSSH's `restrict` option,
which disables forwarding and interactive terminal access. The account has a
guest-local sudoers entry allowing `/bin/sh` as root, which is root-equivalent
inside the deployment guest; the accepted MISE-50 risk is limited to this guest and does
not grant access to the management host, the backup host or other guests. Keep the existing
operator account and key intact. If deployment SSH or strict host-key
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

## GitHub Actions deployment

`.github/workflows/ci.yaml` runs quality and guest-listener regression checks
on pull requests. `.github/workflows/deploy.yaml` starts on pushes to `main`
or manual dispatch. It verifies trusted successful pull request CI for the
merged change and the current main revision before preparing credentials.

Manual dispatch is available from the Deploy workflow on `main`. Supply a full
commit SHA; Deploy verifies successful trusted pull request CI for the merged change and confirms it remains the current `main` tip. It does not
rerun CI. Automatic and manual deployment runs share one non-cancelling
concurrency group. The guest deployment lock also protects the management workstation's manual deploy,
rollback and address-refresh operations.

The job requires repository variables `MISE_47_RECOVERY_ACCEPTED=true` and
`MISE_AUTO_DEPLOY_ENABLED=true`, in addition to
`MISE_SELF_HOSTED_ENABLED=true`. The owner accepted the proportionate MISE-47
recovery evidence and approved enabling automatic deployment on 2026-12-24.
Setting `MISE_AUTO_DEPLOY_ENABLED=false` disables newly evaluated workflow jobs
without changing the running release.

Use the GitHub `production` Environment for the SSH variables and key. This
private repository's current GitHub plan rejects branch-protection settings,
so the Environment has no branch policy. The workflow enforces its own branch
boundary: automatic runs must originate from a successful push CI run on
`main` in this repository, and manual dispatch must run from `main`; both paths
also verify that the exact successful CI SHA is still the current `main` tip.
The Environment has no reviewer requirement because owner-approved main-branch
deployments are intended to run unattended. Define these environment variables:

| Variable | Value |
| --- | --- |
| `MISE_DEPLOY_HOST` | The operator-configured guest hostname or SSH endpoint, reachable only from the trusted runner. |
| `MISE_DEPLOY_USER` | Dedicated `mise-deploy` guest account. Its restricted SSH key has no forwarding or TTY; its `/bin/sh` sudo rule is root-equivalent only inside the deployment guest. |
| `MISE_DEPLOY_PORT` | SSH port at that endpoint; defaults to `22`. |
| `MISE_DEPLOY_HOST_KEY` | Pinned host public key as `algorithm base64-key`, for example `ssh-ed25519 AAAA…`; obtain it from the guest console and verify the fingerprint. |

Store the dedicated private identity as Environment secret
`MISE_DEPLOY_SSH_KEY`. Do not reuse the operator workstation key. The job writes the
key, strict `known_hosts` entry and SSH config under the runner's temporary
directory with restrictive permissions. It disables agent forwarding and
rejects unknown or changed host keys. No key or production host configuration
is checked into the repository. Verify the route works from `mise-runner` and
remains LAN-only before setting the feature switch.

### Rotation, disablement and recovery

For rotation, install a new public key for the dedicated account while the
current key still works, verify the guest console fingerprint, replace
`MISE_DEPLOY_SSH_KEY` and `MISE_DEPLOY_HOST_KEY` together, then make a controlled
deployment and confirm its revision and health. Remove the old authorized key
from the guest after the new key succeeds. If host address or SSH port changes,
update the corresponding environment variable and verify the route from
`mise-runner` before enabling automation again.

To stop new automatic deployments, set `MISE_AUTO_DEPLOY_ENABLED=false` and
cancel any deployment job already waiting in the GitHub Actions queue. An
active deployment is allowed to finish because the deployment lock and
non-cancelling concurrency protect its health check and rollback path. For an
incident, leave automation disabled, inspect the failed GitHub Actions job and
run `just prod-status cookbook-host` from the management workstation. Use `just prod-rollback cookbook-host`
for a compatible prior image. The guarded release operator preserves snapshots
and refuses an incompatible schema rollback; for incompatible database changes,
use the verified snapshot procedure in [backup and restore](backup-restore.md).
After the cause is corrected, verify the running SHA, API health and importer
status from the management workstation before re-enabling the workflow.

Manual workstation commands remain available and do not depend on GitHub deployment
secrets:

```sh
just prod-deploy cookbook-host REVIEWED_COMMIT_SHA
just prod-status cookbook-host
just prod-rollback cookbook-host
```

## Production command names

Use `just prod-deploy [HOST] [VERSION]`, `just prod-status [HOST]`, and `just prod-rollback [HOST]` for production operations. The existing `deploy`, `deploy-status`, and `deploy-rollback` commands remain compatible and retain their defaults and safeguards. These commands are separate from Android APK deployment.
