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
   Dockerfiles, Compose definitions and host operators. It is a staging
   primitive, not an execution sandbox. A caller must create a private empty
   staging directory, discard it on any error, and prevent concurrent writers.
3. Use a root-owned build recipe and root-owned deployment configuration,
   independent of the release archive. The build must execute untrusted
   dependency scripts and application code without access to host files,
   unrelated host services, privileged mounts, host namespaces or Docker
   control. Runtime must use similarly fixed constraints, exposing only
   intended Mise resources and the minimum network access needed by the API
   and relay importer. The concrete mechanism and proof of those properties
   remain unresolved; do not install or enable this design until demonstrated.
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
