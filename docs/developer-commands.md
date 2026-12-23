# Developer commands

Commands are grouped by purpose in the Justfile. Run `just` to list them.

| Family | Command | Purpose |
| --- | --- | --- |
| Setup | `just bootstrap` | Install pinned runtimes and local dependencies from lockfiles/requirements. |
| API | `just api` | Run FastAPI on loopback port 8000. |
| Web | `just web` | Run Vite on loopback port 5173. |
| Validation | `just test` | Run API and contract tests using temporary test state. |
| Validation | `just lint`, `just typecheck` | Check Python style with the pinned Ruff version and typecheck the web workspace. |
| Build | `just build` | Build the React/Vite web assets. |
| Local containers | `just compose-init`, `just compose-check`, `just compose-up`, `just compose-smoke`, `just compose-down` | Initialize ignored local paths, validate, and smoke the loopback-only Compose service. |
| Production config | `just compose-prod-check` | Render the production overlay only; it does not deploy. |
| Private deployment | `just deploy HOST VERSION`, `just deploy-status HOST`, `just deploy-rollback HOST` | Deploy an explicit reviewed revision, inspect the managed private release or roll back a compatible image. See [production VM operations](production-vm.md). |
| Backup and recovery | `python -m mise_api.backup create|verify|restore` | Create immutable local SQLite snapshots, verify checksums, or restore after the API and importer have stopped. See [backup and restore](backup-restore.md). |

Local tests use in-memory HTTP clients and checked-in sanitized fixtures. Bootstrap and health checks do not create a database. Compose paths are described in [local Compose](local-compose.md); the default published port is loopback-only. Private production deployment requires an owner-reviewed host-local configuration and verified LAN path. See [production VM operations](production-vm.md); this repository does not authorize public ingress or destructive cleanup of the old runtime.

## Pull request gates

The `CI / quality` check runs on every pull request and on pushes to `main`. Its checks use the same `just` commands as local development: `just bootstrap`, `just lint`, `just typecheck`, `just test`, `just build`, `just compose-check`, `just compose-prod-check`, and `just compose-smoke`. A failed command fails the job and the check; the compose project is stopped even after an earlier step fails. The API tests include rejected Host and unsafe mutation Origin cases, so the test job fails if those boundaries regress.

CI uses only public source and pinned project dependencies. It has read-only repository permissions, needs no repository secrets, and has no deployment or publish step. The Compose smoke test uses disposable synthetic state. See [CI runner operations](ci-runner.md) for trusted runner routing and hosted fallback. Configure `CI / quality` as a required check in repository branch protection if merge blocking is desired; workflow files cannot enable that repository setting.
