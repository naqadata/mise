# Public repository exposure audit

This is a redacted research reference for MISE-94, not approval to publish. The detailed findings and remediation inventory are private to the owner. The repository remains private and the application remains LAN-only.

## Audit snapshot

On 2026-12-29, the audit inspected main at `ec06192a7e6a3ab41705d51f7355e75403c19a5d` and a clean mirror of six advertised branch heads and 75 pull-request head refs. No tags were advertised. The mirror contained 203 reachable commits: 175 non-merge commits with file changes, one empty non-merge commit, and 27 merge commits. Gitleaks 8.30.1 scanned the non-merge diffs and a separate stream of merge diffs and found no candidate secrets; targeted searches examined all 203 commit trees, including deleted paths. A negative scan does not prove that a repository is safe to publish.

GitHub inspection covered 75 PR diffs and review endpoints, PR descriptions and comments, repository metadata, releases, Actions artifacts and cache metadata, and targeted scanning of 294 accessible workflow-run log archives. The repository listed no releases or artifacts and four caches. The audit identified personal infrastructure references in current files, history and PR material. Log address matches require contextual review; the cache contents, unadvertised server objects, forks and other clones were not inspected. Branch protection could not be read under the current plan. Repository settings and fork policies must be verified for the eventual public configuration.

The owner-private inventory records locations, categories, responsibilities and further limitations without copying endpoints, credentials or personal data into this reference. Research excerpts and asset provenance require a rights decision; the existing mobile component license is not a project-wide license.

## Remediation approach

Externalize personal configuration and preserve the current private signing, relay, backup and LAN deployment boundaries. Move validation to hosted runners and remove the CI-to-home deployment path before considering public visibility. The owner should review and sanitize PR metadata, retained logs and caches as appropriate. Current-file changes do not remove historical commits, PR refs, provider caches, forks or other clones.

Given the distribution of references across history and PR metadata, compare a clean public repository created from a reviewed sanitized snapshot with an explicitly approved history-cleanup plan. Either approach requires a private backup, a plan for attribution and existing clones, GitHub Support consultation where retained refs or caches cannot be controlled, and independent rescanning of the resulting content and metadata. A suspected credential requires separate owner-directed revocation or rotation; deletion alone is insufficient.

No force push, deletion, visibility change, deployment or credential rotation is authorized by this audit. Owner approval of the private findings and remediation strategy is required before the Jira issue is marked Done; the final publication decision remains separate.
