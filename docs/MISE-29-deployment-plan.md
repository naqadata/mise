# Private deployment and acceptance plan

This plan is portable. Keep host inventory, production paths, network values, certificates, credentials and actual backup configuration in private operational records outside the repository. Supply deployment values through host-local configuration; never commit them. Site provisioning, credential creation and scoped production deployment were explicitly approved by the owner. Keep MISE-29 open until live acceptance and owner review.

## Approved M1 topology

Run Mise directly on the existing host with isolated Docker Compose and one application listener bound to an explicitly configured trusted private IPv4 address. The default cookbook transport is HTTP on the trusted LAN. The owner accepts that local cookbook traffic is unencrypted; it is unsuitable for public or untrusted networks. Do not add a public reverse-proxy route, modify the router or existing public Nginx, add a DNS service, or publish the database port. Publish no IPv6 listener. Apply exact Host and HTTP Origin allowlists and Docker forwarding restrictions for the configured trusted CIDR and LAN interface. A LAN hostname or configured LAN IP can be used; no DNS change is required. PWA installation is deferred; ordinary browser access and bookmarks are the M1 mobile path.

Keep the MISE-26 relay boundary unchanged. The Site stays owner-private, all owner MCP operations require the server-verified Site owner principal, and machine credentials authorize importer transport only. The home importer remains outbound-only and uses HTTPS to reach the relay. Keep credential separation, strict validation, atomic queue operations, bounded capacity, redaction, fail-closed behavior and durable local idempotency. Never put relay credentials in the browser.

The separate Caddy HTTPS listener and private CA are not part of the default deployment. Retire the listener and host CA state without touching unrelated proxy services or credentials. The owner must remove the previously installed Mise root CA from client trust stores using its verified fingerprint; never remove unrelated certificates. No certificate automation, custom DNS or PWA work is in scope.

## Storage and backup

Use host-local deployment configuration and restricted secrets, plus a separate SSD application data root for SQLite, recipe assets and staged snapshots. Integrate with the existing same-host rsnapshot RAID while preserving its schedule and retention. Add a narrowly scoped host-local exclusion for the live SQLite database and sidecars; include consistent snapshots and assets. Schedule the SQLite online snapshot before the existing rsnapshot job and make failures visible to the operator. Database snapshots contain an asset inventory, not asset bytes; back up assets separately and validate their restore.

The same-host backup array does not protect against complete host loss, theft, fire or corruption affecting both locations. The accepted target is 24-hour RPO and one-hour RTO, subject to successful recovery validation. Independent off-host backup is deferred.

## Portability and operations

Commit generic templates, scripts, Compose definitions, Just commands and operational documentation. Keep all actual deployment values, production secrets, relay credentials, certificate material and backup destinations outside Git. Validate required host-local configuration before startup and fail clearly when values are missing. Initial provisioning must be idempotent; initial Site provisioning remains a documented manual step. Separate provisioning from routine updates. Document update, rollback, backup restore and clean-host recovery so operators do not need Codex, ChatGPT or conversation-only details. No CI/CD automation or runner infrastructure is in scope.

## Acceptance matrix

| Area | Required evidence | Status |
| --- | --- | --- |
| Private Compose | Single non-root, read-only API, bound private IPv4 listener, no DB port, exact Host and HTTP Origin | Direct HTTP deployed; LAN health returned 200, wrong Host returned 400 and wrong Origin returned 403; no IPv6 listener or old HTTPS port |
| Network | Trusted LAN access succeeds; wrong interface/CIDR rejected; IPv6 has no listener; no public exposure | HTTP listener and firewall service restart verified; importer-bridge probe denied; router port-forward/public route check remains outstanding |
| Site boundary | Owner-private access, authenticated owner identity, spoof rejection, machine/owner separation, missing credentials fail closed | Temporary bootstrap removed; machine rotation passed; live owner MCP authorization checks remain open |
| Queue and durability | Synthetic preview/revise/cancel/submit, receipt and importer status, duplicate review, retry/failure, durable idempotency and restart recovery | Synthetic manual HTTP preview/confirm/readback/delete/replay passed; live owner/plugin and D1 checks remain open |
| Client workflows | Desktop and Android ordinary browser access; synthetic plugin and manual JSON fallback | Manual HTTP fallback passed from CLI; desktop and Android browser acceptance, plugin workflow and manual browser flow remain open |
| Backup and recovery | Scheduled snapshot and rsnapshot copy; populated restore with importer stopped; clean-host recovery; measured RPO/RTO | Receipt-bearing synthetic snapshot restored by the committed operator command; API/importer restarted, SQLite and foreign-key checks passed, importer status returned `ok`. Scheduled rsnapshot, asset restore, clean-host drill and measured RPO/RTO remain open |
| Portability | New host configures and operates from tracked templates without tracked-file edits or conversation-only values | Portable templates and operator commands committed; clean-host execution remains open |
| Rotation and redaction | Rotate both machine credentials; verify old credentials fail; logs and status contain no secrets | Credential rotation passed; repeat under final HTTP deployment and retain sanitized results |
| Costs | Verify current Site costs and detect unexpected paid commitment before provisioning | Prior accepted estimate verified; no additional paid service is introduced by HTTP scope |

