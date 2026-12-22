# Private deployment and acceptance plan

This plan is portable. Keep host inventory, production paths, network values, certificates, credentials and actual backup configuration in a private operational record outside the repository. Supply all deployment values through host-local configuration; never commit them. This is a review proposal; live changes and production Site provisioning require explicit owner approval.

## Findings and recommended topology

Read-only discovery found the LAN router offers DHCP reservations tied to a device MAC address and an optional hostname, but did not establish an independent application DNS record. The existing host name resolves on the inspected desktop. Client DNS behavior, including Android private DNS, remains to be verified. A separate application hostname is conditional on verified router support; do not change the router's global domain or existing reservation to simulate an alias.

The host's existing public proxy binds HTTP and HTTPS on wildcard IPv4 and IPv6 addresses. A separate private address on standard HTTPS would require resolving that listener conflict and providing a distinct address and DNS; it adds operational complexity. A separate application name on a dedicated port still needs DNS. Recommend the existing host name with a dedicated, unoccupied HTTPS port, bound to the selected private LAN address, with an independent TLS proxy and no public proxy route. Confirm firewall behavior, including Docker's published-port rules, and verify IPv4 and IPv6 reachability from allowed and denied networks before use. A hostname and port do not provide authentication; access depends on the approved trusted LAN boundary.

Caddy's internal CA is a candidate for the separate TLS proxy. Its CA root must be installed and trusted on each desktop and Android client, and the actual browser and app must be tested: Android apps may not trust user-installed CAs by default. Protect and back up the CA private key outside the repository. An alternative trusted certificate may be selected if client trust cannot be established. See [Caddy local HTTPS](https://caddyserver.com/docs/running) and [Android network security configuration](https://developer.android.com/privacy-and-security/security-config).

## Storage and backup

Owner selected direct Compose on the host, separate host-local deployment and restricted secret roots, SSD application/database/asset/snapshot storage, and the existing same-host backup array. The existing rsnapshot configuration includes the application-data parent, with daily, weekly and monthly rotations. Its source currently includes the prospective live database tree: design a narrowly scoped host-local exclusion for the live SQLite database and sidecars while retaining assets and verified staged snapshots; verify effective rsync filters and other backup sources before applying it. Schedule the SQLite online backup and verification before the daily rsnapshot job, fail and alert on snapshot failure, and ensure the staging location is readable by the existing backup job. Do not rely on rsnapshot copying a live SQLite database. Database snapshots contain an asset inventory, not asset bytes; include assets separately and verify restore consistency.

Read-only inspection found the application and backup mounts have substantial free space and existing restrictive backup-root permissions; confirm capacity and ownership immediately before deployment. The backup array is on the same host, so complete host loss, theft, fire or corruption affecting both locations can destroy both copies. The accepted target is 24-hour RPO and one-hour RTO, contingent on successful end-to-end restore testing; the same-host backup alone does not protect against complete host loss. Record any accepted residual risk and separately decide whether to add an independent copy.

## Portability and approval

Provide environment-independent templates with illustrative placeholders and explicit validation for required production configuration. Keep production settings, rsnapshot integration, TLS state and secrets outside source control. Verify a second host can configure all required values without modifying tracked files. Existing local Compose defaults are development conveniences and do not by themselves enforce production configuration isolation. Production deployment automation and a dedicated runner are deferred.

The consolidated approval must cover: host-local directories, ownership and image; separate LAN TLS listener, certificate trust installation, any firewall/egress changes and chosen port; snapshot scheduling and narrowly scoped rsnapshot filtering; production owner-private Site, SIWC and independent importer credentials; and deployment plus the listed verification and rollback steps. No router, proxy, firewall, host, schedule or running service changes are authorized by discovery. Do not delete the disposable research Site without separate permission.

A Site with storage has an estimated base of 25 hosting credits per month plus request and storage usage, shared against the account allowance; actual charge depends on plan, usage and current billing terms. Local infrastructure adds storage and electricity usage. Verify actual costs before provisioning. [Sites usage and cost](https://learn.chatgpt.com/docs/sites/usage-and-cost).

## Verification and evidence

| Area | Evidence | Status |
| --- | --- | --- |
| Compose boundaries | Local development, production and importer configuration checks | Passed configuration checks; not deployment evidence |
| Network and DNS | Read-only host listener, Docker and router interface inspection | Existing host name resolved on one desktop; custom application alias and all client paths unverified |
| Storage and schedule | Mount and rsnapshot configuration inspected; scoped exclusion and snapshot schedule installed | Dry run passed; scheduled execution and monitoring not yet validated |
| Site boundary | Owner-private Site provisioned; identity bootstrap and machine credential separation tested | Owner MCP behavior and D1 queue durability remain unverified; fail closed on any failed check |
| Portability | Host-local settings and operator commands implemented and used | Clean-host recovery and independent operator execution remain unverified |
| Desktop and Android | Real plugin and manual fallback flows | Not yet validated |
| Recovery | Empty snapshot restored from a copy on the backup volume with importer paused | Scheduled backup, populated restore, clean-host recovery and RPO/RTO remain unverified |

After approval, prepare and validate host-local configuration, then verify LAN-only listeners, Host/Origin, TLS trust, redacted logs and outbound connectivity. Exercise synthetic preview, revision, cancellation, approval, queue/import, duplicate review, failure and retry on desktop and Android, plus manual fallback. Test credential rotation, capacity and purge without dropping pending recipes. Preserve sanitized evidence, document rollback, and keep the issue open until live acceptance and owner review. A mocked test or previous proof does not establish platform enforcement.

## Deployment evidence so far

The private API, importer and separate TLS proxy are running. A LAN command-line client verified the certificate using the exported private CA and received HTTP 200 for health; invalid Host returned 421 and invalid Origin returned 403. A separate Docker bridge probe timed out, and host socket inspection showed only the selected IPv4 HTTPS listener and no published database port. This does not establish external Internet reachability or desktop/Android CA trust. The importer reported a successful empty-queue sync.

Both machine credentials were rotated: old credentials were rejected and replacements accepted after Site redeployment; the importer then synced successfully. A consistent database snapshot passed verification, and a copy placed on the backup volume restored into isolated writable staging with the importer paused; SQLite integrity and foreign-key checks passed. That drill used the initial empty database and an explicit backup copy, not a completed scheduled rsnapshot cycle or a clean-host recovery. The backup volume is on the same host. The rsnapshot configuration check and dry run showed the scoped live-database exclusion and inclusion of snapshots and assets; actual scheduled execution and alert delivery remain unverified.

During initial replacement of the approved temporary identity bootstrap, owner operations were briefly enabled before the full live checks had passed. No recipe submission was made. Owner operations were then disabled by a runtime configuration change and redeployment; they were subsequently enabled for controlled synthetic acceptance after the initial private boundary and machine separation checks. The bootstrap route was absent from the restored production source and bundle, and returned 404 to a machine-authenticated request. Complete the remaining owner, D1 and device checks before treating the integration as accepted.
