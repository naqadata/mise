# MISE-29 private deployment and acceptance plan

Status: review proposal. No host, Site, credential, network, or backup destination has been inspected or changed as part of this plan. Values below require owner confirmation and live verification. The MISE-26 relay design remains authoritative; failed boundary checks block production use.

## Owner decisions before host or production changes

Record concrete values and approval before execution; do not put secrets in this document or Jira.

| Decision | Proposal or question | Status |
| --- | --- | --- |
| Dedicated roots | Choose separate deployment, SQLite database, data, secrets and backup paths on Malcolm, scoped to Mise. Database must use local block storage; check ownership, permissions, free space and that paths do not overlap unrelated services. | Unconfirmed |
| LAN and address families | Identify trusted client networks and a specific private listener address and port; keep the default loopback binding until approved. Identify IPv4 and IPv6 routes and firewall enforcement, including Docker's actual behavior. | Unconfirmed |
| TLS and origin | Select a LAN-only TLS termination and name trusted by desktop and Android, or explicitly decide how the required clients will reach a local service. Configure exact Host and Origin allowlists and preserve them through any proxy. | Unconfirmed |
| Backup and recovery | Select an independent backup destination protected from host loss, schedule and retention. Existing proposals are 24-hour RPO and one-hour RTO; accept or revise those objectives and the loss window. Database snapshots include an asset inventory, not media bytes. | Unconfirmed |
| Private Site and credentials | Approve production private Site provisioning, SIWC and independent importer credential creation, storage and rotation, after reviewing the exact intended resources and costs. The disposable research Site is separate. | Not approved |
| Deployment and network changes | Approve the reviewed host, Compose, firewall/TLS and outbound restrictions after the above values and platform capabilities are established. | Not approved |

## Execution sequence after approvals

1. Record the selected image, paths, network and backup configuration, with rollback steps and no secret values. Check current host state and conflicts before creating directories or changing services. Keep the project isolated and retain the existing non-root, read-only, dropped-capability containers; mount only their required paths and runtime secrets. Restrict importer egress to the private relay and DNS where practical.
2. Establish the private Site in an explicitly approved environment and validate its actual controls before sending real data. Verify private SIWC enforcement, trusted owner identity and resistance to header spoofing, owner/machine separation, forwarding of the importer header, rejection of missing and incorrect credentials, D1 migration, durability and atomic queue operations, and practical body and storage limits. SIWC alone and the importer token alone must not authorize machine routes; machine credentials must not authorize MCP. Stop if any required control cannot be established. The PoC, mocks and build are not evidence of enforcement.
3. Deploy the approved LAN-only Compose configuration. Verify the actual listeners and allowed/denied reachability over IPv4 and IPv6, absence of a public route and database port, exact Host/Origin checks, file permissions and importer outbound connectivity. Verify redacted logs and status without recording recipe content or credentials.
4. With synthetic recipes, exercise the real desktop and native Android ChatGPT flows: preview, revision, cancellation, explicit approval and as-is submission, queued/imported status, duplicate review, retry and failure. Exercise manual JSON fallback on both clients. Record actual results, device/environment and gaps; preserve only sanitized evidence.
5. Verify credential rotation and old-credential rejection, queue capacity and acknowledgement purge without automatically discarding pending entries. Confirm relay backup/PITR retention separately from active database purging. Test backup and independent restore with API and importer paused, verify the restored database and local replay protection, and measure recovery time. Do not restore over a live database. Record actual projected operating costs and provider limits.
6. Document operational recovery, rollback, remaining risks and results; run applicable checks and CI, update the issue and open a dedicated PR. Paul reviews and merges the PR and accepts M1. Review disposable PoC cleanup separately; do not delete it without permission.

## Evidence and stop conditions

| Acceptance area | Current evidence | Result |
| --- | --- | --- |
| Development Compose security boundaries | `just compose-check` on the local checkout | Passed configured local checks; no service started and no Malcolm paths inspected |
| Production Compose configuration | `just compose-prod-check` on the local checkout | Passed local configuration checks; no production image pulled or deployed |
| Optional importer isolation | `just importer-compose-check` on the local checkout | Passed configured checks; no importer or secrets started |
| Dedicated Malcolm paths, ownership and storage | No owner supplied paths; no host inspection | Not validated |
| IPv4/IPv6 listener, LAN firewall, TLS and no public route | No address, proxy or firewall configuration approved or inspected | Not validated |
| Private Site, SIWC, owner identity, header forwarding and D1 behavior | No Site provisioned; no live platform requests | Not validated |
| Desktop and Android real-client flows | No private Site connection available | Not validated |
| Independent backup restore and measured RPO/RTO | No production backup target or database | Not validated |

For each remaining check, record method, environment, result and limitation. A failure, missing platform capability, unapproved configuration, unexpected public route, or inability to restore stops the dependent acceptance step; leave pending recipes intact and report the blocker. Local SQLite tests, a generated bundle and prior CI cannot establish deployed platform enforcement or device acceptance.
