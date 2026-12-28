# Mise

Personal, LAN-first cookbook workspace. This repository starts with a small React/Vite frontend and FastAPI health service. It contains no production deployment configuration or live recipe data.

## Prerequisites

Install [Mise](https://mise.jdx.dev/) and [Just](https://just.systems/). Tool versions are pinned in `.mise.toml`.

## Bootstrap and run

```sh
just bootstrap
just api
# In another terminal:
just web
```

The API listens on `127.0.0.1:8000`; its health route is `http://127.0.0.1:8000/api/health`. Vite listens on `127.0.0.1:5173`.

Run `just` for the five everyday Android and setup commands. Use `just apk` to build the signed release, `just apk-install` to install an existing release, `just apk-deploy` to build and install, and `just devices` to list devices. See [developer commands](docs/developer-commands.md) for validation and [local Compose](docs/local-compose.md) for isolated container configuration and LAN boundaries.

## Research references

Sanitized M0 schema and excerpt fixtures are retained under `research/m0/` and `contracts/`. They are reference material, not a production validator or complete recipes. See [M0 provenance and boundary](research/m0/README.md). No credentials, production database, or live recipe data belong in this checkout.
