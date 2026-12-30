# Mise

Mise (pronounced **meez**, rhyming with *please*) is a personal, single-user cookbook for a trusted local network. The name comes from the French culinary term *mise en place* (“everything in its place”), the practice of preparing and organizing ingredients and equipment before cooking. It combines a React web interface and FastAPI service with a SQLite database, plus an Android client for cooking and offline access. It is a self-hosted project, not a public cookbook or public API hosting service. There is no multi-user authentication boundary for exposing the cookbook to the internet.

## Requirements

Install [mise](https://mise.jdx.dev/) and [just](https://just.systems/); `.mise.toml` pins Node, pnpm, Python and Just. Docker with Compose is needed for the isolated container workflow. Android development additionally needs Android Studio, its SDK and platform tools. No prebuilt or signed APK is needed to work on the web or API.

## Develop and test

From a clean checkout:

```sh
just bootstrap
just api
# In another terminal:
just web
```

The API listens on `127.0.0.1:8000` (health: `/api/health`) and Vite on `127.0.0.1:5173`. Run `just test`, `just lint`, `just typecheck`, `just mobile-typecheck`, `just mobile-test`, and `just build` for local checks. [Developer commands](docs/developer-commands.md) lists the complete CI checks and other commands.

For an isolated container build and smoke test, run `just compose-smoke` followed by `just compose-down`. It creates ignored local configuration and uses loopback by default. See [local Compose](docs/local-compose.md) for setup and network boundaries.

## Private deployment

Deployment is a manual operator action, separate from CI. Set up your own host, storage, firewall, trusted SSH alias and ignored operator configuration; do not expose the service to the public internet. See [production bootstrap](docs/production-bootstrap.md) and [manual deployment](docs/private-deployment-automation.md). Backups and restore need their own preparation and verification: see [backup and restore](docs/backup-restore.md).

## Android

For a development build, configure the API origin in an ignored `apps/mobile/.env` and follow [Android development](docs/android-development.md). For a standalone signed release, configure local signing and run `just apk`; `just apk-install` installs a previously built release. The provided release signing workflow is macOS-specific and assumes an existing signing identity; see [release signing](docs/mise-71-android-release-and-acceptance.md). Android updates require the same signing identity. Keep keys and passwords outside the repository. The configured API origin is embedded in the app and is not a place for secrets.

## Optional recipe submission

The optional authenticated ChatGPT integration is a separate relay and home importer, with its own hosting, authentication and operator configuration. It is not required for the cookbook or Android development, and does not expose the home cookbook for retrieval. See [plugin workflow](docs/plugin-workflow.md) and [home importer](docs/home-importer.md). Provisioning external services is a separate operator decision.

## Project boundaries

This is a personal project; see [CONTRIBUTING](CONTRIBUTING.md) for the contribution policy. Research references in `research/` and `contracts/` include synthetic fixtures, not complete recipes; see [provenance](research/m0/README.md). Do not commit private recipes, databases, credentials, signing keys or deployment-specific settings.

Project code is available under the [MIT license](LICENSE). Third-party components and assets retain their own licenses, including the Expo notice in `apps/mobile/LICENSE` and font notices in `apps/web/public/assets/licenses/`.
