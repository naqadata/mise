# Local deployment boundary

`compose.yaml` defines the shared local runtime. `compose.dev.yaml` adds the pinned multi-stage image build. `compose.prod.yaml` selects an already-built image without building or publishing it. This is configuration for an isolated local project, not authorization to change the backup host or deploy a service.

Run `just compose-init` to create `.env` and private `.local/{db,data,backups,secrets}` directories. The project name is `mise`; the service process uses the invoking non-root UID/GID and the database, data, and backup paths are bind-mounted from those configurable directories. The API container does not receive a secret mount. `MISE_SECRET_HOST_DIR` reserves the local path for a future separately scoped worker.

The host binding defaults to `127.0.0.1:8000`. Set `MISE_BIND_ADDRESS` only to a specific loopback or private LAN address after reviewing the host firewall and trusted LAN. Never use `0.0.0.0`, `::`, a public address, or a public reverse-proxy route. The container listens on its private bridge interface so the explicitly bound host mapping can reach it; no database service or database port is published.

Set exact `MISE_ALLOWED_HOSTS` hostnames/IP literals and exact HTTP `MISE_ALLOWED_ORIGINS` for clients that will use the service. Unsafe HTTP methods require a matching Origin whose authority equals Host. No wildcard CORS policy is enabled. The default private deployment publishes the API directly on one explicitly configured IPv4 LAN address and port; it does not require a reverse proxy or client CA. Do not expose a route that bypasses the LAN firewall or the service's exact allowlists. Cookbook traffic is unencrypted and is suitable only on the trusted private LAN. The importer continues to use HTTPS to reach the owner-private relay; its credentials never enter the browser.

Before host deployment, supply its actual paths and network values only in the trusted host-local file. Validate the listener and firewall on both address families, reject unexpected Host and Origin values, and confirm no public route. These checks are required even when the portable Compose file passes local smoke tests.
