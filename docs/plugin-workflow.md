# Private ChatGPT plugin workflow

The Site MCP surface exposes `schema`, `preview`, `submit` and `receipt_status`. The extraction prompt in [`plugin/EXTRACTION_INSTRUCTIONS.md`](../plugin/EXTRACTION_INSTRUCTIONS.md) governs recipe-only extraction, exact preview approval, retries and status language.

`preview` performs the relay's strict v1 validation and returns a generated submission ID, canonical payload digest, duplicate policy and the exact payload snapshot. It does not write the queue. The user reviews and approves that returned snapshot. If content changes, create a new preview. Following approval, `submit` requires the same ID, policy and payload plus the preview digest. The server recomputes the digest and rejects a mismatch. Platform tool confirmation remains enabled. `review` is the duplicate default; `allow_identical` requires the user's explicit choice. Same-ID, same-content retries return the existing receipt.

Receipt states describe the cross-device boundary: queued means accepted by the relay only; imported means locally committed and acknowledged; review means the importer requires duplicate review; rejected means durable local rejection; failed platform calls must be reported as failed or uncertain and retried with the same ID. `receipt_status` returns no recipe content.

Ordinary-chat deterministic scenarios are listed in the extraction instructions. Live desktop and Android plugin acceptance remains for the next end-to-end deployment issue. This source change does not publish or connect a Site plugin; private Site provisioning and any credentials remain gated by explicit owner approval.
