# Recipe v1 contract fixtures

`recipe-v1.schema.json` is the Draft 2020-12 recipe payload schema transcribed from the reviewed MISE-4 research schema. `submission-v1.schema.json` keeps the reviewed envelope fields and composes its payload with those same v1 definitions so `$ref: #/$defs/payload` is resolvable. `fixture-envelope-synthetic.json` is a synthetic submission envelope.

`fixture-synthetic-a.json` is a synthetic schema fixture. Fixtures B and C are sanitized, conversation-derived research excerpts preserved from MISE-4; they are partial examples for structural validation, not complete cooking instructions or approved saves. All examples are test data and carry no live user content or credentials.

`negative-cases.json` contains shared invalid mutations and raw JSON inputs. Validators reject them without rewriting payloads. `normalizeRationals` is an explicit draft-building utility; a payload with unreduced rationals is rejected until a caller presents and approves the normalized copy. `golden-digests.json` records the shared digest: SHA-256 over RFC 8785 canonical UTF-8 bytes of the payload alone. The submission envelope and duplicate policy are excluded from the recipe digest.
