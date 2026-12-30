# Local Compose workflow

The Compose project is named `mise`. Its default published port is loopback-only. The API image builds the React/Vite assets and serves them from FastAPI at `/`; `/api/health` is the diagnostic endpoint.

## Initialize and run the isolated local project

```sh
just compose-init
just compose-check
just compose-up
just compose-smoke
just compose-down
```

Initialization creates only private, ignored paths under `.local/` and a mode-0600 `.env` containing paths and the current non-root UID/GID. It creates no credentials or database file. Review `.env` before changing any bind address or path. `MISE_DB_HOST_DIR`, `MISE_DATA_HOST_DIR`, and `MISE_BACKUP_HOST_DIR` are local bind sources. `MISE_SECRET_HOST_DIR` is reserved and is not mounted into the current API container.

## Development and production configuration

- Development validation/build/run uses `compose.yaml` with `compose.dev.yaml`.
- `just compose-prod-check` renders `compose.yaml` with `compose.prod.yaml`; it does not build, pull, or deploy an image.
- The runtime uses a non-root numeric UID/GID, a read-only root filesystem, a small private `/tmp`, dropped Linux capabilities, and `no-new-privileges`.
- Only the API port is published. No database service/listener or wildcard/public port is configured.

## LAN, Host/Origin, and TLS

The default bind address is `127.0.0.1`. For a trusted LAN, select a specific private address, allowlist the corresponding Host and exact Origin values, and permit the port only on the trusted LAN firewall. Keep the default loopback binding until those values are reviewed. Do not use wildcard Host/Origin entries or expose the Docker service through a public proxy.

A reverse proxy, if selected later, must terminate TLS, preserve Host and Origin, and remain behind the LAN-only route. The proxy must not accept untrusted forwarded-host headers or bypass the Host/Origin checks. HTTPS is required if the product later enables installable PWA features; this diagnostic scaffold does not configure that.

For each intended IPv4 and IPv6 client path, inspect `docker compose port api 8000` and the host's listening sockets, then verify `/api/health` from an allowed client and confirm a disallowed Host/Origin is rejected. The actual backup host paths, LAN segment, firewall, IPv6 listener, and proxy/TLS choices must be confirmed with Paul before any host changes.
