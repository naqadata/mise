# Relay boundary

This directory contains the transport-independent JavaScript v1 contract validator used by a future relay. It validates the exact v1 schema plus bounded JSON, UUID/date-time formats, unique IDs and resolved references, ordered ranges, reduced rationals, and safe optional URLs. `parseStrictJson` rejects duplicate keys, invalid Unicode and non-finite numbers. `canonicalDigest` hashes only the validated payload using RFC 8785 JCS followed by SHA-256.

The module makes no network requests and does not fetch photos or source URLs. It contains no relay credentials or queue behavior.
