# Private ChatGPT plugin workflow

The Site MCP surface exposes `schema`, `preview`, `submit` and `receipt_status`. The extraction prompt in [`plugin/EXTRACTION_INSTRUCTIONS.md`](../plugin/EXTRACTION_INSTRUCTIONS.md) governs recipe-only extraction, exact preview approval, retries and status language.

`preview` performs the relay's strict v1 validation and returns a canonical payload digest, duplicate policy, exact payload snapshot and a short-lived random token bound to the submission ID, policy and digest. It does not write the queue. The token establishes that the relay issued a matching preview; it does not prove human approval. Explicit approval remains part of the ChatGPT interaction and platform confirmation. If content or policy changes, preview again. Matching retries for an already accepted ID return the existing receipt, preserving idempotency after a token is consumed or expires.

Preview has no access to the home cookbook and cannot detect duplicates. The home importer performs authoritative duplicate detection and reports items needing review. `review` is the duplicate policy default; `allow_identical` requires the user's explicit choice after that local review.

Receipt states describe the cross-device boundary: queued means accepted by the relay only; imported means locally committed and acknowledged; review means the importer requires duplicate review; rejected means durable local rejection; failed platform calls must be reported as failed or uncertain and retried with the same ID. `receipt_status` returns no recipe content.

Ordinary-chat deterministic scenarios are listed in the extraction instructions. Live desktop and Android plugin acceptance remains for the next end-to-end deployment issue. This source change does not publish or connect a Site plugin; private Site provisioning and any credentials remain gated by explicit owner approval.
