# Developer commands

Run `just` to see the everyday Android and setup commands. The following maintenance and development recipes remain callable even though they are hidden from that list.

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
| Backup and recovery | `python -m mise_api.backup create|verify|restore` | Create immutable local SQLite snapshots, verify checksums, or restore after the API and importer have stopped. See [backup and restore](backup-restore.md). |

Local tests use in-memory HTTP clients and checked-in sanitized fixtures. Bootstrap and health checks do not create a database. Compose paths are described in [local Compose](local-compose.md); the default published port is loopback-only. Do not change the backup host or bind to a LAN/public interface before the paths and network choices are confirmed.

## Pull request gates

The `CI / quality` check runs on every pull request. Its checks use the same `just` commands as local development: `just bootstrap`, `just lint`, `just typecheck`, `just mobile-typecheck`, `just mobile-test`, `just test`, `just build`, `just compose-check`, `just compose-prod-check`, `just importer-compose-check`, and `just compose-smoke`. A failed command fails the job and the check; the compose project is stopped even after an earlier step fails. The API tests include rejected Host and unsafe mutation Origin cases, so the test job fails if those boundaries regress.

CI uses only public source and pinned project dependencies. It has read-only repository permissions, needs no repository secrets, and has no deployment or publish step. The Compose smoke test uses disposable synthetic state. See [CI runner operations](ci-runner.md) for trusted runner routing and hosted fallback. Configure `CI / quality` as a required check in repository branch protection if merge blocking is desired; workflow files cannot enable that repository setting.

## Android and production

Use `just apk` to build the signed release, `just devices` to inspect ADB devices, `just apk-install [SERIAL|all]` to verify and install an existing APK, or `just apk-deploy [SERIAL|all]` to build once and install. With multiple ready devices, an interactive selection is offered; noninteractive callers must specify a serial or `all`. Offline and unauthorized devices are skipped and reported. Installation updates in place without uninstalling or clearing data. See [Android release](mise-71-android-release-and-acceptance.md) for signing and private distribution.

Production remains separate: `just prod-deploy [HOST] [VERSION]`, `just prod-status [HOST]`, and `just prod-rollback [HOST]` invoke the existing production operations. The old `deploy`, `deploy-status`, and `deploy-rollback` names remain supported. See [production deployment](private-deployment-automation.md). Other hidden recipes include `mobile`, `mobile-android`, `private-check`, `private-init`, `private-update`, `private-status`, `private-snapshot`, `private-verify-snapshot`, and `private-restore-snapshot`.
