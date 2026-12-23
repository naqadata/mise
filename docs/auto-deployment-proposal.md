# Automated deployment proposal (not enabled)

This is an incomplete proposal for MISE-50. It does not install an SSH key,
modify Malcolm, add a deployment workflow, or enable automatic deployment.
The existing Dax deployment and rollback commands remain the operational path.

## Trust and control boundaries

The owner accepts the Mise CI runner's shared-VM risk: CI jobs have
root-equivalent Docker access and can retain processes or read deployment
credentials. Workflow conditions and GitHub secrets do not contain a
compromised Mise job. The deployment key must instead grant access only to a
restricted interface on Malcolm, with no interactive shell, forwarding, Docker
socket or general-purpose sudo. Existing `paulwitt` SSH configuration and
privileges must remain unchanged; configure any restrictions only on the new
identity or key.

The current deployment client cannot safely be exposed to that identity. It
uploads an operator script and a release archive, invokes a root shell, builds
the uploaded Dockerfile, and executes uploaded Compose definitions. A forced
command wrapping those operations would not confine a compromised CI job.
Likewise, simply validating an archive's paths cannot make its source code,
dependency scripts, build steps or resulting application trustworthy.

## Proposed pieces for review

1. Use a dedicated key with a pinned Malcolm host key and an account-specific
   forced command. The command parser must accept only a small documented
   protocol with bounded input and no caller-supplied command lines. Install
   its helper and deployment policy as root-owned, non-writable files; do not
   give the account direct access to the Docker socket or broad sudo.
2. Treat every byte received from the runner as untrusted. The proposed
   `scripts/deploy_archive.py` admits only bounded regular application source
   files and rejects links, devices, traversal, duplicate paths and transferred
   Dockerfiles, Compose definitions and host operators. It counts the actual
   bytes copied as well as checking header sizes. It is a staging
   primitive, not an execution sandbox. A caller must create a private empty
   staging directory, discard it on any error, and prevent concurrent writers.
   The extractor does not itself bound the archive input stream, tar metadata,
   decompression CPU or staging filesystem quota; the entry point must enforce
   those separate limits before using it.
3. Use the fixed build and runtime design below. It has not yet been
   implemented or validated on Malcolm and is not approved for installation.
4. Reuse the existing snapshot, host lock, health/importer checks, compatible
   rollback and release retention semantics only after adapting them to run
   exclusively from trusted, root-owned operators and configuration. A failed
   deployment must not restore a database automatically. Preserve the Dax
   fallback and the existing host lock across both deployment paths.
5. Require a successful push CI run of the exact current `main` SHA and a
   merged pull request for that SHA. The proposed `deploy_eligibility.py`
   performs this point-in-time preflight using GitHub's API. A merged pull
   request is not proof of a formal GitHub approval; human review remains an
   owner process. The preflight must be repeated at activation under a shared
   deployment lock, with a design that prevents stale queued runs and handles
   changes to main during the deployment. The helper is not an authorization
   boundary against a compromised runner.

## Concrete containment design for review

**Entry point.** Add a new account with its own key-specific `restrict` and
forced command; leave `paulwitt`, global SSH configuration and existing keys
untouched. The forced command invokes a single root-owned helper via a narrow
sudo rule for that exact executable and no caller-controlled arguments. The
helper ignores caller environment and accepts no SSH shell command; its stdin
uses an explicit, fixed protocol: a bounded archive stream and a full lowercase SHA, or a
read-only status request. Reject everything else, including shell commands,
SCP and forwarding. The identity has no interactive shell, Docker group or socket access,
and cannot write the helper, policy, staging parents or trusted templates.
The privileged helper owns its working directories and enforces limits before
disk writes; it never executes received scripts or accepts file paths, Docker
options, images, mounts or Compose configuration from the client. Build,
activation and Dax operations share the existing host-side lock. A separate
trusted operator retains rollback; no remote automatic database restore.

**Offline build.** The helper stages an allowlisted source archive and bounded
dependency bundle into a new private directory and builds with a root-owned,
versioned Dockerfile and root-owned build context assembly. No uploaded
Dockerfile, `.dockerignore`, Compose file or operator is used. The trusted
Dockerfile uses locally preloaded base images pinned by digest, a prebuilt
SQLite runtime, and offline dependency installs (`pip --no-index` and
`pnpm --offline`). A controlled owner process supplies or refreshes those
base images; a CI-provided wheelhouse and pnpm store are untrusted build data,
not a source of privileged host commands. The helper invokes BuildKit with
network disabled for every build step, no secret or SSH mounts, no host
network, devices, privileged entitlements or Docker socket, and finite
CPU, memory, process, disk and time limits. It verifies the fixed bases exist
locally before starting and fails closed if offline inputs are absent. Build
output is a local immutable Mise image; never accept an uploaded image or
invoke `docker load`. BuildKit and its cache must be configured and tested so
that an attacker-controlled build cannot write host paths or reach LAN, host,
DNS or Internet; `RUN --network=none` alone is not proof of daemon isolation.
The existing Dockerfile downloads dependencies and SQLite online, so it cannot
be reused as-is. Cache sizing, offline package format and BuildKit's actual
resource controls must be implemented and tested before enablement.

