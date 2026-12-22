# MISE-26 private relay security design

Status: approved by the owner, including the revisions below. This design is not proof of platform enforcement or a deployed service. MISE-26 implements the relay; importer requirements guide MISE-27 and its integration tests.

## Boundaries and authorization

Mise is owner-private and single-user. The owner-private Sites MCP endpoint writes a durable D1 inbox; an outbound-only home importer processes it into authoritative local SQLite. No public cookbook or home listener is introduced. Live provisioning, credential creation and network changes require explicit owner approval.

Sites documentation says Dispatch validates and consumes SIWC and supplies no visitor identity for it. Machine routes rely on the platform-enforced owner-private Site boundary accessed using SIWC, plus an independently generated 256-bit application importer token in `X-Mise-Importer-Token`. Do not claim Worker-visible SIWC identity or scope. Every MCP operation requires the server-verified owner principal, matched against configured owner identity; neither machine credential authorizes MCP. Never trust identity supplied in a body or unverified headers. Reject missing, wrong, partial or ambiguous credentials and fail closed on missing configuration. Secrets are runtime-injected, never committed, logged, sent in URLs or exposed to clients.

Before claiming the deployed boundary works, verify on an explicitly approved private deployment that the private boundary enforces SIWC, the custom token header reaches the Worker, owner identity is server-verified and cannot be spoofed, machine credentials cannot invoke MCP, and missing, wrong or partial credentials are rejected. Verify D1 durability and atomicity as well. Documentation, MISE-6 PoC, mocks and this design are not proof of deployed enforcement. If required platform controls cannot be established, fail closed and stop for resolution.

## Contract and queue

Accept the v1 envelope only. Bound bytes before parsing, reject duplicate JSON keys, invalid Unicode and unsafe numbers, validate schema and semantics without mutation, then calculate the established SHA-256 over RFC 8785 canonical payload bytes and test the shared golden vectors. The digest covers only payload; bind duplicate policy separately to the submission ID. Do not fetch referenced URLs. The existing Node validator and schema must be adapted or bundled for the Worker runtime and validated against the same fixtures.

D1 uniquely keys canonical submission IDs. Atomically enforce pending count and byte caps, record the validated envelope, digest and policy, and handle concurrent requests. Same ID, digest and policy returns the existing receipt without renewing its age; changed digest or policy conflicts. Poll oldest first with deterministic tie-breaking and a bounded page. Polling is non-destructive and does not imply success.

A terminal acknowledgement contains the ID, digest and a small agreed outcome. Atomically verify ID and digest, transition to a terminal state and purge the payload. A repeated identical acknowledgement succeeds; different digest or outcome conflicts. An acknowledgement means durable local processing, not an independent backup. Invalid submissions are preferably handled and quarantined locally with bounded retention and sanitized reason codes; transient failures remain retryable. Terminal rejection is acknowledged only after its local record is durable. Do not build elaborate relay-side quarantine or administration without a concrete need.

## Defaults and retention

Proposed defaults, subject to implementation and platform verification: 500 pending records, 32 MiB total pending payloads, batches of 10, 30-second polling, stale warning after seven days, terminal receipts retained for 30 days with a 10,000-receipt cap, and 256-bit importer tokens. Never automatically discard pending recipes. Reserve one receipt slot for every accepted pending submission; at capacity, reject new submissions without evicting pending entries or unexpired receipts. Terminal acknowledgement must never need a new slot. Replays do not consume new capacity. Bounds and transitions must hold atomically under concurrency.

The proposed 256 KiB submission limit exceeds the existing v1 validator's **100 KiB envelope limit** (`MAX_JSON_BYTES` in `relay/contract.mjs`). Preserve the existing 100 KiB contract unless a deliberate compatible contract change is approved; transport and importer limits must accommodate JSON framing and batches without weakening the per-envelope limit. Validate actual platform body, D1 storage/transaction and execution limits before adopting defaults. A 10-item response may exceed 1 MiB plus framing; set an explicit bounded response limit consistent with these values.

Purge acknowledged payloads in the same atomic transition, retaining only minimal receipt data. Explain the 30-day finite relay replay window: after expiry, the relay cannot detect reuse. Local durable submission records should be retained indefinitely. Cleanup must be bounded, concurrency-safe and idempotent; if no scheduler is supported, document that physical cleanup occurs on later traffic while logical expiry is enforced. Surface stale pending records without deleting them. Use simple platform limits and cheap admission controls; distributed rate-limiting infrastructure, custom authentication and elaborate administration are deferred unless verified constraints require them. Preserve reasonable request-rate controls without claiming a per-instance counter is globally enforced.

## Untrusted relay and home importer

Treat every relay response as untrusted even over TLS. Independently bound response and envelope sizes, strictly parse and revalidate schema and semantics, recompute the canonical digest, enforce duplicate policy and local idempotency, and reject invalid or conflicting messages. A digest detects mismatched content but does not authenticate content from a compromised relay. Recipe data must never cause arbitrary network requests, command execution or filesystem operations.

Durably track submission IDs and processing outcomes in SQLite atomically with recipe processing. A crash after local commit but before acknowledgement must cause safe replay, not duplicate processing. Preserve minimal local submission records indefinitely where feasible. Treat permanent invalidity separately from transient failures; quarantine permanent failures locally with bounded retention and sanitized information. Acknowledge terminal results only after local durable processing. Duplicate review must not silently overwrite recipes.

The importer runs non-root, without privileged mode, Docker socket or broad host mounts, with unnecessary capabilities dropped, narrowly scoped database access and runtime-injected secrets. It makes outbound connections only, restricted where practical and proportionate; use bounded exponential backoff with jitter on transient polling failures. A dedicated VM is not required. Exact controls and their enforcement are verified at deployment.

## Threat model

* SIWC alone permits reaching the private Site boundary but must not authorize machine routes without the importer token or MCP without owner identity. The importer token alone must not bypass the private Site boundary.
* Both machine credentials permit queue polling and terminal acknowledgements within machine scope, potentially exposing or discarding pending content; they must not grant MCP access. Rotate both after compromise.
* A compromised owner account can submit or inspect owner-visible receipt status and may access the private Site; platform account recovery and credential rotation are required.
* A compromised relay can fabricate, modify, withhold or replay responses and observe queued content. Local validation, duplicate rules and idempotency limit effects, but cannot establish recipe authenticity or availability against that relay.
* A compromised importer container can access its scoped SQLite data and injected machine credentials and make permitted outbound connections. Isolation reduces reach, not access to data and secrets required for its work; rotate credentials and restore from an independent backup as needed.

## Verification and handoff

Use synthetic fixtures. Test contract/golden vectors, malformed and oversized inputs, owner/machine separation and identity spoofing, missing/wrong/partial credentials, custom-header forwarding, replay and policy/digest conflicts, concurrent queue and byte caps, ordering, acknowledgements, purge, stale warning, receipt expiry, restart, redaction and no-store errors. Test malicious relay responses, local idempotency, duplicate-policy enforcement and crashes before commit and after commit before ack in the importer issue. Use D1-compatible integration tests for atomicity where supported; mocks cannot prove deployment behavior. Document actual routes, limits, outcomes, secret rotation and recovery, and run applicable repository checks and CI. Platform-specific live checks remain pending until explicitly approved provisioning.
