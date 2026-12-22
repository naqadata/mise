# Developer commands

Commands are grouped by purpose in the Justfile. Run `just` to list them.

| Family | Command | Purpose |
| --- | --- | --- |
| Setup | `just bootstrap` | Install pinned runtimes and local dependencies from lockfiles/requirements. |
| API | `just api` | Run FastAPI on loopback port 8000. |
| Web | `just web` | Run Vite on loopback port 5173. |
| Validation | `just test` | Run API and contract tests using temporary test state. |
| Build | `just build` | Build the minimal web scaffold. |

Local development has no shared or production data directory. Tests use in-memory HTTP clients and checked-in sanitized fixtures. Runtime state and databases are not created by bootstrap or health checks. Do not bind the development service to a LAN or public interface as part of this scaffold.