**Runtime.** A root-owned, fixed Compose configuration, rather than the
archive, starts the API and importer from the built image with fixed entrypoint
and command, non-root UID/GID, read-only root filesystem, bounded tmpfs,
all capabilities dropped, `no-new-privileges`, Docker's default seccomp and
AppArmor, and CPU, memory, PID and logging limits. No privileged flag,
devices, Docker socket, host namespaces, additional capabilities, arbitrary
mounts, writable host paths or secrets outside Mise are permitted. Bind only
the explicit existing Mise DB, assets and backup directories and the two
importer secret files needed by that service. These resources, including relay
credentials, can be compromised by malicious Mise code; that is within the
owner-accepted Mise risk. Maintain the existing LAN-only published API and
firewall-before-publication checks through a trusted fixed ingress proxy.

Use separate Docker `internal` bridges for API ingress and importer egress.
A fixed trusted ingress proxy is the only path from the existing LAN listener
to the API. A fixed trusted egress proxy is the importer's only path to the
outside: accept CONNECT solely for the configured relay hostname and port 443,
resolve using trusted DNS, reject loopback, link-local, private, host, and
other non-global addresses on every connection, and fail closed. The importer
must explicitly use this proxy: its current `ProxyHandler({})` disables proxy
configuration. The egress proxy has no Mise secrets or host mounts. A separate,
Mise-scoped root-owned nftables policy must block bridge-to-host input and
forwarding except those explicit paths for IPv4 and IPv6, including Docker
bridge gateway, DNS, metadata and other local services. It must default-deny
before starting either container, survive restarts, and leave unrelated
services' rules unchanged. A proxy allowlisting a hostname is not a general
egress isolation proof: validate TLS destination handling, DNS rebinding,
redirects and shared-IP behavior. If this cannot be enforced without breaking
relay access or unrelated services, fail closed and keep Dax deployment.

Containers and BuildKit share Malcolm's kernel and Docker daemon: this design
does not promise protection against kernel, Docker, BuildKit or trusted-proxy
vulnerabilities, resource exhaustion outside configured limits, or a malicious
administrator. Compromise of the Mise application and its permitted data is
accepted; access to unrelated host resources is not. The Docker controls above
are a proposed boundary that must be demonstrated, not an existing guarantee.

**Read-only facts gathered.** Malcolm reports Docker 29.1.3, overlayfs,
cgroup v2, AppArmor and Docker's built-in seccomp; `nft` is installed. This
does not verify that the proposed network, builder or resource controls work.
No daemon, network, firewall, SSH or account settings were changed.

## Merge strategy and CI eligibility

On 2026-12-23, the first-parent main history contained 20 merged PRs, all
two-parent merge commits; the latest was PR #20 at `a7d0c8d`. GitHub's commit
pull-request endpoint associates that exact SHA with PR #20, and successful
main CI run `51306245910` reports the same SHA. The existing check's exact
`merge_commit_sha` comparison therefore matches the observed workflow and
does not substitute the PR head SHA. GitHub currently permits merge commits,
squash and rebase, however: if the merge method changes, a revision without
the expected association is rejected. Recheck the policy and GitHub's returned
association before enabling other methods. Passing does not prove formal
review, and the current-main test is only a point-in-time observation.

The repository is private and its branch-protection API reports that an
upgrade is required. GitHub documents that private-repository environments,
environment secrets and deployment branch restrictions require an eligible
paid plan. Confirm the actual account features before configuration; do not
represent workflow conditions as branch protection. The intended production
workflow must serialize deployments without cancelling an active operation,
use minimal token permissions, keep credentials out of ordinary jobs and logs,
and remain disabled until owner review and live acceptance.

## Remaining evidence before enabling

- Demonstrate, with safe adversarial tests, that a compromised deployment key
  and malicious source cannot access unrelated host files, services, devices,
  networks or privileges. Verify build and runtime containment separately.
- Test malicious Dockerfiles and Compose definitions in uploads; requests to
  mount `/`, the Docker socket or arbitrary secrets; symlink and tar traversal;
  direct shell, SCP and forwarding; and crafted environment or protocol
  arguments. Confirm that none reaches privileged host execution.
- From both build and runtime test payloads, probe the Docker socket, bridge
  gateway, host listener, local DNS, other LAN services, link-local metadata,
  IPv4 and IPv6. Test trusted relay access, redirect and DNS rebinding cases,
  network-policy persistence and fail-closed startup after restart. Verify
  source and dependency builds are offline and resource ceilings are enforced.
- Verify the existing operator's SSH, SCP, rsync and forwarding before and
  after account-specific installation; do not modify global SSH settings.
- Verify runner-to-Malcolm name resolution, pinned-key connectivity, key
  rotation and cleanup without disrupting other services or rsnapshot.
- Prove successful CI-to-deployment and manual dispatch, stale and concurrent
  requests, failed CI, PR and fork rejection, actionable failures, health and
  importer status, and rollback. Live acceptance follows reviewed merge and
  owner-coordinated initial enablement.

Until these are satisfied, the archive and eligibility modules are not wired
to any production action and must not be used as a deployment authorization
mechanism.
