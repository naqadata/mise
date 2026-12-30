# Outbound-only home importer

This local implementation is not a deployment. Live Site provisioning, credential creation, network changes and deployment to the target host need explicit owner approval. The existing private Site and machine authentication boundary remain separate from the outbound importer.

The importer connects only to the configured HTTPS origin using system-trusted TLS, rejects redirects and does not use proxy environment variables. It sends the platform SIWC token and the independent importer token through their dedicated headers. It bounds and strictly parses relay responses, validates every envelope and digest locally, and never fetches recipe URLs or executes recipe content. A digest verifies consistency, not authenticity against a compromised relay.

The importer polls only the unidirectional recipe submission queue. It imports submissions idempotently, acknowledges imported, review or rejected outcomes, and retains minimal local receipts. Duplicate recipes with `review` are kept locally for explicit decision; no overwrite occurs. Permanently invalid items with usable identity are recorded with a sanitized reason and acknowledged as rejected. An item without a usable ID/digest or with a conflicting local ID cannot be safely acknowledged: it is skipped with `attention` status, and bounded relay pagination permits other items to progress. Investigate such items with the owner; do not manually purge a pending recipe without authorization. At most 500 review envelopes are retained; a full review queue stops processing until reviewed. Minimal receipt records are retained indefinitely, including rejected outcomes. The relay retains its receipt for 30 days and can accept a reused ID thereafter; local records still prevent duplicate processing.

ChatGPT does not search or retrieve recipes remotely. The native Mise action shares the selected canonical recipe, stable ID, schema version and current revision through the operating system share sheet. A confirmed update applies only explicitly named recipe fields to the matching local record, preserving omitted fields and existing provenance. The expected revision is checked inside the same transaction as the update receipt; stale, missing, disabled or invalid updates are rejected without mutation. Matching submission retries replay their durable result without incrementing the recipe revision again. Favorites remain client-local. MISE-43 research remains a historical record of the abandoned bidirectional feasibility work.

## Local commands and configuration

Run from the project root using the bootstrapped environment, with a local database path and an explicitly approved private relay origin:

```sh
PYTHONPATH=services/api .venv/bin/python -m mise_api.importer status
PYTHONPATH=services/api .venv/bin/python -m mise_api.importer sync
PYTHONPATH=services/api .venv/bin/python -m mise_api.importer run
PYTHONPATH=services/api .venv/bin/python -m mise_api.importer review-show SUBMISSION_ID
PYTHONPATH=services/api .venv/bin/python -m mise_api.importer review-discard SUBMISSION_ID
PYTHONPATH=services/api .venv/bin/python -m mise_api.importer review-save-copy SUBMISSION_ID
```

`sync` and `run` read `MISE_RELAY_ORIGIN` (HTTPS origin only), `MISE_SIWC_FILE`, and `MISE_IMPORTER_TOKEN_FILE`. Recipe updates also require `MISE_RECIPE_UPDATES_ENABLED=true`; the default is disabled. Keep it disabled in production until the owner approves hosted acceptance. Each secret file must be a regular non-symlink file, at most 4096 bytes and not group/other writable. The application token must be 64 lowercase hexadecimal characters. Inject secrets at runtime; never put values in command arguments, logs, checked-in files or chats. The database defaults to `.local/db/mise.sqlite3`, or can be set with `MISE_DATABASE_PATH`. Status lists pending review IDs, rejected count, current state and last successful full recipe-submission sync. `last_success` advances only on a clean recipe-submission sync and is preserved by later attention or recoverable failures. `review-show` intentionally prints the local recipe; use a private terminal. `review-discard` and `review-save-copy` are explicit decisions and clear the stored review payload. The acknowledgement remains `review` on replay.

The process polls the submission queue every 30 seconds with jitter. Transient network and storage failures back off exponentially with jitter up to a bounded interval; HTTP 401/403 pauses the process and records `authorization_failed`, requiring credential correction and restart. Failure to persist a status is reported without exposing content. To manually sync or inspect a running deployment use the same image and database with the appropriate command, following the operator's approved host and secret setup.

`compose.importer.yaml` is an optional, inactive-by-default overlay, not a deployment. It adds a non-root, read-only container with no published ports, dropped capabilities, no Docker socket, only the database directory and two read-only secret-file mounts. Use `just importer-compose-check` to inspect its rendered configuration. Outbound traffic is not restricted by Compose itself: where practical restrict egress externally to the approved relay and DNS, without opening inbound access. Verify ownership and read permissions for the configured UID, actual network restrictions, local backup/restore and safe secret rotation before production. SQLite on local block storage and the existing restore lock remain required; a relay acknowledgement is not an independent backup.
