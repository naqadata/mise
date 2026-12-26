# Recipe contract schemas and fixtures

`recipe-v1.schema.json`, `recipe-v2.schema.json` and `recipe-v3.schema.json` are the authoritative schemas for their interchange versions. `submission-v1.schema.json` accepts all three payload versions for the existing relay operation. Generate relay validators from these files with `pnpm --filter @mise/relay generate`.

The synthetic v2 recipe and envelope fixtures exercise ordered inline quantity references and persistent timer suggestions in the API, importer, and relay validators. The synthetic v3 fixture demonstrates ordered shared instruction groups around a mutually exclusive method block, a default method, method-only ingredients, equipment, timing, and timer suggestions. Repeated references are valid independent mentions, not consumption tracking. Runtime timers are not part of a recipe schema.

`v2-negative-cases.json` is the shared cross-runtime invalid corpus for text concatenation, dangling or duplicate references, invalid fractions, and timer bounds. V2 timer suggestions allow at most 10 entries per step, durations from 1 second through 7 days, and labels up to 120 characters.

Deploy compatible API, importer and relay readers before any producer emits v3. The deployment manifest must include each authoritative schema. Do not automatically convert stored v1 or v2 recipes; existing versions round-trip unchanged.

`recipe-v1.schema.json` is the Draft 2020-12 recipe payload schema transcribed from the reviewed MISE-4 research schema. `submission-v1.schema.json` keeps the reviewed envelope fields and composes its payload with those same v1 definitions so `$ref: #/$defs/payload` is resolvable. `fixture-envelope-synthetic.json` is a synthetic submission envelope.

`fixture-synthetic-a.json` is a synthetic schema fixture. Fixtures B and C are sanitized, conversation-derived research excerpts preserved from MISE-4; they are partial examples for structural validation, not complete cooking instructions or approved saves. All examples are test data and carry no live user content or credentials.

`negative-cases.json` contains shared invalid mutations and raw JSON inputs. Validators reject them without rewriting payloads. `normalizeRationals` is an explicit draft-building utility; a payload with unreduced rationals is rejected until a caller presents and approves the normalized copy. `golden-digests.json` records the shared digest: SHA-256 over RFC 8785 canonical UTF-8 bytes of the payload alone. The submission envelope and duplicate policy are excluded from the recipe digest.
