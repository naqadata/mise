# M0 research references

The JSON Schema Draft 2020-12 contract and sanitized fixtures in this directory were copied from the Personal Jira M0 decision record on 2026-12-21. The canonical schema is also available under `contracts/` for future implementation. These are research references, not production implementation or a claim of complete recipe extraction.

- `fixture-synthetic-a.json` is the synthetic contract fixture.
- `fixture-bisque-excerpt.json` and `fixture-potato-excerpt.json` are explicitly incomplete historical excerpts; their source comments list missing context and must not be treated as complete recipes.
- The M0 Site proof source revision recorded in Jira is `2f6ad68180fc45a697e2a35eb1c98b0eca2af26c` (Site v3, 2026-12-21). It is evidence provenance only; no Site source, credentials, or production boundary are imported into this scaffold.
- The disposable importer archive is recorded in Jira as `mise-mise6-local-importer.zip` (`libfile_71c8a15fe32c8191b1a1b7f1a2f133b2`). Its reviewed source, exact schema, synthetic fixture, and safety-adapted harness are preserved under [`poc/mise6-local-importer/`](poc/mise6-local-importer/). The ZIP itself is excluded from Git, along with credentials and runtime databases.

No archive payload, live recipe, credential, or database is tracked here.
