# Recipe storage

`mise_api.storage.RecipeStore` owns the SQLite persistence boundary. Call `initialize()` before use; it creates a local database and applies numbered migrations in a single transaction. Newer database versions are rejected. SQLite 3.50.4 or newer is required; the container builds the pinned SQLite library and checks the loaded version during image construction.

Validated v1 recipe documents are stored as JSON, retaining ordered groups, quantities, provenance, and optional fields without conversion. Each record has a stable UUID, revision and UTC timestamps. The content fingerprint is indexed for later duplicate review. The import receipt ledger retains its submission ID and fingerprint when a referenced recipe is deleted. Receipt decisions and the user-facing import workflow belong to the later import issue.

Writers acquire the same operation lock used by backup and restore, check the interrupted-restore marker, and use an immediate transaction. Each connection enables foreign keys and has a five-second SQLite busy timeout. Updates compare the expected revision atomically. The raw `write()` transaction is intended for composing later import operations; callers must validate data and use parameterized SQL. Restore still requires all application processes to be stopped, as described in [backup and restore](backup-restore.md).

The persistence API does not yet expose network endpoints or initialize a live database at application startup. The next issue will integrate it with the recipe API. Automated tests use synthetic contract fixtures and temporary databases, including a backup and restore of this schema.