## Sanitized evidence and deviations

Commit `ceeedc2` applies the revised LAN HTTP topology using the committed operator workflow. A LAN health request returned 200; an untrusted Host returned 400 and an untrusted Origin on a mutation returned 403. Host socket inspection found the configured IPv4 listener only, no IPv6 listener and no former HTTPS port. The Docker firewall had two rules for the new port and none for the old one; restarting its systemd unit reproduced that state. A TCP probe from the importer's separate Docker bridge was denied. The old proxy container was removed and its dedicated host-side Caddy local CA authority state was deleted. Router forwarding and off-LAN reachability remain unverified because the router UI was unavailable to this inspection.

A synthetic portable recipe passed the deployed HTTP manual fallback: preview, explicit confirm, readback, explicit delete and replay. The synthetic recipe was removed and replay returned a null recipe ID; only the minimal durable receipt remains. This CLI check does not establish browser UI, ChatGPT plugin or Android acceptance.

After adding `just private-restore-snapshot`, a receipt-bearing synthetic snapshot was created and verified, restored on the host with API and importer stopped by the command, and followed by automatic service restart. SQLite integrity and foreign-key checks passed; importer status returned `ok`. The restored database has no recipe rows and one synthetic receipt. This does not verify an asset-bearing restore or a scheduled rsnapshot cycle.

The owner-approved temporary identity bootstrap was replaced immediately. Its route is absent from production source and routing; anonymous and spoofed machine requests were rejected. Owner operations were briefly enabled before the production checks passed, disabled immediately, then enabled only for the authorized synthetic acceptance window. No recipe content was submitted. Both machine credentials were rotated; the prior credentials were rejected after relay redeployment. The importer polled the empty queue successfully.

The prior TLS deployment verified a LAN certificate, Host and Origin rejection, and a non-LAN bridge timeout. The owner reports Mac Safari and Chrome worked after trusting the private CA and changing Chrome DNS to the operating-system default. These observations do not prove external Internet filtering or Android behavior. The owner later approved the simpler LAN HTTP default and deferred PWA; TLS trust results do not satisfy the revised client acceptance criteria. The old Caddy container and 8443 listener are removed, old forwarding rules are gone, and the dedicated host-side Caddy CA authority state was deleted. Client trust-store removal and ordinary HTTP desktop/Android acceptance remain open.

An empty consistent database snapshot passed verification and restored into isolated writable staging copied from the backup volume, with the importer paused. SQLite integrity and foreign-key checks passed. This did not exercise a scheduled rsnapshot cycle, populated restore, clean-host recovery or the RPO/RTO targets. The rsnapshot filter dry run showed the scoped live-database exclusion and inclusion of snapshots and assets. Scheduled execution and alert delivery remain unverified.

After the approved HTTP transition, repeat host and Origin enforcement, IPv4/IPv6 isolation, LAN access, ordinary desktop and Android browser access, plugin acceptance, manual fallback, importer/D1 queue durability, scheduled backup and restore, and rollback/recovery checks. Use only synthetic recipe data. Preserve sanitized evidence; never treat local mocks, an empty restore or prior TLS checks as proof of the revised live acceptance criteria.
