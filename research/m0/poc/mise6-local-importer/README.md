# MISE-6 disposable local importer PoC

This directory preserves reviewed research code from the private M0 importer archive. It is not production importer code and is not part of the development server. The exact M0 recipe schema, canonical serializer, and adapted poll/replay/ack harness are included with a synthetic fixture only. Live recipe payloads, databases, credentials, and the original ZIP are excluded.

## Provenance and evidence

The source archive was `mise-mise6-local-importer.zip` from the private Library record noted in the M0 decision (SHA-256 `6fcca5f8807a9aef6b942eeb75a1199fd2ede8795d0e1d062cb05fab947fc179`). Its schema is semantically identical to [`contracts/recipe-v1.schema.json`](../../../../contracts/recipe-v1.schema.json). The fixture is a synthetic contract example. Real desktop and Android test payloads were not retained here.

The related private Site source proof is recorded at revision `2f6ad68180fc45a697e2a35eb1c98b0eca2af26c` (Site v3, 2026-12-21). M0 evidence covered authenticated polling, schema validation, digest verification, local commit, replay, rejection of an incorrect acknowledgment digest, and repeated acknowledgment. Receiver outage was simulated rather than forced live; the local host deployment boundary was not tested. The harness remains PoC-grade and does not implement the complete semantic validator or duplicate-content review policy.

## Safety boundary

The original archive harness targeted the private disposable Site and wrote a SQLite file beside the script. The checked-in poller is adapted for research safety (the archive originals remain untouched in the provided ZIP, which is not tracked):

- Network access requires the explicit `--allow-disposable-site` flag and a URL on the single allowlisted disposable Site hostname. Redirects are rejected.
- Tokens are read only from `MISE_POC_SIWC_TOKEN` and `MISE_POC_IMPORTER_TOKEN`; no token values are checked in or printed.
- `MISE_POC_STATE_DB` must point outside the entire repository to a database in an existing private (mode 0700) directory. No database is included.
- Use only a newly approved disposable receipt. Historical receipts were acknowledged and cannot be reused as fresh queued test receipts.

Do not run this against production or with real recipe data. `python poll.py --help` is safe and performs no network access. The ZIP itself is intentionally not tracked.
