# Developer commands

Commands are grouped by purpose in the Justfile. Run `just` to list them.

| Family | Command | Purpose |
| --- | --- | --- |
| Setup | `just bootstrap` | Install pinned runtimes and local dependencies from lockfiles/requirements. |
| API | `just api` | Run FastAPI on loopback port 8000. |
| Web | `just web` | Run Vite on loopback port 5173. |
| Validation | `just test` | Run API and contract tests using temporary test state. |
| Build | `just build` | Build the React/Vite web assets. |
| Local containers | `just compose-init`, `just compose-check`, `just compose-up`, `just compose-smoke`, `just compose-down` | Initialize ignored local paths, validate, and smoke the loopback-only Compose service. |
| Production config | `just compose-prod-check` | Render the production overlay only; it does not deploy. |

Local tests use in-memory HTTP clients and checked-in sanitized fixtures. Bootstrap and health checks do not create a database. Compose paths are described in [local Compose](local-compose.md); the default published port is loopback-only. Do not change Malcolm or bind to a LAN/public interface before the paths and network choices are confirmed.
